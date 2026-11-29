import type {
  ChatLine,
  Dashboard,
  DutyFile,
  EmployeeCard,
  MarketListing,
  Routine,
  Watch,
} from "@butler/domain";
import {
  employeePreview,
  priceLabel,
  scrubInternalIds,
  visiblePayloadFields,
} from "@butler/domain";
import { Command, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Queue, Schema, Stream } from "effect";
import {
  dayLabel,
  FIELD_LABELS,
  isDevMode,
  rememberMerchant,
  rememberedMerchant,
  rich,
  timeLabel,
} from "./format.ts";
import { artifactCard, artifactPane } from "./board.ts";

const Screen = Schema.Literals(["welcome", "desk"]);
const SettingsTab = Schema.Literals(["memory", "routines", "duties", "sources"]);
type SettingsTab = typeof SettingsTab.Type;

const Model = Schema.Struct({
  screen: Screen,
  merchantId: Schema.String,
  draft: Schema.String,
  query: Schema.String,
  dash: Schema.String,
  error: Schema.String,
  notice: Schema.String,
  settingsOpen: Schema.Boolean,
  settingsTab: SettingsTab,
  sidebarOpen: Schema.Boolean,
  switcher: Schema.Boolean,
  dev: Schema.Boolean,
  devOpen: Schema.Boolean,
  memoryDraft: Schema.String,
  editingMemoryId: Schema.String,
  editingMemoryText: Schema.String,
  edits: Schema.String,
  dutyJson: Schema.String,
  awaiting: Schema.Boolean,
  openArtifactId: Schema.String,
  marketOpen: Schema.Boolean,
  marketDetailId: Schema.String,
  payTemplateId: Schema.String,
  profileOpen: Schema.Boolean,
  lastInsightFinger: Schema.String,
  lastInsightAt: Schema.Number,
  resumeAcked: Schema.Boolean,
});

const Message = UiSchema.TaggedEnum({
  EnteredStore: { id: Schema.String },
  PressedSwitch: {},
  ClosedSwitcher: {},
  Typed: { text: Schema.String },
  TypedQuery: { text: Schema.String },
  TypedMemory: { text: Schema.String },
  TypedMemoryEdit: { text: Schema.String },
  TypedDuty: { json: Schema.String },
  TypedEdit: { callId: Schema.String, key: Schema.String, value: Schema.String },
  FilledDraft: { text: Schema.String },
  PressedSend: {},
  PressedNewThread: {},
  PressedOpenThread: { id: Schema.String },
  PressedDecide: { taskId: Schema.String, callId: Schema.String, allow: Schema.Boolean },
  PressedRemember: {},
  PressedEditMemory: { id: Schema.String, text: Schema.String },
  PressedSaveMemory: {},
  PressedDeleteMemory: { id: Schema.String },
  PressedSaveDuties: {},
  PressedSaveRoutines: { json: Schema.String },
  PressedSaveWatches: { json: Schema.String },
  PressedOpenSettings: { tab: SettingsTab },
  PressedCloseSettings: {},
  PressedToggleSidebar: {},
  PressedToggleDev: {},
  PressedTick: { minutes: Schema.Number },
  PressedInject: { event: Schema.String },
  PressedCrash: {},
  PressedAck: {},
  PressedOpenMarket: {},
  PressedCloseMarket: {},
  PressedMarketDetail: { id: Schema.String },
  PressedInstall: { id: Schema.String },
  PressedBuy: { id: Schema.String },
  PressedConfirmPay: { id: Schema.String },
  PressedClosePay: {},
  PressedOpenProfile: {},
  PressedCloseProfile: {},
  PressedUninstall: { id: Schema.String },
  PressedOpenEmployee: { id: Schema.String },
  PressedOpenArtifact: { id: Schema.String },
  PressedCloseArtifact: {},
  PressedPropose: { action: Schema.String, payload: Schema.String },
  GotDash: { json: Schema.String },
  Failed: { message: Schema.String },
  Noted: { message: Schema.String },
  Sent: {},
  ThreadMade: {},
});

const merchants = [
  { id: "wang-noodle", name: "老王面馆", shop: "望京店", boss: "王哥", initial: "王" },
  { id: "jiangnan", name: "江南小馆", shop: "国贸店", boss: "陈店长", initial: "陈" },
  { id: "night-bbq", name: "夜猫烧烤", shop: "三里屯店", boss: "老周", initial: "周" },
] as const;

function shopOf(id: string) {
  return merchants.find((item) => item.id === id) ?? merchants[0];
}

function hints(id: string): string[] {
  const boss = shopOf(id).boss;
  const extra =
    id === "jiangnan"
      ? ["帮我看看出餐是不是偏慢"]
      : id === "night-bbq"
        ? ["看一下今晚营业额怎么样"]
        : ["牛骨汤少于8份提醒我"];
  return [
    `帮我看看今天差评`,
    `每天早上9点给我发个日报`,
    ...extra,
    `帮我发一张回客券`,
    `以后叫我${boss}`,
  ];
}

async function post(path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? "{}" : JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text.slice(0, 180));
  }
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

function parseDash(json: string): Dashboard | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as Dashboard;
  } catch {
    return null;
  }
}

function parseEdits(json: string): Record<string, Record<string, string>> {
  try {
    const value = JSON.parse(json) as unknown;
    if (!value || typeof value !== "object") return {};
    return value as Record<string, Record<string, string>>;
  } catch {
    return {};
  }
}

const CRASH_NOTICE = "已模拟崩溃，正在等待恢复…";
const RESUME_NOTICE = "已恢复。刚才的对话、巡检和还没批的卡片都还在。";

let liveDraft = "";

function hookComposer(): void {
  if (typeof document === "undefined") return;
  const w = window as Window & { __butlerComposerHooked?: boolean };
  if (w.__butlerComposerHooked) return;
  w.__butlerComposerHooked = true;
  const capture = (event: Event) => {
    const el = event.target;
    if (!(el instanceof HTMLTextAreaElement) || !el.classList.contains("composer-input")) return;
    liveDraft = el.value;
  };
  document.addEventListener("input", capture, true);
  document.addEventListener("keyup", capture, true);
  document.addEventListener(
    "keydown",
    (event) => {
      const el = event.target;
      if (!(el instanceof HTMLTextAreaElement) || !el.classList.contains("composer-input")) return;
      liveDraft = el.value;
    },
    true,
  );
}

function readComposerText(fallback: string): string {
  hookComposer();
  if (liveDraft) return liveDraft;
  if (typeof document === "undefined") return fallback;
  const el = document.querySelector("textarea.composer-input");
  if (el instanceof HTMLTextAreaElement) return el.value;
  return fallback;
}

function writeComposerText(text: string): void {
  liveDraft = text;
  if (typeof document === "undefined") return;
  const el = document.querySelector("textarea.composer-input");
  if (el instanceof HTMLTextAreaElement && el.value !== text) el.value = text;
}

function composerFocused(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.activeElement;
  return el instanceof HTMLTextAreaElement && el.classList.contains("composer-input");
}

function readApprovalEdits(callId: string): Record<string, string> {
  if (typeof document === "undefined") return {};
  const out: Record<string, string> = {};
  const nodes = document.querySelectorAll("[data-approval-call]");
  for (const node of nodes) {
    if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) continue;
    if (node.getAttribute("data-approval-call") !== callId) continue;
    const key = node.getAttribute("data-approval-key");
    if (key) out[key] = node.value;
  }
  return out;
}

