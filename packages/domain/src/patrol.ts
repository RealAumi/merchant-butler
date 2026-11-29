import { merchantById } from "./merchants.ts";
import { shanghaiClock } from "./time.ts";
import type { Alert, AlertKind, DutyFile, MerchantId, Severity, Watch, World } from "./types.ts";

function severityForReview(rating: number): Severity {
  if (rating <= 2) return "P0";
  if (rating === 3) return "P1";
  return "P2";
}

function severityForPrep(minutes: number, threshold: number): Severity {
  if (minutes >= threshold + 10) return "P0";
  if (minutes > threshold) return "P1";
  return "P2";
}

export function patrolMerchant(
  world: World,
  merchantId: MerchantId,
  now: number,
  options?: { readonly duties?: DutyFile; readonly watches?: readonly Watch[] },
): Alert[] {
  const merchant = merchantById(merchantId);
  const duties = options?.duties ?? merchant.duties;
  const { thresholds } = duties;
  const alerts: Alert[] = [];
  const day = shanghaiClock(now).dayKey;

  for (const review of world.reviews) {
    if (review.merchantId !== merchantId) continue;
    if (review.rating > thresholds.badReviewRating) continue;
    if (now - review.at > 6 * 60 * 60 * 1000) continue;
    const severity = severityForReview(review.rating);
    alerts.push({
      id: `alert-${review.id}`,
      merchantId,
      kind: "bad_review",
      severity,
      fingerprint: `review:${review.id}`,
      at: review.at,
      title: `${review.rating} 星差评 · ${review.dish}`,
      detail: `${review.author}：${review.text}`,
      ...(severity === "P0"
        ? {
            suggestedAction: "reply_review" as const,
            actionPayload: {
              reviewId: review.id,
              draft: `王店已看到这条评价。${review.dish}今天没做好，我们补偿一张 20 元券，欢迎再来。`,
            },
          }
        : {}),
    });
  }

  for (const order of world.orders) {
    if (order.merchantId !== merchantId) continue;
    if (order.status === "cancelled") continue;
    if (order.prepMinutes <= thresholds.prepMinutes) continue;
    if (now - order.at > 4 * 60 * 60 * 1000) continue;
    const severity = severityForPrep(order.prepMinutes, thresholds.prepMinutes);
    alerts.push({
      id: `alert-${order.id}`,
      merchantId,
      kind: "prep_timeout",
      severity,
      fingerprint: `prep:${order.id}`,
      at: order.at,
      title: `${order.dish} 出餐 ${order.prepMinutes} 分钟`,
      detail: `承诺 ${order.promisedMinutes} 分钟，实际 ${order.prepMinutes} 分钟，状态 ${order.status}。`,
    });
  }

  for (const sku of world.skus) {
    if (sku.merchantId !== merchantId) continue;
    if (!sku.listed) continue;
    if (sku.quantity > 0 && sku.quantity >= thresholds.inventoryUnits) continue;
    const severity: Severity = sku.quantity <= 0 ? "P0" : "P1";
    alerts.push({
      id: `alert-stock-${sku.id}`,
      merchantId,
      kind: "low_inventory",
      severity,
      fingerprint: `stock:${sku.id}:${day}`,
      at: now,
      title: `${sku.name} 库存 ${sku.quantity}${sku.unit}`,
      detail: `阈值 ${thresholds.inventoryUnits}${sku.unit}，现价 ${sku.price} 元。`,
      ...(sku.quantity <= 0
        ? {
            suggestedAction: "delist_dish" as const,
            actionPayload: { skuId: sku.id, name: sku.name },
          }
        : {}),
    });
  }

  for (const point of world.revenue) {
    if (point.merchantId !== merchantId || point.day !== day) continue;
    if (point.baseline <= 0) continue;
    const dropPct = ((point.baseline - point.amount) / point.baseline) * 100;
    if (dropPct < thresholds.revenueDropPct / 2) continue;
    const severity: Severity = dropPct >= thresholds.revenueDropPct ? "P0" : "P1";
    alerts.push({
      id: `alert-revenue-${merchantId}-${day}`,
      merchantId,
      kind: "revenue_drop",
      severity,
      fingerprint: `revenue:${merchantId}:${day}`,
      at: now,
      title: `营业额比平时低 ${Math.round(dropPct)}%`,
      detail: `今天 ${point.amount} 元，平时约 ${point.baseline} 元。`,
      ...(severity === "P0"
        ? {
            suggestedAction: "issue_coupon" as const,
            actionPayload: { name: "回客 15 元券", amount: 15, stock: 40 },
          }
        : {}),
    });
  }

  for (const watch of options?.watches ?? []) {
    if (!watch.enabled) continue;
    if (watch.kind === "inventory") {
      for (const sku of world.skus) {
        if (sku.merchantId !== merchantId || !sku.listed) continue;
        if (watch.target && !sku.name.includes(watch.target)) continue;
        if (sku.quantity >= watch.threshold) continue;
        alerts.push({
          id: `alert-watch-${watch.id}-${sku.id}`,
          merchantId,
          kind: "low_inventory",
          severity: sku.quantity <= 0 ? "P0" : "P1",
          fingerprint: `watch:${watch.id}:${sku.id}:${shanghaiClock(now).dayKey}`,
          at: now,
          title: `${sku.name} 库存 ${sku.quantity}${sku.unit}`,
          detail: `${watch.label}：阈值 ${watch.threshold}${sku.unit}。`,
        });
      }
    }
    if (watch.kind === "reviews") {
      const recent = world.reviews.filter(
        (review) =>
          review.merchantId === merchantId &&
          review.rating <= 2 &&
          now - review.at <= 6 * 60 * 60 * 1000,
      );
      if (recent.length >= Math.max(1, watch.threshold)) {
        const review = recent[recent.length - 1]!;
        alerts.push({
          id: `alert-watch-${watch.id}-${review.id}`,
          merchantId,
          kind: "bad_review",
          severity: "P0",
          fingerprint: `watch:${watch.id}:${review.id}`,
          at: review.at,
          title: `${review.rating} 星差评 · ${review.dish}`,
          detail: `${watch.label}：${review.author}：${review.text}`,
        });
      }
    }
    if (watch.kind === "prep") {
      for (const order of world.orders) {
        if (order.merchantId !== merchantId || order.status === "cancelled") continue;
        if (order.prepMinutes <= watch.threshold) continue;
        alerts.push({
          id: `alert-watch-${watch.id}-${order.id}`,
          merchantId,
          kind: "prep_timeout",
          severity: "P0",
          fingerprint: `watch:${watch.id}:${order.id}`,
          at: order.at,
          title: `${order.dish} 出餐 ${order.prepMinutes} 分钟`,
          detail: `${watch.label}：阈值 ${watch.threshold} 分钟。`,
        });
      }
    }
    if (watch.kind === "revenue") {
      const day = shanghaiClock(now).dayKey;
      const point = world.revenue.find(
        (item) => item.merchantId === merchantId && item.day === day,
      );
      if (point && point.baseline > 0) {
        const dropPct = ((point.baseline - point.amount) / point.baseline) * 100;
        if (dropPct >= watch.threshold) {
          alerts.push({
            id: `alert-watch-${watch.id}-${day}`,
            merchantId,
            kind: "revenue_drop",
            severity: "P0",
            fingerprint: `watch:${watch.id}:${day}`,
            at: now,
            title: `营业额比平时低 ${Math.round(dropPct)}%`,
            detail: `${watch.label}：今天 ${point.amount} 元，平时约 ${point.baseline} 元。`,
          });
        }
      }
    }
  }

  const seen = new Set<string>();
  const unique: Alert[] = [];
  for (const alert of alerts.sort((a, b) => a.at - b.at)) {
    const topic = `${alert.kind}:${alert.title}`;
    if (seen.has(alert.fingerprint) || seen.has(topic)) continue;
    seen.add(alert.fingerprint);
    seen.add(topic);
    unique.push(alert);
  }
  return unique;
}

export function concernOf(kind: AlertKind): "reviews" | "prep" | "inventory" | "revenue" {
  switch (kind) {
    case "bad_review":
      return "reviews";
    case "prep_timeout":
      return "prep";
    case "low_inventory":
      return "inventory";
    case "revenue_drop":
      return "revenue";
    default: {
      const _never: never = kind;
      return _never;
    }
  }
}
