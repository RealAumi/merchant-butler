import { describe, expect, it } from "vite-plus/test";
import { applySideEffect, emptySideEffectLog, idempotencyKey } from "./idempotency.ts";
import type { SideEffectRequest } from "./types.ts";

const request = (toolCallId: string): SideEffectRequest => ({
  key: idempotencyKey("wang-noodle", "task-7", toolCallId),
  merchantId: "wang-noodle",
  action: "reply_review",
  payload: { reviewId: "r-1" },
});

describe("idempotency", () => {
  it("builds the downstream key from merchant, task and tool call", () => {
    expect(idempotencyKey("wang-noodle", "task-7", "call-9")).toBe("wang-noodle:task-7:call-9");
  });

  it("applies a side effect once and dedupes the retry", () => {
    const first = applySideEffect(emptySideEffectLog(), request("call-9"), 1_000);
    const second = applySideEffect(first.log, request("call-9"), 2_000);
    expect(first.receipt.duplicate).toBe(false);
    expect(first.receipt.summary).toBe("已回复这条差评");
    expect(first.receipt.summary).not.toContain("r-1");
    expect(second.receipt.duplicate).toBe(true);
    expect(second.receipt.appliedAt).toBe(1_000);
    expect(second.log.receipts).toHaveLength(1);
  });

  it("treats a different tool call as a new effect", () => {
    const first = applySideEffect(emptySideEffectLog(), request("call-9"), 1_000);
    const other = applySideEffect(first.log, request("call-10"), 2_000);
    expect(other.receipt.duplicate).toBe(false);
    expect(other.log.receipts).toHaveLength(2);
  });

  it("dedupes delist, price and coupon the same way", () => {
    const delist: SideEffectRequest = {
      key: idempotencyKey("night-bbq", "task-1", "call-1"),
      merchantId: "night-bbq",
      action: "delist_dish",
      payload: { name: "烤茄子" },
    };
    const price: SideEffectRequest = {
      key: idempotencyKey("jiangnan", "task-2", "call-2"),
      merchantId: "jiangnan",
      action: "change_price",
      payload: { name: "响油鳝糊", price: 62 },
    };
    const coupon: SideEffectRequest = {
      key: idempotencyKey("night-bbq", "task-3", "call-3"),
      merchantId: "night-bbq",
      action: "issue_coupon",
      payload: { name: "回客 15 元券", stock: 40 },
    };
    let log = emptySideEffectLog();
    for (const item of [delist, price, coupon, coupon]) {
      log = applySideEffect(log, item, 5).log;
    }
    expect(log.receipts.map((item) => item.summary)).toEqual([
      "已下架 烤茄子",
      "已把 响油鳝糊 改成 62 元",
      "已发出 回客 15 元券 × 40",
    ]);
  });

  it("puts the edited amount into the coupon receipt", () => {
    const coupon = applySideEffect(
      emptySideEffectLog(),
      {
        key: idempotencyKey("wang-noodle", "task-4", "call-20"),
        merchantId: "wang-noodle",
        action: "issue_coupon",
        payload: { name: "回客券", amount: 20, stock: 40 },
      },
      1_000,
    );
    expect(coupon.receipt.summary).toBe("已发出 20 元回客券 40 张");
  });

  it("describes a review reply with the dish, rating and coupon, never the id", () => {
    const replied = applySideEffect(
      emptySideEffectLog(),
      {
        key: idempotencyKey("wang-noodle", "task-7", "call-11"),
        merchantId: "wang-noodle",
        action: "reply_review",
        payload: {
          reviewId: "dev-review-wang-noodle-1796038366618",
          dish: "红烧牛肉面",
          rating: 1,
          draft: "王店已看到这条评价。红烧牛肉面今天没做好，我们补偿一张 20 元券，欢迎再来。",
        },
      },
      1_000,
    );
    expect(replied.receipt.summary).toBe("已回复这条红烧牛肉面的 1 星差评，并送了 20 元券");
    expect(replied.receipt.summary).not.toContain("dev-review");
    expect(replied.receipt.summary).not.toContain("wang-noodle");
  });
});
