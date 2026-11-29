import { MERCHANTS } from "./merchants.ts";
import { periodShare } from "./artifacts.ts";
import { shanghaiClock } from "./time.ts";
import type {
  DutyFile,
  MerchantId,
  Order,
  OrderChannel,
  RevenuePoint,
  Review,
  ScenarioId,
  Sku,
  TimeWindow,
  World,
} from "./types.ts";

function atHoursBefore(now: number, hours: number): number {
  return now - hours * 60 * 60 * 1000;
}

function atHour(now: number, hour: number, minute: number): number {
  const clock = shanghaiClock(now);
  return now - (clock.minutesOfDay - (hour * 60 + minute)) * 60_000;
}

function hash(seed: string): number {
  let n = 2166136261;
  for (let i = 0; i < seed.length; i += 1) n = Math.imul(n ^ seed.charCodeAt(i), 16777619);
  return Math.abs(n);
}

function channelOf(seed: string): OrderChannel {
  const roll = hash(seed) % 10;
  if (roll < 5) return "delivery";
  if (roll < 8) return "dine_in";
  return "groupbuy";
}

function dishOf(id: MerchantId, seed: string): string {
  const choices =
    id === "jiangnan"
      ? ["响油鳝糊", "龙井虾仁", "清蒸鲈鱼"]
      : id === "night-bbq"
        ? ["羊肉串", "烤茄子", "烤生蚝"]
        : ["红烧牛肉面", "番茄鸡蛋面", "葱油拌面"];
  return choices[hash(seed) % choices.length]!;
}

export function seedWorld(now: number): World {
  const day = shanghaiClock(now).dayKey;
  const reviews: Review[] = [];
  const orders: Order[] = [];
  const skus: Sku[] = [];
  const revenue: RevenuePoint[] = [];

  for (const merchant of MERCHANTS) {
    reviews.push({
      id: `${merchant.id}-r-seed`,
      merchantId: merchant.id,
      author: "路过的食客",
      rating: 5,
      text: "熟客，味道稳。",
      dish:
        merchant.id === "night-bbq"
          ? "羊肉串"
          : merchant.id === "jiangnan"
            ? "响油鳝糊"
            : "红烧牛肉面",
      at: atHoursBefore(now, 5),
      replied: false,
    });
    orders.push({
      id: `${merchant.id}-o-seed`,
      merchantId: merchant.id,
      dish:
        merchant.id === "jiangnan"
          ? "龙井虾仁"
          : merchant.id === "night-bbq"
            ? "烤茄子"
            : "番茄鸡蛋面",
      prepMinutes: 8,
      promisedMinutes: 15,
      status: "served",
      total: merchant.id === "night-bbq" ? 128 : 42,
      at: atHoursBefore(now, 2),
      channel: "dine_in",
    });
    const stock =
      merchant.id === "wang-noodle"
        ? [
            ["broth", "牛骨汤底", 20, 36],
            ["noodle", "手擀碱面", 40, 8],
          ]
        : merchant.id === "jiangnan"
          ? [
              ["eel", "响油鳝丝", 12, 68],
              ["shrimp", "河虾仁", 18, 58],
            ]
          : [
              ["lamb", "羊肉串", 80, 6],
              ["charcoal", "果木炭", 30, 40],
            ];
    for (const [id, name, quantity, price] of stock) {
      skus.push({
        id: `${merchant.id}-${id}`,
        merchantId: merchant.id,
        name: String(name),
        unit: merchant.id === "night-bbq" && id === "lamb" ? "串" : "份",
        quantity: Number(quantity),
        price: Number(price),
        listed: true,
      });
    }
    revenue.push({
      merchantId: merchant.id,
      day,
      amount: merchant.id === "night-bbq" ? 8600 : 4200,
      baseline: merchant.id === "night-bbq" ? 9000 : 4000,
    });
  }

  return { reviews, orders, skus, revenue };
}

/** Richer living history for the desk and live boards. Scenario tests keep using seedWorld. */
export function enrichWorld(base: World, now: number): World {
  const clock = shanghaiClock(now);
  const openHour = 10;
  const lastHour = Math.max(openHour, Math.min(22, clock.hour));
  const orders: Order[] = [...base.orders];
  const revenue: RevenuePoint[] = [];
  for (const merchant of MERCHANTS) {
    const baseline = merchant.id === "night-bbq" ? 9000 : 4000;
    let todayAmount = merchant.id === "night-bbq" ? 8600 : 4200;
    for (let hour = openHour; hour <= lastHour; hour += 1) {
      const count = 2 + (hash(`${merchant.id}:${hour}`) % 4);
      for (let i = 0; i < count; i += 1) {
        const token = `${merchant.id}:${hour}:${i}`;
        const total =
          merchant.id === "night-bbq" ? 68 + (hash(token) % 80) : 28 + (hash(token) % 30);
        todayAmount += total;
        orders.push({
          id: `${merchant.id}-o-${hour}-${i}`,
          merchantId: merchant.id,
          dish: dishOf(merchant.id, token),
          prepMinutes: 7 + (hash(`${token}-p`) % 7),
          promisedMinutes: 15,
          status: "served",
          total,
          at: atHour(now, hour, (i * 11 + 7) % 55),
          channel: channelOf(token),
        });
      }
    }
    for (let offset = 6; offset >= 0; offset -= 1) {
      const at = now - offset * 24 * 60 * 60 * 1000;
      const key = shanghaiClock(at).dayKey;
      const wobble = ((hash(`${merchant.id}:${key}`) % 21) - 8) / 100;
      const amount = offset === 0 ? todayAmount : Math.round(baseline * (1 + wobble));
      revenue.push({ merchantId: merchant.id, day: key, amount, baseline });
    }
  }
  return { ...base, orders, revenue };
}

