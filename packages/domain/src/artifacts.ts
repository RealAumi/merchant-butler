import { Schema } from "effect";
import { shanghaiClock } from "./time.ts";
import type {
  DutyFile,
  MerchantId,
  Order,
  OrderChannel,
  Review,
  SideEffectReceipt,
  Sku,
  World,
} from "./types.ts";

export const WIDGET_KINDS = [
  "kpi_revenue",
  "kpi_orders",
  "kpi_prep",
  "kpi_rating",
  "chart_hourly",
  "list_prep_timeout",
  "list_reviews",
  "bars_inventory",
  "checklist_todos",
  "narrative_insight",
  "chart_channel_mix",
  "chart_weekly_revenue",
] as const;

export type WidgetKind = (typeof WIDGET_KINDS)[number];

export const WidgetKindSchema = Schema.Literals(WIDGET_KINDS);

export interface WidgetSpec {
  readonly id: string;
  readonly kind: WidgetKind;
  readonly title: string;
  readonly bind: string;
}

export type ArtifactKind = "daily_brief" | "custom_board";

export interface ArtifactRecord {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly widgets: readonly WidgetSpec[];
  readonly insight: string;
  readonly insightAt: number;
  readonly threadId: string;
}

export interface CatalogEntry {
  readonly kind: WidgetKind;
  readonly title: string;
  readonly bind: string;
  readonly hint: string;
}

export const WIDGET_CATALOG: readonly CatalogEntry[] = [
  {
    kind: "kpi_revenue",
    title: "营业额",
    bind: "kpis.revenue",
    hint: "今日到现在，对比平时同时段",
  },
  { kind: "kpi_orders", title: "订单数", bind: "kpis.orders", hint: "今日订单量" },
  { kind: "kpi_prep", title: "平均出餐", bind: "kpis.prep", hint: "今日平均出餐时长" },
  { kind: "kpi_rating", title: "评分", bind: "kpis.rating", hint: "近次评价均分" },
  { kind: "chart_hourly", title: "分时营业额与订单", bind: "hourly", hint: "按小时的营业额和单量" },
  {
    kind: "list_prep_timeout",
    title: "出餐超时",
    bind: "prepTimeouts",
    hint: "超时或还在做的慢单",
  },
  { kind: "list_reviews", title: "顾客评价", bind: "reviews", hint: "最近评价和回复状态" },
  { kind: "bars_inventory", title: "库存", bind: "inventory", hint: "原料库存和告急阈值" },
  { kind: "checklist_todos", title: "待办", bind: "todos", hint: "可执行的补货和回复差评" },
  {
    kind: "narrative_insight",
    title: "管家观察",
    bind: "insight",
    hint: "模型写的短观察，数字不由模型提供",
  },
  {
    kind: "chart_channel_mix",
    title: "外卖渠道占比",
    bind: "channels",
    hint: "到店、外卖、团购的单量和占比",
  },
  {
    kind: "chart_weekly_revenue",
    title: "本周营业额",
    bind: "weekly",
    hint: "近七日营业额对比平时",
  },
];

export const DEFAULT_DAILY_WIDGETS: readonly WidgetKind[] = [
  "kpi_revenue",
  "kpi_orders",
  "kpi_prep",
  "kpi_rating",
  "chart_hourly",
  "list_prep_timeout",
  "list_reviews",
  "bars_inventory",
  "checklist_todos",
  "narrative_insight",
];

export function isWidgetKind(value: string): value is WidgetKind {
  return (WIDGET_KINDS as readonly string[]).includes(value);
}

export function catalogEntry(kind: WidgetKind): CatalogEntry {
  return WIDGET_CATALOG.find((item) => item.kind === kind) ?? WIDGET_CATALOG[0]!;
}

export function widgetsFromKinds(kinds: readonly WidgetKind[]): WidgetSpec[] {
  const seen = new Set<WidgetKind>();
  const list: WidgetSpec[] = [];
  for (const kind of kinds) {
    if (seen.has(kind) || !isWidgetKind(kind)) continue;
    seen.add(kind);
    const entry = catalogEntry(kind);
    list.push({ id: `${kind}-${list.length}`, kind, title: entry.title, bind: entry.bind });
  }
  return list;
}

