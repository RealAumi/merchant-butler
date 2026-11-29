import { describe, expect, it } from "vite-plus/test";
import {
  boardFlags,
  buildLiveBoard,
  defaultDailyArtifact,
  parseArtifactDraft,
  parseWidgetList,
} from "./artifacts.ts";
import { enrichWorld, merchantById, seedWorld } from "./index.ts";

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
  });
});
