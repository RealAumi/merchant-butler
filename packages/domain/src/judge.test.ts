import { describe, expect, it } from "vite-plus/test";
import { clampToBudget, judgeAlert, judgeAll, loudest } from "./judge.ts";
import { merchantById } from "./merchants.ts";
import { runScenario } from "./pipeline.ts";
import type { Alert, SurfacedMark } from "./types.ts";
import { scenarioClock } from "./world.ts";

function alert(partial: Partial<Alert> & Pick<Alert, "kind" | "severity" | "fingerprint">): Alert {
  return {
    id: partial.id ?? partial.fingerprint,
    merchantId: partial.merchantId ?? "wang-noodle",
    kind: partial.kind,
    severity: partial.severity,
    fingerprint: partial.fingerprint,
    at: partial.at ?? 0,
    title: partial.title ?? partial.fingerprint,
    detail: partial.detail ?? "",
    ...(partial.suggestedAction !== undefined ? { suggestedAction: partial.suggestedAction } : {}),
    ...(partial.actionPayload !== undefined ? { actionPayload: partial.actionPayload } : {}),
  };
}

describe("interruption budget", () => {
  const noodle = merchantById("wang-noodle");
  const noon = scenarioClock("prep_rush");
  const midAfternoon = scenarioClock("inventory_crunch");
  const lateNight = scenarioClock("revenue_drop");

  it("interrupts a peak P0 and asks approval when the action is gated", () => {
    const verdict = judgeAlert(
      alert({
        kind: "bad_review",
        severity: "P0",
        fingerprint: "review:1",
        suggestedAction: "reply_review",
      }),
      noodle.duties,
      [],
      noon,
    );
    expect(verdict._tag).toBe("Approval");
    if (verdict._tag === "Approval") expect(verdict.action).toBe("reply_review");
  });

  it("keeps a peak P1 in the daily report when only P0 may interrupt", () => {
    const verdict = judgeAlert(
      alert({ kind: "bad_review", severity: "P1", fingerprint: "review:p1" }),
      noodle.duties,
      [],
      noon,
    );
    expect(verdict).toMatchObject({ _tag: "Digest", reason: "高峰只打断 P0，这条先收进日报" });
  });

  it("rolls off-peak business hours into the daily report", () => {
    const verdict = judgeAlert(
      alert({
        kind: "low_inventory",
        severity: "P0",
        fingerprint: "stock:1",
        suggestedAction: "delist_dish",
      }),
      noodle.duties,
      [],
      midAfternoon,
    );
    expect(verdict._tag).toBe("Digest");
  });

  it("rolls closed hours into the daily report even for P0", () => {
    const verdict = judgeAlert(
      alert({
        kind: "bad_review",
        severity: "P0",
        fingerprint: "review:late",
        suggestedAction: "reply_review",
      }),
      noodle.duties,
      [],
      lateNight,
    );
    expect(verdict).toMatchObject({ _tag: "Digest" });
  });

  it("stays silent when the concern is not this merchant's job", () => {
    const bbq = merchantById("night-bbq");
    const verdict = judgeAlert(
      alert({
        kind: "bad_review",
        severity: "P0",
        fingerprint: "review:bbq",
        merchantId: "night-bbq",
      }),
      bbq.duties,
      [],
      scenarioClock("revenue_drop"),
    );
    expect(verdict._tag).toBe("Silent");
  });

  it("suppresses a repeat of the same fingerprint", () => {
    const history: SurfacedMark[] = [
      { fingerprint: "review:1", kind: "bad_review", at: noon - 10 * 60_000, verdict: "Approval" },
    ];
    const verdict = judgeAlert(
      alert({
        kind: "bad_review",
        severity: "P0",
        fingerprint: "review:1",
        suggestedAction: "reply_review",
      }),
      noodle.duties,
      history,
      noon,
    );
    expect(verdict._tag).toBe("Silent");
  });

  it("merges a second alert of the same kind into the digest", () => {
    const history: SurfacedMark[] = [
      { fingerprint: "review:1", kind: "bad_review", at: noon - 5 * 60_000, verdict: "Approval" },
    ];
    const verdict = judgeAlert(
      alert({
        kind: "bad_review",
        severity: "P0",
        fingerprint: "review:2",
        suggestedAction: "reply_review",
      }),
      noodle.duties,
      history,
      noon,
    );
    expect(verdict._tag).toBe("Digest");
  });

  it("lets 夜猫's overnight window count as open at 21:40 and closed at noon", () => {
    const bbq = merchantById("night-bbq");
    const atNight = judgeAlert(
      alert({
        kind: "revenue_drop",
        severity: "P0",
        fingerprint: "revenue:1",
        merchantId: "night-bbq",
        suggestedAction: "issue_coupon",
      }),
      bbq.duties,
      [],
      scenarioClock("revenue_drop"),
    );
    const atNoon = judgeAlert(
      alert({
        kind: "revenue_drop",
        severity: "P0",
        fingerprint: "revenue:2",
        merchantId: "night-bbq",
        suggestedAction: "issue_coupon",
      }),
      bbq.duties,
      [],
      scenarioClock("prep_rush"),
    );
    expect(atNight._tag).toBe("Approval");
    expect(atNoon._tag).toBe("Digest");
  });
});