function minutesOfWindow(hhmm: string): number {
  const [hour, minute] = hhmm.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

function inDutyWindows(mins: number, windows: readonly TimeWindow[]): boolean {
  const clock = ((mins % (24 * 60)) + 24 * 60) % (24 * 60);
  return windows.some((window) => {
    const start = minutesOfWindow(window.start);
    const end = minutesOfWindow(window.end);
    if (end <= start) return clock >= start || clock < end;
    return clock >= start && clock < end;
  });
}

function hoursThroughNow(clock: number, duties: DutyFile): number[] {
  const now = shanghaiClock(clock).minutesOfDay;
  const hours: number[] = [];
  for (let step = 0; step < 18; step += 1) {
    const mins = now - step * 60;
    const adj = mins >= 0 ? mins : mins + 24 * 60;
    const hour = Math.floor(adj / 60) % 24;
    if (
      !inDutyWindows(adj, duties.businessHours) &&
      !inDutyWindows(hour * 60 + 30, duties.businessHours)
    ) {
      if (step === 0) continue;
      break;
    }
    if (!hours.includes(hour)) hours.unshift(hour);
  }
  return hours;
}

function atSessionHour(now: number, hour: number, minute: number): number {
  const target = hour * 60 + minute;
  const current = shanghaiClock(now).minutesOfDay;
  let delta = current - target;
  if (delta < 0) delta += 24 * 60;
  return now - delta * 60_000;
}

/** Fill a typical intra-day shape up to the current clock so a new day is comparable to 同时段. */
export function fillMissingHours(world: World, merchantId: MerchantId, clock: number): World {
  const merchant = MERCHANTS.find((item) => item.id === merchantId);
  if (merchant === undefined) return world;
  const hours = hoursThroughNow(clock, merchant.duties);
  if (hours.length === 0) return world;
  const day = shanghaiClock(clock).dayKey;
  const existing = new Set(
    world.orders
      .filter((order) => order.merchantId === merchantId && shanghaiClock(order.at).dayKey === day)
      .map((order) => shanghaiClock(order.at).hour),
  );
  // After midnight in an overnight session, late-evening hours belong to yesterday's dayKey
  // if atSessionHour points before midnight — include those hours' orders too when checking.
  const orders: Order[] = [...world.orders];
  const already = orders
    .filter((order) => order.merchantId === merchantId && shanghaiClock(order.at).dayKey === day)
    .reduce((sum, order) => sum + order.total, 0);
  const dailyBaseline = merchantId === "night-bbq" ? 9000 : 4000;
  const wobble = 1 + ((hash(`${merchantId}:${day}:pace`) % 17) - 8) / 100;
  let remaining = Math.max(
    0,
    Math.round(dailyBaseline * periodShare(clock, merchant.duties) * wobble) - already,
  );
  const emptyHours = hours.filter((hour) => !existing.has(hour));
  const weightOf = (hour: number) =>
    inDutyWindows(hour * 60 + 30, merchant.duties.peakHours) ||
    inDutyWindows(hour * 60, merchant.duties.peakHours)
      ? 3
      : 1;
  const totalWeight = emptyHours.reduce((sum, hour) => sum + weightOf(hour), 0) || 1;
  emptyHours.forEach((hour, index) => {
    const slice =
      index === emptyHours.length - 1
        ? remaining
        : Math.round((remaining * weightOf(hour)) / totalWeight);
    remaining = Math.max(0, remaining - slice);
    const ticket = merchantId === "night-bbq" ? 88 : 42;
    const count = Math.max(1, Math.round(slice / ticket));
    let left = slice;
    for (let slot = 0; slot < count; slot += 1) {
      const token = `${merchantId}:fill:${day}:${hour}:${slot}`;
      const total =
        slot === count - 1
          ? Math.max(ticket - 10, left)
          : Math.min(left, ticket + (hash(token) % 12) - 4);
      left -= total;
      const at = atSessionHour(clock, hour, (slot * 11 + 7) % 55);
      orders.push({
        id: `${merchantId}-fill-${day}-${hour}-${slot}`,
        merchantId,
        dish: dishOf(merchantId, token),
        prepMinutes: 7 + (hash(`${token}-p`) % 7),
        promisedMinutes: 15,
        status: "served",
        total,
        at,
        channel: channelOf(token),
      });
    }
  });
  const todayAmount = orders
    .filter((order) => order.merchantId === merchantId && shanghaiClock(order.at).dayKey === day)
    .reduce((sum, order) => sum + order.total, 0);
  const hasDay = world.revenue.some(
    (point) => point.merchantId === merchantId && point.day === day,
  );
  const baseline = merchantId === "night-bbq" ? 9000 : 4000;
  const revenue = hasDay
    ? world.revenue.map((point) =>
        point.merchantId === merchantId && point.day === day
          ? { ...point, amount: todayAmount }
          : point,
      )
    : [...world.revenue, { merchantId, day, amount: todayAmount, baseline }];
  return { ...world, orders, revenue };
}

export interface ScenarioResult {
  readonly world: World;
  readonly clock: number;
  readonly headline: string;
}

/** Fixed demo clocks (Asia/Shanghai wall time on 2026-11-29). */
export function scenarioClock(id: ScenarioId): number {
  switch (id) {
    case "review_wave":
      return Date.parse("2026-11-29T03:10:00.000Z"); // 11:10
    case "prep_rush":
      return Date.parse("2026-11-29T04:00:00.000Z"); // 12:00
    case "inventory_crunch":
      return Date.parse("2026-11-29T07:40:00.000Z"); // 15:40
    case "revenue_drop":
      return Date.parse("2026-11-29T13:40:00.000Z"); // 21:40
    default: {
      const _never: never = id;
      return _never;
    }
  }
}

function pushReview(world: World, review: Review): World {
  return { ...world, reviews: [...world.reviews, review] };
}

function withOrders(world: World, extra: readonly Order[]): World {
  return { ...world, orders: [...world.orders, ...extra] };
}

function zeroSku(world: World, merchantId: MerchantId, nameIncludes: string): World {
  return {
    ...world,
    skus: world.skus.map((sku) =>
      sku.merchantId === merchantId && sku.name.includes(nameIncludes)
        ? { ...sku, quantity: 0 }
        : sku,
    ),
  };
}

function dropRevenue(
  world: World,
  merchantId: MerchantId,
  day: string,
  amount: number,
  baseline: number,
): World {
  const rest = world.revenue.filter(
    (point) => !(point.merchantId === merchantId && point.day === day),
  );
  return { ...world, revenue: [...rest, { merchantId, day, amount, baseline }] };
}

export function applyScenario(base: World, id: ScenarioId): ScenarioResult {
  const clock = scenarioClock(id);
  const day = shanghaiClock(clock).dayKey;
  switch (id) {
    case "review_wave": {
      let world = base;
      const texts: ReadonlyArray<readonly [MerchantId, string, string]> = [
        ["wang-noodle", "面是凉的，汤也没味。", "红烧牛肉面"],
        ["wang-noodle", "等了四十分钟，牛肉就两块。", "红烧牛肉面"],
        ["jiangnan", "鳝糊上得太慢，油已经凝了。", "响油鳝糊"],
        ["night-bbq", "串是凉的，炭火味没有。", "羊肉串"],
      ];
      texts.forEach(([merchantId, text, dish], index) => {
        world = pushReview(world, {
          id: `scenario-review-${index}`,
          merchantId,
          author: `食客${index + 1}`,
          rating: 1,
          text,
          dish,
          at: clock - (index + 1) * 60_000,
          replied: false,
        });
      });
      return { world, clock, headline: "差评潮：三家店同时涌进一星评价" };
    }
    case "prep_rush": {
      const slow: Order[] = MERCHANTS.map((merchant) => ({
        id: `scenario-prep-${merchant.id}`,
        merchantId: merchant.id,
        dish:
          merchant.id === "jiangnan"
            ? "响油鳝糊"
            : merchant.id === "night-bbq"
              ? "烤生蚝"
              : "红烧牛肉面",
        prepMinutes: merchant.id === "jiangnan" ? 27 : 16,
        promisedMinutes: 12,
        status: "cooking" as const,
        total: 86,
        at: clock - 20 * 60_000,
        channel: "dine_in" as const,
      }));
      return { world: withOrders(base, slow), clock, headline: "午高峰出餐超时：后厨堆单" };
    }
    case "inventory_crunch": {
      let world = base;
      world = zeroSku(world, "wang-noodle", "牛骨汤");
      world = zeroSku(world, "night-bbq", "果木炭");
      world = zeroSku(world, "jiangnan", "河虾仁");
      return { world, clock, headline: "库存告急：关键原料见底" };
    }
    case "revenue_drop": {
      let world = base;
      for (const merchant of MERCHANTS) {
        const baseline = merchant.id === "night-bbq" ? 9000 : 4000;
        const amount = merchant.id === "night-bbq" ? 4800 : 3900;
        world = dropRevenue(world, merchant.id, day, amount, baseline);
      }
      return { world, clock, headline: "营业额骤降：夜市只有平时一半" };
    }
    default: {
      const _never: never = id;
      return _never;
    }
  }
}

export const SCENARIO_IDS: readonly ScenarioId[] = [
  "review_wave",
  "prep_rush",
  "inventory_crunch",
  "revenue_drop",
];