function editingUi(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

const Send = Command.make(
  "Send",
  { args: { id: Schema.String, text: Schema.String } },
  ({ id, text }) =>
    Effect.tryPromise(() =>
      post(`/api/merchants/${id}/chat`, { text, requestId: `ui-${Date.now()}` }),
    ).pipe(
      Effect.as(Message.Sent()),
      Effect.orElseSucceed(() => Message.Failed({ message: "这句话没送出去" })),
    ),
);

const Decide = Command.make(
  "Decide",
  {
    args: {
      id: Schema.String,
      taskId: Schema.String,
      callId: Schema.String,
      allow: Schema.Boolean,
      payload: Schema.String,
    },
  },
  ({ id, taskId, callId, allow, payload }) =>
    Effect.tryPromise(() =>
      post(`/api/merchants/${id}/approvals`, {
        taskId,
        callId,
        allow,
        payload: payload ? (JSON.parse(payload) as Record<string, unknown>) : undefined,
      }),
    ).pipe(
      Effect.as(Message.Noted({ message: allow ? "已批准，管家会接着做" : "已拒绝" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "审批没送到" })),
    ),
);

const Remember = Command.make(
  "Remember",
  { args: { id: Schema.String, text: Schema.String } },
  ({ id, text }) =>
    Effect.tryPromise(() => post(`/api/merchants/${id}/memory`, { text })).pipe(
      Effect.as(Message.Noted({ message: "记下了" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "记忆没存上" })),
    ),
);

const DeleteMemory = Command.make(
  "DeleteMemory",
  { args: { id: Schema.String, factId: Schema.String } },
  ({ id, factId }) =>
    Effect.tryPromise(() => post(`/api/merchants/${id}/memory/delete`, { id: factId })).pipe(
      Effect.as(Message.Noted({ message: "已忘掉这条" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "删除失败" })),
    ),
);

const UpdateMemory = Command.make(
  "UpdateMemory",
  { args: { id: Schema.String, factId: Schema.String, text: Schema.String } },
  ({ id, factId, text }) =>
    Effect.tryPromise(() => post(`/api/merchants/${id}/memory/update`, { id: factId, text })).pipe(
      Effect.as(Message.Noted({ message: "记忆已改" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "没改成功" })),
    ),
);

const SaveJson = Command.make(
  "SaveJson",
  { args: { id: Schema.String, path: Schema.String, json: Schema.String, ok: Schema.String } },
  ({ id, path, json, ok }) =>
    Effect.tryPromise(() => post(`/api/merchants/${id}/${path}`, JSON.parse(json) as unknown)).pipe(
      Effect.as(Message.Noted({ message: ok })),
      Effect.orElseSucceed(() => Message.Failed({ message: "没有保存成功" })),
    ),
);

const NewThread = Command.make("NewThread", { args: { id: Schema.String } }, ({ id }) =>
  Effect.tryPromise(() => post(`/api/merchants/${id}/threads`)).pipe(
    Effect.as(Message.ThreadMade()),
    Effect.orElseSucceed(() => Message.Failed({ message: "新对话没开成" })),
  ),
);

const OpenThread = Command.make(
  "OpenThread",
  { args: { id: Schema.String, threadId: Schema.String } },
  ({ id, threadId }) =>
    Effect.tryPromise(() => post(`/api/merchants/${id}/threads/open`, { id: threadId })).pipe(
      Effect.as(Message.Noted({ message: "" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "切不过去" })),
    ),
);

const Tick = Command.make(
  "Tick",
  { args: { id: Schema.String, minutes: Schema.Number } },
  ({ id, minutes }) =>
    Effect.tryPromise(() => post(`/api/merchants/${id}/tick`, { minutes, merchantId: id })).pipe(
      Effect.as(Message.Noted({ message: `演示时钟已前进 ${minutes} 分钟` })),
      Effect.orElseSucceed(() => Message.Failed({ message: "时钟没拨动" })),
    ),
);

const Inject = Command.make(
  "Inject",
  { args: { id: Schema.String, event: Schema.String } },
  ({ id, event }) =>
    Effect.tryPromise(() => post(`/api/merchants/${id}/inject`, { event, merchantId: id })).pipe(
      Effect.as(Message.Noted({ message: "已写入一条演示事件" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "事件没写进去" })),
    ),
);

const Crash = Command.make("Crash", { args: {} }, () =>
  Effect.tryPromise(() => post("/api/admin/crash")).pipe(
    Effect.as(Message.Noted({ message: "已模拟崩溃，正在等待恢复…" })),
    Effect.orElseSucceed(() => Message.Failed({ message: "崩溃接口没响应，若页面还在请稍后刷新" })),
  ),
);

const Ack = Command.make("Ack", { args: { id: Schema.String } }, ({ id }) =>
  Effect.tryPromise(() => post(`/api/merchants/${id}/ack-resume`)).pipe(
    Effect.as(Message.Noted({ message: "" })),
    Effect.orElseSucceed(() => Message.Failed({ message: "标记失败" })),
  ),
);

const OpenEmployee = Command.make(
  "OpenEmployee",
  { args: { id: Schema.String, employeeId: Schema.String } },
  ({ id, employeeId }) =>
    Effect.tryPromise(() => post(`/api/merchants/${id}/employees/open`, { id: employeeId })).pipe(
      Effect.as(Message.Noted({ message: "" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "没能打开这位员工" })),
    ),
);

const InstallEmployee = Command.make(
  "InstallEmployee",
  {
    args: { id: Schema.String, templateId: Schema.String, paid: Schema.Boolean, ok: Schema.String },
  },
  ({ id, templateId, paid, ok }) =>
    Effect.tryPromise(() =>
      post(`/api/merchants/${id}/employees/install`, { templateId, paid, merchantId: id }),
    ).pipe(
      Effect.as(Message.Noted({ message: ok })),
      Effect.orElseSucceed(() => Message.Failed({ message: "没能安装" })),
    ),
);

const UninstallEmployee = Command.make(
  "UninstallEmployee",
  { args: { id: Schema.String, employeeId: Schema.String } },
  ({ id, employeeId }) =>
    Effect.tryPromise(() =>
      post(`/api/merchants/${id}/employees/uninstall`, { id: employeeId }),
    ).pipe(
      Effect.as(Message.Noted({ message: "已卸载" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "没能卸载" })),
    ),
);

const Propose = Command.make(
  "Propose",
  { args: { id: Schema.String, action: Schema.String, payload: Schema.String } },
  ({ id, action, payload }) =>
    Effect.tryPromise(() =>
      post(`/api/merchants/${id}/propose`, {
        action,
        payload: payload ? (JSON.parse(payload) as Record<string, unknown>) : {},
      }),
    ).pipe(
      Effect.as(Message.Noted({ message: "已提交审批" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "没能提交" })),
    ),
);

const RefreshInsight = Command.make(
  "RefreshInsight",
  { args: { id: Schema.String, artifactId: Schema.String } },
  ({ id, artifactId }) =>
    Effect.tryPromise(() =>
      post(`/api/merchants/${id}/artifacts/refresh`, { id: artifactId }),
    ).pipe(
      Effect.as(Message.Noted({ message: "" })),
      Effect.orElseSucceed(() => Message.Noted({ message: "" })),
    ),
);

export const App = Html.component({
  name: "ButlerDesk",
  model: Model,
  message: Message,
}).make({
  init: () => {
    const remembered = rememberedMerchant();
    return {
      screen: (remembered ? "desk" : "welcome") as const,
      merchantId: remembered ?? "wang-noodle",
      draft: "",
      query: "",
      dash: "",
      error: "",
      notice: "",
      settingsOpen: false,
      settingsTab: "memory" as const,
      sidebarOpen: false,
      switcher: false,
      dev: isDevMode(),
      devOpen: false,
      memoryDraft: "",
      editingMemoryId: "",
      editingMemoryText: "",
      edits: "{}",
      dutyJson: "",
      awaiting: false,
      openArtifactId: "",
      marketOpen: false,
      marketDetailId: "",
      payTemplateId: "",
      profileOpen: false,
      lastInsightFinger: "",
      lastInsightAt: 0,
      resumeAcked: false,
    };
  },
  update: {
    EnteredStore: ($, { id }) => {
      rememberMerchant(id);
      return $.evolve({
        screen: "desk" as const,
        merchantId: id,
        switcher: false,
        sidebarOpen: false,
        error: "",
        notice: "",
        resumeAcked: false,
        dutyJson: "",
        dash: "",
        openArtifactId: "",
        marketOpen: false,
        marketDetailId: "",
        payTemplateId: "",
        profileOpen: false,
      });
    },
    PressedSwitch: ($) => $.evolve({ switcher: true, settingsOpen: false }),
    ClosedSwitcher: ($) => $.evolve({ switcher: false }),
    Typed: ($, { text }) => {
      liveDraft = text;
      return $.evolve({ draft: text });
    },
    TypedQuery: ($, { text }) => $.evolve({ query: text }),
    TypedMemory: ($, { text }) => $.evolve({ memoryDraft: text }),
    TypedMemoryEdit: ($, { text }) => $.evolve({ editingMemoryText: text }),
    TypedDuty: ($, { json }) => $.evolve({ dutyJson: json }),
    TypedEdit: ($, { callId, key, value }) => {
      const edits = parseEdits($.model.edits);
      edits[callId] = { ...(edits[callId] ?? {}), [key]: value };
      return $.evolve({ edits: JSON.stringify(edits) });
    },
    FilledDraft: ($, { text }) => {
      writeComposerText(text);
      return $.evolve({ draft: text });
    },
    PressedSend: ($) => {
      hookComposer();
      const text = (
        readComposerText(liveDraft || $.model.draft) ||
        liveDraft ||
        $.model.draft
      ).trim();
      if (text === "") return $.set($.model);
      return $.run(Send.make({ id: $.model.merchantId, text }));
    },
    PressedNewThread: ($) => $.run(NewThread.make({ id: $.model.merchantId })),
    PressedOpenThread: ($, { id }) =>
      $.run(OpenThread.make({ id: $.model.merchantId, threadId: id })),
    PressedDecide: ($, { taskId, callId, allow }) => {
      const local = {
        ...(parseEdits($.model.edits)[callId] ?? {}),
        ...readApprovalEdits(callId),
      };
      return $.run(
        Decide.make({
          id: $.model.merchantId,
          taskId,
          callId,
          allow,
          payload: JSON.stringify(local),
        }),
      );
    },
    PressedRemember: ($) =>
      $.model.memoryDraft.trim() === ""
        ? $.set($.model)
        : $.run(Remember.make({ id: $.model.merchantId, text: $.model.memoryDraft.trim() })),
    PressedEditMemory: ($, { id, text }) =>
      $.evolve({ editingMemoryId: id, editingMemoryText: text }),
    PressedSaveMemory: ($) =>
      $.run(
        UpdateMemory.make({
          id: $.model.merchantId,
          factId: $.model.editingMemoryId,
          text: $.model.editingMemoryText,
        }),
      ),
    PressedDeleteMemory: ($, { id }) =>
      $.run(DeleteMemory.make({ id: $.model.merchantId, factId: id })),
    PressedSaveDuties: ($) =>
      $.model.dutyJson
        ? $.run(
            SaveJson.make({
              id: $.model.merchantId,
              path: "duties",
              json: $.model.dutyJson,
              ok: "职责已更新",
            }),
          )
        : $.set($.model),
    PressedSaveRoutines: ($, { json }) =>
      $.run(
        SaveJson.make({ id: $.model.merchantId, path: "routines", json, ok: "例行任务已更新" }),
      ),
    PressedSaveWatches: ($, { json }) =>
      $.run(SaveJson.make({ id: $.model.merchantId, path: "watches", json, ok: "监控已更新" })),
    PressedOpenSettings: ($, { tab }) => {
      const dash = parseDash($.model.dash);
      const dutyJson = tab === "duties" && dash ? JSON.stringify(dash.duties) : $.model.dutyJson;
      return $.evolve({
        settingsOpen: true,
        settingsTab: tab,
        sidebarOpen: false,
        profileOpen: false,
        dutyJson,
      });
    },
    PressedCloseSettings: ($) => $.evolve({ settingsOpen: false }),
    PressedToggleSidebar: ($) => $.evolve({ sidebarOpen: !$.model.sidebarOpen }),
    PressedToggleDev: ($) => $.evolve({ devOpen: !$.model.devOpen }),
    PressedTick: ($, { minutes }) => $.run(Tick.make({ id: $.model.merchantId, minutes })),
    PressedInject: ($, { event }) => $.run(Inject.make({ id: $.model.merchantId, event })),
    PressedCrash: ($) => $.run(Crash.make({})),
    PressedAck: ($) =>
      $.evolve({ resumeAcked: true, notice: "" }).run(Ack.make({ id: $.model.merchantId })),
    PressedOpenMarket: ($) =>
      $.evolve({ marketOpen: true, marketDetailId: "", sidebarOpen: false }),
    PressedCloseMarket: ($) =>
      $.evolve({ marketOpen: false, marketDetailId: "", payTemplateId: "" }),
    PressedMarketDetail: ($, { id }) => $.evolve({ marketDetailId: id }),
    PressedInstall: ($, { id }) =>
      $.evolve({
        marketOpen: false,
        marketDetailId: "",
        payTemplateId: "",
        openArtifactId: "",
        profileOpen: false,
      }).run(
        InstallEmployee.make({
          id: $.model.merchantId,
          templateId: id,
          paid: false,
          ok: "已安装，开始在岗工作",
        }),
      ),
    PressedBuy: ($, { id }) => $.evolve({ payTemplateId: id }),
    PressedConfirmPay: ($, { id }) =>
      $.evolve({
        payTemplateId: "",
        marketOpen: false,
        marketDetailId: "",
        profileOpen: false,
      }).run(
        InstallEmployee.make({
          id: $.model.merchantId,
          templateId: id,
          paid: true,
          ok: "支付成功，已安装并开始工作",
        }),
      ),
    PressedClosePay: ($) => $.evolve({ payTemplateId: "" }),
    PressedOpenProfile: ($) =>
      $.evolve({ profileOpen: true, settingsOpen: false, sidebarOpen: false }),
    PressedCloseProfile: ($) => $.evolve({ profileOpen: false }),
    PressedUninstall: ($, { id }) =>
      $.evolve({ profileOpen: false, openArtifactId: "" }).run(
        UninstallEmployee.make({ id: $.model.merchantId, employeeId: id }),
      ),
    PressedOpenEmployee: ($, { id }) =>
      $.evolve({
        openArtifactId: "",
        profileOpen: false,
        settingsOpen: false,
        sidebarOpen: false,
        draft: "",
      }).run(OpenEmployee.make({ id: $.model.merchantId, employeeId: id })),
    PressedOpenArtifact: ($, { id }) => {
      const dash = parseDash($.model.dash);
      return $.evolve({
        openArtifactId: id,
        lastInsightFinger: dash?.board?.fingerprint ?? "",
        lastInsightAt: Date.now(),
      });
    },
    PressedCloseArtifact: ($) => $.evolve({ openArtifactId: "" }),
    PressedPropose: ($, { action, payload }) =>
      $.run(Propose.make({ id: $.model.merchantId, action, payload })),
    GotDash: ($, { json }) => {
      const next = parseDash(json);
      const prev = parseDash($.model.dash);
      const progressed =
        next !== null &&
        prev !== null &&
        (next.messages.length > prev.messages.length ||
          (next.tools?.length ?? 0) > (prev.tools?.length ?? 0) ||
          (next.approvals?.length ?? 0) > (prev.approvals?.length ?? 0) ||
          Boolean(next.partial) !== Boolean(prev.partial) ||
          next.partial !== prev.partial);
      if (progressed) {
        requestAnimationFrame(() => {
          const pane = document.querySelector(".thread-view");
          if (pane) pane.scrollTop = pane.scrollHeight;
        });
      }
      const awaiting = Boolean(next?.partial) || ($.model.awaiting && !progressed);
      const finger = next?.board?.fingerprint ?? "";
      const shouldRefresh =
        Boolean($.model.openArtifactId) &&
        Boolean(finger) &&
        finger !== $.model.lastInsightFinger &&
        Date.now() - $.model.lastInsightAt > 8000;
      const notice =
        next?.resumed &&
        ($.model.notice === CRASH_NOTICE || $.model.notice === "已模拟崩溃，正在等待恢复…")
          ? ""
          : $.model.notice;
      const evolved = $.evolve({
        dash: json,
        error: "",
        awaiting,
        notice,
        lastInsightFinger: shouldRefresh ? finger : $.model.lastInsightFinger,
        lastInsightAt: shouldRefresh ? Date.now() : $.model.lastInsightAt,
      });
      return shouldRefresh
        ? evolved.run(
            RefreshInsight.make({ id: $.model.merchantId, artifactId: $.model.openArtifactId }),
          )
        : evolved;
    },
    Failed: ($, { message }) => $.evolve({ error: message }),
    Noted: ($, { message }) =>
      $.evolve({
        notice: message,
        resumeAcked: message === CRASH_NOTICE ? false : $.model.resumeAcked,
        memoryDraft: message === "记下了" ? "" : $.model.memoryDraft,
        editingMemoryId: message === "记忆已改" ? "" : $.model.editingMemoryId,
      }),
    Sent: ($) => {
      writeComposerText("");
      return $.evolve({ draft: "", notice: "", awaiting: true });
    },
    ThreadMade: ($) => $.evolve({ draft: "", notice: "", sidebarOpen: false }),
  },
  subscriptions: ($) =>
    $.model.screen === "desk"
      ? [
          Subscription.make("live", $.model.merchantId, (merchantId) =>
            Stream.callback(
              (queue) =>
                Effect.acquireRelease(
                  Effect.sync(() => {
                    let source: EventSource | null = null;
                    let poll: number | undefined;
                    let lastBeat = 0;
                    let timer: number | undefined;
                    let lastJson = "";
                    let pending: string | null = null;
                    let held = false;
                    const busy = () => held || editingUi();
                    const offer = (json: string) => {
                      lastBeat = Date.now();
                      if (json === lastJson) return;
                      if (busy()) {
                        pending = json;
                        return;
                      }
                      lastJson = json;
                      pending = null;
                      void Effect.runFork(Queue.offer(queue, Message.GotDash({ json })));
                    };
                    const flush = () => {
                      if (pending && !busy()) {
                        const json = pending;
                        pending = null;
                        offer(json);
                      }
                    };
                    const onDown = () => {
                      held = true;
                    };
                    const onUp = () => {
                      held = false;
                      flush();
                    };
                    document.addEventListener("pointerdown", onDown, true);
                    document.addEventListener("pointerup", onUp, true);
                    document.addEventListener("pointercancel", onUp, true);
                    document.addEventListener("focusout", flush, true);
                    const flushTimer = window.setInterval(flush, 250);
                    const connect = () => {
                      source?.close();
                      source = new EventSource(`/api/merchants/${merchantId}/events`);
                      source.onmessage = (event) => offer(event.data);
                      source.onerror = () => {
                        if (source && source.readyState === EventSource.CLOSED) {
                          if (timer) window.clearTimeout(timer);
                          timer = window.setTimeout(connect, 400);
                        }
                      };
                    };
                    connect();
                    poll = window.setInterval(() => {
                      if (Date.now() - lastBeat > 1500) {
                        void fetch(`/api/merchants/${merchantId}`)
                          .then((response) => response.text())
                          .then(offer)
                          .catch(() => undefined);
                        if (!source || source.readyState === EventSource.CLOSED) connect();
                      }
                    }, 1000);
                    return {
                      close() {
                        source?.close();
                        if (poll) window.clearInterval(poll);
                        if (timer) window.clearTimeout(timer);
                        window.clearInterval(flushTimer);
                        document.removeEventListener("pointerdown", onDown, true);
                        document.removeEventListener("pointerup", onUp, true);
                        document.removeEventListener("pointercancel", onUp, true);
                        document.removeEventListener("focusout", flush, true);
                      },
                    };
                  }),
                  (handle) => Effect.sync(() => handle.close()),
                ),
              { bufferSize: 8, strategy: "sliding" as const },
            ),
          ),
        ]
      : [],
  view: (h, model) => {
    if (model.screen === "welcome" || model.switcher) return welcome(h, model.switcher);
    const dash = parseDash(model.dash);
    return desk(h, model, dash);
  },
});

function welcome(h: Html.H, switching: boolean) {
  return h.div.class("welcome").children(
    h.div.class("welcome-card").children(
      h.div.class("mark").children("管"),
      h.h1(switching ? "切换门店" : "商户智能管家"),
      h.p
        .class("tagline")
        .children(
          switching
            ? "换一家店，对话和例行任务会跟着门店走。"
            : "帮你看着订单、评价、库存和营业额。用平常说话的方式交代就行。",
        ),
      h.div.class("store-list").children(
        ...merchants.map((merchant) =>
          h.button
            .class("store")
            .on("click", Message.EnteredStore({ id: merchant.id }))
            .children(
              h.span.class("avatar").children(merchant.initial),
              h.span.children(h.b(merchant.name), h.small(`${merchant.shop} · ${merchant.boss}`)),
            ),
        ),
      ),
      switching
        ? h.p.children(
            h.button
              .class("text-btn")
              .on("click", Message.ClosedSwitcher())
              .children("返回当前门店"),
          )
        : h.span(),
    ),
  );
}

function desk(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  const shop = shopOf(model.merchantId);
  const overlays = [];
  if (model.sidebarOpen) {
    overlays.push(h.div.class("scrim side").on("click", Message.PressedToggleSidebar()));
  }
  if (model.settingsOpen) overlays.push(settings(h, model, dash));
  if (model.dev) overlays.push(devPanel(h, model, dash));
  if (model.marketOpen) overlays.push(marketPage(h, model, dash));
  if (model.profileOpen) overlays.push(profilePage(h, model, dash));
  if (model.payTemplateId) overlays.push(paySheet(h, model, dash));
  const artifact = (dash?.artifacts ?? []).find((item) => item.id === model.openArtifactId);
  const split = Boolean(artifact && dash?.board);
  const overlaying = Boolean(
    model.marketOpen || model.profileOpen || model.settingsOpen || model.payTemplateId,
  );
  const me =
    (dash?.employees ?? []).find((item) => item.id === dash?.activeEmployeeId) ?? undefined;
  return h.div.class("app-root").children(
    h.div.class(split ? "desk is-split" : "desk").children(
      sidebar(h, model, dash, shop),
      h.main.class("stage").children(
        h.div.class("topbar").children(
          h.div.class("top-left").children(
            h.button
              .class("menu")
              .on("click", Message.PressedToggleSidebar())
              .attr("title", "菜单")
              .children("☰"),
            h.button
              .class("bot-pill")
              .on("click", Message.PressedOpenProfile())
              .attr("title", "员工资料")
              .children(
                h.span
                  .class("dot")
                  .attr("style", me ? `background:${me.accent}` : "")
                  .children(me?.avatar ?? "店"),
                `${me?.name ?? employeeName(dash) ?? "店长助理"} · ${dash?.name ?? shop.name}`,
              ),
          ),
          h.div.class("clock").children(dash ? `上海时间 ${dash.clockLabel}` : "正在开门…"),
        ),
        statusBanner(h, model, dash),
        chatColumn(h, model, dash, shop, overlaying),
        overlaying
          ? h.span()
          : h.div.class("composer-dock").children(
              h.div.class("composer").children(
                h.textarea
                  .class("composer-input")
                  .attr(
                    "placeholder",
                    `跟${employeeName(dash) ?? "店长助理"}说，例如「帮我看看今天差评」`,
                  )
                  .attr("rows", "1")
                  .value(
                    composerFocused() ? liveDraft || readComposerText(model.draft) : model.draft,
                  )
                  .on("input", ({ value }) => Message.Typed({ text: value }))
                  .on("keydown", (event) => {
                    if (event.key === "Enter" && !event.shift && !event.composing)
                      return Message.PressedSend();
                    return undefined;
                  }),
                h.button.class("send").on("click", Message.PressedSend()).children("↑"),
              ),
            ),
      ),
      split && artifact && dash
        ? artifactPane(
            h,
            artifact,
            dash.board,
            dash.clockLabel,
            Message.PressedCloseArtifact(),
            (action, payload) =>
              Message.PressedPropose({ action, payload: JSON.stringify(payload) }),
          )
        : h.span(),
    ),
    ...overlays,
  );
}

function sidebar(
  h: Html.H,
  model: typeof Model.Type,
  dash: Dashboard | null,
  shop: (typeof merchants)[number],
) {
  const q = model.query.trim();
  const people = (dash?.employees ?? []).filter(
    (item) => !q || item.name.includes(q) || item.title.includes(q) || item.tagline.includes(q),
  );
  const boards = (dash?.artifacts ?? []).filter((item) => !q || item.title.includes(q));
  return h.aside.class(model.sidebarOpen ? "sidebar open" : "sidebar").children(
    h.div
      .class("brand-row")
      .children(
        h.div.class("mark mark-sm").children("管"),
        h.div.children(
          h.span.class("name").children("数字员工"),
          h.span.class("sub").children("美团餐饮 · 商家端"),
        ),
      ),
    h.div.class("side-tools").children(
      h.input
        .class("search")
        .attr("placeholder", "搜索员工")
        .value(model.query)
        .on("input", ({ value }) => Message.TypedQuery({ text: value })),
    ),
    h.div.class("section-label").children("在岗员工"),
    h.div
      .class("thread-list employee-list")
      .children(
        ...(people.length
          ? people.map((item) => employeeRow(h, item, dash?.activeEmployeeId === item.id))
          : [h.p.class("tagline pad").children("还没有安装员工")]),
      ),
    boards.length
      ? h.div.class("board-side").children(
          h.div.class("section-label").children("看板"),
          ...boards.map((item) =>
            h.button
              .class("thread")
              .attr("data-on", String(item.id === model.openArtifactId))
              .on("click", Message.PressedOpenArtifact({ id: item.id }))
              .children(h.b(item.title), h.small(timeLabel(item.updatedAt || item.createdAt))),
          ),
        )
      : h.span(),
    h.div.class("side-foot").children(
      h.button
        .class("market-link")
        .on("click", Message.PressedOpenMarket())
        .children(h.span.class("market-ico").children("市"), "员工市场"),
      h.div.class("side-links").children(
        h.button
          .on("click", Message.PressedOpenSettings({ tab: "memory" }))
          .attr("title", "记忆")
          .children("记忆"),
        h.button
          .on("click", Message.PressedOpenSettings({ tab: "routines" }))
          .attr("title", "例行 / 监控")
          .children("例行"),
        h.button
          .on("click", Message.PressedOpenSettings({ tab: "duties" }))
          .attr("title", "职责与打扰")
          .children("职责"),
        h.button
          .on("click", Message.PressedOpenSettings({ tab: "sources" }))
          .attr("title", "数据源")
          .children("数据源"),
      ),
      h.button
        .class("account")
        .on("click", Message.PressedSwitch())
        .children(
          h.span.class("avatar").children(shop.initial),
          h.span.children(
            h.b(dash?.name ?? shop.name),
            h.small(`${dash?.shop ?? shop.shop} · ${dash?.boss ?? shop.boss}`),
          ),
        ),
    ),
  );
}

function chatColumn(
  h: Html.H,
  model: typeof Model.Type,
  dash: Dashboard | null,
  shop: (typeof merchants)[number],
  overlaying = false,
) {
  const threadId = dash?.activeThreadId ?? "main";
  const lines = (dash?.messages ?? []).filter(
    (line) =>
      !line.threadId ||
      line.threadId === threadId ||
      line.threadId === dash?.activeEmployeeId ||
      Boolean(line.artifactId),
  );
  const approvals = (dash?.approvals ?? []).filter(
    (card) =>
      card.taskId &&
      (!card.threadId || card.threadId === threadId || card.threadId === dash?.activeEmployeeId),
  );
  if (lines.length === 0 && !dash?.partial && approvals.length === 0 && !model.awaiting) {
    return h.div
      .class("thread-view")
      .children(
        h.div
          .class("col")
          .children(
            h.div
              .class("empty")
              .children(
                h.h2(`你好，${dash?.boss ?? shop.boss}`),
                h.p(
                  `我是${employeeName(dash) ?? "店长助理"}，一直在这家店值班。直接打字交代就行，不必找按钮。`,
                ),
                overlaying
                  ? h.span()
                  : h.div
                      .class("hints")
                      .children(
                        ...hints(model.merchantId).map((text) =>
                          h.button
                            .class("hint")
                            .on("click", Message.FilledDraft({ text }))
                            .children(text),
                        ),
                      ),
              ),
          ),
      );
  }
  const items: ReturnType<Html.H["div"]>[] = [];
  let lastDay = "";
  const used = new Set<string>();
  const ordered = [...lines].sort((a, b) => a.at - b.at);
  for (const line of ordered) {
    const day = dayLabel(line.at);
    if (day !== lastDay) {
      lastDay = day;
      items.push(h.div.class("date-stamp").children(day));
    }
    items.push(renderLine(h, line, dash));
    if (line.role === "tool") {
      const card = approvals.find(
        (item) =>
          item.callId && (line.id === `tool-${item.callId}` || line.text.includes(item.title)),
      );
      if (card && !used.has(card.callId)) {
        used.add(card.callId);
        items.push(approvalCard(h, model, card));
      }
    }
  }
  for (const card of approvals) {
    if (!used.has(card.callId)) items.push(approvalCard(h, model, card));
  }
  if (dash?.partial) {
    items.push(
      h.div
        .class("row butler")
        .children(
          h.div.class("who").children("管家"),
          h.div.class("bubble butler partial").children(dash.partial),
        ),
    );
  } else if (model.awaiting) {
    items.push(
      h.div
        .class("row butler")
        .children(
          h.div.class("who").children("管家"),
          h.div.class("bubble butler partial").children("正在回复…"),
        ),
    );
  }
  return h.div.class("thread-view").children(h.div.class("col").children(...items));
}

function renderLine(h: Html.H, line: ChatLine, dash: Dashboard | null) {
  if (line.artifactId && dash?.board) {
    const artifact = (dash.artifacts ?? []).find((item) => item.id === line.artifactId);
    if (artifact) {
      return artifactCard(
        h,
        artifact,
        dash.board,
        Message.PressedOpenArtifact({ id: artifact.id }),
      );
    }
  }
  if (line.role === "tool") {
    const [label, ...rest] = line.text.split("\n");
    const detail = rest.join("\n").trim();
    return h.div
      .class("row tool")
      .children(
        h.div
          .class("tool-card")
          .children(
            h.div
              .class("kicker")
              .children(line.toolStatus === "waiting" ? "等待批准" : "已调用工具"),
            h.strong(line.toolLabel ?? label ?? "工具"),
            detail
              ? looksLikeJson(detail)
                ? h.pre.children(pretty(scrubToolDetail(detail)))
                : h.div.children(...rich(h, scrubInternalIds(detail) || detail))
              : h.span(),
          ),
      );
  }
  if (line.role === "proactive") {
    const text = cleanProactive(line.text);
    const kicker =
      /营业额|今日简报|每日/.test(text) || line.id.startsWith("brief")
        ? "每日简报"
        : "管家主动提醒";
    return h.div
      .class("row proactive")
      .children(
        h.div
          .class("proactive-card")
          .children(
            h.div.class("kicker").children(kicker),
            ...rich(h, text),
            h.div.class("who").children(timeLabel(line.at)),
          ),
      );
  }
  const mine = line.role === "boss";
  return h.div
    .class(`row ${line.role}`)
    .children(
      h.div.class("who").children(mine ? timeLabel(line.at) : `管家 · ${timeLabel(line.at)}`),
      h.div.class(`bubble ${line.role}`).children(...(mine ? [line.text] : rich(h, line.text))),
    );
}

function cleanProactive(text: string): string {
  const stripped = text
    .replaceAll("【大象】", "")
    .replace(/\b(Silent|Digest|Interrupt|Approval)\b/g, "")
    .replace(/^[：:\s]+/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const lines = stripped
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return [...new Set(lines)].join("\n");
}

function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  return (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  );
}

function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function scrubToolDetail(text: string): string {
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return text;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === "reviewId" || key === "skuId" || key === "merchantId") continue;
      if (typeof item === "string" && scrubInternalIds(item) === "" && item.trim() !== "") continue;
      out[key] = item;
    }
    return JSON.stringify(out);
  } catch {
    return scrubInternalIds(text) || text;
  }
}

