import { handleApi, openMerchant, type Desk, type MerchantHandle } from "@butler/agent";
import { isMerchantId, MERCHANT_IDS, type MerchantId } from "@butler/domain";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import type { Wake } from "@earendil-works/pi-durable";

interface Door {
  storage: {
    sql: {
      exec: (
        query: string,
        ...bindings: unknown[]
      ) => { toArray: () => unknown[]; next: () => unknown };
    };
    transaction: <T>(closure: () => Promise<T>) => Promise<T>;
    setAlarm: (at: number) => Promise<void>;
    deleteAlarm: () => Promise<void>;
  };
  blockConcurrencyWhile: <T>(fn: () => Promise<T>) => Promise<T>;
  abort: (reason: string) => void;
}

interface Env {
  MERCHANT: {
    idFromName: (name: string) => unknown;
    get: (id: unknown) => { fetch: (request: Request) => Promise<Response> };
  };
}

/** celld loads .dev.vars as Worker bindings, not process.env. Copy text bindings so Gemini can see the key. Never log values. */
function applyVars(env: object): void {
  for (const [name, value] of Object.entries(env as Record<string, unknown>)) {
    if (typeof value === "string" && value.length > 0 && process.env[name] === undefined) {
      process.env[name] = value;
    }
  }
}

export class MerchantAgent {
  #ctx: Door;
  #handle: MerchantHandle | undefined;
  #opening: Promise<void> | undefined;
  #merchantId: MerchantId | undefined;

  constructor(ctx: Door, env: Env) {
    this.#ctx = ctx;
    applyVars(env);
  }

  async #open(merchantId: MerchantId): Promise<void> {
    const storage = await openDurableObjectSqliteStorage(this.#ctx.storage as never);
    const onWake = (wake: Wake) => {
      const at = wake.at ?? (wake.active ? Date.now() + 30_000 : undefined);
      if (at === undefined) void this.#ctx.storage.deleteAlarm();
      else void this.#ctx.storage.setAlarm(at);
    };
    this.#handle = await openMerchant({
      merchantId,
      storage,
      runtime: "celld",
      onWake,
    });
    this.#merchantId = merchantId;
  }

  async #ready(merchantId: MerchantId): Promise<MerchantHandle> {
    if (this.#handle && this.#merchantId === merchantId) return this.#handle;
    this.#opening ??= this.#open(merchantId);
    await this.#opening;
    if (!this.#handle) throw new Error("cell did not open");
    return this.#handle;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const merchantId = url.searchParams.get("merchant");
    if (!merchantId || !isMerchantId(merchantId))
      return Response.json({ error: "missing merchant" }, { status: 400 });
    const handle = await this.#ready(merchantId);
    if (url.pathname === "/crash") {
      await handle.markResumed();
      setTimeout(() => this.#ctx.abort("demo crash"), 50);
      return Response.json({ ok: true });
    }
    const door = this.#ctx;
    const desk: Desk = {
      runtime: "celld",
      get: async (id) => (id === merchantId ? handle : handle),
      crash: async () => {
        await handle.markResumed();
        setTimeout(() => door.abort("demo crash"), 50);
      },
    };
    return handleApi(request, desk);
  }

  async alarm(): Promise<void> {
    this.#handle?.resume();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    applyVars(env);
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      const id = env.MERCHANT.idFromName("wang-noodle");
      const probe = new Request("http://cell/api/health?merchant=wang-noodle");
      const response = await env.MERCHANT.get(id).fetch(probe);
      return response;
    }
    const text = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    let merchant = url.searchParams.get("merchant") ?? url.pathname.split("/")[3];
    if (text) {
      try {
        const body = JSON.parse(text) as { merchantId?: unknown };
        if (typeof body.merchantId === "string") merchant = body.merchantId;
      } catch {
        /* body may not be json */
      }
    }
    const target = isMerchantId(merchant ?? "") ? merchant : "wang-noodle";
    if (url.pathname === "/api/simulate" || url.pathname === "/api/admin/crash") {
      await Promise.all(
        MERCHANT_IDS.map(async (id) => {
          const stub = env.MERCHANT.get(env.MERCHANT.idFromName(id));
          await stub.fetch(
            new Request(`http://cell${url.pathname}?merchant=${id}`, {
              method: "POST",
              body: text,
              headers: request.headers,
            }),
          );
        }),
      );
      return Response.json({ ok: true });
    }
    const forwarded = new Request(`${url.origin}${url.pathname}?merchant=${target}`, {
      method: request.method,
      headers: request.headers,
      body: text || undefined,
    });
    return env.MERCHANT.get(env.MERCHANT.idFromName(String(target))).fetch(forwarded);
  },
};
