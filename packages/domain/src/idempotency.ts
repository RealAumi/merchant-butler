import type { GatedAction, SideEffectLog, SideEffectReceipt, SideEffectRequest } from "./types.ts";
import { assertNever } from "./types.ts";

export function idempotencyKey(merchantId: string, taskId: string, toolCallId: string): string {
  return `${merchantId}:${taskId}:${toolCallId}`;
}

export function emptySideEffectLog(): SideEffectLog {
  return { receipts: [] };
}

export function couponYuan(text: string): number | undefined {
  const match = text.match(/(\d+(?:\.\d+)?)\s*元券/);
  if (!match) return undefined;
  const amount = Number(match[1]);
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

function describe(request: SideEffectRequest): string {
  const action = request.action;
  switch (action) {
    case "reply_review": {
      const payload = request.payload;
      const dish = String(payload.dish ?? payload.name ?? "").trim();
      const ratingRaw = payload.rating ?? payload.stars;
      const rating = typeof ratingRaw === "number" ? ratingRaw : Number(ratingRaw);
      const amountRaw = payload.amount;
      const amount =
        typeof amountRaw === "number" && Number.isFinite(amountRaw) && amountRaw > 0
          ? amountRaw
          : couponYuan(String(payload.draft ?? ""));
      const target = dish
        ? Number.isFinite(rating) && rating > 0
          ? `这条${dish}的 ${rating} 星差评`
          : `这条${dish}的差评`
        : "这条差评";
      const gift = amount ? `，并送了 ${amount} 元券` : "";
      return `已回复${target}${gift}`;
    }
    case "change_price":
      return `已把 ${String(request.payload.name ?? "菜品")} 改成 ${String(request.payload.price ?? "")} 元`;
    case "delist_dish":
      return `已下架 ${String(request.payload.name ?? "菜品")}`;
    case "issue_coupon": {
      const name = String(request.payload.name ?? "优惠券");
      const stock = String(request.payload.stock ?? "");
      const amount = request.payload.amount;
      if (amount !== undefined && amount !== "") {
        return `已发出 ${String(amount)} 元${name} ${stock} 张`;
      }
      return `已发出 ${name} × ${stock}`;
    }
    case "restock":
      return `已补货 ${String(request.payload.name ?? "原料")} ${String(request.payload.quantity ?? "")}${String(request.payload.unit ?? "份")}`;
    default: {
      const _never: never = action;
      return assertNever(_never);
    }
  }
}

/**
 * Mock downstream. The same merchantId+taskId+toolCallId returns the first receipt
 * and does not apply the effect again.
 */
export function applySideEffect(
  log: SideEffectLog,
  request: SideEffectRequest,
  now: number,
): { readonly log: SideEffectLog; readonly receipt: SideEffectReceipt } {
  const existing = log.receipts.find((receipt) => receipt.key === request.key);
  if (existing !== undefined) {
    return { log, receipt: { ...existing, duplicate: true } };
  }
  const receipt: SideEffectReceipt = {
    key: request.key,
    duplicate: false,
    appliedAt: now,
    summary: describe(request),
  };
  return { log: { receipts: [...log.receipts, receipt] }, receipt };
}

export function isGatedAction(value: string): value is GatedAction {
  return (
    value === "reply_review" ||
    value === "change_price" ||
    value === "delist_dish" ||
    value === "issue_coupon" ||
    value === "restock"
  );
}