function approvalCard(h: Html.H, model: typeof Model.Type, card: Dashboard["approvals"][number]) {
  const local = parseEdits(model.edits)[card.callId] ?? {};
  const fields = visiblePayloadFields({ ...(card.payload ?? {}), ...local });
  return h.div.class("row tool").children(
    h.div.class("approval-card").children(
      h.div.class("kicker").children("需要你批准"),
      h.h3(card.title),
      ...fields.map((field) =>
        h.div.class("field").children(
          h.label(FIELD_LABELS[field.key] ?? field.key),
          field.value.length > 40
            ? h.textarea
                .attr("data-approval-call", card.callId)
                .attr("data-approval-key", field.key)
                .value(local[field.key] ?? field.value)
                .on("input", ({ value }) =>
                  Message.TypedEdit({ callId: card.callId, key: field.key, value }),
                )
            : h.input
                .attr("type", "text")
                .attr("data-approval-call", card.callId)
                .attr("data-approval-key", field.key)
                .value(local[field.key] ?? field.value)
                .on("input", ({ value }) =>
                  Message.TypedEdit({ callId: card.callId, key: field.key, value }),
                ),
        ),
      ),
      fields.length === 0 ? h.p.class("tagline").children(card.detail) : h.span(),
      h.div.class("actions").children(
        h.button
          .class("btn primary")
          .on(
            "click",
            Message.PressedDecide({ taskId: card.taskId, callId: card.callId, allow: true }),
          )
          .children("批准并执行"),
        h.button
          .class("btn danger")
          .on(
            "click",
            Message.PressedDecide({ taskId: card.taskId, callId: card.callId, allow: false }),
          )
          .children("拒绝"),
      ),
    ),
  );
}

