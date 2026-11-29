import type { ArtifactRecord, LiveBoard, LiveKpi, TodoRow } from "@butler/domain";
import { timeLabel } from "./format.ts";
import { Html } from "@effect/ui/html";

type H = Html.H;
type Node = ReturnType<H["div"]>;

export function money(value: number): string {
  return `¥${Math.round(value).toLocaleString("zh-CN")}`;
}

export function artifactCard(
  h: H,
  artifact: ArtifactRecord,
  board: LiveBoard,
  open: unknown,
): Node {
  const chips = [
    `${money(board.kpis.revenue.value)} ${board.kpis.revenue.deltaLabel ?? ""}`.trim(),
    `${board.kpis.orders.value} 单`,
    `出餐 ${board.kpis.prep.value || "—"} 分`,
    board.kpis.rating.value ? `${board.kpis.rating.value.toFixed(1)} 分` : "暂无评分",
  ];
  return h.div
    .class("row artifact")
    .children(
      h.div
        .class("artifact-card")
        .children(
          h.div
            .class("artifact-card-head")
            .children(
              h.div.children(
                h.div.class("kicker").children("活看板"),
                h.strong(artifact.title),
                h.div.class("who").children(`${timeLabel(artifact.createdAt)} 生成`),
              ),
              h.button.class("btn primary sm").on("click", open).children("打开"),
            ),
          h.div
            .class("kpi-chips")
            .children(...chips.map((chip) => h.span.class("kpi-chip").children(chip))),
        ),
    );
}

export function artifactPane(
  h: H,
  artifact: ArtifactRecord,
  board: LiveBoard,
  clockLabel: string,
  close: unknown,
  propose: (action: string, payload: Record<string, string | number | boolean>) => unknown,
): Node {
  const widgets = artifact.widgets.length
    ? artifact.widgets
    : [
        { id: "k1", kind: "kpi_revenue" as const, title: "营业额", bind: "kpis.revenue" },
        { id: "k2", kind: "kpi_orders" as const, title: "订单数", bind: "kpis.orders" },
        { id: "k3", kind: "kpi_prep" as const, title: "平均出餐", bind: "kpis.prep" },
        { id: "k4", kind: "kpi_rating" as const, title: "评分", bind: "kpis.rating" },
      ];
  const kpis = widgets.filter((item) => item.kind.startsWith("kpi_"));
  const rest = widgets.filter((item) => !item.kind.startsWith("kpi_"));
  return h.aside
    .class("artifact-pane")
    .children(
      h.div
        .class("artifact-head")
        .children(
          h.div.children(
            h.div
              .class("artifact-title-row")
              .children(
                h.h2(artifact.title),
                h.span.class("live-pill").children(h.span.class("pulse"), "实时"),
              ),
            h.p.class("tagline").children(`更新于 上海时间 ${clockLabel}`),
          ),
          h.button.class("text-btn").on("click", close).children("关闭"),
        ),
      h.div
        .class("artifact-body")
        .children(
          kpis.length
            ? h.div.class("kpi-grid").children(...kpis.map((item) => kpiCard(h, item.kind, board)))
            : h.span(),
          ...rest.map((item) => widgetView(h, item.kind, artifact, board, propose)),
        ),
    );
}

function kpiOf(kind: string, board: LiveBoard): LiveKpi {
  if (kind === "kpi_orders") return board.kpis.orders;
  if (kind === "kpi_prep") return board.kpis.prep;
  if (kind === "kpi_rating") return board.kpis.rating;
  return board.kpis.revenue;
}

function kpiCard(h: H, kind: string, board: LiveBoard): Node {
  const kpi = kpiOf(kind, board);
  const main =
    kind === "kpi_revenue"
      ? money(kpi.value)
      : kind === "kpi_rating"
        ? kpi.value
          ? kpi.value.toFixed(1)
          : "—"
        : String(kpi.value || "—");
  return h.div
    .class(`kpi-card tone-${kpi.tone}`)
    .children(
      h.div.class("kicker").children(kpi.label),
      h.div.class("kpi-value").children(main, h.small(kpi.unit)),
      h.div.class("kpi-delta").children(kpi.deltaLabel ?? "今日"),
    );
}

