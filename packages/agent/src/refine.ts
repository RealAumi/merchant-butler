import type { Models } from "@earendil-works/pi-ai/models";
import {
  clampToBudget,
  type Alert,
  type DutyFile,
  type Verdict,
  type VerdictTag,
} from "@butler/domain";

let boundModels: Models | null = null;
let boundJudgeModel: string | null = null;

export function bindJudge(models: Models, judgeModelId: string | null): void {
  boundModels = models;
  boundJudgeModel = judgeModelId;
}

export interface RefineResult {
  readonly verdict: Verdict;
  readonly latencyMs: number;
  readonly modelId: string | null;
  readonly raw: string;
  readonly error: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

const TAGS: readonly VerdictTag[] = ["Silent", "Digest", "Interrupt", "Approval"];

function isTag(value: string): value is VerdictTag {
  return (TAGS as readonly string[]).includes(value);
}

function isDecisionModel(modelId: string): boolean {
  return modelId.includes("decision");
}

function assistantText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (
        block &&
        typeof block === "object" &&
        "type" in block &&
        block.type === "text" &&
        "text" in block
      ) {
        return String(block.text);
      }
      return "";
    })
    .join("");
}

function usageOf(payload: unknown): {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
} {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("usage" in payload) ||
    !payload.usage ||
    typeof payload.usage !== "object"
  ) {
    return { inputTokens: null, outputTokens: null };
  }
  const usage = payload.usage as Record<string, unknown>;
  const input = usage.total_input_tokens;
  const output = usage.total_output_tokens;
  return {
    inputTokens: typeof input === "number" ? input : null,
    outputTokens: typeof output === "number" ? output : null,
  };
}

export function parseJudgeTag(
  raw: string,
): { readonly tag: VerdictTag; readonly reason: string } | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (match === null) return null;
  try {
    const parsed = JSON.parse(match[0]) as { tag?: unknown; reason?: unknown };
    if (typeof parsed.tag !== "string" || !isTag(parsed.tag)) return null;
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : "小模型没有给出理由";
    return { tag: parsed.tag, reason };
  } catch {
    return null;
  }
}

export function parseDecisionChoice(
  payload: unknown,
): { readonly tag: VerdictTag; readonly reason: string } | null {
  if (!payload || typeof payload !== "object" || !("answers" in payload)) return null;
  const answers = (payload as { answers?: unknown }).answers;
  if (!answers || typeof answers !== "object") return null;
  const answer = (answers as Record<string, unknown>).tag;
  if (!answer || typeof answer !== "object") return null;
  const record = answer as { type?: unknown; choice?: unknown; confidence?: unknown };
  if (record.type !== "choice" || typeof record.choice !== "string" || !isTag(record.choice))
    return null;
  const confidence = typeof record.confidence === "number" ? record.confidence : null;
  const reason =
    confidence === null
      ? `判断模型选择 ${record.choice}`
      : `判断模型选择 ${record.choice}，置信度 ${confidence.toFixed(2)}`;
  return { tag: record.choice, reason };
}

/**
 * L2. Rules set the loudest allowed verdict. A cheap Gemini model may quiet it.
 * gemini-decision-1 only supports the Decisions API (createDecision), not generateContent.
 * With no judge model configured, the budget verdict stands.
 */
