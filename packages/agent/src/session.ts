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
  isGatedAction,
  loudest,
  merchantById,
  scenarioClock,
  seedWorld,
  type Dashboard,
  type DutyFile,
  type GatedAction,
  type MerchantId,
  type Routine,
  type ScenarioId,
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
  decide(taskId: string, callId: string, allow: boolean): Promise<string>;
  saveDuties(duties: DutyFile): Promise<void>;
  remember(text: string): Promise<void>;
  saveRoutines(routines: readonly Routine[]): Promise<void>;
  inject(scenario: ScenarioId): Promise<void>;
  markResumed(): Promise<void>;
  resume(): void;
  close(): Promise<void>;
}

const GATED: ReadonlySet<string> = new Set<GatedAction>(["reply_review", "change_price", "delist_dish", "issue_coupon"]);

/** pi-durable inserts this while a parked tool has no committed result yet. */
const PARKED_TOOL_TEXT = "Tool result unavailable: history ends before this call completed.";
const PENDING_APPROVAL_TEXT = "这一步还在等你批准，工具先停着。";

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

function callsOf(content: unknown): { readonly id: string; readonly name: string; readonly arguments: Record<string, unknown> }[] {
  if (!Array.isArray(content)) return [];
  const calls = [];
  for (const block of content) {
    if (!block || typeof block !== "object" || !("type" in block) || block.type !== "toolCall") continue;
    if (!("id" in block) || !("name" in block)) continue;
    calls.push({
      id: String(block.id),
      name: String(block.name),
      arguments: "arguments" in block && block.arguments && typeof block.arguments === "object"
        ? (block.arguments as Record<string, unknown>)
        : {},
    });
  }
  return calls;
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
        const error = "error" in report && report.error instanceof Error ? report.error.stack : JSON.stringify(report);
        console.error("harness report", String(error).slice(0, 800));
      },
    },
    context,
  );
  const root = await harness.root(context, {
    agent: {
      model: { provider: prepared.choice.provider, modelId: prepared.choice.modelId },
      instructions: "用中文短句。只使用业务工具。改价、下架、回复差评、发券必须等老板批准。",
      maxTurns: 6,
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

  return {
    merchantId: options.merchantId,
    choice: prepared.choice,
    resume: () => harness.resume(),
    close: () => harness.close(context),
    dashboard: () => dashboardOf(harness, root, options, prepared.choice, context),
    async chat(text, requestId) {
      const submission = await root.submit({ type: "input", content: text, requestId }, context);
      return { submissionId: submission.id };
    },
    async decide(taskId, callId, allow) {
      return harness.signal(taskId as never, Approval, callId, { allow }, context);
    },
    async saveDuties(duties) {
      await edit((state) => ({ ...state, duties }));
    },
    async remember(text) {
      await edit((state) => ({
        ...state,
        memory: [...state.memory, { id: `boss-${state.memory.length + 1}`, text, source: "boss", at: state.clock }],
      }));
    },
    async saveRoutines(routines) {
      await edit((state) => ({ ...state, routines: [...routines] }));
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
      }));
      const after = await readState();
      let taskId = after.patrolTaskId;
      if (!taskId) {
        const inspection = await harness.inspect(context);
        const found = inspection.tasks.find((task) => task.record.kind === "butler.patrol");
        taskId = found === undefined ? "" : String(found.record.id);
      }
      if (taskId) {
        await harness.signal(taskId as never, Injected, after.wakeKey, { reason: scenario }, context);
      }
      harness.resume();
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
  const state = asState(await harness.snapshot(ButlerDoc, root.id, context)) ?? freshState(options.merchantId, Date.now());
  const live = await harness.snapshot(LiveDoc, root.id, context);
  const view = await root.context(context);
  const messages = [];
  const callArgs = new Map<string, { name: string; arguments: Record<string, unknown> }>();
  for (const message of view.messages) {
    const text = textOf(message.content).trim();
    if (message.role === "assistant") {
      for (const call of callsOf(message.content)) callArgs.set(call.id, call);
    }
    if (!text || text.startsWith("【根因】")) continue;
    if (text.includes(PARKED_TOOL_TEXT)) {
      messages.push({
        id: `pending-${messages.length}`,
        role: "note" as const,
        text: PENDING_APPROVAL_TEXT,
        at: "timestamp" in message && typeof message.timestamp === "number" ? message.timestamp : state.clock,
      });
      continue;
    }
    messages.push({
      id: `${message.role}-${messages.length}`,
      role: message.role === "user" ? ("boss" as const) : ("butler" as const),
      text: message.role === "user" ? text : text,
      at: "timestamp" in message && typeof message.timestamp === "number" ? message.timestamp : state.clock,
    });
  }
  for (const report of state.reports) {
    messages.push({ id: report.id, role: "note" as const, text: daxiangChannel.render(report.text), at: report.at });
  }
  const tools = live?.tools ?? [];
  const approvals = [];
  for (const tool of tools) {
    if (tool.status !== "sleeping" || !GATED.has(tool.name) || !isGatedAction(tool.name)) continue;
    const args = callArgs.get(tool.callId);
    const detail = args ? JSON.stringify(args.arguments) : tool.name;
    approvals.push({
      taskId: String(tool.taskId ?? ""),
      callId: tool.callId,
      action: tool.name,
      title: actionTitle(tool.name),
      detail,
    });
  }
  const partialRaw = textOf(live?.generation?.message && "content" in live.generation.message ? live.generation.message.content : undefined);
  const partial = partialRaw.includes(PARKED_TOOL_TEXT) ? "" : partialRaw;
  const mine = <T extends { merchantId: MerchantId }>(rows: readonly T[]) => rows.filter((row) => row.merchantId === options.merchantId);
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
    messages,
    partial,
    approvals,
    judgements: state.judgements,
    reports: state.reports,
    daxiang: state.reports.map((report) => ({ text: daxiangChannel.render(report.text), at: report.at })),
    resumed: state.resumed,
    runtime: options.runtime,
    model: choice.label,
    patrol: { status: state.patrolTaskId ? "已排班" : "启动中", until: null },
    stats: {
      orders: mine(state.world.orders).length,
      badReviews: mine(state.world.reviews).filter((review) => review.rating <= state.duties.thresholds.badReviewRating).length,
      lowStock: mine(state.world.skus).filter((sku) => sku.quantity < state.duties.thresholds.inventoryUnits).map((sku) => sku.name),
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
