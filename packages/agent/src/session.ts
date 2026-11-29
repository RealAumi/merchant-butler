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
  boardFlags,
  buildLiveBoard,
  EMPLOYEE_CATALOG,
  employeeTemplate,
  employeePreview,
  ensureDailyWidgets,
  fallbackChatReply,
  formatShanghai,
  catalogEntry,
  injectDevEvent,
  isGatedAction,
  isEmployeeId,
  loudest,
  merchantById,
  mustTemplate,
  requestedWidgets,
  scenarioClock,
  seedWorld,
  scrubInternalIds,
  tickWorld,
  visiblePayloadFields,
  type Dashboard,
  type DevEvent,
  type DutyFile,
  type EmployeeId,
  type GatedAction,
  type MemoryFact,
  type MerchantId,
  type Routine,
  type ScenarioId,
  type Watch,
} from "@butler/domain";
import { daxiangChannel } from "./channels.ts";
import { composeInsight } from "./insight.ts";
import { bindJudge } from "./refine.ts";
import { prepareModels, type ModelChoice } from "./models.ts";
import {
  applyShop,
  asMerchant,
  asState,
  ButlerDoc,
  freshEmployee,
  freshMerchant,
  MerchantDoc,
  patchShop,
  writeMerchant,
  writeState,
  type ButlerState,
  type MerchantState,
} from "./state.ts";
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
  openEmployee(id: string): Promise<void>;
  installEmployee(templateId: string, paid?: boolean): Promise<{ readonly id: string }>;
  uninstallEmployee(id: string): Promise<void>;
  propose(
    action: string,
    payload: Record<string, string | number | boolean>,
  ): Promise<{ readonly submissionId: string }>;
  refreshInsight(artifactId: string): Promise<void>;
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
  "restock",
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
  upsert_artifact: "更新了看板",
  handoff_to: "交给了同事",
  reply_review: "准备回复评价",
  change_price: "准备改价",
  delist_dish: "准备下架菜品",
  issue_coupon: "准备发放优惠券",
  restock: "准备补货",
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

function visibleLine(text: string, empty = "（已处理）"): string {
  return scrubInternalIds(text) || (text.trim() ? empty : "");
}

function toolArgsDetail(args: Record<string, unknown>): string {
  return visiblePayloadFields(args)
    .map((field) => `${field.key}：${visibleLine(field.value, "")}`)
    .filter((line) => !line.endsWith("："))
    .join("，");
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
    case "restock":
      return "补货";
    default: {
      const _never: never = action;
      return _never;
    }
  }
}