function settings(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  const tabs: { id: SettingsTab; label: string }[] = [
    { id: "memory", label: "记忆" },
    { id: "routines", label: "例行 / 监控" },
    { id: "duties", label: "职责与打扰" },
    { id: "sources", label: "数据源" },
  ];
  return h.div.children(
    h.div.class("scrim").on("click", Message.PressedCloseSettings()),
    h.aside.class("sheet").children(
      h.div
        .class("sheet-head")
        .children(
          h.h2("设置"),
          h.button.class("text-btn").on("click", Message.PressedCloseSettings()).children("关闭"),
        ),
      h.div.class("sheet-nav").children(
        ...tabs.map((tab) =>
          h.button
            .attr("data-on", String(model.settingsTab === tab.id))
            .on("click", Message.PressedOpenSettings({ tab: tab.id }))
            .children(tab.label),
        ),
      ),
      h.div.class("sheet-body").children(settingsBody(h, model, dash)),
    ),
  );
}

function settingsBody(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  if (model.settingsTab === "memory") {
    return h.div.children(
      ...(dash?.memory.length
        ? dash.memory.map((fact) =>
            h.div.class("item").children(
              model.editingMemoryId === fact.id
                ? h.div.children(
                    h.textarea
                      .value(model.editingMemoryText)
                      .on("input", ({ value }) => Message.TypedMemoryEdit({ text: value })),
                    h.div.class("actions").children(
                      h.button
                        .class("btn primary")
                        .on("click", Message.PressedSaveMemory())
                        .children("保存"),
                      h.button
                        .class("btn quiet")
                        .on("click", Message.PressedEditMemory({ id: "", text: "" }))
                        .children("取消"),
                    ),
                  )
                : h.div.children(
                    h.p(fact.text),
                    h.div
                      .class("meta")
                      .children(
                        `${fact.source === "boss" ? "老板交代" : "管家记下"} · ${timeLabel(fact.at)}`,
                      ),
                    h.div.class("actions").children(
                      h.button
                        .class("btn quiet")
                        .on("click", Message.PressedEditMemory({ id: fact.id, text: fact.text }))
                        .children("编辑"),
                      h.button
                        .class("btn danger")
                        .on("click", Message.PressedDeleteMemory({ id: fact.id }))
                        .children("删除"),
                    ),
                  ),
            ),
          )
        : [
            h.p.class("tagline").children("还没有记下的习惯。可以直接在对话里说「以后叫我王哥」。"),
          ]),
      h.div.class("field").children(
        h.label("补记一条"),
        h.input
          .attr("type", "text")
          .attr("placeholder", "例如：午市不要打电话")
          .value(model.memoryDraft)
          .on("input", ({ value }) => Message.TypedMemory({ text: value })),
      ),
      h.button.class("btn primary").on("click", Message.PressedRemember()).children("记住"),
    );
  }
  if (model.settingsTab === "routines") {
    return h.div.children(
      h.p
        .class("tagline")
        .children("这些是老板用对话约好的例行任务和监控。也可以在这里暂停或删掉。"),
      ...(dash?.routines.length
        ? dash.routines.map((routine) => routineItem(h, dash.routines, routine))
        : [h.p.class("tagline").children("还没有例行任务。试着说「每天早上9点给我发个日报」。")]),
      h.h3.class("section-label").children("监控"),
      ...(dash?.watches.length
        ? dash.watches.map((watch) => watchItem(h, dash.watches, watch))
        : [h.p.class("tagline").children("还没有监控。试着说「牛骨汤少于8份提醒我」。")]),
    );
  }
  if (model.settingsTab === "duties") {
    const duties = model.dutyJson ? (JSON.parse(model.dutyJson) as DutyFile) : dash?.duties;
    if (!duties) return h.p.class("tagline").children("正在读取职责…");
    const concerns = ["reviews", "prep", "inventory", "revenue"] as const;
    const labels: Record<(typeof concerns)[number], string> = {
      reviews: "评价",
      prep: "出餐",
      inventory: "库存",
      revenue: "营业额",
    };
    return h.div.children(
      h.p.class("tagline").children("管家按这些职责决定什么该打断你，什么收进日报。"),
      h.p.class("section-label").children("关注范围"),
      ...concerns.map((concern) =>
        h.div.class("toggle-row item").children(
          h.span(labels[concern]),
          h.button
            .class("switch")
            .attr("data-on", String(duties.concerns.includes(concern)))
            .on(
              "click",
              Message.TypedDuty({ json: JSON.stringify(toggleConcern(duties, concern)) }),
            ),
        ),
      ),
      numberField(h, "差评阈值（星级不超过）", String(duties.thresholds.badReviewRating), (value) =>
        Message.TypedDuty({
          json: JSON.stringify(patchThreshold(duties, "badReviewRating", value)),
        }),
      ),
      numberField(h, "出餐超时（分钟）", String(duties.thresholds.prepMinutes), (value) =>
        Message.TypedDuty({ json: JSON.stringify(patchThreshold(duties, "prepMinutes", value)) }),
      ),
      numberField(h, "库存告急（份数低于）", String(duties.thresholds.inventoryUnits), (value) =>
        Message.TypedDuty({
          json: JSON.stringify(patchThreshold(duties, "inventoryUnits", value)),
        }),
      ),
      numberField(h, "营业额下跌（%）", String(duties.thresholds.revenueDropPct), (value) =>
        Message.TypedDuty({
          json: JSON.stringify(patchThreshold(duties, "revenueDropPct", value)),
        }),
      ),
      h.div.class("toggle-row item").children(
        h.span("高峰只打断 P0"),
        h.button
          .class("switch")
          .attr("data-on", String(duties.peakOnlyP0))
          .on(
            "click",
            Message.TypedDuty({
              json: JSON.stringify({ ...duties, peakOnlyP0: !duties.peakOnlyP0 }),
            }),
          ),
      ),
      numberField(h, "合并窗口（分钟）", String(duties.mergeWindowMinutes), (value) =>
        Message.TypedDuty({
          json: JSON.stringify({ ...duties, mergeWindowMinutes: Number(value) || 0 }),
        }),
      ),
      numberField(h, "同类重复抑制（分钟）", String(duties.repeatSuppressMinutes), (value) =>
        Message.TypedDuty({
          json: JSON.stringify({ ...duties, repeatSuppressMinutes: Number(value) || 0 }),
        }),
      ),
      h.button.class("btn primary").on("click", Message.PressedSaveDuties()).children("保存职责"),
    );
  }
  return h.div.children(
    ...(dash?.connections ?? []).map((item) =>
      h.div
        .class("item source")
        .children(
          h.span.class("dot"),
          h.div.children(
            h.b(item.name),
            h.p.class("meta").children(item.detail + (item.connected ? " · 已连接" : " · 未连接")),
          ),
        ),
    ),
    h.p
      .class("tagline")
      .children(
        dash ? `${dash.model} · ${dash.runtime === "celld" ? "celld 持久运行" : "本机回退"}` : "",
      ),
  );
}

