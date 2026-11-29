import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai/providers/faux";

interface LooseMessage {
  readonly role?: string;
  readonly content?: unknown;
  readonly toolName?: string;
  readonly name?: string;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block === "string") return block;
      if (block && typeof block === "object" && "text" in block && typeof block.text === "string")
        return block.text;
      return "";
    })
    .join("");
}

function closing(toolName: string): string {
  switch (toolName) {
    case "reply_review":
      return "差评已按草稿回复。同样的请求再来一次，下游会认作重复，不会发第二遍。";
    case "change_price":
      return "价格已改。重复提交不会再改一次。";
    case "delist_dish":
      return "菜已经下架。重复提交不会再下一次。";
    case "issue_coupon":
      return "券已发出。重复提交不会再发一批。";
    case "restock":
      return "货已补上。重复提交不会再补一次。";
    case "upsert_artifact":
      return "看板已经更新，数字会跟着店里的情况一起变。";
    case "handoff_to":
      return "已经交给同事，对方会在自己的对话里接着处理。";
    case "query_orders":
    case "query_prep":
    case "query_reviews":
    case "query_inventory":
    case "query_revenue":
    case "save_memory":
      return "查完了。需要我动手的话，你点一下审批卡。";
    default:
      return "这一步做完了。";
  }
}

function cause(text: string): string {
  const title = text.split("\n").find((line) => line.startsWith("标题：")) ?? "标题：异常";
  return `结论：${title.replace("标题：", "")}。先看是不是高峰堆单或原料断了，明细留在后台，这里只留这一句。`;
}

/**
 * Deterministic mock model. It refills its own faux queue so every turn has a reply
 * and the demo never needs an API key.
 */
export const scriptedReply: FauxResponseFactory = (context) => {
  const messages = (context.messages ?? []) as readonly LooseMessage[];
  const last = messages[messages.length - 1];
  if (last?.role === "toolResult" || last?.role === "tool") {
    return fauxAssistantMessage(fauxText(closing(String(last.toolName ?? last.name ?? ""))));
  }
  const user = [...messages].reverse().find((message) => message.role === "user");
  const text = textOf(user?.content);
  if (text.includes("【根因】")) return fauxAssistantMessage(fauxText(cause(text)));
  const action = text.match(/【动作】([a-z_]+)/);
  const payload = text.match(/【参数】(\{.*\})/);
  if (action?.[1] && payload?.[1]) {
    try {
      const args = JSON.parse(payload[1]) as Record<string, unknown>;
      return fauxAssistantMessage([fauxToolCall(action[1], args)], { stopReason: "toolUse" });
    } catch {
      return fauxAssistantMessage(fauxText("参数读不出来，我先不动店里的数据。"));
    }
  }
  if (text.includes("【看板】") || text.includes("【日报】")) {
    const id = (text.match(/id=([a-z0-9-]+)/) ?? [])[1] ?? "brief-today";
    return fauxAssistantMessage(
      [
        fauxToolCall("upsert_artifact", {
          id,
          title: "今日简报",
          kind: "daily_brief",
          widgets:
            "kpi_revenue,kpi_orders,kpi_prep,kpi_rating,chart_hourly,list_prep_timeout,list_reviews,bars_inventory,checklist_todos,narrative_insight",
          insight: "店里整体还稳，先盯着出餐和库存，有差评记得及时回。",
        }),
      ],
      { stopReason: "toolUse" },
    );
  }
  if (/渠道占比/.test(text)) {
    return fauxAssistantMessage(
      [
        fauxToolCall("upsert_artifact", {
          id: "brief-today",
          title: "今日简报",
          kind: "daily_brief",
          widgets:
            "kpi_revenue,kpi_orders,kpi_prep,kpi_rating,chart_hourly,chart_channel_mix,list_prep_timeout,list_reviews,bars_inventory,checklist_todos,narrative_insight",
          insight: "外卖占比不低，渠道结构值得一看，库存和差评也别放松。",
        }),
      ],
      { stopReason: "toolUse" },
    );
  }
  if (/本周营业额看板/.test(text)) {
    return fauxAssistantMessage(
      [
        fauxToolCall("upsert_artifact", {
          id: "weekly-revenue",
          title: "本周营业额看板",
          kind: "custom_board",
          widgets: "chart_weekly_revenue,kpi_revenue,narrative_insight",
          insight: "这周生意有起伏，可以对照平时的水平看一看哪些天偏弱。",
        }),
      ],
      { stopReason: "toolUse" },
    );
  }
  if (text.includes("今天怎么样")) {
    return fauxAssistantMessage(
      fauxText("今天先看三件事：差评有没有回、出餐有没有拖、原料够不够今晚。明细在右边的日报里。"),
    );
  }
  if (text.trim().length === 0) return fauxAssistantMessage(fauxText("我在。"));
  return fauxAssistantMessage(
    fauxText(
      `收到。我按这家店的职责看了一眼：「${text.slice(0, 80)}」。要查差评、出餐、库存或营业额，直接说。`,
    ),
  );
};

export function installScript(
  setResponses: (responses: FauxResponseFactory[]) => void,
  appendResponses: (responses: FauxResponseFactory[]) => void,
): void {
  const step: FauxResponseFactory = (context, options, state, model) => {
    appendResponses([step]);
    return scriptedReply(context, options, state, model);
  };
  setResponses([step]);
}
