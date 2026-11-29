import { describe, expect, it } from "vite-plus/test";
import {
  boardFlags,
  buildLiveBoard,
  defaultDailyArtifact,
  ensureDailyWidgets,
  ensureRevenueDay,
  fallbackChatReply,
  parseArtifactDraft,
  parseWidgetList,
  requestedWidgets,
} from "./artifacts.ts";
import { enrichWorld, fillMissingHours, merchantById, seedWorld } from "./index.ts";

const merchantId = "wang-noodle" as const;

describe("artifacts", () => {
  it("parses a widget list and a draft from the model", () => {
    const widgets = parseWidgetList("kpi_revenue, chart_hourly, chart_channel_mix, unknown");
    expect(widgets.map((item) => item.kind)).toEqual([
      "kpi_revenue",
      "chart_hourly",
      "chart_channel_mix",
    ]);
    const draft = parseArtifactDraft(
      {
        title: "今日简报",
        kind: "daily_brief",
        widgets: "kpi_revenue,narrative_insight",
        insight: "节奏还稳",
      },
      Date.parse("2026-11-29T04:00:00.000Z"),
    );
    if ("error" in draft) throw new Error(draft.error);
    expect(draft.id).toBe("brief-2026-11-29");
    expect(draft.widgets).toHaveLength(2);
    expect(defaultDailyArtifact("brief-2026-11-29", 1, "main").widgets.length).toBeGreaterThan(6);
  });

  it("builds a live board from the seed world with numbers from data", () => {
    const now = Date.parse("2026-11-29T08:00:00.000Z"); // 16:00 Shanghai
    const world = enrichWorld(seedWorld(now), now);
    const board = buildLiveBoard(world, merchantId, now, merchantById(merchantId).duties, []);
    expect(board.kpis.orders.value).toBeGreaterThan(8);
    expect(board.kpis.revenue.value).toBeGreaterThan(0);
    expect(board.hourly.length).toBeGreaterThan(4);
    expect(board.channels.reduce((sum, slice) => sum + slice.orders, 0)).toBe(
      board.kpis.orders.value,
    );
    expect(board.weekly).toHaveLength(7);
    expect(board.inventory.length).toBeGreaterThan(0);
    expect(boardFlags(board).join("")).not.toMatch(/\d/);
    expect(board.kpis.revenue.deltaLabel).toMatch(/同时段/);
  });

  it("compares revenue to the same time of day, not a full-day baseline", () => {
    const morning = Date.parse("2026-11-29T03:10:00.000Z"); // 11:10 Shanghai
    const evening = Date.parse("2026-11-29T11:18:00.000Z"); // 19:18 Shanghai
    const duties = merchantById(merchantId).duties;
    const am = buildLiveBoard(
      fillMissingHours(
        ensureRevenueDay(seedWorld(morning), merchantId, morning),
        merchantId,
        morning,
      ),
      merchantId,
      morning,
      duties,
      [],
    );
    const pm = buildLiveBoard(
      fillMissingHours(
        ensureRevenueDay(seedWorld(evening), merchantId, evening),
        merchantId,
        evening,
      ),
      merchantId,
      evening,
      duties,
      [],
    );
    expect(am.kpis.revenue.deltaLabel).toMatch(/比平时同时段/);
    expect(pm.kpis.revenue.deltaLabel).toMatch(/比平时同时段/);
    expect(Math.abs(pm.kpis.revenue.delta ?? 0)).toBeLessThan(25);
    expect(am.hourly[0]?.hour).toBeGreaterThanOrEqual(10);
    expect(pm.hourly.every((row) => row.hour >= 10 && row.hour <= 19)).toBe(true);
  });

  it("parses a board-widget request and can add it to the daily brief", () => {
    expect(requestedWidgets("把日报里加个外卖渠道占比")).toEqual(["chart_channel_mix"]);
    const clock = Date.parse("2026-11-30T11:32:00.000Z");
    const added = ensureDailyWidgets(
      [],
      requestedWidgets("把日报里加个外卖渠道占比"),
      clock,
      "main",
    );
    expect(added[0]?.id).toBe("brief-2026-11-30");
    expect(added[0]?.widgets.some((item) => item.kind === "chart_channel_mix")).toBe(true);
    expect(fallbackChatReply("把日报里加个外卖渠道占比", ["外卖渠道占比"])).toBe(
      "好的，已经在今日简报里加上外卖渠道占比了。",
    );
    expect(fallbackChatReply("帮我看看今天差评")).toMatch(/没有及时完成/);
  });
});