function widgetView(
  h: H,
  kind: string,
  artifact: ArtifactRecord,
  board: LiveBoard,
  propose: (action: string, payload: Record<string, string | number | boolean>) => unknown,
): Node {
  if (kind === "chart_hourly") return hourlyChart(h, board);
  if (kind === "chart_channel_mix") return channelChart(h, board);
  if (kind === "chart_weekly_revenue") return weeklyChart(h, board);
  if (kind === "list_prep_timeout") return prepList(h, board);
  if (kind === "list_reviews") return reviewList(h, board, propose);
  if (kind === "bars_inventory") return inventoryBars(h, board);
  if (kind === "checklist_todos") return todoList(h, board, propose);
  if (kind === "narrative_insight") return insightCard(h, artifact);
  return h.span();
}

function hourlyChart(h: H, board: LiveBoard): Node {
  const rows = board.hourly;
  const maxRev = Math.max(1, ...rows.map((row) => row.revenue));
  const axis = [maxRev, Math.round(maxRev / 2), 0];
  return h.section
    .class("board-block")
    .children(
      h.div
        .class("block-head")
        .children(
          h.h3("分时营业额与订单"),
          h.span.class("legend").children("柱高为营业额，柱上为订单数"),
        ),
      h.div
        .class("hour-chart")
        .children(
          h.div
            .class("hour-y")
            .children(...axis.map((value) => h.span(value === 0 ? "0" : `¥${value}`))),
          h.div
            .class("hour-bars")
            .children(
              ...rows.map((row) =>
                h.div
                  .class(row.orders || row.revenue ? "hour-col" : "hour-col is-empty")
                  .children(
                    row.orders > 0
                      ? h.small.class("hour-n").children(String(row.orders))
                      : h.span.class("hour-n"),
                    h.div
                      .class("hour-stack")
                      .children(
                        h.div
                          .class("hour-amt")
                          .attr("style", `height:${Math.round((row.revenue / maxRev) * 100)}%`),
                      ),
                    h.small.class("hour-h").children(row.label.replace(":00", "")),
                  ),
              ),
            ),
        ),
    );
}

function channelChart(h: H, board: LiveBoard): Node {
  const total = board.channels.reduce((sum, item) => sum + item.orders, 0) || 1;
  return h.section
    .class("board-block")
    .children(
      h.h3("外卖渠道占比"),
      h.div
        .class("channel-bars")
        .children(
          ...board.channels.map((slice) =>
            h.div
              .class("channel-row")
              .children(
                h.span(slice.label),
                h.div
                  .class("bar-track")
                  .children(
                    h.div
                      .class("bar-fill")
                      .attr("style", `width:${Math.round((slice.orders / total) * 100)}%`),
                  ),
                h.b(`${slice.orders} 单 · ${Math.round(slice.share * 100)}%`),
              ),
          ),
        ),
    );
}

function weeklyChart(h: H, board: LiveBoard): Node {
  const max = Math.max(1, ...board.weekly.map((row) => Math.max(row.amount, row.baseline)));
  return h.section
    .class("board-block")
    .children(
      h.h3("本周营业额"),
      h.div
        .class("week-bars")
        .children(
          ...board.weekly.map((row) =>
            h.div
              .class("week-col")
              .children(
                h.div
                  .class("week-stack")
                  .children(
                    h.div
                      .class("week-base")
                      .attr("style", `height:${Math.round((row.baseline / max) * 100)}%`),
                    h.div
                      .class("week-amt")
                      .attr("style", `height:${Math.round((row.amount / max) * 100)}%`),
                  ),
                h.small(row.label),
              ),
          ),
        ),
    );
}

