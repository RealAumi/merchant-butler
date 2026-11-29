import type { DutyFile, GatedAction, Judgement, MemoryFact, MerchantId, Routine, VerdictTag } from "./types.ts";

export interface ChatLine {
  readonly id: string;
  readonly role: "boss" | "butler" | "note";
  readonly text: string;
  readonly at: number;
}

export interface ApprovalCard {
  readonly taskId: string;
  readonly callId: string;
  readonly action: GatedAction;
  readonly title: string;
  readonly detail: string;
}

export interface ReportCard {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly at: number;
}

export interface Dashboard {
  readonly merchantId: MerchantId;
  readonly name: string;
  readonly shop: string;
  readonly boss: string;
  readonly clock: number;
  readonly clockLabel: string;
  readonly duties: DutyFile;
  readonly memory: readonly MemoryFact[];
  readonly routines: readonly Routine[];
  readonly messages: readonly ChatLine[];
  readonly partial: string;
  readonly approvals: readonly ApprovalCard[];
  readonly judgements: readonly Judgement[];
  readonly reports: readonly ReportCard[];
  readonly daxiang: readonly { readonly text: string; readonly at: number }[];
  readonly resumed: boolean;
  readonly runtime: "celld" | "node";
  readonly model: string;
  readonly patrol: { readonly status: string; readonly until: number | null };
  readonly stats: {
    readonly orders: number;
    readonly badReviews: number;
    readonly lowStock: readonly string[];
    readonly revenue: number;
    readonly baseline: number;
    readonly applied: number;
  };
  readonly loudest: VerdictTag;
  readonly revision: number;
  readonly lastScannedRevision: number;
  readonly judgeTrace: readonly {
    readonly alertId: string;
    readonly modelId: string | null;
    readonly latencyMs: number;
    readonly error: string | null;
    readonly tag: string;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly raw: string;
  }[];
}

export interface MerchantCard {
  readonly id: MerchantId;
  readonly name: string;
  readonly shop: string;
  readonly boss: string;
}