function routineItem(h: Html.H, routines: readonly Routine[], routine: Routine) {
  const next = routines.map((item) =>
    item.id === routine.id ? { ...item, enabled: !item.enabled } : item,
  );
  const removed = routines.filter((item) => item.id !== routine.id);
  return h.div.class("item").children(
    h.div.class("toggle-row").children(
      h.div.children(
        h.b(routine.label),
        h.div
          .class("meta")
          .children(`每天 ${routine.time} · ${routine.kind === "patrol" ? "巡检" : "日报"}`),
      ),
      h.button
        .class("switch")
        .attr("data-on", String(routine.enabled))
        .on("click", Message.PressedSaveRoutines({ json: JSON.stringify(next) })),
    ),
    h.div.class("actions").children(
      h.button
        .class("btn danger")
        .on("click", Message.PressedSaveRoutines({ json: JSON.stringify(removed) }))
        .children("删除"),
    ),
  );
}

function watchItem(h: Html.H, watches: readonly Watch[], watch: Watch) {
  const next = watches.map((item) =>
    item.id === watch.id ? { ...item, enabled: !item.enabled } : item,
  );
  const removed = watches.filter((item) => item.id !== watch.id);
  return h.div.class("item").children(
    h.div.class("toggle-row").children(
      h.div.children(
        h.b(watch.label),
        h.div.class("meta").children(`${watch.target ?? watch.kind} · 阈值 ${watch.threshold}`),
      ),
      h.button
        .class("switch")
        .attr("data-on", String(watch.enabled))
        .on("click", Message.PressedSaveWatches({ json: JSON.stringify(next) })),
    ),
    h.div.class("actions").children(
      h.button
        .class("btn danger")
        .on("click", Message.PressedSaveWatches({ json: JSON.stringify(removed) }))
        .children("删除"),
    ),
  );
}

