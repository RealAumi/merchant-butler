import { bool, num, obj, str } from "@earendil-works/pi-schema";
import {
  defineExtension,
  defineSignal,
  defineTool,
  hook,
  section,
  ToolTask,
  type AnyTask,
  type Context,
  type HookApi,
  type JsonObject,
  type ToolHookCall,
} from "@earendil-works/pi-durable";
import {
  applySideEffect,
  idempotencyKey,
  isGatedAction,
  type GatedAction,
  type MerchantId,
  type SideEffectRequest,
} from "@butler/domain";
import { asState, ButlerDoc, writeState, type ButlerState } from "./state.ts";

const HOUR = 60 * 60 * 1000;

export const Approval = defineSignal({
  name: "butler.approval",
  version: 1,
  schema: obj({ allow: bool() }),
});

export const Injected = defineSignal({
  name: "butler.injected",
  version: 1,
  schema: obj({ reason: str() }),
});

const GATED = new Set<GatedAction>(["reply_review", "change_price", "delist_dish", "issue_coupon"]);

function text(value: string) {
  return { output: [{ type: "text" as const, text: value }] };
}

interface DocReader {
  readonly conversationId: string;
  snapshot(token: typeof ButlerDoc, id: string, context: Context): Promise<unknown>;
}

async function load(api: DocReader, context: Context): Promise<ButlerState | undefined> {
  const raw = await api.snapshot(ButlerDoc, api.conversationId, context);
  return asState(raw as JsonObject | undefined);
}

function linesOf(title: string, rows: readonly string[]): string {
  if (rows.length === 0) return `${title}\n没有要报的。`;
  return `${title}\n${rows.join("\n")}`;
}

export function createButlerExtension(merchantId: MerchantId, tasks: readonly AnyTask[] = []) {
  const queryOrders = defineTool({
    name: "query_orders",
    description: "List recent orders for this merchant.",
    parameters: obj({}),
    replay: "safe",
    execute: async (_args, api, context) => {
      const state = await load(api, context);
      const orders = (state?.world.orders ?? []).filter((order) => order.merchantId === merchantId).slice(-8);
      return text(linesOf("最近的订单", orders.map((order) => `${order.dish} ${order.total} 元，出餐 ${order.prepMinutes} 分钟`)));
    },
  });

  const queryPrep = defineTool({
    name: "query_prep",
    description: "List orders that missed the prep promise.",
    parameters: obj({}),
    replay: "safe",
    execute: async (_args, api, context) => {
      const state = await load(api, context);
      const slow = (state?.world.orders ?? []).filter(
        (order) => order.merchantId === merchantId && order.prepMinutes > order.promisedMinutes,
      );
      return text(linesOf("出餐超时", slow.map((order) => `${order.dish} 用了 ${order.prepMinutes} 分钟，承诺 ${order.promisedMinutes}`)));
    },
  });

  const queryReviews = defineTool({
    name: "query_reviews",
    description: "List recent reviews.",
    parameters: obj({}),
    replay: "safe",
    execute: async (_args, api, context) => {
      const state = await load(api, context);
      const reviews = (state?.world.reviews ?? []).filter((review) => review.merchantId === merchantId).slice(-8);
      return text(linesOf("评价", reviews.map((review) => `${review.rating} 星 ${review.dish}：${review.text}`)));
    },
  });

  const queryInventory = defineTool({
    name: "query_inventory",
    description: "List stock that is low.",
    parameters: obj({}),
    replay: "safe",
    execute: async (_args, api, context) => {
      const state = await load(api, context);
      const skus = (state?.world.skus ?? []).filter((sku) => sku.merchantId === merchantId);
      return text(linesOf("库存", skus.map((sku) => `${sku.name} ${sku.quantity}${sku.unit}，${sku.listed ? "在售" : "已下架"}，${sku.price} 元`)));
    },
  });

  const queryRevenue = defineTool({
    name: "query_revenue",
    description: "Show today's revenue against the usual day.",
    parameters: obj({}),
    replay: "safe",
    execute: async (_args, api, context) => {
      const state = await load(api, context);
      const point = (state?.world.revenue ?? []).find((item) => item.merchantId === merchantId);
      if (point === undefined) return text("今天还没有营业额。");
      return text(`今天 ${point.amount} 元，平时大约 ${point.baseline} 元。`);
    },
  });

  const saveMemory = defineTool({
    name: "save_memory",
    description: "Remember a fact the boss just said.",
    parameters: obj({ text: str() }),
    replay: "safe",
    execute: async (args, api, context) => {
      const state = await load(api, context);
      if (state === undefined) return text("店档还没准备好。");
      const fact = { id: `learned-${state.memory.length + 1}`, text: args.text, source: "learned" as const, at: state.clock };
      const next = { ...state, memory: [...state.memory, fact] };
      await commitState(api, context, next);
      return text(`记下了：${args.text}`);
    },
  });

  const replyReview = gatedTool(merchantId, "reply_review", "Reply to a review after the boss approves.", obj({
    reviewId: str(),
    draft: str(),
  }));
  const changePrice = gatedTool(merchantId, "change_price", "Change a dish price after the boss approves.", obj({
    skuId: str(),
    name: str(),
    price: num(),
  }));
  const delistDish = gatedTool(merchantId, "delist_dish", "Delist a dish after the boss approves.", obj({
    skuId: str(),
    name: str(),
  }));
  const issueCoupon = gatedTool(merchantId, "issue_coupon", "Issue a coupon batch after the boss approves.", obj({
    name: str(),
    amount: num(),
    stock: num(),
  }));

  return defineExtension({
    name: "butler",
    tools: [queryOrders, queryPrep, queryReviews, queryInventory, queryRevenue, saveMemory, replyReview, changePrice, delistDish, issueCoupon],
    sections: [
      section("butler", async (input, context) => {
        const state = asState((await input.read.snapshot(ButlerDoc, input.conversationId, context)) as JsonObject | undefined);
        if (state === undefined) return "你是餐饮商户管家。用中文，短句。只使用业务工具。";
        const facts = state.memory.map((fact) => fact.text).join("；");
        return `你是${merchantId}的店里管家。用中文短句跟老板说话。只使用业务工具，不要碰 shell 或文件。职责：${state.duties.concerns.join("、")}。老板交代：${facts}`;
      }),
    ],
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => gate(call, api, context),
      }),
    ],
    tasks: [...tasks],
  });
}