export async function refineVerdict(
  alert: Alert,
  duties: DutyFile,
  budget: Verdict,
  models: Models | null = boundModels,
  judgeModelId: string | null = boundJudgeModel,
): Promise<RefineResult> {
  if (models === null || judgeModelId === null) {
    return {
      verdict: budget,
      latencyMs: 0,
      modelId: null,
      raw: "",
      error: null,
      inputTokens: null,
      outputTokens: null,
    };
  }
  if (isDecisionModel(judgeModelId)) {
    return refineWithDecisionApi(alert, duties, budget, judgeModelId);
  }
  const model = models.getModel("google", judgeModelId);
  if (model === undefined) {
    return {
      verdict: budget,
      latencyMs: 0,
      modelId: judgeModelId,
      raw: "",
      error: `找不到判断模型 ${judgeModelId}`,
      inputTokens: null,
      outputTokens: null,
    };
  }
  const started = Date.now();
  try {
    const answer = await models.complete(model, {
      systemPrompt: [
        "你是餐饮门店的打扰预算判断员。只输出一个 JSON 对象，不要 markdown。",
        '格式：{"tag":"Silent"|"Digest"|"Interrupt"|"Approval","reason":"不超过40字的中文"}',
        `规则已经给出上限 ${budget._tag}。你只能选这个上限，或者更安静的一档。`,
        "Silent 最安静，然后是 Digest、Interrupt，Approval 最吵。",
        "职责之外、重复的事、非高峰，应该更安静。",
      ].join("\n"),
      messages: [
        {
          role: "user",
          timestamp: Date.now(),
          content: JSON.stringify({
            concerns: duties.concerns,
            peakOnlyP0: duties.peakOnlyP0,
            alert: {
              kind: alert.kind,
              severity: alert.severity,
              title: alert.title,
              detail: alert.detail,
            },
            budget: budget._tag,
          }),
        },
      ],
    });
    const raw = assistantText(answer.content);
    const parsed = parseJudgeTag(raw);
    if (parsed === null) {
      return {
        verdict: budget,
        latencyMs: Date.now() - started,
        modelId: judgeModelId,
        raw,
        error: "判断模型没有返回合法 JSON",
        inputTokens: null,
        outputTokens: null,
      };
    }
    return {
      verdict: clampToBudget(budget, parsed.tag, parsed.reason),
      latencyMs: Date.now() - started,
      modelId: judgeModelId,
      raw,
      error: null,
      inputTokens: null,
      outputTokens: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      verdict: budget,
      latencyMs: Date.now() - started,
      modelId: judgeModelId,
      raw: "",
      error: message.slice(0, 300),
      inputTokens: null,
      outputTokens: null,
    };
  }
}

async function refineWithDecisionApi(
  alert: Alert,
  duties: DutyFile,
  budget: Verdict,
  judgeModelId: string,
): Promise<RefineResult> {
  const apiKey = (process.env.GEMINI_API_KEY ?? "").trim();
  if (!apiKey) {
    return {
      verdict: budget,
      latencyMs: 0,
      modelId: judgeModelId,
      raw: "",
      error: "GEMINI_API_KEY 不在环境里",
      inputTokens: null,
      outputTokens: null,
    };
  }
  const started = Date.now();
  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/decisions", {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        model: judgeModelId,
        input: JSON.stringify({
          concerns: duties.concerns,
          peakOnlyP0: duties.peakOnlyP0,
          alert: {
            kind: alert.kind,
            severity: alert.severity,
            title: alert.title,
            detail: alert.detail,
          },
          budget: budget._tag,
        }),
        questions: {
          tag: {
            type: "choice",
            instructions: [
              "你是餐饮门店的打扰预算判断员。",
              `规则已经给出上限 ${budget._tag}。你只能选这个上限，或者更安静的一档。`,
              "Silent 最安静，然后是 Digest、Interrupt，Approval 最吵。",
              "职责之外、重复的事、非高峰，应该更安静。",
            ].join(""),
            criteria: {
              Silent: "不必打扰，也不记进日报。",
              Digest: "收进日报，现在先不打扰老板。",
              Interrupt: "现在提醒老板，但不要改价、下架、回评或发券。",
              Approval: "需要老板当场审批才能改价、下架、回评或发券。",
            },
          },
        },
      }),
    });
    const raw = await response.text();
    if (!response.ok) {
      return {
        verdict: budget,
        latencyMs: Date.now() - started,
        modelId: judgeModelId,
        raw: raw.slice(0, 800),
        error: `Decisions API HTTP ${response.status}`,
        inputTokens: null,
        outputTokens: null,
      };
    }
    const payload: unknown = JSON.parse(raw);
    const parsed = parseDecisionChoice(payload);
    const tokens = usageOf(payload);
    if (parsed === null) {
      return {
        verdict: budget,
        latencyMs: Date.now() - started,
        modelId: judgeModelId,
        raw: raw.slice(0, 800),
        error: "判断模型没有返回合法 choice",
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
      };
    }
    return {
      verdict: clampToBudget(budget, parsed.tag, parsed.reason),
      latencyMs: Date.now() - started,
      modelId: judgeModelId,
      raw: raw.slice(0, 800),
      error: null,
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      verdict: budget,
      latencyMs: Date.now() - started,
      modelId: judgeModelId,
      raw: "",
      error: message.slice(0, 300),
      inputTokens: null,
      outputTokens: null,
    };
  }
}