function convId(value: unknown): number {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error("员工对话编号无效");
  return n;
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
        "你是美团餐饮商户的数字员工「店长助理」。用自然、简洁的中文跟老板说话。只使用业务工具。改价、下架、回复差评、发券、补货必须等老板批准。",
      maxTurns: 10,
    },
  });

  await harness.commit(async (tx) => {
    const shopDoc = await tx.doc(MerchantDoc);
    const rootDoc = await tx.doc(ButlerDoc, root.id);
    const existingShop = asMerchant(shopDoc);
    const existingEmp = asState(rootDoc);
    const now = Date.now();
    if (existingShop === undefined) {
      const shop = existingEmp
        ? {
            ...freshMerchant(options.merchantId, existingEmp.clock, root.id),
            clock: existingEmp.clock,
            clockAnchors: existingEmp.clockAnchors,
            world: existingEmp.world,
            effects: existingEmp.effects,
            revision: existingEmp.revision,
            lastScannedRevision: existingEmp.lastScannedRevision,
            resumed: existingEmp.resumed,
          }
        : freshMerchant(options.merchantId, now, root.id);
      writeMerchant(shopDoc, shop);
      writeState(
        rootDoc,
        existingEmp
          ? { ...existingEmp, employeeId: "manager", artifacts: existingEmp.artifacts ?? [] }
          : freshEmployee(options.merchantId, mustTemplate("manager"), now, shop),
      );
    } else if (existingEmp === undefined) {
      writeState(
        rootDoc,
        freshEmployee(
          options.merchantId,
          mustTemplate("manager"),
          existingShop.clock,
          existingShop,
        ),
      );
    }
  }, context);

  async function readShop(): Promise<MerchantState> {
    const raw = await harness.snapshot(MerchantDoc, context);
    return asMerchant(raw) ?? freshMerchant(options.merchantId, Date.now(), root.id);
  }

  async function readEmployee(conversationId: number): Promise<ButlerState> {
    const shop = await readShop();
    const raw = await harness.snapshot(ButlerDoc, convId(conversationId), context);
    const emp =
      asState(raw) ?? freshEmployee(options.merchantId, mustTemplate("manager"), shop.clock, shop);
    return applyShop(emp, shop);
  }

  async function editShop(change: (state: MerchantState) => MerchantState): Promise<MerchantState> {
    let next: MerchantState | undefined;
    await harness.commit(async (tx) => {
      const doc = await tx.doc(MerchantDoc);
      const state = asMerchant(doc) ?? freshMerchant(options.merchantId, Date.now(), root.id);
      next = change(state);
      writeMerchant(doc, next);
    }, context);
    return next ?? (await readShop());
  }

  async function editEmployee(
    conversationId: number,
    change: (state: ButlerState) => ButlerState,
    alsoShop?: (shop: MerchantState, emp: ButlerState) => MerchantState,
  ): Promise<void> {
    await harness.commit(async (tx) => {
      const shopDoc = await tx.doc(MerchantDoc);
      const empDoc = await tx.doc(ButlerDoc, convId(conversationId));
      const shop = asMerchant(shopDoc) ?? freshMerchant(options.merchantId, Date.now(), root.id);
      const emp = applyShop(
        asState(empDoc) ??
          freshEmployee(options.merchantId, mustTemplate("manager"), shop.clock, shop),
        shop,
      );
      const next = change(emp);
      writeState(empDoc, next);
      writeMerchant(shopDoc, alsoShop ? alsoShop(shop, next) : patchShop(shop, next));
    }, context);
  }

  async function activeRef(shop?: MerchantState) {
    const live = shop ?? (await readShop());
    return (
      live.installed.find(
        (item) => item.templateId === live.activeEmployeeId && !item.uninstalled,
      ) ??
      live.installed.find((item) => !item.uninstalled) ??
      live.installed[0]!
    );
  }

  async function conversationOf(conversationId: unknown): Promise<Conversation> {
    const id = convId(conversationId);
    if (id === root.id) return root;
    return (await harness.conversation(id as never, context)) ?? root;
  }

  async function wakePatrol(reason: string): Promise<void> {
    const shop = await readShop();
    const inspection = await harness.inspect(context);
    for (const item of shop.installed.filter((row) => !row.uninstalled)) {
      const emp = asState(await harness.snapshot(ButlerDoc, convId(item.conversationId), context));
      let taskId = emp?.patrolTaskId ?? "";
      if (!taskId) {
        const found = inspection.tasks.find(
          (task) =>
            task.record.kind === "butler.patrol" &&
            String(task.record.conversationId ?? "") === String(item.conversationId),
        );
        taskId = found === undefined ? "" : String(found.record.id);
      }
      if (taskId) {
        await harness.signal(taskId as never, Injected, emp?.wakeKey ?? "1", { reason }, context);
      } else {
        await ensurePatrol(
          harness.commit.bind(harness),
          convId(item.conversationId),
          options.merchantId,
        );
      }
    }
    await flushHandoffs();
    harness.resume();
  }

  async function flushHandoffs(): Promise<void> {
    const shop = await readShop();
    for (const item of shop.handoffs.filter((row) => !row.admitted)) {
      const conv = await conversationOf(item.toConversationId);
      try {
        await conv.submit(
          {
            type: "input",
            content: `${item.text}\n请按你的职责接着处理，必要时调用工具。`,
            requestId: item.id,
          },
          context,
        );
        await editShop((state) => ({
          ...state,
          handoffs: state.handoffs.map((row) =>
            row.id === item.id ? { ...row, admitted: true } : row,
          ),
        }));
      } catch {
        /* busy; next wake will retry */
      }
    }
  }

  function bumpRoster(
    shop: MerchantState,
    employeeId: EmployeeId,
    patch: Partial<MerchantState["installed"][number]>,
  ): MerchantState {
    return {
      ...shop,
      installed: shop.installed.map((item) =>
        item.templateId === employeeId ? { ...item, ...patch } : item,
      ),
    };
  }

  const CHAT_FALLBACK_MS = Math.max(
    3_000,
    Number(process.env.BUTLER_CHAT_FALLBACK_MS ?? 15_000) || 15_000,
  );

  function scheduleChatFallback(text: string, requestId: string, conversationId: number): void {
    const work = (async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, CHAT_FALLBACK_MS));
      await applyChatFallback(text, requestId, conversationId);
    })().catch((error) => {
      console.warn("chat fallback failed", error);
    });
    const waitUntil = (context as { waitUntil?: (promise: Promise<unknown>) => void }).waitUntil;
    if (typeof waitUntil === "function") waitUntil(work);
  }

  async function applyChatFallback(
    text: string,
    requestId: string,
    conversationId: number,
  ): Promise<void> {
    const ctx = BACKGROUND_CONTEXT;
    const conv =
      convId(conversationId) === root.id
        ? root
        : ((await harness.conversation(convId(conversationId) as never, ctx)) ?? root);
    const view = await conv.context(ctx);
    let seenUser = false;
    let answered = false;
    for (const message of view.messages) {
      const body = textOf(message.content).trim();
      if (message.role === "user" && body === text) {
        seenUser = true;
        answered = false;
        continue;
      }
      if (!seenUser) continue;
      const role = String((message as { role?: string }).role);
      if (role === "tool" || role === "toolResult") {
        if (textOf(message.content).includes(PARKED_TOOL_TEXT)) continue;
        answered = true;
      }
      if (message.role === "assistant" && body && !body.includes(PARKED_TOOL_TEXT)) answered = true;
    }
    await harness.commit(async (tx) => {
      const shopDoc = await tx.doc(MerchantDoc);
      const empDoc = await tx.doc(ButlerDoc, convId(conversationId));
      const shop = asMerchant(shopDoc) ?? freshMerchant(options.merchantId, Date.now(), root.id);
      const emp = applyShop(
        asState(empDoc) ??
          freshEmployee(options.merchantId, mustTemplate("manager"), shop.clock, shop),
        shop,
      );
      if (emp.reports.some((item) => item.id === `fallback-${requestId}`)) return;
      const kinds = requestedWidgets(text);
      const alreadyOnBoard = kinds.every((kind) =>
        emp.artifacts.some((artifact) => artifact.widgets.some((widget) => widget.kind === kind)),
      );
      if (answered && (kinds.length === 0 || alreadyOnBoard)) return;
      const artifacts = ensureDailyWidgets(
        emp.artifacts,
        kinds,
        emp.clock,
        emp.activeThreadId || "main",
      );
      const titles = kinds.map((kind) => catalogEntry(kind).title);
      const reply = fallbackChatReply(text, titles);
      writeState(empDoc, {
        ...emp,
        artifacts,
        reports: [
          { id: `fallback-${requestId}`, title: "补位", text: reply, at: emp.clock },
          ...emp.reports,
        ].slice(0, 30),
      });
      writeMerchant(
        shopDoc,
        bumpRoster(shop, emp.employeeId, { lastText: reply, lastAt: Date.now() }),
      );
    }, ctx);
  }

  for (const item of (await readShop()).installed.filter((row) => !row.uninstalled)) {
    await ensurePatrol(
      harness.commit.bind(harness),
      convId(item.conversationId),
      options.merchantId,
    );
  }
  harness.resume();

  return {
    merchantId: options.merchantId,
    choice: prepared.choice,
    resume: () => harness.resume(),
    close: () => harness.close(context),
    dashboard: () =>
      dashboardOf(harness, root, options, prepared.choice, context, readShop, readEmployee),
    async chat(text, requestId) {
      const shop = await readShop();
      const ref = await activeRef(shop);
      const now = Date.now();
      const kinds = requestedWidgets(text);
      await editShop((state) =>
        bumpRoster(state, ref.templateId, {
          lastText: text,
          lastAt: now,
          unread: 0,
          lastReadAt: now,
        }),
      );
      if (kinds.length > 0) {
        await editEmployee(ref.conversationId, (state) => ({
          ...state,
          artifacts: ensureDailyWidgets(
            state.artifacts,
            kinds,
            state.clock,
            state.activeThreadId || "main",
          ),
        }));
      }
      const submission = await (
        await conversationOf(ref.conversationId)
      ).submit({ type: "input", content: text, requestId }, context);
      scheduleChatFallback(text, requestId, ref.conversationId);
      return { submissionId: submission.id };
    },
    async decide(taskId, callId, allow, payload) {
      const edits = payload ?? {};
      if (Object.keys(edits).length > 0) {
        const ref = await activeRef();
        await editEmployee(ref.conversationId, (state) => ({
          ...state,
          approvalEdits: { ...state.approvalEdits, [callId]: edits },
        }));
      }
      return harness.signal(
        taskId as never,
        Approval,
        callId,
        { allow, edits: JSON.stringify(edits) },
        context,
      );
    },
    async saveDuties(duties) {
      const ref = await activeRef();
      await editEmployee(ref.conversationId, (state) => ({ ...state, duties }));
    },
    async remember(text) {
      const ref = await activeRef();
      await editEmployee(ref.conversationId, (state) => ({
        ...state,
        memory: [
          ...state.memory,
          { id: `boss-${state.memory.length + 1}`, text, source: "boss", at: state.clock },
        ],
      }));
    },
    async updateMemory(facts) {
      const ref = await activeRef();
      await editEmployee(ref.conversationId, (state) => ({ ...state, memory: [...facts] }));
    },
    async saveRoutines(routines) {
      const ref = await activeRef();
      await editEmployee(ref.conversationId, (state) => ({ ...state, routines: [...routines] }));
    },
    async saveWatches(watches) {
      const ref = await activeRef();
      await editEmployee(ref.conversationId, (state) => ({ ...state, watches: [...watches] }));
    },
    async newThread() {
      return (await activeRef()).templateId;
    },
    async openThread(id) {
      await this.openEmployee(id);
    },
    async openEmployee(id) {
      if (!isEmployeeId(id)) return;
      const now = Date.now();
      await editShop((state) => {
        if (!state.installed.some((item) => item.templateId === id && !item.uninstalled))
          return state;
        return bumpRoster({ ...state, activeEmployeeId: id }, id, { unread: 0, lastReadAt: now });
      });
    },
    async installEmployee(templateId, paid = false) {
      if (!isEmployeeId(templateId)) throw new Error("没有这个数字员工");
      const template = mustTemplate(templateId);
      const shop = await readShop();
      const existing = shop.installed.find((item) => item.templateId === templateId);
      if (existing && !existing.uninstalled) return { id: templateId };
      const paidUntil =
        paid && template.price.kind === "monthly" ? shop.clock + 30 * 24 * 60 * 60 * 1000 : null;
      if (existing) {
        await editShop((state) =>
          bumpRoster(state, templateId, { uninstalled: false, paidUntil, unread: 0 }),
        );
        await ensurePatrol(
          harness.commit.bind(harness),
          existing.conversationId,
          options.merchantId,
        );
        return { id: templateId };
      }
      const created = await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: {
            model: { provider: prepared.choice.provider, modelId: prepared.choice.modelId },
            instructions: `你是美团餐饮商户的数字员工「${template.name}」。${template.tagline}。用自然、简洁的中文跟老板说话。只使用自己职责内的业务工具。`,
            maxTurns: 10,
          },
          init: async (tx, conversationId) => {
            const shopDoc = await tx.doc(MerchantDoc);
            const liveShop = asMerchant(shopDoc) ?? shop;
            const empDoc = await tx.doc(ButlerDoc, conversationId);
            writeState(
              empDoc,
              freshEmployee(options.merchantId, template, liveShop.clock, liveShop),
            );
            writeMerchant(shopDoc, {
              ...liveShop,
              installed: [
                ...liveShop.installed,
                {
                  templateId,
                  conversationId,
                  unread: 0,
                  lastReadAt: liveShop.clock,
                  lastText: `${template.name}已到岗，开始按职责工作。`,
                  lastAt: liveShop.clock,
                  installedAt: liveShop.clock,
                  paidUntil,
                  uninstalled: false,
                },
              ],
              activeEmployeeId: templateId,
            });
          },
        },
        context,
      );
      await ensurePatrol(harness.commit.bind(harness), created.id, options.merchantId);
      await wakePatrol(`install:${templateId}`);
      return { id: templateId };
    },
    async uninstallEmployee(id) {
      if (id === "manager") throw new Error("店长助理是默认员工，不能卸载");
      await editShop((state) => bumpRoster(state, id as EmployeeId, { uninstalled: true }));
      const shop = await readShop();
      if (shop.activeEmployeeId === id) {
        await editShop((state) => ({ ...state, activeEmployeeId: "manager" }));
      }
    },
    async propose(action, payload) {
      return this.chat(
        `【动作】${action}\n【参数】${JSON.stringify(payload)}`,
        `propose-${Date.now()}`,
      );
    },
    async refreshInsight(artifactId) {
      const ref = await activeRef();
      const emp = await readEmployee(ref.conversationId);
      const shop = await readShop();
      const artifact = emp.artifacts.find((item) => item.id === artifactId);
      if (artifact === undefined) return;
      const board = buildLiveBoard(
        shop.world,
        options.merchantId,
        shop.clock,
        emp.duties,
        shop.effects.receipts,
      );
      const insight = await composeInsight(prepared.choice.mode, boardFlags(board));
      await editEmployee(ref.conversationId, (state) => ({
        ...state,
        artifacts: state.artifacts.map((item) =>
          item.id === artifactId
            ? { ...item, insight, insightAt: shop.clock, updatedAt: shop.clock }
            : item,
        ),
      }));
    },
    async inject(scenario) {
      const clock = scenarioClock(scenario);
      const applied = applyScenario(seedWorld(clock), scenario);
      await editShop((state) => ({
        ...state,
        revision: (state.revision ?? 0) + 1,
        clock: applied.clock,
        world: applied.world,
        clockAnchors: [...state.clockAnchors, { real: Date.now(), clock: applied.clock }],
      }));
      await wakePatrol(scenario);
    },
    async injectEvent(event) {
      await editShop((state) => ({
        ...state,
        revision: (state.revision ?? 0) + 1,
        world: injectDevEvent(state.world, options.merchantId, state.clock, event),
      }));
      await wakePatrol(event);
    },
    async tick(minutes) {
      const delta = Math.max(1, minutes) * 60_000;
      await editShop((state) => {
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
      await editShop((state) => ({ ...state, resumed: false }));
    },
    async markResumed() {
      await editShop((state) => ({ ...state, resumed: true }));
    },
  };
}