function gatedTool<P extends object>(
  merchantId: MerchantId,
  name: GatedAction,
  description: string,
  parameters: P,
) {
  return defineTool({
    name,
    description,
    parameters,
    replay: "safe",
    execute: async (args, api, context) => {
      const state = await load(api, context);
      if (state === undefined) return text("店档还没准备好。");
      const key = idempotencyKey(merchantId, String(api.taskId), api.callId);
      const request: SideEffectRequest = {
        key,
        merchantId,
        action: name,
        payload: args as Readonly<Record<string, string | number | boolean>>,
      };
      const applied = applySideEffect(state.effects, request, state.clock);
      let world = state.world;
      if (!applied.receipt.duplicate) world = mutateWorld(world, name, request.payload);
      await commitState(api, context, { ...state, effects: applied.log, world });
      const suffix = applied.receipt.duplicate ? "（重复请求已忽略）" : "";
      return text(`${applied.receipt.summary}${suffix}`);
    },
  });
}

function mutateWorld(world: ButlerState["world"], action: GatedAction, payload: Readonly<Record<string, string | number | boolean>>) {
  switch (action) {
    case "reply_review":
      return world;
    case "change_price":
      return {
        ...world,
        skus: world.skus.map((sku) => sku.id === payload.skuId ? { ...sku, price: Number(payload.price) } : sku),
      };
    case "delist_dish":
      return {
        ...world,
        skus: world.skus.map((sku) => sku.id === payload.skuId ? { ...sku, listed: false } : sku),
      };
    case "issue_coupon":
      return world;
    default: {
      const _never: never = action;
      return _never;
    }
  }
}

async function commitState(
  api: { readonly conversationId: string; commit: (change: (tx: TxLike) => Promise<unknown>, context: Context) => Promise<unknown> },
  context: Context,
  next: ButlerState,
): Promise<void> {
  await api.commit(async (tx) => {
    const doc = await tx.doc(ButlerDoc, api.conversationId);
    writeState(doc, next);
  }, context);
}

async function gate(call: ToolHookCall, api: HookApi, context: Context) {
  if (!isGatedAction(call.name) || !GATED.has(call.name)) return undefined;
  const key = call.id;
  const state = await api.readSignal(Approval, key, context);
  const until = await api.memo(`butler.approval.${key}`, api.now() + 6 * HOUR, context);
  if (state === undefined) return { sleep: { signals: [Approval.key(key)], until } };
  if (state.kind === "expired") return { block: "超过 6 小时没人批，这一步取消了" };
  return state.value.allow ? undefined : { block: "老板拒绝了这一步" };
}
