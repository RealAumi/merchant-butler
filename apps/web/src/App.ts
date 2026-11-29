import type { Dashboard } from "@butler/domain";
import { Command, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Button, Separator, Tabs } from "@effect/ui-kit";
import { Effect, Schema, Stream } from "effect";

const Tab = Schema.Literals(["chat", "judge", "memory", "routines", "sim"]);
type Tab = typeof Tab.Type;

const Model = Schema.Struct({
  merchantId: Schema.String,
  tab: Tab,
  draft: Schema.String,
  memoryDraft: Schema.String,
  dash: Schema.String,
  error: Schema.String,
  notice: Schema.String,
});

const Message = UiSchema.TaggedEnum({
  ChoseMerchant: { id: Schema.String },
  ChoseTab: { tab: Tab },
  Typed: { text: Schema.String },
  TypedMemory: { text: Schema.String },
  PressedSend: {},
  PressedRemember: {},
  PressedSimulate: { scenario: Schema.String },
  PressedDecide: { taskId: Schema.String, callId: Schema.String, allow: Schema.Boolean },
  PressedCrash: {},
  GotDash: { json: Schema.String },
  Failed: { message: Schema.String },
  Noted: { message: Schema.String },
  Sent: {},
});

const merchants = [
  { id: "wang-noodle", name: "老王面馆", shop: "望京店" },
  { id: "jiangnan", name: "江南小馆", shop: "国贸店" },
  { id: "night-bbq", name: "夜猫烧烤", shop: "三里屯店" },
] as const;

async function post(path: string, body?: unknown): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? "{}" : JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text.slice(0, 180));
  }
}

const Send = Command.make("Send", { args: { id: Schema.String, text: Schema.String } }, ({ id, text }) =>
  Effect.tryPromise(() => post(`/api/merchants/${id}/chat`, { text, requestId: `ui-${Date.now()}` })).pipe(
    Effect.as(Message.Sent()),
    Effect.orElseSucceed(() => Message.Failed({ message: "这句话没送出去" })),
  ),
);

const Decide = Command.make(
  "Decide",
  { args: { id: Schema.String, taskId: Schema.String, callId: Schema.String, allow: Schema.Boolean } },
  ({ id, taskId, callId, allow }) =>
    Effect.tryPromise(() => post(`/api/merchants/${id}/approvals`, { taskId, callId, allow })).pipe(
      Effect.as(Message.Noted({ message: allow ? "已批准，管家会接着做" : "已拒绝" })),
      Effect.orElseSucceed(() => Message.Failed({ message: "审批没送到" })),
    ),
);

const Simulate = Command.make("Simulate", { args: { scenario: Schema.String } }, ({ scenario }) =>
  Effect.tryPromise(() => post("/api/simulate", { scenario })).pipe(
    Effect.as(Message.Noted({ message: "场景已灌进三家店，切换门店看它吵不吵" })),
    Effect.orElseSucceed(() => Message.Failed({ message: "场景没灌进去" })),
  ),
);

const Remember = Command.make("Remember", { args: { id: Schema.String, text: Schema.String } }, ({ id, text }) =>
  Effect.tryPromise(() => post(`/api/merchants/${id}/memory`, { text })).pipe(
    Effect.as(Message.Noted({ message: "记下了" })),
    Effect.orElseSucceed(() => Message.Failed({ message: "没记住" })),
  ),
);

const Crash = Command.make("Crash", {}, () =>
  Effect.tryPromise(() => post("/api/admin/crash")).pipe(
    Effect.as(Message.Noted({ message: "进程正在退出，监督脚本会把它拉起来" })),
    Effect.orElseSucceed(() => Message.Noted({ message: "连接断了，正在等它自己站起来" })),
  ),
);

function parseDash(json: string): Dashboard | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as Dashboard;
  } catch {
    return null;
  }
}

const tabs = [
  { value: "chat", label: "对话" },
  { value: "judge", label: "判断" },
  { value: "memory", label: "记忆" },
  { value: "routines", label: "例行" },
  { value: "sim", label: "场景" },
];

