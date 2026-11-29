import type { ArtifactRecord, LiveBoard } from "./artifacts.ts";
import type { EmployeeId, PriceTag } from "./employees.ts";
import type {
  ChatThread,
  DutyFile,
  GatedAction,
  Judgement,
  MemoryFact,
  MerchantId,
  Routine,
  VerdictTag,
  Watch,
} from "./types.ts";

export interface ChatLine {
  readonly id: string;
  readonly role: "boss" | "butler" | "note" | "tool" | "proactive";
  readonly text: string;
  readonly at: number;
  readonly threadId: string;
  readonly toolName?: string;
  readonly toolLabel?: string;
  readonly toolStatus?: "running" | "done" | "waiting";
  readonly artifactId?: string;
  readonly handoffFrom?: string;
}

export interface ApprovalCard {
  readonly taskId: string;
  readonly callId: string;
  readonly action: GatedAction;
  readonly title: string;
  readonly detail: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly threadId: string;
}

export interface ReportCard {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly at: number;
}

export interface ToolActivity {
  readonly callId: string;
  readonly name: string;
  readonly label: string;
  readonly status: "running" | "done" | "waiting";
  readonly detail: string;
}

export interface DataSource {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly connected: boolean;
}

export interface EmployeeCard {
  readonly id: EmployeeId;
  readonly conversationId: number;
  readonly name: string;
  readonly title: string;
  readonly tagline: string;
  readonly avatar: string;
  readonly accent: string;
  readonly unread: number;
  readonly lastText: string;
  readonly lastAt: number;
  readonly installedAt: number;
  readonly price: PriceTag;
}

export interface MarketListing {
  readonly id: EmployeeId;
  readonly name: string;
  readonly title: string;
  readonly tagline: string;
  readonly description: string;
  readonly avatar: string;
  readonly accent: string;
  readonly tools: readonly string[];
  readonly dataNeeds: readonly string[];
  readonly rating: number;
  readonly installs: number;
  readonly price: PriceTag;
  readonly featured: boolean;
  readonly installed: boolean;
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
  readonly watches: readonly Watch[];
  readonly threads: readonly ChatThread[];
  readonly activeThreadId: string;
  readonly employees: readonly EmployeeCard[];
  readonly activeEmployeeId: EmployeeId;
  readonly market: readonly MarketListing[];
  readonly messages: readonly ChatLine[];
  readonly partial: string;
  readonly approvals: readonly ApprovalCard[];
  readonly tools: readonly ToolActivity[];
  readonly judgements: readonly Judgement[];
  readonly reports: readonly ReportCard[];
  readonly artifacts: readonly ArtifactRecord[];
  readonly board: LiveBoard;
  readonly daxiang: readonly { readonly text: string; readonly at: number }[];
  readonly resumed: boolean;
  readonly runtime: "celld" | "node";
  readonly model: string;
  readonly llm: string;
  readonly patrol: { readonly status: string; readonly until: number | null };
  readonly connections: readonly DataSource[];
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
  readonly city: string;
}
