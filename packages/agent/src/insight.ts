import type { LlmMode } from "./models.ts";

function fallbackInsight(flags: readonly string[]): string {
  if (flags.some((flag) => flag.includes("见底")))
    return "有原料已经见底，建议先补货，别等到晚高峰再手忙脚乱。";
  if (flags.some((flag) => flag.includes("差评")))
    return "有差评还没回，先礼貌回复并盯一下后厨，避免同一问题再出现。";
  if (flags.some((flag) => flag.includes("超时") || flag.includes("偏慢"))) {
    return "出餐有点拖，先把慢单清掉，高峰前提前备料会稳一些。";
  }
  if (flags.some((flag) => flag.includes("低于平时")))
    return "今天生意比平时弱一点，可以考虑用回客券把熟客请回来。";
  return "店里整体还稳，继续盯着出餐和库存就好。";
}

function sanitizeInsight(text: string): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\s+/g, " ")
    .replace(/[¥￥]\s*\d[\d,.]*/g, "")
    .replace(/\d+(\.\d+)?\s*(元|单|份|分钟|分|星|%)/g, "")
    .trim();
  return cleaned.slice(0, 80);
}

export async function composeInsight(mode: LlmMode, flags: readonly string[]): Promise<string> {
  const fallback = fallbackInsight(flags);
  if (mode !== "gemini") return fallback;
  const key = (process.env.GEMINI_API_KEY ?? "").trim();
  if (!key) return fallback;
  const model = process.env.GEMINI_AGENT_MODEL?.trim() || "gemini-4-hydrogen";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text: [
                  "你是餐饮商户管家。根据店况写不超过 80 字的「管家观察」。",
                  "只写判断和建议，不要出现任何数字、金额、星级、百分比或份数，不要用英文，不要提模型或工具。",
                  `店况：${flags.join("；")}`,
                ].join(""),
              },
            ],
          },
        ],
        generationConfig: { temperature: 0.4, maxOutputTokens: 200 },
      }),
    });
    if (!response.ok) return fallback;
    const body = (await response.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const text = (body.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("");
    return sanitizeInsight(text) || fallback;
  } catch {
    return fallback;
  }
}
