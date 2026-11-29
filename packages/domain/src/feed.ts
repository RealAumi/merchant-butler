import { shanghaiClock } from "./time.ts";
import { ensureRevenueDay } from "./artifacts.ts";
import { fillMissingHours } from "./world.ts";
import type { DevEvent, MerchantId, Order, OrderChannel, Review, Sku, World } from "./types.ts";

const AUTHORS = ["路过的食客", "回头客", "外卖单", "邻桌的客人", "团购客"] as const;
const GOOD = ["味道稳，还会再来。", "出得快，汤也热。", "分量够，服务也到位。"] as const;
const BAD = ["等太久了，菜都凉了。", "味道一般，和上次差很多。", "有点咸，而且上菜慢。"] as const;

function dishOf(id: MerchantId): string {
  if (id === "jiangnan") return "响油鳝糊";
  if (id === "night-bbq") return "羊肉串";
  return "红烧牛肉面";
}

function channelOf(seed: string): OrderChannel {
  const roll = hash(seed) % 10;
  if (roll < 5) return "delivery";
  if (roll < 8) return "dine_in";
  return "groupbuy";
}

function hash(seed: string): number {
  let n = 2166136261;
  for (let i = 0; i < seed.length; i += 1) n = Math.imul(n ^ seed.charCodeAt(i), 16777619);
  return Math.abs(n);
}

function pick<T>(items: readonly T[], seed: string): T {
  return items[hash(seed) % items.length]!;
}

export function tickWorld(world: World, merchantId: MerchantId, clock: number, steps = 1): World {
  let next = fillMissingHours(ensureRevenueDay(world, merchantId, clock), merchantId, clock);
  for (let step = 0; step < steps; step += 1) {
    const token = `${merchantId}:${clock}:${step}`;
    const roll = hash(token) % 10;
    const orders: Order[] = [...next.orders];
    orders.push({
      id: `live-${merchantId}-${clock}-${step}`,
      merchantId,
      dish: dishOf(merchantId),
      prepMinutes: 8 + (roll % 6),
      promisedMinutes: 15,
      status: "served",
      total: merchantId === "night-bbq" ? 86 : 42,
      at: clock - 3 * 60_000,
      channel: channelOf(token),
    });
    let skus: Sku[] = next.skus.map((sku) => {
      if (sku.merchantId !== merchantId || !sku.listed) return sku;
      if (roll >= 7 && sku.quantity > 0) return { ...sku, quantity: Math.max(0, sku.quantity - 1) };
      return sku;
    });
    const reviews: Review[] = [...next.reviews];
    if (roll === 0) {
      reviews.push({
        id: `live-review-${merchantId}-${clock}-${step}`,
        merchantId,
        author: pick(AUTHORS, token),
        rating: 5,
        text: pick(GOOD, `${token}-g`),
        dish: dishOf(merchantId),
        at: clock,
        replied: false,
      });
    }
    const day = shanghaiClock(clock).dayKey;
    const revenue = next.revenue.map((point) =>
      point.merchantId === merchantId && point.day === day
        ? { ...point, amount: point.amount + (merchantId === "night-bbq" ? 86 : 42) }
        : point,
    );
    next = { orders, reviews, skus, revenue };
  }
  return next;
}

export function injectDevEvent(
  world: World,
  merchantId: MerchantId,
  clock: number,
  event: DevEvent,
): World {
  const dish = dishOf(merchantId);
  if (event === "bad_review") {
    const review: Review = {
      id: `dev-review-${merchantId}-${clock}`,
      merchantId,
      author: "现场食客",
      rating: 1,
      text: BAD[hash(String(clock)) % BAD.length]!,
      dish,
      at: clock - 60_000,
      replied: false,
    };
    return { ...world, reviews: [...world.reviews, review] };
  }
  if (event === "prep_delay") {
    const order: Order = {
      id: `dev-prep-${merchantId}-${clock}`,
      merchantId,
      dish,
      prepMinutes: merchantId === "jiangnan" ? 27 : 22,
      promisedMinutes: 12,
      status: "cooking",
      total: 86,
      at: clock - 20 * 60_000,
      channel: "dine_in",
    };
    return { ...world, orders: [...world.orders, order] };
  }
  if (event === "low_stock") {
    const target =
      merchantId === "wang-noodle" ? "牛骨汤" : merchantId === "night-bbq" ? "果木炭" : "河虾仁";
    return {
      ...world,
      skus: world.skus.map((sku) =>
        sku.merchantId === merchantId && sku.name.includes(target) ? { ...sku, quantity: 0 } : sku,
      ),
    };
  }
  const day = shanghaiClock(clock).dayKey;
  const baseline = merchantId === "night-bbq" ? 9000 : 4000;
  const amount = merchantId === "night-bbq" ? 4800 : 2400;
  const rest = world.revenue.filter(
    (point) => !(point.merchantId === merchantId && point.day === day),
  );
  return { ...world, revenue: [...rest, { merchantId, day, amount, baseline }] };
}

export const DEV_EVENTS: readonly { readonly id: DevEvent; readonly label: string }[] = [
  { id: "bad_review", label: "刚到一条差评" },
  { id: "prep_delay", label: "有一单出餐超时" },
  { id: "low_stock", label: "关键原料见底" },
  { id: "revenue_drop", label: "营业额明显下滑" },
];