export function catalogPrompt(): string {
  return WIDGET_CATALOG.map((item) => `${item.kind}（${item.title}：${item.hint}）`).join("、");
}

export function defaultDailyArtifact(
  id: string,
  clock: number,
  threadId: string,
  insight = "",
): ArtifactRecord {
  return {
    id,
    kind: "daily_brief",
    title: "今日简报",
    createdAt: clock,
    updatedAt: clock,
    widgets: widgetsFromKinds(DEFAULT_DAILY_WIDGETS),
    insight,
    insightAt: insight ? clock : 0,
    threadId,
  };
}

const WIDGET_REQUESTS: readonly { readonly kind: WidgetKind; readonly pattern: RegExp }[] = [
  { kind: "chart_channel_mix", pattern: /外卖渠道占比|渠道占比/ },
  { kind: "chart_weekly_revenue", pattern: /本周营业额/ },
];

/** Widgets the boss asked to add, e.g. 「把日报里加个外卖渠道占比」. */
export function requestedWidgets(text: string): WidgetKind[] {
  return WIDGET_REQUESTS.filter((item) => item.pattern.test(text)).map((item) => item.kind);
}

export function fallbackChatReply(text: string, addedTitles: readonly string[] = []): string {
  if (addedTitles.includes("外卖渠道占比") || /渠道占比/.test(text)) {
    return "好的，已经在今日简报里加上外卖渠道占比了。";
  }
  if (addedTitles.length > 0) {
    return `好的，已经在看板里加上${addedTitles.join("、")}了。`;
  }
  return "刚才这一步没有及时完成。我还在，请再发一次，或换个说法试试。";
}

export function withAddedWidgets(
  artifact: ArtifactRecord,
  kinds: readonly WidgetKind[],
  clock: number,
): ArtifactRecord {
  if (kinds.length === 0) return artifact;
  const next = artifact.widgets.map((item) => item.kind);
  for (const kind of kinds) {
    if (next.includes(kind)) continue;
    const after = next.indexOf("chart_hourly");
    if (after >= 0) next.splice(after + 1, 0, kind);
    else next.push(kind);
  }
  return { ...artifact, widgets: widgetsFromKinds(next), updatedAt: clock };
}

export function ensureDailyWidgets(
  artifacts: readonly ArtifactRecord[],
  kinds: readonly WidgetKind[],
  clock: number,
  threadId: string,
): readonly ArtifactRecord[] {
  if (kinds.length === 0) return artifacts;
  const brief =
    artifacts.find((item) => item.kind === "daily_brief") ??
    artifacts.find((item) => item.title === "今日简报");
  if (brief === undefined) {
    const created = withAddedWidgets(
      defaultDailyArtifact(`brief-${shanghaiClock(clock).dayKey}`, clock, threadId),
      kinds,
      clock,
    );
    return [created, ...artifacts];
  }
  const updated = withAddedWidgets(brief, kinds, clock);
  if (updated === brief) return artifacts;
  return [updated, ...artifacts.filter((item) => item.id !== brief.id)];
}

export function parseWidgetList(raw: unknown): WidgetSpec[] {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        return parseWidgetList(JSON.parse(trimmed) as unknown);
      } catch {
        /* fall through to csv */
      }
    }
    return widgetsFromKinds(
      trimmed
        .split(/[,，\s]+/)
        .map((part) => part.trim())
        .filter(isWidgetKind),
    );
  }
  if (!Array.isArray(raw)) return [];
  const kinds: WidgetKind[] = [];
  for (const item of raw) {
    if (typeof item === "string" && isWidgetKind(item)) kinds.push(item);
    else if (
      item &&
      typeof item === "object" &&
      "kind" in item &&
      isWidgetKind(String(item.kind))
    ) {
      kinds.push(item.kind as WidgetKind);
    }
  }
  return widgetsFromKinds(kinds);
}

export interface ArtifactDraft {
  readonly id: string;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly widgets: readonly WidgetSpec[];
  readonly insight: string;
}

