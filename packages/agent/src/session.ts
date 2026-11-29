import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  createRegistry,
  Harness,
  LiveDoc,
  type Conversation,
  type Storage,
  type Wake,
} from "@earendil-works/pi-durable";
import {
  applyScenario,
  formatShanghai,
  injectDevEvent,
  isGatedAction,
  loudest,
  merchantById,
  scenarioClock,
  seedWorld,
  tickWorld,
  type Dashboard,
  type DevEvent,
  type DutyFile,
  type GatedAction,
  type MemoryFact,
  type MerchantId,
  type Routine,
  type ScenarioId,
  type Watch,
} from "@butler/domain";
import { daxiangChannel } from "./channels.ts";
import { bindJudge } from "./refine.ts";
import { prepareModels, type ModelChoice } from "./models.ts";
import { asState, ButlerDoc, freshState, writeState, type ButlerState } from "./state.ts";
import { Analyze, ensurePatrol, Patrol } from "./tasks.ts";
import { Approval, createButlerExtension, Injected } from "./tools.ts";

export interface OpenMerchantOptions {
  readonly merchantId: MerchantId;
  readonly storage: Storage;
  readonly runtime: "node" | "celld";
  readonly mode?: string;
  readonly onWake?: (wake: Wake) => void;
  readonly now?: () => number;
}

export interface MerchantHandle {
  readonly merchantId: MerchantId;
  readonly choice: ModelChoice;
  dashboard(): Promise<Dashboard>;
  chat(text: string, requestId: string): Promise<{ readonly submissionId: string }>;
  decide(
    taskId: string,
    callId: string,
    allow: boolean,
    payload?: Record<string, string | number | boolean>,
  ): Promise<string>;
  saveDuties(duties: DutyFile): Promise<void>;
  remember(text: string): Promise<void>;
  updateMemory(facts: readonly MemoryFact[]): Promise<void>;
  saveRoutines(routines: readonly Routine[]): Promise<void>;
  saveWatches(watches: readonly Watch[]): Promise<void>;
  newThread(): Promise<string>;
  openThread(id: string): Promise<void>;
  inject(scenario: ScenarioId): Promise<void>;
  injectEvent(event: DevEvent): Promise<void>;
  tick(minutes: number): Promise<void>;
  ackResume(): Promise<void>;
  markResumed(): Promise<void>;
  resume(): void;
  close(): Promise<void>;
}

const GATED: ReadonlySet<string> = new Set<GatedAction>([
  "reply_review",
  "change_price",
  "delist_dish",
  "issue_coupon",
]);

const PARKED_TOOL_TEXT = "Tool result unavailable: history ends before this call completed.";

const TOOL_LABELS: Record<string, string> = {
  query_orders: "查询了最近订单",
  query_prep: "查看了出餐情况",
  query_reviews: "阅读了顾客评价",
  query_inventory: "核对了库存",
  query_revenue: "查看了今日营业额",
  save_memory: "记下了一条记忆",
  delete_memory: "删除了一条记忆",
  create_routine: "安排了例行任务",
  set_routine: "更新了例行任务",
  create_watch: "设置了监控",
  reply_review: "准备回复评价",
  change_price: "准备改价",
  delist_dish: "准备下架菜品",
  issue_coupon: "准备发放优惠券",
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      if ("type" in block && block.type === "text" && "text" in block) return String(block.text);
      return "";
    })
    .join("");
}

function callsOf(
  content: unknown,
): { readonly id: string; readonly name: string; readonly arguments: Record<string, unknown> }[] {
  if (!Array.isArray(content)) return [];
  const calls = [];
  for (const block of content) {
    if (!block || typeof block !== "object" || !("type" in block) || block.type !== "toolCall")
      continue;
    if (!("id" in block) || !("name" in block)) continue;
    calls.push({
      id: String(block.id),
      name: String(block.name),
      arguments:
        "arguments" in block && block.arguments && typeof block.arguments === "object"
          ? (block.arguments as Record<string, unknown>)
          : {},
    });
  }
  return calls;
}

