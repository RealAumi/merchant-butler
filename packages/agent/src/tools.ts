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
  type Routine,
  type SideEffectRequest,
  type Watch,
  type WatchKind,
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
      const orders = (state?.world.orders ?? [])
        .filter((order) => order.merchantId === merchantId)
        .slice(-8);
      return text(
        linesOf(
          "最近的订单",
          orders.map((order) => `${order.dish} ${order.total} 元，出餐 ${order.prepMinutes} 分钟`),
        ),
      );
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
      return text(
        linesOf(
          "出餐超时",
          slow.map(
            (order) =>
              `${order.dish} 用了 ${order.prepMinutes} 分钟，承诺 ${order.promisedMinutes}`,
          ),
        ),
      );
    },
  });

  const queryReviews = defineTool({
    name: "query_reviews",
    description: "List recent reviews.",
    parameters: obj({}),
    replay: "safe",
    execute: async (_args, api, context) => {
      const state = await load(api, context);
      const reviews = (state?.world.reviews ?? [])
        .filter((review) => review.merchantId === merchantId)
        .slice(-8);
      return text(
        linesOf(
          "评价",
          reviews.map((review) => `${review.rating} 星 ${review.dish}：${review.text}`),
        ),
      );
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
      return text(
        linesOf(
          "库存",
          skus.map(
            (sku) =>
              `${sku.name} ${sku.quantity}${sku.unit}，${sku.listed ? "在售" : "已下架"}，${sku.price} 元`,
          ),
        ),
      );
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
      const fact = {
        id: `learned-${state.memory.length + 1}`,
        text: args.text,
        source: "learned" as const,
        at: state.clock,
      };
      const next = { ...state, memory: [...state.memory, fact] };
      await commitState(api, context, next);
      return text(`记下了：${args.text}`);
    },
  });

  const replyReview = gatedTool(
    merchantId,
    "reply_review",
    "Reply to a review after the boss approves.",
    obj({
      reviewId: str(),
      draft: str(),
    }),
  );
  const changePrice = gatedTool(
    merchantId,
    "change_price",
    "Change a dish price after the boss approves.",
    obj({
      skuId: str(),
      name: str(),
      price: num(),
    }),
  );
  const delistDish = gatedTool(
    merchantId,
    "delist_dish",
    "Delist a dish after the boss approves.",
    obj({
      skuId: str(),
      name: str(),
    }),
  );
  const issueCoupon = gatedTool(
    merchantId,
    "issue_coupon",
    "Issue a coupon batch after the boss approves.",
    obj({
      name: str(),
      amount: num(),
      stock: num(),
    }),
  );

  const createRoutine = defineTool({
    name: "create_routine",
    description:
      "Create or update a daily brief or patrol routine at a Shanghai time, e.g. every morning at 09:00.",
    parameters: obj({ label: str(), time: str(), kind: str() }),
    replay: "safe",
    execute: async (args, api, context) => {
      const state = await load(api, context);
      if (state === undefined) return text("店档还没准备好。");
      const kind = args.kind === "patrol" ? "patrol" : "daily_brief";
      const routine: Routine = {
        id: `routine-${state.routines.length + 1}-${state.clock}`,
        label: args.label,
        kind,
        time: args.time,
        enabled: true,
      };
      await commitState(api, context, { ...state, routines: [...state.routines, routine] });
      return text(`已安排「${routine.label}」，每天 ${routine.time}（上海时间）执行。`);
    },
  });

  const setRoutine = defineTool({
    name: "set_routine",
    description: "Pause, resume, or retune an existing routine by id or label.",
    parameters: obj({ id: str(), enabled: bool(), time: str(), label: str() }),
    replay: "safe",
    execute: async (args, api, context) => {
      const state = await load(api, context);
      if (state === undefined) return text("店档还没准备好。");
      const routines = state.routines.map((routine) => {
        if (routine.id !== args.id && routine.label !== args.id && routine.label !== args.label)
          return routine;
        return {
          ...routine,
          enabled: args.enabled,
          time: args.time || routine.time,
          label: args.label || routine.label,
        };
      });
      await commitState(api, context, { ...state, routines });
      return text("例行任务已更新。");
    },
  });

  const createWatch = defineTool({
    name: "create_watch",
    description:
      "Watch inventory, reviews, prep time, or revenue and remind the boss when a threshold is crossed. Example: broth below 8 portions.",
    parameters: obj({ label: str(), kind: str(), threshold: num(), target: str() }),
    replay: "safe",
    execute: async (args, api, context) => {
      const state = await load(api, context);
      if (state === undefined) return text("店档还没准备好。");
      const allowed: readonly WatchKind[] = ["inventory", "reviews", "prep", "revenue"];
      const kind = (
        allowed.includes(args.kind as WatchKind) ? args.kind : "inventory"
      ) as WatchKind;
      const watch: Watch = {
        id: `watch-${state.watches.length + 1}-${state.clock}`,
        label: args.label,
        kind,
        target: args.target?.trim() ? args.target.trim() : null,
        threshold: Number(args.threshold),
        enabled: true,
        createdAt: state.clock,
      };
      await commitState(api, context, { ...state, watches: [...state.watches, watch] });
      const target = watch.target ? `（关注 ${watch.target}）` : "";
      return text(
        `已设置监控「${watch.label}」${target}，阈值 ${watch.threshold}。一触发我就按打扰偏好提醒你。`,
      );
    },
  });

  const deleteMemory = defineTool({
    name: "delete_memory",
    description: "Forget a remembered fact by id or by matching text.",
    parameters: obj({ id: str(), text: str() }),
    replay: "safe",
    execute: async (args, api, context) => {
      const state = await load(api, context);
      if (state === undefined) return text("店档还没准备好。");
      const needle = (args.text ?? "").trim();
      const memory = state.memory.filter(
        (fact) => fact.id !== args.id && (needle === "" || !fact.text.includes(needle)),
      );
      await commitState(api, context, { ...state, memory });
      return text("这条记忆已删掉。");
    },
  });

  return defineExtension({
    name: "butler",
    tools: [
      queryOrders,
      queryPrep,
      queryReviews,
      queryInventory,
      queryRevenue,
      saveMemory,
      createRoutine,
      setRoutine,
      createWatch,
      deleteMemory,
      replyReview,
      changePrice,
      delistDish,
      issueCoupon,
    ],
    sections: [
      section("butler", async (input, context) => {
        const state = asState(
          (await input.read.snapshot(ButlerDoc, input.conversationId, context)) as
            | JsonObject
            | undefined,
        );
        if (state === undefined) return "你是餐饮商户管家。用中文，短句。只使用业务工具。";
        const facts = state.memory.map((fact) => fact.text).join("；");
        return [
          `你是「商户智能管家」，正在服务这家店的老板。用自然、简洁的中文对话，不要用英文，不要提底层实现。`,
          `只使用业务工具，不要碰 shell 或文件。改价、下架、回复差评、发券必须先调用对应工具等老板批准。`,
          `老板说发券或回客券时，即使没说面额和张数，也要立刻调用 issue_coupon（默认 name=回客券, amount=15, stock=40），不要先追问，也不要说「可以在审批卡上确认或调整」。卡片会自己出现。`,
          `需要批准的工具一经提交就不要再写催批的句子。工具成功返回后，用一两句中文确认做成了什么，例如「已发出 20 元回客券 40 张」。`,
          `查订单用 query_orders，看出餐用 query_prep，看评价用 query_reviews，看库存用 query_inventory，看营业额用 query_revenue。`,
          `老板说「以后叫我…」或交代习惯，用 save_memory。要安排每天几点的日报或巡检，用 create_routine（time 为 HH:MM，上海时间）。`,
          `老板要监控库存/差评/出餐/营业额阈值，用 create_watch。例如牛骨汤少于 8 份：kind=inventory, target=牛骨汤底, threshold=8。`,
          `职责关注：${state.duties.concerns.join("、")}。已经记住：${facts || "（还没有额外交代）"}。`,
        ].join("\n");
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
      const edited = state.approvalEdits[api.callId];
      const payload = { ...(args as Record<string, string | number | boolean>), ...(edited ?? {}) };
      const key = idempotencyKey(merchantId, String(api.taskId), api.callId);
      const request: SideEffectRequest = {
        key,
        merchantId,
        action: name,
        payload,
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

function mutateWorld(
  world: ButlerState["world"],
  action: GatedAction,
  payload: Readonly<Record<string, string | number | boolean>>,
) {
  switch (action) {
    case "reply_review":
      return world;
    case "change_price":
      return {
        ...world,
        skus: world.skus.map((sku) =>
          sku.id === payload.skuId ? { ...sku, price: Number(payload.price) } : sku,
        ),
      };
    case "delist_dish":
      return {
        ...world,
        skus: world.skus.map((sku) => (sku.id === payload.skuId ? { ...sku, listed: false } : sku)),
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
  api: {
    readonly conversationId: string;
    commit: (change: (tx: TxLike) => Promise<unknown>, context: Context) => Promise<unknown>;
  },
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
