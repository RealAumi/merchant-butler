import type { GatedAction, SideEffectLog, SideEffectReceipt, SideEffectRequest } from "./types.ts";
import { assertNever } from "./types.ts";

export function idempotencyKey(merchantId: string, taskId: string, toolCallId: string): string {
  return `${merchantId}:${taskId}:${toolCallId}`;
}

export function emptySideEffectLog(): SideEffectLog {
  return { receipts: [] };
}

function describe(request: SideEffectRequest): string {
  const action = request.action;
  switch (action) {
    case "reply_review":
      return `已回复评价 ${String(request.payload.reviewId ?? "")}`;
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