function titleFromUtterance(text: string): string {
  const raw = text.trim();
  if (!raw) return "新对话";
  if (/叫我/.test(raw)) return "称呼习惯";
  if (/差评|评价/.test(raw)) return "查看评价";
  if (/日报|早报/.test(raw)) return "每日早报";
  if (/库存|少于|提醒我/.test(raw)) return "库存监控";
  if (/回客券|发券|优惠券/.test(raw)) return "发放回客券";
  if (/出餐|超时/.test(raw)) return "出餐情况";
  if (/营业额/.test(raw)) return "营业额";
  const short = raw.slice(0, 12);
  return short.length < raw.length ? `${short}…` : short;
}

const FILLER = /审批卡上确认|在审批卡上|等你批准后再说|可以改金额/;
const STALE_BRIEF = /这阵子没有新的异常/;

function demoTime(
  realTs: number,
  anchors: ButlerState["clockAnchors"],
  fallbackClock: number,
): number {
  if (!anchors.length) return realTs + (fallbackClock - Date.now());
  let chosen = anchors[0]!;
  for (const anchor of anchors) {
    if (anchor.real <= realTs) chosen = anchor;
  }
  return realTs + (chosen.clock - chosen.real);
}

function threadAt(marks: ButlerState["threadMarks"], at: number): string {
  let id = marks[0]?.threadId ?? "main";
  for (const mark of marks) {
    if (mark.at <= at) id = mark.threadId;
  }
  return id;
}

