import { describe, expect, it } from "vite-plus/test";
import {
  chatTurnIsAnswered,
  isWatchdogUserTurn,
  shouldWriteChatFallback,
  userTurnSeen,
} from "./watchdog.ts";

describe("isWatchdogUserTurn", () => {
  it("accepts a real boss chat", () => {
    expect(isWatchdogUserTurn("帮我发一张回客券", "ui-1795950030833")).toBe(true);
    expect(isWatchdogUserTurn("把日报里加个外卖渠道占比", "ui-1")).toBe(true);
  });

  it("rejects empty, system, patrol, brief, and propose turns", () => {
    expect(isWatchdogUserTurn("", "ui-1")).toBe(false);
    expect(isWatchdogUserTurn("【看板】今日简报已打开为活看板。", "brief:2026-11-30")).toBe(false);
    expect(isWatchdogUserTurn("【巡检】高峰要老板点头", "approval-demo")).toBe(false);
    expect(isWatchdogUserTurn("【动作】issue_coupon\n【参数】{}", "propose-1")).toBe(false);
    expect(isWatchdogUserTurn("随便说一句", "patrol:review:1")).toBe(false);
    expect(isWatchdogUserTurn("随便说一句", "brief:2026-11-30")).toBe(false);
  });
});

describe("chatTurnIsAnswered", () => {
  const coupon = "帮我发一张回客券";

  it("is unanswered when the user turn is missing — do not write a startup leftover", () => {
    expect(userTurnSeen([], coupon)).toBe(false);
    expect(chatTurnIsAnswered([], coupon)).toBe(false);
    expect(shouldWriteChatFallback({ seenUserTurn: false, answered: false })).toBe(false);
  });

  it("is unanswered when the user message has no reply yet", () => {
    const messages = [{ role: "user", content: coupon }];
    expect(userTurnSeen(messages, coupon)).toBe(true);
    expect(chatTurnIsAnswered(messages, coupon)).toBe(false);
    expect(shouldWriteChatFallback({ seenUserTurn: true, answered: false })).toBe(true);
  });

  it("counts a spoken assistant reply as answered", () => {
    expect(
      chatTurnIsAnswered(
        [
          { role: "user", content: coupon },
          { role: "assistant", content: [{ type: "text", text: "好的，已经发出去了。" }] },
        ],
        coupon,
      ),
    ).toBe(true);
  });

  it("counts a tool call with empty assistant text as answered", () => {
    expect(
      chatTurnIsAnswered(
        [
          { role: "user", content: coupon },
          {
            role: "assistant",
            content: [
              { type: "toolCall", id: "call_1", name: "issue_coupon", arguments: { amount: 15 } },
            ],
          },
        ],
        coupon,
      ),
    ).toBe(true);
  });

  it("counts a parked approval tool result as answered, so a 15s wait does not fall back", () => {
    expect(
      chatTurnIsAnswered(
        [
          { role: "user", content: coupon },
          {
            role: "assistant",
            content: [{ type: "toolCall", id: "call_1", name: "issue_coupon", arguments: {} }],
          },
          {
            role: "toolResult",
            content: "Tool result unavailable: history ends before this call completed.",
          },
        ],
        coupon,
      ),
    ).toBe(true);
    expect(
      shouldWriteChatFallback({
        seenUserTurn: true,
        answered: true,
        waitingApproval: true,
      }),
    ).toBe(false);
  });

  it("does not write while a generation is still running", () => {
    expect(shouldWriteChatFallback({ seenUserTurn: true, answered: false, generating: true })).toBe(
      false,
    );
  });
});
