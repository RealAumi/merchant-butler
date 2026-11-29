import { createModels, createProvider, type Models } from "@earendil-works/pi-ai/models";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { fauxProvider, type FauxProviderHandle } from "@earendil-works/pi-ai/providers/faux";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { installScript } from "./script.ts";

export type LlmMode = "faux" | "gemini" | "openai" | "compatible";

export interface ModelChoice {
  readonly mode: LlmMode;
  readonly provider: string;
  readonly modelId: string;
  readonly judgeModelId: string | null;
  readonly label: string;
}

export interface PreparedModels {
  readonly models: Models;
  readonly choice: ModelChoice;
  readonly faux: FauxProviderHandle | null;
}

/** Cheap and fast first, then stronger. Verified against the live list when a key is present. */
export const PREFERRED_JUDGE_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
] as const;

export const PREFERRED_AGENT_MODELS = [
  "gemini-2.5-pro",
  "gemini-3.1-pro-preview",
  "gemini-3.5-flash",
  "gemini-2.5-flash",
] as const;

export function hasGeminiKey(): boolean {
  return (process.env.GEMINI_API_KEY ?? "").trim().length > 0;
}

export function resolveMode(explicit?: string): LlmMode {
  const raw = (explicit ?? process.env.BUTLER_LLM ?? "auto").trim().toLowerCase();
  if (raw === "faux" || raw === "mock") return "faux";
  if (raw === "gemini") return "gemini";
  if (raw === "openai") return "openai";
  if (raw === "compatible") return "compatible";
  return hasGeminiKey() ? "gemini" : "faux";
}

export async function listGeminiModels(key: string): Promise<readonly string[]> {
  const ids: string[] = [];
  let pageToken = "";
  for (let page = 0; page < 5; page += 1) {
    const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
    url.searchParams.set("pageSize", "100");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await fetch(url, { headers: { "x-goog-api-key": key } });
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`Gemini 模型列表请求失败（HTTP ${response.status}）：${detail.slice(0, 180)}`);
    }
    const body = (await response.json()) as { models?: { name?: string }[]; nextPageToken?: string };
    for (const model of body.models ?? []) {
      const name = model.name ?? "";
      ids.push(name.startsWith("models/") ? name.slice("models/".length) : name);
    }
    if (!body.nextPageToken) break;
    pageToken = body.nextPageToken;
  }
  return ids;
}

export function pickModel(available: readonly string[], preferred: readonly string[], override: string | undefined): string {
  const chosen = override?.trim();
  if (chosen) return chosen;
  const found = preferred.find((id) => available.includes(id));
  if (found) return found;
  const flash = available.find((id) => id.includes("flash") && !id.includes("image"));
  if (flash) return flash;
  throw new Error(`Gemini 模型列表里没有可用的 ${preferred.join(" / ")}`);
}

export async function prepareModels(explicitMode?: string): Promise<PreparedModels> {
  const mode = resolveMode(explicitMode);
  const models = createModels();
  if (mode === "faux") {
    const faux = fauxProvider({ tokensPerSecond: 200 });
    models.setProvider(faux.provider);
    installScript(faux.setResponses, faux.appendResponses);
    const model = faux.getModel();
    return {
      models,
      faux,
      choice: {
        mode,
        provider: model.provider,
        modelId: model.id,
        judgeModelId: null,
        label: "模拟模型",
      },
    };
  }
  if (mode === "gemini") {
    if (!hasGeminiKey()) throw new Error("BUTLER_LLM=gemini 需要环境变量 GEMINI_API_KEY");
    const listed = await listGeminiModels(process.env.GEMINI_API_KEY ?? "");
    const judgeModelId = pickModel(listed, PREFERRED_JUDGE_MODELS, process.env.GEMINI_JUDGE_MODEL);
    const modelId = pickModel(listed, PREFERRED_AGENT_MODELS, process.env.GEMINI_AGENT_MODEL);
    models.setProvider(googleProvider());
    return {
      models,
      faux: null,
      choice: { mode, provider: "google", modelId, judgeModelId, label: `Gemini ${modelId}` },
    };
  }
  if (mode === "openai") {
    models.setProvider(openaiProvider());
    const modelId = process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini";
    return {
      models,
      faux: null,
      choice: { mode, provider: "openai", modelId, judgeModelId: null, label: `OpenAI ${modelId}` },
    };
  }
  const baseUrl = process.env.OPENAI_COMPAT_BASE_URL?.trim() || "http://127.0.0.1:11434/v1";
  const modelId = process.env.OPENAI_COMPAT_MODEL?.trim() || "local";
  const provider = createProvider({
    id: "compatible",
    name: "OpenAI-compatible",
    baseUrl,
    auth: {
      apiKey: {
        name: "Compatible",
        resolve: async () => {
          const apiKey = process.env.OPENAI_COMPAT_API_KEY?.trim();
          return apiKey ? { apiKey } : {};
        },
      },
    },
    models: [
      {
        id: modelId,
        name: modelId,
        api: "openai-completions",
        provider: "compatible",
        baseUrl,
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ],
    api: openAICompletionsApi(),
  });
  models.setProvider(provider);
  return {
    models,
    faux: null,
    choice: { mode, provider: "compatible", modelId, judgeModelId: null, label: `兼容接口 ${modelId}` },
  };
}
