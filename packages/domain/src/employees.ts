import type {
  Concern,
  DutyFile,
  MemoryFact,
  Routine,
  Watch,
  WatchKind,
  AlertKind,
} from "./types.ts";

export const EMPLOYEE_IDS = [
  "manager",
  "reviews",
  "inventory",
  "marketing",
  "finance",
  "prep",
] as const;

export type EmployeeId = (typeof EMPLOYEE_IDS)[number];

export type PriceTag =
  | { readonly kind: "free" }
  | { readonly kind: "monthly"; readonly amount: number };

export interface EmployeeTemplate {
  readonly id: EmployeeId;
  readonly name: string;
  readonly title: string;
  readonly tagline: string;
  readonly description: string;
  readonly avatar: string;
  readonly accent: string;
  readonly tools: readonly string[];
  readonly dataNeeds: readonly string[];
  readonly allowedTools: readonly string[];
  readonly concerns: readonly Concern[];
  readonly rating: number;
  readonly installs: number;
  readonly price: PriceTag;
  readonly featured: boolean;
  readonly defaultRoutines: readonly Omit<Routine, "id">[];
  readonly defaultWatches: readonly Omit<Watch, "id" | "createdAt">[];
  readonly starterMemory: readonly string[];
}

const BASE_THRESHOLDS: DutyFile["thresholds"] = {
  badReviewRating: 3,
  prepMinutes: 18,
  inventoryUnits: 8,
  revenueDropPct: 30,
};

const HOURS: DutyFile["businessHours"] = [
  { start: "10:00", end: "14:30" },
  { start: "17:00", end: "22:00" },
];
const PEAK: DutyFile["peakHours"] = [
  { start: "11:30", end: "13:30" },
  { start: "18:00", end: "20:30" },
];

export function dutiesFor(concerns: readonly Concern[], overrides?: Partial<DutyFile>): DutyFile {
  return {
    concerns: [...concerns],
    thresholds: { ...BASE_THRESHOLDS, ...(overrides?.thresholds ?? {}) },
    businessHours: overrides?.businessHours ?? HOURS,
    peakHours: overrides?.peakHours ?? PEAK,
    peakOnlyP0: overrides?.peakOnlyP0 ?? true,
    mergeWindowMinutes: overrides?.mergeWindowMinutes ?? 20,
    repeatSuppressMinutes: overrides?.repeatSuppressMinutes ?? 90,
  };
}