export async function openMerchant(options: OpenMerchantOptions): Promise<MerchantHandle> {
  const context: Context = BACKGROUND_CONTEXT;
  const prepared = await prepareModels(options.mode);
  bindJudge(prepared.models, prepared.choice.judgeModelId);
  const registry = createRegistry();
  registry.install(createButlerExtension(options.merchantId, [Patrol, Analyze]));
  const harness = await Harness.open(
    options.storage,
    {
      models: prepared.models,
      registry,
      onWake: options.onWake,
      now: options.now,
      settings: {
        restartLimit: 4,
        toolExecution: "sequential",
        retry: { maxRetries: 1 },
        compaction: { enabled: false },
      },
      onReport: (report) => {
        const error =
          "error" in report && report.error instanceof Error
            ? report.error.stack
            : JSON.stringify(report);
        console.error("harness report", String(error).slice(0, 800));
      },
    },
    context,
  );
  const root = await harness.root(context, {
    agent: {
      model: { provider: prepared.choice.provider, modelId: prepared.choice.modelId },
      instructions:
        "你是美团餐饮商户的智能管家。用自然、简洁的中文跟老板说话。只使用业务工具。改价、下架、回复差评、发券必须等老板批准。",
      maxTurns: 10,
    },
  });
  await harness.commit(async (tx) => {
    const doc = await tx.doc(ButlerDoc, root.id);
    if (asState(doc) === undefined) writeState(doc, freshState(options.merchantId, Date.now()));
  }, context);
  await ensurePatrol(harness.commit.bind(harness), root.id, options.merchantId);
  harness.resume();

  async function readState(): Promise<ButlerState> {
    const raw = await harness.snapshot(ButlerDoc, root.id, context);
    return asState(raw) ?? freshState(options.merchantId, Date.now());
  }

  async function edit(change: (state: ButlerState) => ButlerState): Promise<void> {
    await harness.commit(async (tx) => {
      const doc = await tx.doc(ButlerDoc, root.id);
      const state = asState(doc) ?? freshState(options.merchantId, Date.now());
      writeState(doc, change(state));
    }, context);
  }

  async function wakePatrol(reason: string): Promise<void> {
    const after = await readState();
    let taskId = after.patrolTaskId;
    if (!taskId) {
      const inspection = await harness.inspect(context);
      const found = inspection.tasks.find((task) => task.record.kind === "butler.patrol");
      taskId = found === undefined ? "" : String(found.record.id);
    }
    if (taskId) {
      await harness.signal(taskId as never, Injected, after.wakeKey, { reason }, context);
    }
    harness.resume();
  }

  return {
    merchantId: options.merchantId,
    choice: prepared.choice,
    resume: () => harness.resume(),
    close: () => harness.close(context),
    dashboard: () => dashboardOf(harness, root, options, prepared.choice, context),
    async chat(text, requestId) {
      await edit((state) => ({
        ...state,
        threads: state.threads.map((thread) =>
          thread.id === state.activeThreadId
            ? {
                ...thread,
                title: thread.title === "新对话" ? titleFromUtterance(text) : thread.title,
                lastAt: Date.now(),
              }
            : thread,
        ),
      }));
      const submission = await root.submit({ type: "input", content: text, requestId }, context);
      return { submissionId: submission.id };
    },
    async decide(taskId, callId, allow, payload) {
      if (payload) {
        await edit((state) => ({
          ...state,
          approvalEdits: { ...state.approvalEdits, [callId]: payload },
        }));
      }
      return harness.signal(taskId as never, Approval, callId, { allow }, context);
    },
    async saveDuties(duties) {
      await edit((state) => ({ ...state, duties }));
    },
    async remember(text) {
      await edit((state) => ({
        ...state,
        memory: [
          ...state.memory,
          { id: `boss-${state.memory.length + 1}`, text, source: "boss", at: state.clock },
        ],
      }));
    },
    async updateMemory(facts) {
      await edit((state) => ({ ...state, memory: [...facts] }));
    },
    async saveRoutines(routines) {
      await edit((state) => ({ ...state, routines: [...routines] }));
    },
    async saveWatches(watches) {
      await edit((state) => ({ ...state, watches: [...watches] }));
    },
    async newThread() {
      const id = `thread-${Date.now()}`;
      const now = Date.now();
      await edit((state) => ({
        ...state,
        threads: [...state.threads, { id, title: "新对话", createdAt: now, lastAt: now }],
        activeThreadId: id,
        threadMarks: [...state.threadMarks, { at: now, threadId: id }],
      }));
      return id;
    },
    async openThread(id) {
      const now = Date.now();
      await edit((state) => ({
        ...state,
        activeThreadId: id,
        threadMarks: [...state.threadMarks, { at: now, threadId: id }],
      }));
    },
    async inject(scenario) {
      const clock = scenarioClock(scenario);
      const applied = applyScenario(seedWorld(clock), scenario);
      await edit((state) => ({
        ...state,
        revision: (state.revision ?? 0) + 1,
        clock: applied.clock,
        world: applied.world,
        history: [],
        judgements: [],
        judgeTrace: [],
        clockAnchors: [...state.clockAnchors, { real: Date.now(), clock: applied.clock }],
      }));
      await wakePatrol(scenario);
    },
    async injectEvent(event) {
      await edit((state) => ({
        ...state,
        revision: (state.revision ?? 0) + 1,
        world: injectDevEvent(state.world, options.merchantId, state.clock, event),
        history: [],
        judgements: [],
        judgeTrace: [],
      }));
      await wakePatrol(event);
    },
    async tick(minutes) {
      const delta = Math.max(1, minutes) * 60_000;
      await edit((state) => {
        const clock = state.clock + delta;
        return {
          ...state,
          revision: (state.revision ?? 0) + 1,
          clock,
          world: tickWorld(
            state.world,
            options.merchantId,
            clock,
            Math.min(8, Math.max(1, Math.round(minutes / 15))),
          ),
          clockAnchors: [...state.clockAnchors, { real: Date.now(), clock }],
        };
      });
      await wakePatrol(`tick:${minutes}`);
    },
    async ackResume() {
      await edit((state) => ({ ...state, resumed: false }));
    },
    async markResumed() {
      await edit((state) => ({ ...state, resumed: true }));
    },
  };
}