function prepList(h: H, board: LiveBoard): Node {
  return h.section
    .class("board-block")
    .children(
      h.h3("出餐超时"),
      board.prepTimeouts.length === 0
        ? h.p.class("tagline").children("这阵子没有超时单。")
        : h.ul
            .class("board-list")
            .children(
              ...board.prepTimeouts.map((row) =>
                h.li.children(
                  h.b(row.dish),
                  h.span(
                    `${row.status === "cooking" ? "还在做" : "已出餐"} · 晚了 ${row.overdueMinutes} 分钟`,
                  ),
                ),
              ),
            ),
    );
}

function stars(rating: number): string {
  return (
    "★".repeat(Math.max(0, Math.min(5, Math.round(rating)))) +
    "☆".repeat(Math.max(0, 5 - Math.round(rating)))
  );
}

function reviewList(
  h: H,
  board: LiveBoard,
  propose: (action: string, payload: Record<string, string | number | boolean>) => unknown,
): Node {
  return h.section.class("board-block").children(
    h.h3("顾客评价"),
    board.reviews.length === 0
      ? h.p.class("tagline").children("还没有新评价。")
      : h.ul.class("board-list reviews").children(
          ...board.reviews.map((row) =>
            h.li.children(
              h.div
                .class("review-top")
                .children(
                  h.b(row.author),
                  h.span.class("stars").children(stars(row.rating)),
                  h.span
                    .class(row.replied ? "tag done" : "tag")
                    .children(row.replied ? "已回复" : "未回复"),
                ),
              h.p(`${row.dish} · ${row.text}`),
              !row.replied && row.rating <= 3
                ? h.button
                    .class("btn sm")
                    .on(
                      "click",
                      propose("reply_review", {
                        reviewId: row.id,
                        draft: "非常抱歉给您带来不好的体验，我们已跟后厨核对并改进，欢迎再来。",
                      }),
                    )
                    .children("回复")
                : h.span(),
            ),
          ),
        ),
  );
}

function inventoryBars(h: H, board: LiveBoard): Node {
  const max = Math.max(
    1,
    ...board.inventory.map((row) => Math.max(row.quantity, row.threshold * 2)),
  );
  return h.section
    .class("board-block")
    .children(
      h.h3("库存"),
      h.div
        .class("inv-list")
        .children(
          ...board.inventory.map((row) =>
            h.div
              .class(`inv-row tone-${row.tone}`)
              .children(
                h.div
                  .class("inv-meta")
                  .children(
                    h.b(row.name),
                    h.span(`${row.quantity}${row.unit} · 阈值 ${row.threshold}`),
                  ),
                h.div
                  .class("bar-track")
                  .children(
                    h.div
                      .class("bar-fill")
                      .attr("style", `width:${Math.round((row.quantity / max) * 100)}%`),
                  ),
              ),
          ),
        ),
    );
}

function todoList(
  h: H,
  board: LiveBoard,
  propose: (action: string, payload: Record<string, string | number | boolean>) => unknown,
): Node {
  return h.section
    .class("board-block")
    .children(
      h.h3("待办"),
      board.todos.length === 0
        ? h.p.class("tagline").children("暂时没有待办。")
        : h.ul.class("todo-list").children(...board.todos.map((todo) => todoRow(h, todo, propose))),
    );
}

function todoRow(
  h: H,
  todo: TodoRow,
  propose: (action: string, payload: Record<string, string | number | boolean>) => unknown,
): Node {
  const action = todo.action;
  const payload = todo.payload ?? {};
  return h.li.class(todo.done ? "todo done" : "todo").children(
    h.span.class("check").children(todo.done ? "✓" : ""),
    h.span.class("todo-title").children(todo.title),
    action && !todo.done
      ? h.button
          .class("btn sm")
          .on("click", propose(action, { ...payload }))
          .children(action === "restock" ? "补货" : "回复差评")
      : h.span(),
  );
}

function insightCard(h: H, artifact: ArtifactRecord): Node {
  return h.section
    .class("board-block insight")
    .children(
      h.h3("管家观察"),
      h.p(artifact.insight || "看板已打开，观察会在店况有明显变化时更新。"),
    );
}