export const EMPLOYEE_CATALOG: readonly EmployeeTemplate[] = [
  {
    id: "manager",
    name: "店长助理",
    title: "综合管家",
    tagline: "日常交代、巡检和协调，都先找我",
    description:
      "默认的综合数字员工。听老板用平常话交代，查订单、评价、库存和营业额，安排例行任务，并在店里出现异常时先开口。如果已经安装了专职员工，会把对应的事情交接过去。",
    avatar: "店",
    accent: "#F5C518",
    tools: ["查订单", "看出餐", "看评价", "看库存", "看营业额", "记习惯", "安排例行", "交接"],
    dataNeeds: ["美团商家端 · 订单 / 评价 / 库存 / 营业额", "大象"],
    allowedTools: [
      "query_orders",
      "query_prep",
      "query_reviews",
      "query_inventory",
      "query_revenue",
      "save_memory",
      "delete_memory",
      "create_routine",
      "set_routine",
      "create_watch",
      "upsert_artifact",
      "handoff_to",
      "reply_review",
      "change_price",
      "delist_dish",
      "issue_coupon",
      "restock",
    ],
    concerns: ["reviews", "prep", "inventory", "revenue"],
    rating: 4.9,
    installs: 18240,
    price: { kind: "free" },
    featured: true,
    defaultRoutines: [],
    defaultWatches: [],
    starterMemory: ["老板希望用短句、直接说结论。"],
  },
  {
    id: "reviews",
    name: "差评管家",
    title: "评价专职",
    tagline: "盯差评、起草回复，等你点头再发出",
    description:
      "专门看顾客评价。差评进来会先开口，并起草回复草稿，经你批准后再发出。也可以把未回的差评收成待办，避免漏回。",
    avatar: "评",
    accent: "#E85D4C",
    tools: ["看评价", "回复差评"],
    dataNeeds: ["美团商家端 · 评价"],
    allowedTools: ["query_reviews", "reply_review", "save_memory", "create_watch", "handoff_to"],
    concerns: ["reviews"],
    rating: 4.8,
    installs: 9640,
    price: { kind: "monthly", amount: 9.9 },
    featured: true,
    defaultRoutines: [{ label: "傍晚复查差评", kind: "patrol", time: "17:30", enabled: true }],
    defaultWatches: [
      { label: "三星及以下差评", kind: "reviews", target: null, threshold: 3, enabled: true },
    ],
    starterMemory: ["回复差评先致歉，再说明已跟后厨核对，邀请再来。"],
  },
  {
    id: "inventory",
    name: "库存管家",
    title: "原料专职",
    tagline: "库存见底会提醒，补货走审批",
    description:
      "盯着后厨原料和在售菜品库存。低于你定的阈值就提醒，必要时起草补货申请，你批准后再记到库存里。",
    avatar: "库",
    accent: "#3B8C6E",
    tools: ["看库存", "补货"],
    dataNeeds: ["美团商家端 · 库存"],
    allowedTools: ["query_inventory", "restock", "save_memory", "create_watch", "handoff_to"],
    concerns: ["inventory"],
    rating: 4.7,
    installs: 7120,
    price: { kind: "monthly", amount: 9.9 },
    featured: true,
    defaultRoutines: [{ label: "午后盘库", kind: "patrol", time: "15:00", enabled: true }],
    defaultWatches: [
      { label: "关键库存告急", kind: "inventory", target: null, threshold: 8, enabled: true },
    ],
    starterMemory: ["关键原料见底时，优先提醒补货，不要等到晚高峰。"],
  },
  {
    id: "marketing",
    name: "营销专员",
    title: "活动与定价",
    tagline: "发券、改价、下架，都先给你看卡片",
    description:
      "负责回客券、改价和下架。你一句话说明意图，它会起草审批卡，确认后面额、张数和价格，避免直接改到店里。",
    avatar: "营",
    accent: "#F08A24",
    tools: ["发券", "改价", "下架菜品", "看营业额"],
    dataNeeds: ["美团商家端 · 菜品 / 券 / 营业额"],
    allowedTools: [
      "query_revenue",
      "query_inventory",
      "issue_coupon",
      "change_price",
      "delist_dish",
      "save_memory",
      "handoff_to",
    ],
    concerns: ["revenue"],
    rating: 4.6,
    installs: 4380,
    price: { kind: "monthly", amount: 29 },
    featured: true,
    defaultRoutines: [],
    defaultWatches: [
      { label: "营业额明显下滑", kind: "revenue", target: null, threshold: 30, enabled: true },
    ],
    starterMemory: ["没说面额时，回客券默认 15 元、40 张。"],
  },
  {
    id: "finance",
    name: "财务日报员",
    title: "经营看板",
    tagline: "每日简报和活看板，数字跟店里一起变",
    description:
      "每天按你定的时间写简报，并把营业额、订单、出餐、评价、库存和待办做成可以打开的活看板。看板会跟着店里的真实数据更新，观察文字由我来写，数字不靠编。",
    avatar: "财",
    accent: "#4C6FE8",
    tools: ["看营业额", "查订单", "今日简报看板"],
    dataNeeds: ["美团商家端 · 营业额 / 订单 / 评价 / 库存"],
    allowedTools: [
      "query_revenue",
      "query_orders",
      "query_prep",
      "query_reviews",
      "query_inventory",
      "upsert_artifact",
      "save_memory",
      "create_routine",
      "handoff_to",
    ],
    concerns: ["revenue"],
    rating: 4.8,
    installs: 8210,
    price: { kind: "monthly", amount: 9.9 },
    featured: true,
    defaultRoutines: [{ label: "每日简报", kind: "daily_brief", time: "09:00", enabled: true }],
    defaultWatches: [],
    starterMemory: ["简报用活看板呈现，观察里不要报具体数字。"],
  },
  {
    id: "prep",
    name: "出餐管家",
    title: "后厨节奏",
    tagline: "盯超时单，高峰前提醒后厨节奏",
    description: "专门看出餐时长和超时单。超过承诺时间会提醒，并把慢单列出来，方便你跟后厨对一下。",
    avatar: "餐",
    accent: "#A15C2E",
    tools: ["看出餐", "查订单"],
    dataNeeds: ["美团商家端 · 订单 / 出餐时长"],
    allowedTools: ["query_prep", "query_orders", "save_memory", "create_watch", "handoff_to"],
    concerns: ["prep"],
    rating: 4.5,
    installs: 3890,
    price: { kind: "monthly", amount: 9.9 },
    featured: false,
    defaultRoutines: [{ label: "午高峰前看出餐", kind: "patrol", time: "11:00", enabled: true }],
    defaultWatches: [
      { label: "出餐超时", kind: "prep", target: null, threshold: 18, enabled: true },
    ],
    starterMemory: ["超时单要写清菜名和晚了多久。"],
  },
];

export function employeeTemplate(id: string): EmployeeTemplate | undefined {
  return EMPLOYEE_CATALOG.find((item) => item.id === id);
}

export function mustTemplate(id: string): EmployeeTemplate {
  const found = employeeTemplate(id);
  if (!found) throw new Error(`没有这个数字员工：${id}`);
  return found;
}

export function priceLabel(price: PriceTag): string {
  if (price.kind === "free") return "免费";
  return `¥${price.amount}/月`;
}

export function isEmployeeId(value: string): value is EmployeeId {
  return (EMPLOYEE_IDS as readonly string[]).includes(value);
}

export function specialistFor(kind: AlertKind | WatchKind | Concern): EmployeeId {
  if (kind === "bad_review" || kind === "reviews") return "reviews";
  if (kind === "prep_timeout" || kind === "prep") return "prep";
  if (kind === "low_inventory" || kind === "inventory") return "inventory";
  return "finance";
}

export function canUseTool(template: EmployeeTemplate, tool: string): boolean {
  return template.allowedTools.includes(tool);
}

export function seedMemory(texts: readonly string[], at: number): MemoryFact[] {
  return texts.map((text, index) => ({
    id: `seed-${index + 1}`,
    text,
    source: "seed" as const,
    at,
  }));
}

export function seedRoutines(template: EmployeeTemplate, at: number): Routine[] {
  return template.defaultRoutines.map((routine, index) => ({
    ...routine,
    id: `${template.id}-routine-${index + 1}-${at}`,
  }));
}

export function seedWatches(template: EmployeeTemplate, at: number): Watch[] {
  return template.defaultWatches.map((watch, index) => ({
    ...watch,
    id: `${template.id}-watch-${index + 1}-${at}`,
    createdAt: at,
  }));
}