export function parseArtifactDraft(
  input: unknown,
  clock: number,
): ArtifactDraft | { error: string } {
  if (!input || typeof input !== "object") return { error: "看板参数不是对象" };
  const row = input as Record<string, unknown>;
  const kind = row.kind === "custom_board" ? "custom_board" : "daily_brief";
  const title = String(row.title ?? (kind === "daily_brief" ? "今日简报" : "自定义看板")).trim();
  const widgets = parseWidgetList(row.widgets);
  if (widgets.length === 0) return { error: "看板至少要选一个组件" };
  const idRaw = String(row.id ?? "").trim();
  const id =
    idRaw || `${kind === "daily_brief" ? "brief" : "board"}-${shanghaiClock(clock).dayKey}`;
  return {
    id,
    title: title.slice(0, 24),
    kind,
    widgets,
    insight: String(row.insight ?? "").trim(),
  };
}

export interface LiveKpi {
  readonly value: number;
  readonly unit: string;
  readonly label: string;
  readonly delta?: number;
  readonly deltaLabel?: string;
  readonly tone: "up" | "down" | "neutral";
}

export interface HourlyBucket {
  readonly hour: number;
  readonly label: string;
  readonly revenue: number;
  readonly orders: number;
}

export interface PrepTimeoutRow {
  readonly id: string;
  readonly dish: string;
  readonly prepMinutes: number;
  readonly promisedMinutes: number;
  readonly at: number;
  readonly overdueMinutes: number;
  readonly status: Order["status"];
}

export interface ReviewRow {
  readonly id: string;
  readonly author: string;
  readonly rating: number;
  readonly text: string;
  readonly dish: string;
  readonly at: number;
  readonly replied: boolean;
}

export interface InventoryRow {
  readonly id: string;
  readonly name: string;
  readonly unit: string;
  readonly quantity: number;
  readonly threshold: number;
  readonly tone: "ok" | "low" | "empty";
}

export interface TodoRow {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  readonly action?: "restock" | "reply_review";
  readonly payload?: Readonly<Record<string, string | number | boolean>>;
}

export interface ChannelSlice {
  readonly channel: OrderChannel;
  readonly label: string;
  readonly orders: number;
  readonly revenue: number;
  readonly share: number;
}

export interface WeeklyPoint {
  readonly day: string;
  readonly label: string;
  readonly amount: number;
  readonly baseline: number;
}

export interface LiveBoard {
  readonly updatedAt: number;
  readonly fingerprint: string;
  readonly kpis: {
    readonly revenue: LiveKpi;
    readonly orders: LiveKpi;
    readonly prep: LiveKpi;
    readonly rating: LiveKpi;
  };
  readonly hourly: readonly HourlyBucket[];
  readonly prepTimeouts: readonly PrepTimeoutRow[];
  readonly reviews: readonly ReviewRow[];
  readonly inventory: readonly InventoryRow[];
  readonly todos: readonly TodoRow[];
  readonly channels: readonly ChannelSlice[];
  readonly weekly: readonly WeeklyPoint[];
}

const CHANNEL_LABEL: Record<OrderChannel, string> = {
  dine_in: "到店",
  delivery: "外卖",
  groupbuy: "团购",
};

export function channelLabel(channel: OrderChannel): string {
  return CHANNEL_LABEL[channel];
}

function mine<T extends { merchantId: MerchantId }>(
  rows: readonly T[],
  merchantId: MerchantId,
): T[] {
  return rows.filter((row) => row.merchantId === merchantId);
}

function sameDay(at: number, clock: number): boolean {
  return shanghaiClock(at).dayKey === shanghaiClock(clock).dayKey;
}

function toneFromDelta(delta: number, invert = false): LiveKpi["tone"] {
  const value = invert ? -delta : delta;
  if (value > 1) return "up";
  if (value < -1) return "down";
  return "neutral";
}

