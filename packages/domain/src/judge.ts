import { inWindows } from "./time.ts";
import type { Alert, DutyFile, Judgement, SurfacedMark, Verdict, VerdictTag } from "./types.ts";
import { concernOf } from "./patrol.ts";

const MINUTE = 60_000;

function within(mark: SurfacedMark, now: number, minutes: number): boolean {
  return now - mark.at <= minutes * MINUTE && now >= mark.at;
}

/**
 * L2 judge. No model call.
 * Order: relevance → repeat → merge → interruption budget → approval upgrade.
 */
export function judgeAlert(
  alert: Alert,
  duties: DutyFile,
  history: readonly SurfacedMark[],
  now: number,
): Verdict {
  const concern = concernOf(alert.kind);
  if (!duties.concerns.includes(concern)) {
    return { _tag: "Silent", reason: "不在这家店的职责里，不打扰" };
  }

  const repeated = history.some(
    (mark) =>
      mark.fingerprint === alert.fingerprint && within(mark, now, duties.repeatSuppressMinutes),
  );
  if (repeated) {
    return { _tag: "Silent", reason: "同样的事刚处理过，不再重复提醒" };
  }

  const merged = history.some(
    (mark) =>
      mark.kind === alert.kind &&
      (mark.verdict === "Interrupt" || mark.verdict === "Approval") &&
      within(mark, now, duties.mergeWindowMinutes),
  );
  if (merged) {
    return { _tag: "Digest", reason: "和刚才那条是一类事，并进同一条提醒" };
  }

  const open = inWindows(now, duties.businessHours);
  if (!open) {
    return { _tag: "Digest", reason: "非营业时间，收进日报，不打断老板" };
  }

  const peak = inWindows(now, duties.peakHours);
  if (!peak) {
    return { _tag: "Digest", reason: "还没到高峰，先收进日报" };
  }

  if (duties.peakOnlyP0 && alert.severity !== "P0") {
    return { _tag: "Digest", reason: "高峰只打断 P0，这条先收进日报" };
  }

  if (alert.suggestedAction !== undefined) {
    return {
      _tag: "Approval",
      action: alert.suggestedAction,
      reason: "高峰 P0，建议动手，但要老板点头",
    };
  }

  return { _tag: "Interrupt", reason: "高峰 P0，直接告诉老板" };
}

export function judgeAll(
  alerts: readonly Alert[],
  duties: DutyFile,
  history: readonly SurfacedMark[],
  now: number,
): { readonly judgements: readonly Judgement[]; readonly history: readonly SurfacedMark[] } {
  const next = [...history];
  const judgements: Judgement[] = [];
  for (const alert of alerts) {
    const verdict = judgeAlert(alert, duties, next, now);
    judgements.push({ alert, verdict });
    next.push({
      fingerprint: alert.fingerprint,
      kind: alert.kind,
      at: now,
      verdict: verdict._tag,
    });
  }
  return { judgements, history: next };
}

export function verdictTag(verdict: Verdict): VerdictTag {
  return verdict._tag;
}

const RANK: Record<VerdictTag, number> = { Silent: 0, Digest: 1, Interrupt: 2, Approval: 3 };

export function louder(left: VerdictTag, right: VerdictTag): VerdictTag {
  return RANK[left] >= RANK[right] ? left : right;
}

export function loudest(tags: readonly VerdictTag[]): VerdictTag {
  return tags.reduce<VerdictTag>((best, tag) => louder(best, tag), "Silent");
}

/**
 * The small model may only stay at the budget verdict or get quieter.
 * It cannot spend interruption budget the rules already refused.
 */
export function clampToBudget(budget: Verdict, modelTag: VerdictTag, modelReason: string): Verdict {
  if (RANK[modelTag] >= RANK[budget._tag]) return budget;
  switch (modelTag) {
    case "Silent":
      return { _tag: "Silent", reason: modelReason };
    case "Digest":
      return { _tag: "Digest", reason: modelReason };
    case "Interrupt":
      return { _tag: "Interrupt", reason: modelReason };
    case "Approval":
      return budget;
    default: {
      const _never: never = modelTag;
      return _never;
    }
  }
}
