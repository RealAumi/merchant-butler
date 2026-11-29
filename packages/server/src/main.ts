import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { MERCHANT_IDS, type MerchantId } from "@butler/domain";
import { handleApi, openMerchantFile, type Desk, type MerchantHandle } from "@butler/agent";
import { BatchSpanProcessor, ConsoleSpanExporter } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { trace } from "@opentelemetry/api";

const port = Number(process.env.BUTLER_PORT ?? 9876);
const dataDir = process.env.BUTLER_DATA ?? ".data/merchants";

function tracesUrl(): string | null {
  const explicit =
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim() ||
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (explicit)
    return explicit.endsWith("/v1/traces") ? explicit : `${explicit.replace(/\/$/, "")}/v1/traces`;
  if ((process.env.OPIK_API_KEY ?? "").trim()) {
    const base = (
      process.env.OPIK_BASE_URL ?? "https://www.comet.com/opik/api/v1/private/otel"
    ).replace(/\/$/, "");
    return `${base}/v1/traces`;
  }
  return null;
}

function installTracing(): void {
  const url = tracesUrl();
  const exporter = url
    ? new OTLPTraceExporter({
        url,
        headers: opikHeaders(),
      })
    : new ConsoleSpanExporter();
  const provider = new NodeTracerProvider({
    spanProcessors: [new BatchSpanProcessor(exporter)],
  });
  provider.register();
}

function opikHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const key = process.env.OPIK_API_KEY?.trim();
  const workspace = process.env.OPIK_WORKSPACE?.trim();
  const project = process.env.OPIK_PROJECT_NAME?.trim() || "merchant-butler";
  if (key) headers.Authorization = key;
  if (workspace) headers["Comet-Workspace"] = workspace;
  if (process.env.OPIK_API_KEY || process.env.OPIK_PROJECT_NAME) headers.projectName = project;
  const extra = process.env.OTEL_EXPORTER_OTLP_HEADERS;
  if (extra) {
    for (const part of extra.split(",")) {
      const index = part.indexOf("=");
      if (index > 0) headers[part.slice(0, index).trim()] = part.slice(index + 1).trim();
    }
  }
  return headers;
}

const handles = new Map<MerchantId, Promise<MerchantHandle>>();

async function boot(id: MerchantId): Promise<MerchantHandle> {
  await mkdir(dataDir, { recursive: true });
  return openMerchantFile(`${dataDir}/${id}.sqlite`, { merchantId: id, runtime: "node" });
}

function get(id: MerchantId): Promise<MerchantHandle> {
  const existing = handles.get(id);
  if (existing) return existing;
  const created = boot(id);
  handles.set(id, created);
  return created;
}

const desk: Desk = {
  runtime: "node",
  get,
  async crash() {
    await Promise.all(MERCHANT_IDS.map(async (id) => (await get(id)).markResumed()));
    setTimeout(() => process.exit(1), 30);
  },
};

installTracing();
const tracer = trace.getTracer("merchant-butler");

const server = createServer((req, res) => {
  const span = tracer.startSpan(`http ${req.method} ${req.url?.split("?")[0] ?? ""}`);
  const request = new Request(`http://127.0.0.1:${port}${req.url ?? "/"}`, {
    method: req.method,
    headers: req.headers as HeadersInit,
    body:
      req.method === "GET" || req.method === "HEAD"
        ? undefined
        : new ReadableStream({
            start(controller) {
              req.on("data", (chunk) => controller.enqueue(chunk));
              req.on("end", () => controller.close());
              req.on("error", (error) => controller.error(error));
            },
          }),
    duplex: "half",
  } as RequestInit);
  void handleApi(request, desk)
    .then(async (response) => {
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body === null) {
        res.end();
        return;
      }
      const reader = response.body.getReader();
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        res.write(step.value);
      }
      res.end();
    })
    .catch((error: unknown) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    })
    .finally(() => span.end());
});

await Promise.all(MERCHANT_IDS.map((id) => get(id)));
server.listen(port, "127.0.0.1", () => {
  console.log(`商户管家 API http://127.0.0.1:${port}`);
});
