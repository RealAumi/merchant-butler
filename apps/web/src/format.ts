import type { Html } from "@effect/ui/html";

const shanghai = { timeZone: "Asia/Shanghai" } as const;

export function dayLabel(at: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    ...shanghai,
    month: "short",
    day: "numeric",
    weekday: "short",
  }).format(at);
}

export function timeLabel(at: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    ...shanghai,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(at);
}

export function isDevMode(): boolean {
  return new URLSearchParams(location.search).get("dev") === "1";
}

export function rememberedMerchant(): string | null {
  try {
    return localStorage.getItem("butler.merchant");
  } catch {
    return null;
  }
}

export function rememberMerchant(id: string): void {
  try {
    localStorage.setItem("butler.merchant", id);
  } catch {
    /* ignore quota */
  }
}

export function clearMerchant(): void {
  try {
    localStorage.removeItem("butler.merchant");
  } catch {
    /* ignore */
  }
}

type Node = ReturnType<Html.H["span"]> | string;

export function rich(h: Html.H, text: string) {
  const blocks = text.replace(/\r\n/g, "\n").split(/\n{2,}/);
  return blocks.map((block) => {
    const lines = block.split("\n");
    if (lines.every((line) => line.startsWith("- ") || line.startsWith("• "))) {
      return h.ul
        .class("md-list")
        .children(
          ...lines.map((line) => h.li.children(...inline(h, line.replace(/^[-•]\s+/, "")))),
        );
    }
    if (looksJson(block)) {
      return h.pre.class("md-json").children(pretty(block));
    }
    return h.div
      .class("md-block")
      .children(
        ...block
          .split("\n")
          .map((line) => h.p.class("md-p").children(...(line ? inline(h, line) : [" "]))),
      );
  });
}

function inline(h: Html.H, text: string): Node[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.filter(Boolean).map((part) => {
    if (part.startsWith("**") && part.endsWith("**")) return h.strong.children(part.slice(2, -2));
    if (part.startsWith("`") && part.endsWith("`")) return h.code.children(part.slice(1, -1));
    return part;
  });
}

function looksJson(text: string): boolean {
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

export function payloadFields(
  payload: Readonly<Record<string, unknown>>,
): { key: string; value: string }[] {
  return Object.entries(payload).map(([key, value]) => ({
    key,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));
}

export const FIELD_LABELS: Record<string, string> = {
  reviewId: "评价编号",
  reply: "回复内容",
  skuId: "菜品编号",
  name: "名称",
  price: "价格",
  amount: "金额",
  title: "标题",
  reason: "原因",
  stock: "张数",
  quantity: "数量",
  unit: "单位",
  draft: "回复草稿",
};