function numberField(h: Html.H, label: string, value: string, onInput: (value: string) => unknown) {
  return h.div.class("field").children(
    h.label(label),
    h.input
      .attr("type", "number")
      .value(value)
      .on("input", ({ value }) => onInput(value) as never),
  );
}

function toggleConcern(duties: DutyFile, concern: DutyFile["concerns"][number]): DutyFile {
  const has = duties.concerns.includes(concern);
  const concerns = has
    ? duties.concerns.filter((item) => item !== concern)
    : [...duties.concerns, concern];
  return { ...duties, concerns };
}

function patchThreshold(
  duties: DutyFile,
  key: keyof DutyFile["thresholds"],
  value: string,
): DutyFile {
  return { ...duties, thresholds: { ...duties.thresholds, [key]: Number(value) || 0 } };
}

function statusBanner(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  if (model.error) return h.div.class("banner err").children(model.error);
  if (dash?.resumed && !model.resumeAcked) {
    return h.div
      .class("banner ok")
      .children(
        h.span(RESUME_NOTICE),
        h.button.class("text-btn").on("click", Message.PressedAck()).children("知道了"),
      );
  }
  if (model.notice) return h.div.class("banner info").children(model.notice);
  return h.span();
}

function devPanel(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  const events = [
    ["bad_review", "写入差评"],
    ["prep_delay", "出餐延误"],
    ["low_stock", "库存告急"],
    ["revenue_drop", "营业额下跌"],
  ] as const;
  if (!model.devOpen) {
    return h.button
      .class("dev-chip")
      .attr("title", "打开演示控制")
      .on("click", Message.PressedToggleDev())
      .children("演示");
  }
  return h.div
    .class("dev")
    .children(
      h.div
        .class("dev-head")
        .children(
          h.h3("演示控制"),
          h.button.class("text-btn").on("click", Message.PressedToggleDev()).children("收起"),
        ),
      h.p.children(dash ? `时钟 ${dash.clockLabel}` : "等待店档"),
      h.div
        .class("row-inline")
        .children(
          h.button.on("click", Message.PressedTick({ minutes: 15 })).children("+15 分钟"),
          h.button.on("click", Message.PressedTick({ minutes: 60 })).children("+1 小时"),
          h.button.on("click", Message.PressedTick({ minutes: 24 * 60 })).children("+1 天"),
        ),
      h.div
        .class("row-inline tight")
        .children(
          ...events.map(([id, label]) =>
            h.button.on("click", Message.PressedInject({ event: id })).children(label),
          ),
        ),
      h.div
        .class("row-inline tight")
        .children(h.button.on("click", Message.PressedCrash()).children("模拟崩溃")),
    );
}