async function dashboardOf(
  harness: Harness,
  root: Conversation,
  options: OpenMerchantOptions,
  choice: ModelChoice,
  context: Context,
  readShop: () => Promise<MerchantState>,
  readEmployee: (conversationId: number) => Promise<ButlerState>,
): Promise<Dashboard> {
  const merchant = merchantById(options.merchantId);
  const shop = await readShop();
  const ref =
    shop.installed.find((item) => item.templateId === shop.activeEmployeeId && !item.uninstalled) ??
    shop.installed.find((item) => !item.uninstalled) ??
    shop.installed[0]!;
  const state = await readEmployee(convId(ref.conversationId));
  const live = await harness.snapshot(LiveDoc, convId(ref.conversationId) as never, context);
  const conv =
    convId(ref.conversationId) === root.id
      ? root
      : ((await harness.conversation(convId(ref.conversationId) as never, context)) ?? root);
  const view = await conv.context(context);
  const messages: Dashboard["messages"] = [];
  const callArgs = new Map<string, { name: string; arguments: Record<string, unknown> }>();
  const toolRows: Dashboard["tools"] = [];
  let expectBrief = false;
  for (const message of view.messages) {
    const rawAt =
      "timestamp" in message && typeof message.timestamp === "number"
        ? message.timestamp
        : Date.now();
    const at = demoTime(rawAt, shop.clockAnchors, shop.clock);
    const threadId = state.activeThreadId || "main";
    if (message.role === "assistant") {
      for (const call of callsOf(message.content)) {
        if (call.name === "upsert_artifact") continue;
        callArgs.set(call.id, call);
        toolRows.push({
          callId: call.id,
          name: call.name,
          label: TOOL_LABELS[call.name] ?? call.name,
          status: "done",
          detail: toolArgsDetail(call.arguments),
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
      const result = visibleLine(textOf(message.content).trim());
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
      text.startsWith("【日报】") ||
      text.startsWith("【看板】") ||
      text.startsWith("【动作】") ||
      text.startsWith("【交接】")
    ) {
      if (text.startsWith("【日报】") || text.startsWith("【看板】")) expectBrief = true;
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
  const hasArtifact = state.artifacts.length > 0;
  for (const report of state.reports) {
    if (STALE_BRIEF.test(report.text) || !report.text.trim()) continue;
    if (hasArtifact && /简报|日报/.test(report.title + report.text)) continue;
    if (report.title === "已转交" || report.text.startsWith("已转交给")) {
      messages.push({
        id: report.id,
        role: "note",
        text: report.text,
        at: report.at,
        threadId: state.activeThreadId || "main",
      });
      continue;
    }
    if (report.title === "补位") {
      const covered = messages.some(
        (line) =>
          line.role === "butler" &&
          (line.text === report.text ||
            (report.text.includes("外卖渠道占比") && line.text.includes("外卖渠道占比"))),
      );
      if (!covered) {
        messages.push({
          id: report.id,
          role: "butler",
          text: report.text,
          at: report.at,
          threadId: state.activeThreadId || "main",
        });
      }
      continue;
    }
    const handoffFrom =
      report.title === "交接" || report.text.includes("【交接】")
        ? (report.text.match(/来自([^：:]+)[：:]/)?.[1]?.trim() ?? "店长助理")
        : undefined;
    messages.push({
      id: report.id,
      role: "proactive",
      text: handoffFrom
        ? report.text.replace(/^【交接】来自[^：:]+[：:]/, "").trim() || report.text
        : report.text,
      at: report.at,
      threadId: state.activeThreadId || "main",
      ...(handoffFrom ? { handoffFrom } : {}),
    });
  }
  for (const artifact of state.artifacts) {
    messages.push({
      id: `artifact-${artifact.id}`,
      role: "proactive",
      text: artifact.title,
      at: artifact.createdAt,
      threadId: state.activeThreadId || "main",
      artifactId: artifact.id,
    });
  }
  const thread = state.activeThreadId || "main";
  for (const item of shop.handoffs) {
    if (item.to === ref.templateId && !messages.some((line) => line.id === item.id)) {
      const from = employeeTemplate(item.from)?.name ?? "店长助理";
      const body = item.text.replace(/^【交接】来自[^：:]+[：:]/, "").trim() || item.text;
      messages.push({
        id: item.id,
        role: "proactive",
        text: body,
        at: item.at,
        threadId: thread,
        handoffFrom: from,
      });
    }
    if (item.from === ref.templateId) {
      const toName = employeeTemplate(item.to)?.name ?? "同事";
      const noteId = `handed-${item.id}`;
      if (
        !messages.some(
          (line) =>
            line.id === noteId || (line.role === "note" && line.text === `已转交给${toName}`),
        )
      ) {
        messages.push({
          id: noteId,
          role: "note",
          text: `已转交给${toName}`,
          at: item.at,
          threadId: thread,
        });
      }
    }
  }
  for (const line of messages) {
    if (line.role !== "tool" || line.toolStatus === "waiting") continue;
    const result = line.text.split("\n").slice(1).join("\n").trim();
    if (!/^已(发出|回复|改价|下架|完成|补货|交给)/.test(result)) continue;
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
  for (const line of messages) {
    const cleaned = visibleLine(line.text);
    if (cleaned !== line.text) (line as { text: string }).text = cleaned;
  }

  const liveTools = live?.tools ?? [];
  const approvals: Dashboard["approvals"] = [];
  for (const tool of liveTools) {
    const threadId = state.activeThreadId || "main";
    const args = callArgs.get(tool.callId);
    const payload = { ...(args?.arguments ?? {}), ...(state.approvalEdits[tool.callId] ?? {}) };
    const detail = toolArgsDetail(payload) || visibleLine(tool.name);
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
  const revenue =
    mine(shop.world.revenue).find(
      (point) => point.day === formatShanghai(shop.clock).slice(0, 10),
    ) ?? mine(shop.world.revenue)[0];
  const board = buildLiveBoard(
    shop.world,
    options.merchantId,
    shop.clock,
    state.duties,
    shop.effects.receipts,
  );
  const employees = shop.installed
    .filter((item) => !item.uninstalled)
    .map((item) => {
      const template = employeeTemplate(item.templateId) ?? mustTemplate("manager");
      return {
        id: item.templateId,
        conversationId: item.conversationId,
        name: template.name,
        title: template.title,
        tagline: template.tagline,
        avatar: template.avatar,
        accent: template.accent,
        unread: item.unread,
        lastText: employeePreview(item.lastText ?? ""),
        lastAt: item.lastAt,
        installedAt: item.installedAt,
        price: template.price,
      };
    });
  const installedIds = new Set(employees.map((item) => item.id));
  return {
    merchantId: options.merchantId,
    name: merchant.name,
    shop: merchant.shop,
    boss: merchant.boss,
    clock: shop.clock,
    clockLabel: formatShanghai(shop.clock),
    duties: state.duties,
    memory: state.memory,
    routines: state.routines,
    watches: state.watches,
    threads: state.threads,
    activeThreadId: state.activeThreadId,
    employees,
    activeEmployeeId: ref.templateId,
    market: EMPLOYEE_CATALOG.map((item) => ({
      id: item.id,
      name: item.name,
      title: item.title,
      tagline: item.tagline,
      description: item.description,
      avatar: item.avatar,
      accent: item.accent,
      tools: item.tools,
      dataNeeds: item.dataNeeds,
      rating: item.rating,
      installs: item.installs,
      price: item.price,
      featured: item.featured,
      installed: installedIds.has(item.id),
    })),
    messages,
    partial,
    approvals,
    tools: toolRows,
    judgements: state.judgements,
    reports: state.reports,
    artifacts: state.artifacts,
    board,
    daxiang: state.reports.map((report) => ({
      text: daxiangChannel.render(report.text),
      at: report.at,
    })),
    resumed: shop.resumed,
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
      orders: mine(shop.world.orders).length,
      badReviews: mine(shop.world.reviews).filter(
        (review) => review.rating <= state.duties.thresholds.badReviewRating,
      ).length,
      lowStock: mine(shop.world.skus)
        .filter((sku) => sku.quantity < state.duties.thresholds.inventoryUnits)
        .map((sku) => sku.name),
      revenue: revenue?.amount ?? 0,
      baseline: revenue?.baseline ?? 0,
      applied: shop.effects.receipts.length,
    },
    loudest: loudest(state.judgements.map((item) => item.verdict._tag)),
    revision: shop.revision ?? 0,
    lastScannedRevision: state.lastScannedRevision ?? -1,
    judgeTrace: state.judgeTrace,
  };
}
