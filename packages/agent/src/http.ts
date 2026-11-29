import {
  ApprovalRequest,
  ChatRequest,
  isMerchantId,
  MemoryRequest,
  MERCHANTS,
  ScenarioRequest,
  type Dashboard,
  type DutyFile,
  type MerchantId,
  type Routine,
  type ScenarioId,
} from "@butler/domain";
import { Schema } from "effect";
import type { MerchantHandle } from "./session.ts";

export interface Desk {
  readonly runtime: "node" | "celld";
  get(id: MerchantId): Promise<MerchantHandle>;
  crash(): Promise<void>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" },
  });
}

async function bodyOf(request: Request): Promise<unknown> {
  if (request.method === "GET" || request.method === "HEAD") return {};
  const text = await request.text();
  if (!text) return {};
  return JSON.parse(text) as unknown;
}

export async function handleApi(request: Request, desk: Desk): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET,POST,OPTIONS",
        "access-control-allow-headers": "content-type",
      },
    });
  }
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  try {
    if (request.method === "GET" && url.pathname === "/api/health") {
      const first = await desk.get("wang-noodle");
      return json({ ok: true, runtime: desk.runtime, model: first.choice.label, llm: first.choice.mode });
    }
    if (request.method === "GET" && url.pathname === "/api/merchants") {
      return json(MERCHANTS.map((merchant) => ({ id: merchant.id, name: merchant.name, shop: merchant.shop, boss: merchant.boss })));
    }
    if (request.method === "POST" && url.pathname === "/api/simulate") {
      const payload = Schema.decodeUnknownSync(ScenarioRequest)(await bodyOf(request));
      await Promise.all(MERCHANTS.map(async (merchant) => (await desk.get(merchant.id)).inject(payload.scenario)));
      return json({ ok: true });
    }
    if (request.method === "POST" && url.pathname === "/api/admin/crash") {
      await desk.crash();
      return json({ ok: true });
    }
    if (parts[0] === "api" && parts[1] === "merchants" && parts[2] && isMerchantId(parts[2])) {
      const id: MerchantId = parts[2];
      const handle = await desk.get(id);
      const action = parts[3];
      if (request.method === "GET" && action === undefined) return json(await handle.dashboard());
      if (request.method === "GET" && action === "events") return sse(handle);
      if (request.method === "POST" && action === "chat") {
        const payload = Schema.decodeUnknownSync(ChatRequest)(await bodyOf(request));
        const requestId = payload.requestId ?? `web-${Date.now()}`;
        return json(await handle.chat(payload.text, requestId));
      }
      if (request.method === "POST" && action === "approvals") {
        const payload = Schema.decodeUnknownSync(ApprovalRequest)(await bodyOf(request));
        return json({ result: await handle.decide(payload.taskId, payload.callId, payload.allow) });
      }
      if (request.method === "POST" && action === "memory") {
        const payload = Schema.decodeUnknownSync(MemoryRequest)(await bodyOf(request));
        await handle.remember(payload.text);
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "duties") {
        const duties = (await bodyOf(request)) as DutyFile;
        await handle.saveDuties(duties);
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "routines") {
        const routines = (await bodyOf(request)) as Routine[];
        await handle.saveRoutines(routines);
        return json({ ok: true });
      }
      if (request.method === "POST" && action === "ack-resume") {
        return json({ ok: true });
      }
    }
    return json({ error: "没有这个接口" }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return json({ error: message.slice(0, 400) }, 400);
  }
}

function sse(handle: MerchantHandle): Response {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (dash: Dashboard) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(dash)}\n\n`));
      };
      void handle.dashboard().then(send).catch(() => undefined);
      timer = setInterval(() => {
        void handle.dashboard().then(send).catch(() => undefined);
      }, 700);
    },
    cancel() {
      if (timer !== undefined) clearInterval(timer);
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      "access-control-allow-origin": "*",
    },
  });
}