describe("model clamp", () => {
  const budget = {
    _tag: "Approval" as const,
    action: "reply_review" as const,
    reason: "高峰 P0，建议动手，但要老板点头",
  };

  it("keeps the budget when the small model wants to be louder", () => {
    const digest = { _tag: "Digest" as const, reason: "先收进日报" };
    expect(clampToBudget(digest, "Approval", "我觉得该马上说")._tag).toBe("Digest");
  });

  it("lets the small model quiet an approval down to silence", () => {
    const verdict = clampToBudget(budget, "Silent", "这条和老板没关系");
    expect(verdict).toEqual({ _tag: "Silent", reason: "这条和老板没关系" });
  });
});

describe("scenario script expectations", () => {
  it("差评潮：老王要审批，江南收进日报，夜猫保持沉默", () => {
    const run = runScenario("review_wave");
    const tags = Object.fromEntries(run.runs.map((item) => [item.merchantId, item.loudest]));
    expect(tags).toEqual({ "wang-noodle": "Approval", jiangnan: "Digest", "night-bbq": "Silent" });
    const noodle = run.runs[0]?.judgements.map((item) => item.verdict._tag);
    expect(noodle?.[0]).toBe("Approval");
    expect(noodle?.slice(1).every((tag) => tag === "Digest")).toBe(true);
  });

  it("午高峰出餐：只有江南被打断", () => {
    const run = runScenario("prep_rush");
    const tags = Object.fromEntries(run.runs.map((item) => [item.merchantId, item.loudest]));
    expect(tags).toEqual({ "wang-noodle": "Silent", jiangnan: "Interrupt", "night-bbq": "Silent" });
  });

  it("库存告急：营业中的非高峰收进日报，不管库存的店沉默", () => {
    const run = runScenario("inventory_crunch");
    const tags = Object.fromEntries(run.runs.map((item) => [item.merchantId, item.loudest]));
    expect(tags).toEqual({ "wang-noodle": "Digest", jiangnan: "Silent", "night-bbq": "Digest" });
  });

  it("营业额骤降：只有夜猫在晚高峰被要求发券", () => {
    const run = runScenario("revenue_drop");
    const tags = Object.fromEntries(run.runs.map((item) => [item.merchantId, item.loudest]));
    expect(tags).toEqual({ "wang-noodle": "Silent", jiangnan: "Silent", "night-bbq": "Approval" });
    expect(loudest(["Silent", "Approval"])).toBe("Approval");
  });

  it("judgeAll records history so a later repeat stays quiet", () => {
    const jiangnan = merchantById("jiangnan");
    const noon = scenarioClock("prep_rush");
    const first = alert({
      kind: "prep_timeout",
      severity: "P0",
      fingerprint: "prep:1",
      merchantId: "jiangnan",
    });
    const again = alert({
      kind: "prep_timeout",
      severity: "P0",
      fingerprint: "prep:1",
      merchantId: "jiangnan",
      id: "again",
    });
    const judged = judgeAll([first, again], jiangnan.duties, [], noon);
    expect(judged.judgements.map((item) => item.verdict._tag)).toEqual(["Interrupt", "Silent"]);
  });
});