function employeeName(dash: Dashboard | null): string | undefined {
  const id = dash?.activeEmployeeId;
  return (dash?.employees ?? []).find((item) => item.id === id)?.name;
}

function employeeRow(h: Html.H, item: EmployeeCard, active: boolean) {
  return h.button
    .class("employee")
    .attr("data-id", item.id)
    .attr("data-on", String(active))
    .on("click", Message.PressedOpenEmployee({ id: item.id }))
    .children(
      h.span.class("emp-avatar").attr("style", `background:${item.accent}`).children(item.avatar),
      h.span
        .class("emp-copy")
        .children(h.b(item.name), h.small(employeePreview(item.lastText) || item.tagline)),
      item.unread > 0
        ? h.span.class("badge").children(String(item.unread > 9 ? "9+" : item.unread))
        : h.span(),
    );
}

function marketPage(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  const listings = dash?.market ?? [];
  const detail = listings.find((item) => item.id === model.marketDetailId);
  return h.div.class("market-root").children(
    h.div.class("scrim").on("click", Message.PressedCloseMarket()),
    h.div.class("market-sheet").children(
      h.div.class("sheet-head").children(
        detail
          ? h.button
              .class("text-btn")
              .on("click", Message.PressedMarketDetail({ id: "" }))
              .children("← 市场")
          : h.h2("员工市场"),
        h.button.class("text-btn").on("click", Message.PressedCloseMarket()).children("关闭"),
      ),
      detail ? marketDetail(h, detail) : marketGrid(h, listings),
    ),
  );
}

