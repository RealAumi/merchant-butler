import type { Models } from "@earendil-works/pi-ai/models";

let boundModels: Models | null = null;
let boundJudgeModel: string | null = null;

export function bindJudge(models: Models, judgeModelId: string | null): void {
  boundModels = models;
  boundJudgeModel = judgeModelId;
}
import {
  clampToBudget,
  type Alert,
  type DutyFile,
  type Verdict,
  type VerdictTag,
} from "@butler/domain";

export interface RefineResult {
  readonly verdict: Verdict;
  readonly latencyMs: number;
  readonly modelId: string | null;
  readonly raw: string;
  readonly error: string | null;
}

const TAGS: readonly VerdictTag[] = ["Silent", "Digest", "Interrupt", "Approval"];

function isTag(value: string): value is VerdictTag {
  return (TAGS as readonly string[]).includes(value);
}

function assistantText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (block && typeof block === "object" && "type" in block && block.type === "text" && "text" in block) {
        return String(block.text);
      }
      return "";
    })
    .join("");
}

export function parseJudgeTag(raw: string): { readonly tag: VerdictTag; readonly reason: string } | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (match === null) return null;
  try {
    const parsed = JSON.parse(match[0]) as { tag?: unknown; reason?: unknown };
    if (typeof parsed.tag !== "string" || !isTag(parsed.tag)) return null;
    const reason = typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim() : "小模型没有给出理由";
    return { tag: parsed.tag, reason };
  } catch {
    return null;
  }
}

/**
 * L2. Rules set the loudest allowed verdict. A cheap Gemini model may quiet it.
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
    return { verdict: budget, latencyMs: 0, modelId: null, raw: "", error: null };
  }
  const model = models.getModel("google", judgeModelId);
  if (model === undefined) {
    return {
      verdict: budget,
      latencyMs: 0,
      modelId: judgeModelId,
      raw: "",
      error: `找不到判断模型 ${judgeModelId}`,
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
            alert: { kind: alert.kind, severity: alert.severity, title: alert.title, detail: alert.detail },
            budget: budget._tag,
          }),
        },
      ],
    });
    const raw = assistantText(answer.content);
    const parsed = parseJudgeTag(raw);
    if (parsed === null) {
      return { verdict: budget, latencyMs: Date.now() - started, modelId: judgeModelId, raw, error: "判断模型没有返回合法 JSON" };
    }
    return {
      verdict: clampToBudget(budget, parsed.tag, parsed.reason),
      latencyMs: Date.now() - started,
      modelId: judgeModelId,
      raw,
      error: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      verdict: budget,
      latencyMs: Date.now() - started,
      modelId: judgeModelId,
      raw: "",
      error: message.slice(0, 300),
    };
  }
}
