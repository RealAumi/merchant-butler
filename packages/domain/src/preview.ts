/** Hide internal identifiers so the shop UI never shows raw ids. */
const ID_TOKEN =
  /\b(?:dev-review|dev-prep|live-review|live|alert|handoff|brief|digest|call|task|tool|review|sku)[:\-_/][A-Za-z0-9\-_.]+\b/gi;
const MERCHANT_TOKEN = /\b(?:wang-noodle|jiangnan|night-bbq)[A-Za-z0-9\-_.]*\b/gi;
const GENERATED_ID = /\b[a-z]+(?:-[a-z0-9]+){2,}-\d{6,}\b/gi;

export function scrubInternalIds(text: string): string {
  const cleaned = text
    .replace(ID_TOKEN, " ")
    .replace(MERCHANT_TOKEN, " ")
    .replace(GENERATED_ID, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (
    !/[\u4e00-\u9fff]/.test(cleaned) &&
    /^[A-Za-z0-9_\-:.]+$/.test(cleaned) &&
    cleaned.length >= 8
  )
    return "";
  return cleaned;
}

/** Sidebar preview: a short human line, or 正在输入… if the only text was an internal id. */
export function employeePreview(text: string): string {
  const cleaned = scrubInternalIds(text);
  if (cleaned) return cleaned;
  return text.trim() ? "正在输入…" : "";
}

export const NUMERIC_PAYLOAD_KEYS = new Set(["amount", "stock", "price", "quantity"]);

export function coercePayload(value: unknown): Record<string, string | number | boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (NUMERIC_PAYLOAD_KEYS.has(key)) {
      if (typeof item === "number" && Number.isFinite(item)) out[key] = item;
      else if (typeof item === "string" && item.trim() !== "" && Number.isFinite(Number(item)))
        out[key] = Number(item);
      continue;
    }
    if (typeof item === "string" || typeof item === "number" || typeof item === "boolean")
      out[key] = item;
  }
  return out;
}

const HIDDEN_PAYLOAD_KEYS = new Set(["reviewId", "skuId", "callId", "taskId", "merchantId"]);

export function visiblePayloadFields(
  payload: Readonly<Record<string, unknown>>,
): { key: string; value: string }[] {
  return Object.entries(payload)
    .filter(([key, value]) => !HIDDEN_PAYLOAD_KEYS.has(key) && !looksLikeInternalId(String(value)))
    .map(([key, value]) => ({
      key,
      value: typeof value === "string" ? value : JSON.stringify(value),
    }));
}

export function looksLikeInternalId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return scrubInternalIds(trimmed) !== trimmed && scrubInternalIds(trimmed) === "";
}