function marketGrid(h: Html.H, listings: readonly MarketListing[]) {
  return h.div.class("market-grid").children(
    ...listings.map((item) =>
      h.button
        .class("market-card")
        .on("click", Message.PressedMarketDetail({ id: item.id }))
        .children(
          h.div
            .class("market-card-head")
            .children(
              h.span
                .class("emp-avatar lg")
                .attr("style", `background:${item.accent}`)
                .children(item.avatar),
              h.div.class("market-card-name").children(h.b(item.name), h.small(item.title)),
              h.span
                .class(item.price.kind === "free" ? "price free" : "price")
                .children(priceLabel(item.price)),
            ),
          h.p(item.tagline),
          h.div
            .class("market-meta")
            .children(
              h.span(`★ ${item.rating.toFixed(1)}`),
              h.span(`${item.installs.toLocaleString("zh-CN")} 人安装`),
              item.installed ? h.span.class("tag done").children("已安装") : h.span(),
            ),
        ),
    ),
  );
}

function marketDetail(h: Html.H, item: MarketListing) {
  const install = item.installed
    ? h.button.class("btn").attr("disabled", "true").children("已安装")
    : item.price.kind === "free"
      ? h.button
          .class("btn primary")
          .on("click", Message.PressedInstall({ id: item.id }))
          .children("免费安装")
      : h.button
          .class("btn primary")
          .on("click", Message.PressedBuy({ id: item.id }))
          .children(`购买 ${priceLabel(item.price)}`);
  return h.div
    .class("market-detail")
    .children(
      h.div
        .class("market-hero")
        .children(
          h.span
            .class("emp-avatar xl")
            .attr("style", `background:${item.accent}`)
            .children(item.avatar),
          h.div.children(
            h.h2(item.name),
            h.p.class("tagline").children(item.title),
            h.div
              .class("market-meta")
              .children(
                h.span(`★ ${item.rating.toFixed(1)}`),
                h.span(`${item.installs.toLocaleString("zh-CN")} 人安装`),
                h.span
                  .class(item.price.kind === "free" ? "price free" : "price")
                  .children(priceLabel(item.price)),
              ),
          ),
        ),
      h.p(item.description),
      h.h3("会做什么"),
      h.div
        .class("chip-row")
        .children(...item.tools.map((tool) => h.span.class("kpi-chip").children(tool))),
      h.h3("需要的数据"),
      h.ul.class("board-list").children(...item.dataNeeds.map((need) => h.li.children(need))),
      h.div.class("actions").children(install),
    );
}

function paySheet(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  const item = (dash?.market ?? []).find((row) => row.id === model.payTemplateId);
  if (!item) return h.span();
  const amount = item.price.kind === "monthly" ? item.price.amount : 0;
  return h.div.class("pay-root").children(
    h.div.class("scrim").on("click", Message.PressedClosePay()),
    h.div.class("pay-sheet").children(
      h.div.class("pay-head").children("美团支付"),
      h.div.class("pay-body").children(
        h.p.class("tagline").children(`购买数字员工「${item.name}」`),
        h.div.class("pay-amount").children(`¥${amount.toFixed(1)}`),
        h.p.class("tagline").children("按月订阅，可随时在员工资料里卸载。"),
        h.p.class("tagline").children("此为演示，不会真实扣款。"),
        h.button
          .class("btn primary pay-btn")
          .on("click", Message.PressedConfirmPay({ id: item.id }))
          .children(`确认支付 ¥${amount.toFixed(1)}`),
        h.button.class("text-btn").on("click", Message.PressedClosePay()).children("取消"),
      ),
    ),
  );
}

function profilePage(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  const item = (dash?.employees ?? []).find((row) => row.id === dash?.activeEmployeeId);
  const listing = (dash?.market ?? []).find((row) => row.id === item?.id);
  if (!item) return h.span();
  return h.div.class("market-root").children(
    h.div.class("scrim").on("click", Message.PressedCloseProfile()),
    h.aside.class("sheet").children(
      h.div
        .class("sheet-head")
        .children(
          h.h2("员工资料"),
          h.button.class("text-btn").on("click", Message.PressedCloseProfile()).children("关闭"),
        ),
      h.div.class("profile-body").children(
        h.div
          .class("market-hero")
          .children(
            h.span
              .class("emp-avatar xl")
              .attr("style", `background:${item.accent}`)
              .children(item.avatar),
            h.div.children(
              h.h2(item.name),
              h.p.class("tagline").children(item.title),
              h.p(item.tagline),
            ),
          ),
        listing ? h.p(listing.description) : h.span(),
        h.h3("记忆与职责"),
        h.p
          .class("tagline")
          .children(
            `记忆 ${dash?.memory.length ?? 0} 条 · 例行 ${(dash?.routines ?? []).length} 项 · 监控 ${(dash?.watches ?? []).length} 项`,
          ),
        h.div.class("actions").children(
          h.button
            .class("btn")
            .on("click", Message.PressedOpenSettings({ tab: "memory" }))
            .children("打开设置"),
          item.id === "manager"
            ? h.span.class("tagline").children("默认员工，不能卸载")
            : h.button
                .class("btn danger")
                .on("click", Message.PressedUninstall({ id: item.id }))
                .children("卸载"),
        ),
      ),
    ),
  );
}
