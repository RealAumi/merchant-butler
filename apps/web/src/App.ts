import type { ChatLine, Dashboard, DutyFile, Routine, Watch } from "@butler/domain";
import { Command, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Queue, Schema, Stream } from "effect";
import {
  dayLabel,
  FIELD_LABELS,
  isDevMode,
  payloadFields,
  rememberMerchant,
  rememberedMerchant,
  rich,
  timeLabel,
} from "./format.ts";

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
  memoryDraft: Schema.String,
  editingMemoryId: Schema.String,
  editingMemoryText: Schema.String,
  edits: Schema.String,
  dutyJson: Schema.String,
  awaiting: Schema.Boolean,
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
  PressedTick: { minutes: Schema.Number },
  PressedInject: { event: Schema.String },
  PressedCrash: {},
  PressedAck: {},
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
      memoryDraft: "",
      editingMemoryId: "",
      editingMemoryText: "",
      edits: "{}",
      dutyJson: "",
      awaiting: false,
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
        dutyJson: "",
        dash: "",
      });
    },
    PressedSwitch: ($) => $.evolve({ switcher: true, settingsOpen: false }),
    ClosedSwitcher: ($) => $.evolve({ switcher: false }),
    Typed: ($, { text }) => $.evolve({ draft: text }),
    TypedQuery: ($, { text }) => $.evolve({ query: text }),
    TypedMemory: ($, { text }) => $.evolve({ memoryDraft: text }),
    TypedMemoryEdit: ($, { text }) => $.evolve({ editingMemoryText: text }),
    TypedDuty: ($, { json }) => $.evolve({ dutyJson: json }),
    TypedEdit: ($, { callId, key, value }) => {
      const edits = parseEdits($.model.edits);
      edits[callId] = { ...(edits[callId] ?? {}), [key]: value };
      return $.evolve({ edits: JSON.stringify(edits) });
    },
    FilledDraft: ($, { text }) => $.evolve({ draft: text }),
    PressedSend: ($) =>
      $.model.draft.trim() === ""
        ? $.set($.model)
        : $.run(Send.make({ id: $.model.merchantId, text: $.model.draft.trim() })),
    PressedNewThread: ($) => $.run(NewThread.make({ id: $.model.merchantId })),
    PressedOpenThread: ($, { id }) =>
      $.run(OpenThread.make({ id: $.model.merchantId, threadId: id })),
    PressedDecide: ($, { taskId, callId, allow }) => {
      const local = parseEdits($.model.edits)[callId] ?? {};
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
      return $.evolve({ settingsOpen: true, settingsTab: tab, sidebarOpen: false, dutyJson });
    },
    PressedCloseSettings: ($) => $.evolve({ settingsOpen: false }),
    PressedToggleSidebar: ($) => $.evolve({ sidebarOpen: !$.model.sidebarOpen }),
    PressedTick: ($, { minutes }) => $.run(Tick.make({ id: $.model.merchantId, minutes })),
    PressedInject: ($, { event }) => $.run(Inject.make({ id: $.model.merchantId, event })),
    PressedCrash: ($) => $.run(Crash.make({})),
    PressedAck: ($) => $.run(Ack.make({ id: $.model.merchantId })),
    GotDash: ($, { json }) => {
      const next = parseDash(json);
      const prev = parseDash($.model.dash);
      const progressed =
        next !== null &&
        prev !== null &&
        (next.messages.length > prev.messages.length ||
          (next.tools?.length ?? 0) > (prev.tools?.length ?? 0) ||
          (next.approvals?.length ?? 0) > (prev.approvals?.length ?? 0) ||
          Boolean(next.partial));
      const awaiting = Boolean(next?.partial) || ($.model.awaiting && !progressed);
      return $.evolve({ dash: json, error: "", awaiting });
    },
    Failed: ($, { message }) => $.evolve({ error: message }),
    Noted: ($, { message }) =>
      $.evolve({
        notice: message,
        memoryDraft: message === "记下了" ? "" : $.model.memoryDraft,
        editingMemoryId: message === "记忆已改" ? "" : $.model.editingMemoryId,
      }),
    Sent: ($) => $.evolve({ draft: "", notice: "", awaiting: true }),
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
                    const source = new EventSource(`/api/merchants/${merchantId}/events`);
                    source.onmessage = (event) => {
                      void Effect.runFork(
                        Queue.offer(queue, Message.GotDash({ json: event.data })),
                      );
                      requestAnimationFrame(() => {
                        const pane = document.querySelector(".thread-view");
                        if (pane) pane.scrollTop = pane.scrollHeight;
                      });
                    };
                    source.onerror = () => undefined;
                    return source;
                  }),
                  (source) => Effect.sync(() => source.close()),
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
    overlays.push(h.div.class("scrim").on("click", Message.PressedToggleSidebar()));
  }
  if (model.settingsOpen) overlays.push(settings(h, model, dash));
  if (model.dev) overlays.push(devPanel(h, dash));
  return h.div.class("app-root").children(
    h.div.class("desk").children(
      sidebar(h, model, dash, shop),
      h.main.class("stage").children(
        h.div
          .class("topbar")
          .children(
            h.div
              .class("top-left")
              .children(
                h.button
                  .class("menu")
                  .on("click", Message.PressedToggleSidebar())
                  .attr("title", "菜单")
                  .children("☰"),
                h.div
                  .class("bot-pill")
                  .children(
                    h.span.class("dot").children("管"),
                    `管家 · ${dash?.name ?? shop.name}`,
                  ),
              ),
            h.div.class("clock").children(dash ? `上海时间 ${dash.clockLabel}` : "正在开门…"),
          ),
        dash?.resumed
          ? h.div
              .class("banner ok")
              .children(
                h.span("已恢复。刚才的对话、巡检和还没批的卡片都还在。"),
                h.button.class("text-btn").on("click", Message.PressedAck()).children("知道了"),
              )
          : h.span(),
        model.error ? h.div.class("banner err").children(model.error) : h.span(),
        model.notice ? h.div.class("banner info").children(model.notice) : h.span(),
        chatColumn(h, model, dash, shop),
        h.div.class("composer-dock").children(
          h.div.class("composer").children(
            h.textarea
              .attr("placeholder", `跟${dash?.boss ?? shop.boss}说，例如「帮我看看今天差评」`)
              .attr("rows", "1")
              .value(model.draft)
              .on("input", ({ value }) => Message.Typed({ text: value }))
              .on(
                "keydown",
                (event) => {
                  if (event.key === "Enter" && !event.shift && !event.composing)
                    return Message.PressedSend();
                  return undefined;
                },
                { preventDefault: true },
              ),
            h.button.class("send").on("click", Message.PressedSend()).children("↑"),
          ),
        ),
      ),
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
  const threads = (dash?.threads ?? []).filter((thread) => !q || thread.title.includes(q));
  return h.aside.class(model.sidebarOpen ? "sidebar open" : "sidebar").children(
    h.div
      .class("brand-row")
      .children(
        h.div.class("mark mark-sm").children("管"),
        h.div.children(
          h.span.class("name").children("智能管家"),
          h.span.class("sub").children("美团餐饮 · 商家端"),
        ),
      ),
    h.div.class("side-tools").children(
      h.input
        .class("search")
        .attr("placeholder", "搜索对话")
        .value(model.query)
        .on("input", ({ value }) => Message.TypedQuery({ text: value })),
      h.button
        .class("new-chat")
        .on("click", Message.PressedNewThread())
        .attr("title", "新对话")
        .children("+"),
    ),
    h.div.class("thread-list").children(
      ...(threads.length
        ? threads.map((thread) =>
            h.button
              .class("thread")
              .attr("data-on", String(thread.id === (dash?.activeThreadId ?? "main")))
              .on("click", Message.PressedOpenThread({ id: thread.id }))
              .children(h.b(thread.title), h.small(timeLabel(thread.lastAt))),
          )
        : [h.p.class("tagline pad").children("还没有对话")]),
    ),
    h.div.class("side-foot").children(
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
) {
  const threadId = dash?.activeThreadId ?? "main";
  const lines = (dash?.messages ?? []).filter(
    (line) => !line.threadId || line.threadId === threadId,
  );
  const approvals = (dash?.approvals ?? []).filter(
    (card) => card.taskId && (!card.threadId || card.threadId === threadId),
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
                h.p(`我是${dash?.name ?? shop.name}的管家。直接打字交代就行，不必找按钮。`),
                h.div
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
    items.push(renderLine(h, line));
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

function renderLine(h: Html.H, line: ChatLine) {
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
                ? h.pre.children(pretty(detail))
                : h.div.children(...rich(h, detail))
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

function approvalCard(h: Html.H, model: typeof Model.Type, card: Dashboard["approvals"][number]) {
  const local = parseEdits(model.edits)[card.callId] ?? {};
  const fields = payloadFields({ ...(card.payload ?? {}), ...local });
  return h.div.class("row tool").children(
    h.div.class("approval-card").children(
      h.div.class("kicker").children("需要你批准"),
      h.h3(card.title),
      ...fields.map((field) =>
        h.div.class("field").children(
          h.label(FIELD_LABELS[field.key] ?? field.key),
          field.value.length > 40
            ? h.textarea
                .value(local[field.key] ?? field.value)
                .on("input", ({ value }) =>
                  Message.TypedEdit({ callId: card.callId, key: field.key, value }),
                )
            : h.input
                .attr("type", "text")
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

function devPanel(h: Html.H, dash: Dashboard | null) {
  const events = [
    ["bad_review", "写入差评"],
    ["prep_delay", "出餐延误"],
    ["low_stock", "库存告急"],
    ["revenue_drop", "营业额下跌"],
  ] as const;
  return h.div
    .class("dev")
    .children(
      h.h3("演示控制 · ?dev=1"),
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
