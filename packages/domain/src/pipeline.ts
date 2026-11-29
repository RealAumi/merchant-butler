import { judgeAll, loudest } from "./judge.ts";
import { merchantById } from "./merchants.ts";
import { patrolMerchant } from "./patrol.ts";
import type { Judgement, MerchantId, ScenarioId, VerdictTag } from "./types.ts";
import { applyScenario, scenarioClock, seedWorld } from "./world.ts";

export interface MerchantRun {
  readonly merchantId: MerchantId;
  readonly judgements: readonly Judgement[];
  readonly loudest: VerdictTag;
}

const IDS = ["wang-noodle", "jiangnan", "night-bbq"] as const;

export function runScenario(id: ScenarioId): {
  readonly clock: number;
  readonly headline: string;
  readonly runs: readonly MerchantRun[];
} {
  const clock = scenarioClock(id);
  const applied = applyScenario(seedWorld(clock), id);
  const runs = IDS.map((merchantId) => {
    const merchant = merchantById(merchantId);
    const alerts = patrolMerchant(applied.world, merchantId, applied.clock);
    const judged = judgeAll(alerts, merchant.duties, [], applied.clock);
    return {
      merchantId,
      judgements: judged.judgements,
      loudest: loudest(judged.judgements.map((item) => item.verdict._tag)),
    };
  });
  return { clock: applied.clock, headline: applied.headline, runs };
}