async function dashboardOf(
  harness: Harness,
  root: Conversation,
  options: OpenMerchantOptions,
  choice: ModelChoice,
  context: Context,
): Promise<Dashboard> {
  const merchant = merchantById(options.merchantId);
  const state =
    asState(await harness.snapshot(ButlerDoc, root.id, context)) ??
    freshState(options.merchantId, Date.now());
  const live = await harness.snapshot(LiveDoc, root.id, context);
  const view = await root.context(context);
  const marks = state.threadMarks;
  const messages: Dashboard["messages"] = [];
  const callArgs = new Map<string, { name: string; arguments: Record<string, unknown> }>();
  const toolRows: Dashboard["tools"] = [];
  let expectBrief = false;
  for (const message of view.messages) {
    const rawAt =
      "timestamp" in message && typeof message.timestamp === "number"
        ? message.timestamp
        : Date.now();
    const at = demoTime(rawAt, state.clockAnchors, state.clock);
    const threadId = threadAt(marks, rawAt);
    if (message.role === "assistant") {
      for (const call of callsOf(message.content)) {
        callArgs.set(call.id, call);
        toolRows.push({
          callId: call.id,
          name: call.name,
          label: TOOL_LABELS[call.name] ?? call.name,
          status: "done",
          detail: JSON.stringify(call.arguments),
        });
        messages.push({
          id: `tool-${call.id}`,
          role: "tool",
          text: TOOL_LABELS[call.name] ?? call.name,
          at,
          threadId,
          toolName: call.name,
          toolLabel: TOOL_LABELS[call.name] ?? call.name,
          toolStatus: "done",
        });
      }
    }
    const role = String((message as { role?: string }).role);
    if (role === "tool" || role === "toolResult") {
      const result = textOf(message.content).trim();
      const raw = message as {
        toolCallId?: string;
        callId?: string;
        toolName?: string;
        name?: string;
      };
      const callId = String(raw.toolCallId ?? raw.callId ?? "");
      let found: (typeof messages)[number] | undefined;
      for (let i = messages.length - 1; i >= 0; i--) {
        const line = messages[i];
        if (
          line &&
          line.role === "tool" &&
          (line.id === `tool-${callId}` ||
            (!callId && line.toolName === (raw.toolName ?? raw.name)))
        ) {
          found = line;
          break;
        }
      }
      if (result.includes(PARKED_TOOL_TEXT)) {
        if (found) (found as { toolStatus?: string }).toolStatus = "waiting";
      } else if (found && result) {
        (found as { text: string }).text = `${found.toolLabel ?? found.text}\n${result}`;
        const row = toolRows.find((item) => item.callId === callId || item.name === found.toolName);
        if (row) (row as { detail: string }).detail = result;
      }
      continue;
    }
    const text = textOf(message.content).trim();
    if (
      !text ||
      text.startsWith("【根因】") ||
      text.startsWith("【巡检】") ||
      text.startsWith("【日报】")
    ) {
      if (text.startsWith("【日报】")) expectBrief = true;
      continue;
    }
    if (text.includes(PARKED_TOOL_TEXT)) continue;
    if (message.role === "tool" || message.role === "toolResult") continue;
    if (message.role !== "user" && FILLER.test(text)) continue;
    const isBrief = expectBrief && message.role === "assistant";
    if (isBrief) expectBrief = false;
    messages.push({
      id: isBrief ? `brief-${messages.length}` : `${message.role}-${messages.length}`,
      role: message.role === "user" ? "boss" : isBrief ? "proactive" : "butler",
      text,
      at,
      threadId,
    });
  }
  for (const report of state.reports) {
    if (STALE_BRIEF.test(report.text) || !report.text.trim()) continue;
    const threadId = threadAt(marks, Date.now());
    // reports already use the demo clock
    messages.push({
      id: report.id,
      role: "proactive",
      text: report.text,
      at: report.at,
      threadId,
    });
  }
  for (const line of messages) {
    if (line.role !== "tool" || line.toolStatus === "waiting") continue;
    const result = line.text.split("\n").slice(1).join("\n").trim();
    if (!/^已(发出|回复|改价|下架|完成)/.test(result)) continue;
    const later = messages.some(
      (item) => item.role === "butler" && item.at >= line.at && !FILLER.test(item.text),
    );
    if (later) continue;
    messages.push({
      id: `confirm-${line.id}`,
      role: "butler",
      text: result,
      at: line.at + 1,
      threadId: line.threadId,
    });
  }
  messages.sort((left, right) => left.at - right.at);

  const liveTools = live?.tools ?? [];
  const approvals: Dashboard["approvals"] = [];
  for (const tool of liveTools) {
    const threadId = state.activeThreadId;
    const args = callArgs.get(tool.callId);
    const payload = { ...(args?.arguments ?? {}), ...(state.approvalEdits[tool.callId] ?? {}) };
    const detail = Object.keys(payload).length ? JSON.stringify(payload) : tool.name;
    const activity = {
      callId: tool.callId,
      name: tool.name,
      label: TOOL_LABELS[tool.name] ?? tool.name,
      status: (tool.status === "sleeping" && GATED.has(tool.name)
        ? "waiting"
        : tool.status === "completed"
          ? "done"
          : "running") as "running" | "done" | "waiting",
      detail,
    };
    const existing = toolRows.findIndex((row) => row.callId === tool.callId);
    if (existing >= 0) toolRows[existing] = activity;
    else toolRows.push(activity);
    if (tool.status !== "sleeping" || !GATED.has(tool.name) || !isGatedAction(tool.name)) continue;
    approvals.push({
      taskId: String(tool.taskId ?? ""),
      callId: tool.callId,
      action: tool.name,
      title: actionTitle(tool.name),
      detail,
      payload,
      threadId,
    });
  }
  const partialRaw = textOf(
    live?.generation?.message && "content" in live.generation.message
      ? live.generation.message.content
      : undefined,
  );
  const partial = partialRaw.includes(PARKED_TOOL_TEXT) ? "" : partialRaw;
  const mine = <T extends { merchantId: MerchantId }>(rows: readonly T[]) =>
    rows.filter((row) => row.merchantId === options.merchantId);
  const revenue = mine(state.world.revenue)[0];
  return {
    merchantId: options.merchantId,
    name: merchant.name,
    shop: merchant.shop,
    boss: merchant.boss,
    clock: state.clock,
    clockLabel: formatShanghai(state.clock),
    duties: state.duties,
    memory: state.memory,
    routines: state.routines,
    watches: state.watches,
    threads: state.threads,
    activeThreadId: state.activeThreadId,
    messages,
    partial,
    approvals,
    tools: toolRows,
    judgements: state.judgements,
    reports: state.reports,
    daxiang: state.reports.map((report) => ({
      text: daxiangChannel.render(report.text),
      at: report.at,
    })),
    resumed: state.resumed,
    runtime: options.runtime,
    model: choice.label,
    llm: choice.mode,
    patrol: { status: state.patrolTaskId ? "已排班" : "启动中", until: null },
    connections: [
      {
        id: "meituan",
        name: "美团商家端",
        detail: "订单、评价、库存、营业额（演示数据）",
        connected: true,
      },
      { id: "daxiang", name: "大象", detail: "店内工作沟通（模拟通道）", connected: true },
    ],
    stats: {
      orders: mine(state.world.orders).length,
      badReviews: mine(state.world.reviews).filter(
        (review) => review.rating <= state.duties.thresholds.badReviewRating,
      ).length,
      lowStock: mine(state.world.skus)
        .filter((sku) => sku.quantity < state.duties.thresholds.inventoryUnits)
        .map((sku) => sku.name),
      revenue: revenue?.amount ?? 0,
      baseline: revenue?.baseline ?? 0,
      applied: state.effects.receipts.length,
    },
    loudest: loudest(state.judgements.map((item) => item.verdict._tag)),
    revision: state.revision ?? 0,
    lastScannedRevision: state.lastScannedRevision ?? -1,
    judgeTrace: state.judgeTrace,
  };
}

function actionTitle(action: GatedAction): string {
  switch (action) {
    case "reply_review":
      return "回复差评";
    case "change_price":
      return "改价";
    case "delist_dish":
      return "下架菜品";
    case "issue_coupon":
      return "发券";
    default: {
      const _never: never = action;
      return _never;
    }
  }
}
