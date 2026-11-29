/** Domain types for the merchant butler. Effect schemas live in schema.ts. */

export const MERCHANT_IDS = ["wang-noodle", "jiangnan", "night-bbq"] as const;

export type MerchantId = (typeof MERCHANT_IDS)[number];

export type Concern = "reviews" | "prep" | "inventory" | "revenue";

export type AlertKind = Concern extends never
  ? never
  : "bad_review" | "prep_timeout" | "low_inventory" | "revenue_drop";

export type Severity = "P0" | "P1" | "P2";

export type GatedAction =
  | "reply_review"
  | "change_price"
  | "delist_dish"
  | "issue_coupon"
  | "restock";

export type VerdictTag = "Silent" | "Digest" | "Interrupt" | "Approval";

export interface TimeWindow {
  readonly start: string;
  readonly end: string;
}

export interface DutyFile {
  readonly concerns: readonly Concern[];
  readonly thresholds: {
    readonly badReviewRating: number;
    readonly prepMinutes: number;
    readonly inventoryUnits: number;
    readonly revenueDropPct: number;
  };
  readonly businessHours: readonly TimeWindow[];
  readonly peakHours: readonly TimeWindow[];
  /** During peak, only P0 may interrupt. Outside peak everything rolls into the daily report. */
  readonly peakOnlyP0: boolean;
  readonly mergeWindowMinutes: number;
  readonly repeatSuppressMinutes: number;
}

export interface MemoryFact {
  readonly id: string;
  readonly text: string;
  readonly source: "seed" | "boss" | "learned";
  readonly at: number;
}

export interface Routine {
  readonly id: string;
  readonly label: string;
  readonly kind: "daily_brief" | "patrol";
  /** "HH:MM" in Asia/Shanghai. */
  readonly time: string;
  readonly enabled: boolean;
}

export type WatchKind = "inventory" | "reviews" | "prep" | "revenue";

export interface Watch {
  readonly id: string;
  readonly label: string;
  readonly kind: WatchKind;
  /** Optional dish or SKU name, e.g. 牛骨汤底. */
  readonly target: string | null;
  readonly threshold: number;
  readonly enabled: boolean;
  readonly createdAt: number;
}

export interface ChatThread {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly lastAt: number;
}

export type DevEvent = "bad_review" | "prep_delay" | "low_stock" | "revenue_drop";

export interface MerchantProfile {
  readonly id: MerchantId;
  readonly name: string;
  readonly shop: string;
  readonly boss: string;
  readonly city: string;
  readonly duties: DutyFile;
  readonly memory: readonly MemoryFact[];
  readonly routines: readonly Routine[];
}

export type OrderChannel = "dine_in" | "delivery" | "groupbuy";

export interface Review {
  readonly id: string;
  readonly merchantId: MerchantId;
  readonly author: string;
  readonly rating: number;
  readonly text: string;
  readonly dish: string;
  readonly at: number;
  readonly replied: boolean;
}

export interface Order {
  readonly id: string;
  readonly merchantId: MerchantId;
  readonly dish: string;
  readonly prepMinutes: number;
  readonly promisedMinutes: number;
  readonly status: "cooking" | "served" | "cancelled";
  readonly total: number;
  readonly at: number;
  readonly channel: OrderChannel;
}

export interface Sku {
  readonly id: string;
  readonly merchantId: MerchantId;
  readonly name: string;
  readonly unit: string;
  readonly quantity: number;
  readonly price: number;
  readonly listed: boolean;
}

export interface RevenuePoint {
  readonly merchantId: MerchantId;
  readonly day: string;
  readonly amount: number;
  readonly baseline: number;
}

export interface World {
  readonly reviews: readonly Review[];
  readonly orders: readonly Order[];
  readonly skus: readonly Sku[];
  readonly revenue: readonly RevenuePoint[];
}

export interface Alert {
  readonly id: string;
  readonly merchantId: MerchantId;
  readonly kind: AlertKind;
  readonly severity: Severity;
  readonly fingerprint: string;
  readonly at: number;
  readonly title: string;
  readonly detail: string;
  readonly suggestedAction?: GatedAction;
  readonly actionPayload?: Readonly<Record<string, string | number | boolean>>;
}

export interface SurfacedMark {
  readonly fingerprint: string;
  readonly kind: AlertKind;
  readonly at: number;
  readonly verdict: VerdictTag;
}

export type Verdict =
  | { readonly _tag: "Silent"; readonly reason: string }
  | { readonly _tag: "Digest"; readonly reason: string }
  | { readonly _tag: "Interrupt"; readonly reason: string }
  | { readonly _tag: "Approval"; readonly action: GatedAction; readonly reason: string };

export interface Judgement {
  readonly alert: Alert;
  readonly verdict: Verdict;
}

export type ScenarioId = "review_wave" | "prep_rush" | "inventory_crunch" | "revenue_drop";

export interface SideEffectRequest {
  readonly key: string;
  readonly merchantId: MerchantId;
  readonly action: GatedAction;
  readonly payload: Readonly<Record<string, string | number | boolean>>;
}

export interface SideEffectReceipt {
  readonly key: string;
  readonly duplicate: boolean;
  readonly appliedAt: number;
  readonly summary: string;
}

export interface SideEffectLog {
  readonly receipts: readonly SideEffectReceipt[];
}

export interface OutboundMessage {
  readonly merchantId: MerchantId;
  readonly channel: "web" | "daxiang";
  readonly kind: "chat" | "alert" | "report" | "approval";
  readonly text: string;
  readonly at: number;
}

export function assertNever(value: never): never {
  throw new Error(`Unexpected variant: ${JSON.stringify(value)}`);
}
