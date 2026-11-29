import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { openMerchant } from "./session.ts";

const prompt = [
  "【巡检】高峰要老板点头",
  "标题：1 星差评 · 红烧牛肉面",
  "面是凉的。",
  "【动作】reply_review",
  '【参数】{"reviewId":"r-1","draft":"抱歉，这碗面没做好，补偿一张 20 元券。"}',
  "请先调用工具。",
].join("\n");

async function waitFor<T>(read: () => Promise<T | undefined>, timeoutMs = 12_000): Promise<T> {
  const started = Date.now();
  let last = "";
  while (Date.now() - started < timeoutMs) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`timed out. last=${last}`);
}

describe("approval resume", () => {
  let directory = "";

  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("parks a gated tool, survives a restart, then applies it once", async () => {
    directory = await mkdtemp(join(tmpdir(), "butler-"));
    const file = join(directory, "shop.sqlite");
    const first = await openMerchant({
      merchantId: "wang-noodle",
      storage: await openNodeSqliteStorage(file),
      runtime: "node",
      mode: "faux",
    });
    await first.chat(prompt, "approval-demo");
    const card = await waitFor(async () => {
      const dash = await first.dashboard();
      return dash.approvals.find((item) => item.action === "reply_review" && item.taskId);
    });
    const parked = await first.dashboard();
    const parkedText = parked.messages.map((message) => message.text).join("\n");
    expect(parkedText.includes("Tool result unavailable")).toBe(false);
    expect(parked.approvals.some((item) => item.action === "reply_review" && item.taskId)).toBe(
      true,
    );
    expect(
      parked.tools.some((item) => item.name === "reply_review" && item.status === "waiting") ||
        parkedText.includes("准备回复评价"),
    ).toBe(true);
    await first.close();

    const second = await openMerchant({
      merchantId: "wang-noodle",
      storage: await openNodeSqliteStorage(file),
      runtime: "node",
      mode: "faux",
    });
    const again = await waitFor(async () => {
      const dash = await second.dashboard();
      return dash.approvals.find((item) => item.callId === card.callId && item.taskId);
    });
    expect(again.taskId).toBe(card.taskId);
    const result = await second.decide(again.taskId, again.callId, true);
    expect(result).toBe("delivered");
    const done = await waitFor(async () => {
      const dash = await second.dashboard();
      if (dash.stats.applied >= 1) return dash;
      return undefined;
    });
    expect(done.stats.applied).toBe(1);
    expect(done.approvals.some((item) => item.callId === again.callId)).toBe(false);
    const duplicate = await second.decide(again.taskId, again.callId, true);
    expect(duplicate === "duplicate" || duplicate === "closed").toBe(true);
    const after = await second.dashboard();
    expect(after.stats.applied).toBe(1);
    await second.close();
  });

  it("does not write a watchdog fallback on an idle shop or while an approval waits", async () => {
    const previous = process.env.BUTLER_CHAT_FALLBACK_MS;
    process.env.BUTLER_CHAT_FALLBACK_MS = "400";
    const folder = await mkdtemp(join(tmpdir(), "butler-fallback-"));
    const file = join(folder, "shop.sqlite");
    const userTurn = ["帮我回复这条差评", prompt].join("\n");
    try {
      const shop = await openMerchant({
        merchantId: "wang-noodle",
        storage: await openNodeSqliteStorage(file),
        runtime: "node",
        mode: "faux",
      });
      await shop.dashboard();
      await new Promise((resolve) => setTimeout(resolve, 700));
      const idle = await shop.dashboard();
      const idleText = idle.messages.map((message) => message.text).join("\n");
      expect(idleText.includes("没有及时完成")).toBe(false);
      expect(idle.messages.some((message) => message.id.startsWith("fallback-"))).toBe(false);

      await shop.chat(userTurn, `ui-${Date.now()}`);
      await waitFor(async () => {
        const dash = await shop.dashboard();
        return dash.approvals.find((item) => item.action === "reply_review" && item.taskId);
      });
      await new Promise((resolve) => setTimeout(resolve, 700));
      const waiting = await shop.dashboard();
      const waitingText = waiting.messages.map((message) => message.text).join("\n");
      expect(waitingText.includes("没有及时完成")).toBe(false);
      expect(waiting.messages.some((message) => message.id.startsWith("fallback-"))).toBe(false);
      expect(waiting.approvals.some((item) => item.action === "reply_review")).toBe(true);
      const preview = waiting.employees.find((row) => row.id === "manager");
      if (preview?.lastText) expect(String(preview.lastText).includes("没有及时完成")).toBe(false);
      await shop.close();
    } finally {
      if (previous === undefined) delete process.env.BUTLER_CHAT_FALLBACK_MS;
      else process.env.BUTLER_CHAT_FALLBACK_MS = previous;
      await rm(folder, { recursive: true, force: true });
    }
  });
});