export const App = Html.component({
  name: "ButlerDesk",
  model: Model,
  message: Message,
}).make({
  init: () => ({
    merchantId: "wang-noodle",
    tab: "chat" as const,
    draft: "",
    memoryDraft: "",
    dash: "",
    error: "",
    notice: "",
  }),
  update: {
    ChoseMerchant: ($, { id }) => $.evolve({ merchantId: id, error: "", notice: "" }),
    ChoseTab: ($, { tab }) => $.evolve({ tab }),
    Typed: ($, { text }) => $.evolve({ draft: text }),
    TypedMemory: ($, { text }) => $.evolve({ memoryDraft: text }),
    PressedSend: ($) => $.model.draft.trim() === "" ? $.set($.model) : $.run(Send.make({ id: $.model.merchantId, text: $.model.draft })),
    PressedRemember: ($) => $.model.memoryDraft.trim() === "" ? $.set($.model) : $.run(Remember.make({ id: $.model.merchantId, text: $.model.memoryDraft })),
    PressedSimulate: ($, { scenario }) => $.run(Simulate.make({ scenario })),
    PressedDecide: ($, { taskId, callId, allow }) => $.run(Decide.make({ id: $.model.merchantId, taskId, callId, allow })),
    PressedCrash: ($) => $.run(Crash.make({})),
    GotDash: ($, { json }) => $.evolve({ dash: json, error: "" }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Noted: ($, { message }) => $.evolve({ notice: message, memoryDraft: "" }),
    Sent: ($) => $.evolve({ draft: "", notice: "" }),
  },
  subscriptions: ($) => [
    Subscription.make("live", $.model.merchantId, (merchantId) =>
      Stream.tick("800 millis").pipe(
        Stream.mapEffect(() =>
          Effect.tryPromise(async () => {
            const response = await fetch(`/api/merchants/${merchantId}`);
            if (!response.ok) throw new Error("offline");
            return Message.GotDash({ json: await response.text() });
          }).pipe(Effect.orElseSucceed(() => Message.Failed({ message: "正在重连管家…" }))),
        ),
      ),
    ),
  ],
  view: (h, model) => {
    const dash = parseDash(model.dash);
    return h.div.class("shell").children(
      h.aside.class("side").children(
        h.div.class("brand").children("美团餐饮 SaaS"),
        h.h1("商户管家"),
        ...merchants.map((merchant) =>
          h.button.class("shop").attr("data-on", String(model.merchantId === merchant.id)).on(
            "click",
            Message.ChoseMerchant({ id: merchant.id }),
          ).children(merchant.name, h.small(merchant.shop)),
        ),
        h.p.class("muted").children(dash ? `${dash.model} · ${dash.runtime === "celld" ? "celld" : "本机回退"}` : "正在开门"),
      ),
      h.main.class("stage").children(
        h.div.class("top").children(
          h.div.children(
            h.strong(dash ? `${dash.name} · ${dash.shop}` : "正在读取店档"),
            h.div.class("badge").children(dash ? `演示时钟 ${dash.clockLabel} · 现在最响：${dash.loudest}` : ""),
          ),
          Button(h, { onPress: Message.PressedCrash() }).class("ghost").children("模拟崩溃"),
        ),
        model.error ? h.p.class("error").children(model.error) : h.span(),
        model.notice ? h.p.class("ok").children(model.notice) : h.span(),
        dash?.resumed ? h.p.class("ok").children("进程重启过。巡检和还没批的卡片还在。") : h.span(),
        Tabs(h, {
          props: { value: model.tab, tabs: tabs.map((tab) => ({ value: tab.value })) },
          onEmit: { Selected: ({ value }) => Message.ChoseTab({ tab: value as Tab }) },
          view: (parts) =>
            parts.root(h.div).children(
              parts.list(h.div.class("tabs")).children(
                ...tabs.map((tab) => parts.tab({ element: h.button, value: tab.value }).children(tab.label)),
              ),
              parts.panel({ element: h.div, value: "chat" })?.children(chatPanel(h, model, dash)),
              parts.panel({ element: h.div, value: "judge" })?.children(judgePanel(h, dash)),
              parts.panel({ element: h.div, value: "memory" })?.children(memoryPanel(h, model, dash)),
              parts.panel({ element: h.div, value: "routines" })?.children(routinePanel(h, dash)),
              parts.panel({ element: h.div, value: "sim" })?.children(simPanel(h)),
            ),
        }),
      ),
      h.aside.class("rail").children(
        h.h2("待你点头"),
        approvals(h, model.merchantId, dash),
        Separator(h, { props: { orientation: "horizontal" } }).class("line"),
        h.h2("大象（模拟）"),
        h.div.class("list").children(
          ...(dash?.daxiang.length ? dash.daxiang.map((line) => h.p.class("muted").children(line.text)) : [h.p.class("muted").children("还没有抄送到大象")]),
        ),
      ),
    );
  },
});

function chatPanel(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  return h.div.class("card chat").children(
    ...(dash?.messages.map((message) => h.div.class(`bubble ${message.role}`).children(message.text)) ?? [h.p.class("muted").children("管家还没说话")]),
    dash?.partial ? h.p.class("partial").children(dash.partial) : h.span(),
    h.div.class("composer").children(
      h.textarea.attr("placeholder", `跟${dash?.boss ?? "老板"}说`).value(model.draft).on("input", ({ value }) =>
        Message.Typed({ text: value }),
      ),
      Button(h, {
        props: { disabled: model.draft.trim().length === 0 },
        onPress: Message.PressedSend(),
      }).class("send").children("发送"),
    ),
  );
}

function judgePanel(h: Html.H, dash: Dashboard | null) {
  const rows = dash?.judgements ?? [];
  return h.div.class("card list").children(
    rows.length === 0 ? h.p.class("muted").children("这一轮没有新异常。") : h.span(),
    ...rows.map((item) =>
      h.div.children(
        h.span.class(`tag ${item.verdict._tag}`).children(item.verdict._tag),
        h.strong(item.alert.title),
        h.p.class("muted").children(item.verdict.reason),
      ),
    ),
    ...(dash?.judgeTrace ?? []).map((trace) =>
      h.p.class("muted").children(
        `${trace.tag} · ${trace.modelId ?? "规则"} · ${trace.latencyMs}ms${trace.error ? ` · ${trace.error}` : ""}`,
      ),
    ),
  );
}

function memoryPanel(h: Html.H, model: typeof Model.Type, dash: Dashboard | null) {
  return h.div.class("card list").children(
    ...(dash?.memory.map((fact) => h.p.children(fact.text)) ?? []),
    h.div.class("composer").children(
      h.input.attr("type", "text").attr("placeholder", "补一句老板的习惯").value(model.memoryDraft).on("input", ({ value }) =>
        Message.TypedMemory({ text: value }),
      ),
      Button(h, {
        props: { disabled: model.memoryDraft.trim().length === 0 },
        onPress: Message.PressedRemember(),
      }).children("记住"),
    ),
  );
}

function routinePanel(h: Html.H, dash: Dashboard | null) {
  return h.div.class("card list").children(
    ...(dash?.routines.map((routine) => h.p.children(`${routine.label} · ${routine.time}${routine.enabled ? "" : "（关）"}`)) ?? []),
    h.p.class("muted").children("改时间会在下一轮巡检生效。注入场景会立刻叫醒，不用等到点。"),
  );
}

function simPanel(h: Html.H) {
  const scenes = [
    ["review_wave", "差评潮"],
    ["prep_rush", "午高峰出餐超时"],
    ["inventory_crunch", "库存告急"],
    ["revenue_drop", "营业额骤降"],
  ] as const;
  return h.div.class("card list").children(
    h.p("同一件事灌进三家店。职责、高峰和打断预算不一样，所以有的店会沉默，有的收进日报，有的要你批。"),
    ...scenes.map(([id, label]) => Button(h, { onPress: Message.PressedSimulate({ scenario: id }) }).children(label)),
  );
}

function approvals(h: Html.H, merchantId: string, dash: Dashboard | null) {
  const cards = dash?.approvals.filter((card) => card.taskId) ?? [];
  if (cards.length === 0) return h.p.class("muted").children("现在没有要批的动作");
  return h.div.class("list").children(
    ...cards.map((card) =>
      h.div.class("card").children(
        h.strong(card.title),
        h.p.class("muted").children(card.detail),
        h.div.class("row").children(
          Button(h, { onPress: Message.PressedDecide({ taskId: card.taskId, callId: card.callId, allow: true }) }).children("批准"),
          Button(h, { onPress: Message.PressedDecide({ taskId: card.taskId, callId: card.callId, allow: false }) }).children("拒绝"),
        ),
      ),
    ),
  );
}