function minutesOf(hhmm: string): number {
  const [hour, minute] = hhmm.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

function inWindows(mins: number, windows: DutyFile["businessHours"]): boolean {
  const clock = ((mins % (24 * 60)) + 24 * 60) % (24 * 60);
  return windows.some((window) => {
    const start = minutesOf(window.start);
    const end = minutesOf(window.end);
    if (end <= start) return clock >= start || clock < end;
    return clock >= start && clock < end;
  });
}

/** Share of a typical day's business, from open through the current clock. */
export function periodShare(clock: number, duties: DutyFile): number {
  const now = shanghaiClock(clock).minutesOfDay;
  let total = 0;
  let soFar = 0;
  for (let mins = 0; mins < 24 * 60; mins += 15) {
    if (!inWindows(mins, duties.businessHours)) continue;
    const weight = inWindows(mins, duties.peakHours) ? 3 : 1;
    total += weight;
    if (mins < now) soFar += weight;
  }
  if (total === 0) return 1;
  return Math.min(1, soFar / total);
}

function percentLabel(delta: number): string {
  const rounded = Math.round(delta);
  if (rounded === 0) return "持平";
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

function periodDeltaLabel(delta: number, share: number): string {
  if (share <= 0) return "尚未到营业时间";
  const shown = percentLabel(delta);
  return shown === "持平" ? "比平时同时段持平" : `比平时同时段 ${shown}`;
}

function hourHasStarted(hour: number, clock: number, duties: DutyFile): boolean {
  const now = shanghaiClock(clock).minutesOfDay;
  const start = hour * 60;
  if (
    start <= now &&
    (inWindows(start, duties.businessHours) || inWindows(start + 30, duties.businessHours))
  )
    return true;
  // Overnight session: hours after open last evening, current time after midnight.
  const wraps = duties.businessHours.some(
    (window) => minutesOf(window.end) <= minutesOf(window.start),
  );
  if (!wraps || now >= 12 * 60) return false;
  return inWindows(start + 30, duties.businessHours);
}

export function buildLiveBoard(
  world: World,
  merchantId: MerchantId,
  clock: number,
  duties: DutyFile,
  receipts: readonly SideEffectReceipt[] = [],
): LiveBoard {
  const day = shanghaiClock(clock).dayKey;
  const orders = mine(world.orders, merchantId);
  const todayOrders = orders.filter((order) => sameDay(order.at, clock));
  const reviews = mine(world.reviews, merchantId);
  const skus = mine(world.skus, merchantId);
  const revenuePoints = mine(world.revenue, merchantId);
  const todayRevenue =
    revenuePoints.find((point) => point.day === day) ??
    ({
      merchantId,
      day,
      amount: todayOrders.reduce((sum, order) => sum + order.total, 0),
      baseline: 4000,
    } as const);
  const dailyBaseline = todayRevenue.baseline || 4000;
  const share = periodShare(clock, duties);
  const baseline = Math.max(1, Math.round(dailyBaseline * share));
  const amount = todayOrders.reduce((sum, order) => sum + order.total, 0) || todayRevenue.amount;
  const revenueDelta = baseline > 0 && share > 0 ? ((amount - baseline) / baseline) * 100 : 0;
  const prepTimes = todayOrders.map((order) => order.prepMinutes);
  const avgPrep = prepTimes.length
    ? Math.round((prepTimes.reduce((sum, value) => sum + value, 0) / prepTimes.length) * 10) / 10
    : 0;
  const prepDelta = duties.thresholds.prepMinutes
    ? ((avgPrep - duties.thresholds.prepMinutes) / duties.thresholds.prepMinutes) * 100
    : 0;
  const ratingSource = reviews.slice(-20);
  const rating = ratingSource.length
    ? Math.round(
        (ratingSource.reduce((sum, review) => sum + review.rating, 0) / ratingSource.length) * 10,
      ) / 10
    : 0;
  const ratingDelta = rating ? ((rating - 4.5) / 4.5) * 100 : 0;

  const built: HourlyBucket[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    if (
      !inWindows(hour * 60, duties.businessHours) &&
      !inWindows(hour * 60 + 30, duties.businessHours)
    )
      continue;
    if (!hourHasStarted(hour, clock, duties)) continue;
    const bucket = todayOrders.filter((order) => shanghaiClock(order.at).hour === hour);
    built.push({
      hour,
      label: `${String(hour).padStart(2, "0")}:00`,
      revenue: bucket.reduce((sum, order) => sum + order.total, 0),
      orders: bucket.length,
    });
  }
  const firstActive = built.findIndex((row) => row.orders > 0 || row.revenue > 0);
  const hourly = firstActive > 0 ? built.slice(firstActive) : built;

  const prepTimeouts: PrepTimeoutRow[] = orders
    .filter((order) => {
      if (order.status === "cancelled") return false;
      const elapsed =
        order.status === "cooking"
          ? Math.max(order.prepMinutes, (clock - order.at) / 60_000)
          : order.prepMinutes;
      return elapsed > order.promisedMinutes;
    })
    .sort((left, right) => right.at - left.at)
    .slice(0, 8)
    .map((order) => {
      const elapsed =
        order.status === "cooking"
          ? Math.max(order.prepMinutes, (clock - order.at) / 60_000)
          : order.prepMinutes;
      return {
        id: order.id,
        dish: order.dish,
        prepMinutes: order.prepMinutes,
        promisedMinutes: order.promisedMinutes,
        at: order.at,
        overdueMinutes: Math.max(1, Math.round(elapsed - order.promisedMinutes)),
        status: order.status,
      };
    });

  const reviewRows: ReviewRow[] = [...reviews]
    .sort((left, right) => right.at - left.at)
    .slice(0, 8)
    .map((review) => ({
      id: review.id,
      author: review.author,
      rating: review.rating,
      text: review.text,
      dish: review.dish,
      at: review.at,
      replied: Boolean(review.replied),
    }));

  const inventory: InventoryRow[] = skus
    .filter((sku) => sku.listed)
    .map((sku) => {
      const threshold = duties.thresholds.inventoryUnits;
      return {
        id: sku.id,
        name: sku.name,
        unit: sku.unit,
        quantity: sku.quantity,
        threshold,
        tone: sku.quantity <= 0 ? "empty" : sku.quantity < threshold ? "low" : "ok",
      };
    });

  const pending: TodoRow[] = [];
  for (const sku of inventory) {
    if (sku.tone === "ok") continue;
    pending.push({
      id: `restock-${sku.id}`,
      title: `补货 ${sku.name}`,
      done: false,
      action: "restock",
      payload: {
        skuId: sku.id,
        name: sku.name,
        unit: sku.unit,
        quantity: Math.max(sku.threshold * 2, 20),
      },
    });
  }
  for (const review of reviews) {
    if (review.replied || review.rating > duties.thresholds.badReviewRating) continue;
    pending.push({
      id: `reply-${review.id}`,
      title: `回复 ${review.author} 的 ${review.rating} 星评价`,
      done: false,
      action: "reply_review",
      payload: {
        reviewId: review.id,
        reply: "非常抱歉给您带来不好的体验，我们已跟后厨核对并改进，欢迎再来。",
      },
    });
  }
  const done: TodoRow[] = receipts
    .filter((receipt) => /已补货|已回复/.test(receipt.summary) && !receipt.duplicate)
    .slice(-6)
    .map((receipt) => ({
      id: `done-${receipt.key}`,
      title: receipt.summary,
      done: true,
    }));
  const todos = [...pending.slice(0, 6), ...done.slice(-4)];

  const groups: Record<OrderChannel, { orders: number; revenue: number }> = {
    dine_in: { orders: 0, revenue: 0 },
    delivery: { orders: 0, revenue: 0 },
    groupbuy: { orders: 0, revenue: 0 },
  };
  for (const order of todayOrders) {
    const channel = order.channel ?? "dine_in";
    groups[channel].orders += 1;
    groups[channel].revenue += order.total;
  }
  const totalChannelOrders = todayOrders.length || 1;
  const channels: ChannelSlice[] = (Object.keys(groups) as OrderChannel[]).map((channel) => ({
    channel,
    label: CHANNEL_LABEL[channel],
    orders: groups[channel]!.orders,
    revenue: groups[channel]!.revenue,
    share: groups[channel]!.orders / totalChannelOrders,
  }));

  const weeklyMap = new Map(revenuePoints.map((point) => [point.day, point]));
  const weekly: WeeklyPoint[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const at = clock - offset * 24 * 60 * 60 * 1000;
    const key = shanghaiClock(at).dayKey;
    const point = weeklyMap.get(key);
    const stamp = shanghaiClock(at);
    weekly.push({
      day: key,
      label: `${stamp.month}/${stamp.day}`,
      amount: point?.amount ?? 0,
      baseline: point?.baseline ?? baseline,
    });
  }

  const fingerprint = [
    Math.floor(amount / 200),
    todayOrders.length,
    prepTimeouts.length,
    reviewRows.filter((row) => row.rating <= duties.thresholds.badReviewRating && !row.replied)
      .length,
    inventory
      .filter((row) => row.tone !== "ok")
      .map((row) => row.id)
      .join(","),
  ].join("|");

  return {
    updatedAt: clock,
    fingerprint,
    kpis: {
      revenue: {
        value: amount,
        unit: "元",
        label: "营业额",
        delta: revenueDelta,
        deltaLabel: periodDeltaLabel(revenueDelta, share),
        tone: toneFromDelta(revenueDelta),
      },
      orders: {
        value: todayOrders.length,
        unit: "单",
        label: "订单",
        tone: "neutral",
      },
      prep: {
        value: avgPrep,
        unit: "分钟",
        label: "平均出餐",
        delta: prepDelta,
        deltaLabel: avgPrep ? (avgPrep <= duties.thresholds.prepMinutes ? "达标" : "偏慢") : "—",
        tone: toneFromDelta(prepDelta, true),
      },
      rating: {
        value: rating,
        unit: "分",
        label: "评分",
        delta: ratingDelta,
        deltaLabel: rating ? `${rating.toFixed(1)} / 5` : "暂无",
        tone: rating === 0 ? "neutral" : rating >= 4.5 ? "up" : rating < 4 ? "down" : "neutral",
      },
    },
    hourly,
    prepTimeouts,
    reviews: reviewRows,
    inventory,
    todos,
    channels,
    weekly,
  };
}

export function boardFlags(board: LiveBoard): string[] {
  const flags: string[] = [];
  if (board.kpis.revenue.tone === "down") flags.push("同时段营业额低于平时");
  else if (board.kpis.revenue.tone === "up") flags.push("同时段营业额好于平时");
  else flags.push("同时段营业额和平时差不多");
  flags.push(board.kpis.prep.tone === "down" ? "出餐节奏偏慢" : "出餐节奏还稳");
  if (board.prepTimeouts.length > 0) flags.push("有出餐超时单");
  if (board.reviews.some((row) => row.rating <= 3 && !row.replied)) flags.push("有未回复的差评");
  else flags.push("最近没有待回复的差评");
  if (board.inventory.some((row) => row.tone === "empty")) flags.push("有原料见底");
  else if (board.inventory.some((row) => row.tone === "low")) flags.push("有原料偏低");
  else flags.push("库存还够用");
  return flags;
}

export function ensureRevenueDay(world: World, merchantId: MerchantId, clock: number): World {
  const day = shanghaiClock(clock).dayKey;
  if (world.revenue.some((point) => point.merchantId === merchantId && point.day === day))
    return world;
  const previous = [...world.revenue].reverse().find((point) => point.merchantId === merchantId);
  const baseline = previous?.baseline ?? (merchantId === "night-bbq" ? 9000 : 4000);
  return {
    ...world,
    revenue: [...world.revenue, { merchantId, day, amount: 0, baseline }],
  };
}

export function hydrateWorld(world: World): World {
  return {
    reviews: world.reviews.map((review) => ({ ...review, replied: Boolean(review.replied) })),
    orders: world.orders.map((order) => ({
      ...order,
      channel: order.channel ?? inferChannel(order),
    })),
    skus: world.skus,
    revenue: world.revenue,
  };
}

function inferChannel(order: Order): OrderChannel {
  const token = order.id.length + order.dish.length;
  if (token % 5 === 0) return "groupbuy";
  if (token % 2 === 0) return "delivery";
  return "dine_in";
}

export function applyRestock(world: World, skuId: string, quantity: number): World {
  return {
    ...world,
    skus: world.skus.map((sku) =>
      sku.id === skuId
        ? { ...sku, quantity: sku.quantity + Math.max(1, Math.round(quantity)) }
        : sku,
    ),
  };
}

export function markReviewReplied(world: World, reviewId: string): World {
  return {
    ...world,
    reviews: world.reviews.map((review: Review) =>
      review.id === reviewId ? { ...review, replied: true } : review,
    ),
  };
}

export function lowThreshold(sku: Sku, units: number): boolean {
  return sku.listed && sku.quantity < units;
}
