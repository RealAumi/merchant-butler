#!/usr/bin/env node
/**
 * Live-update e2e for 商户智能管家.
 * Requires the dev stack at BUTLER_URL (default http://127.0.0.1:43117).
 *
 *   node scripts/e2e-live.mjs
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";

const BASE = process.env.BUTLER_URL ?? "http://127.0.0.1:43117";
const CHROME = process.env.CHROME ?? "/usr/bin/google-chrome";
const PLAYWRIGHT_CANDIDATES = [
  process.env.PLAYWRIGHT_PATH,
  "playwright",
  "/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs",
].filter(Boolean);

async function loadPlaywright() {
  for (const candidate of PLAYWRIGHT_CANDIDATES) {
    try {
      if (candidate.startsWith("/") || candidate.startsWith("file:")) {
        if (
          !existsSync(candidate.replace("file://", "").replace(/\/index\.mjs$/, "")) &&
          !existsSync(candidate)
        )
          continue;
        return await import(candidate.startsWith("/") ? pathToFileURL(candidate).href : candidate);
      }
      const require = createRequire(import.meta.url);
      return await import(pathToFileURL(require.resolve(candidate)).href);
    } catch {
      /* try next */
    }
  }
  throw new Error("Cannot find Playwright. Set PLAYWRIGHT_PATH or install playwright.");
}

function now() {
  return Date.now();
}

async function waitMs(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function measureShell(page) {
  return page.evaluate(() => {
    const root =
      document.querySelector(".app-root") ??
      document.querySelector(".desk") ??
      document.getElementById("app");
    if (!root) return { top: -1, bottom: -1, height: 0, vh: window.innerHeight };
    const box = root.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, height: box.height, vh: window.innerHeight };
  });
}

async function enterShop(page) {
  await page.goto(`${BASE}/?dev=1`, { waitUntil: "networkidle", timeout: 30_000 });
  const store = page.getByRole("button", { name: /老王面馆/ });
  if (await store.isVisible().catch(() => false)) await store.click();
  await page.waitForFunction(() => document.querySelector("textarea.composer-input"), null, {
    timeout: 25_000,
  });
  await waitMs(400);
}

async function openDev(page) {
  const chip = page.getByRole("button", { name: "演示" });
  if (await chip.isVisible().catch(() => false)) {
    await chip.click();
    await waitMs(200);
  }
}

async function composer(page) {
  return page.locator("textarea.composer-input");
}

async function sendTyped(page, text, delay = 10) {
  const box = await composer(page);
  await box.click();
  await box.fill("");
  await page.keyboard.type(text, { delay });
  const t0 = now();
  await page.keyboard.press("Enter");
  return t0;
}

async function threadHas(page, needle) {
  const text = await page
    .locator(".thread-view")
    .innerText()
    .catch(() => "");
  return typeof needle === "string" ? text.includes(needle) : needle.test(text);
}

async function waitThread(page, predicate, timeout, label) {
  const t0 = now();
  while (now() - t0 < timeout) {
    if (await predicate()) return now() - t0;
    await waitMs(30);
  }
  throw new Error(`timeout waiting for ${label} after ${timeout}ms`);
}

function fail(name, message) {
  console.error(`FAIL ${name}: ${message}`);
  return { name, ok: false, message };
}

function pass(name, extra = {}) {
  console.log(`PASS ${name}`, extra);
  return { name, ok: true, ...extra };
}

const { chromium } = await loadPlaywright();
const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
console.log("HEALTH", JSON.stringify(health));
if (!health?.ok) {
  console.error("Server is not healthy");
  process.exit(1);
}

const browser = await chromium.launch({
  executablePath: existsSync(CHROME) ? CHROME : undefined,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 600 } });
page.on("pageerror", (error) => console.log("PAGEERROR", error.message));

const results = [];
try {
  // 2. Shell tracks viewport after load + resize
  await enterShop(page);
  const at600 = await measureShell(page);
  console.log("SHELL_600", at600);
  const fill600 = at600.top <= 1 && Math.abs(at600.height - at600.vh) <= 2 && at600.vh === 600;
  results.push(
    fill600
      ? pass("shell-600", { ms: 0, height: at600.height, vh: at600.vh })
      : fail("shell-600", `shell ${JSON.stringify(at600)} does not fill 1280x600`),
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await waitMs(300);
  const at800 = await measureShell(page);
  console.log("SHELL_800", at800);
  const fill800 = at800.top <= 1 && Math.abs(at800.height - at800.vh) <= 2 && at800.vh === 800;
  results.push(
    fill800
      ? pass("shell-resize-800", {
          height: at800.height,
          vh: at800.vh,
          grew: at800.height - at600.height,
        })
      : fail(
          "shell-resize-800",
          `shell ${JSON.stringify(at800)} does not fill 1280x800 after resize`,
        ),
  );

  // 1. Chat live: type + Enter, user bubble <300ms, reply/tool without reload
  const phrase = "以后叫我王哥";
  await sendTyped(page, phrase, 10);
  let bubbleMs = -1;
  try {
    bubbleMs = await waitThread(page, () => threadHas(page, phrase), 300, "user bubble");
    results.push(pass("user-bubble", { ms: bubbleMs }));
  } catch (error) {
    const later = await waitThread(
      page,
      () => threadHas(page, phrase),
      5000,
      "user bubble-late",
    ).catch(() => -1);
    results.push(fail("user-bubble", `${error.message}; appeared later=${later}ms`));
    if (later < 0) throw error;
    bubbleMs = later;
  }

  const replyMs = await waitThread(
    page,
    async () => {
      const text = await page
        .locator(".thread-view")
        .innerText()
        .catch(() => "");
      return (
        /记下|好的|王哥|称呼/.test(text) && (text.match(new RegExp(phrase, "g")) || []).length >= 1
      );
    },
    90_000,
    "assistant reply",
  );
  const hasToolOrReply = await page.evaluate(() => {
    const root = document.querySelector(".thread-view");
    if (!root) return false;
    const text = root.innerText;
    return /记下|好的|王哥|称呼/.test(text);
  });
  results.push(
    hasToolOrReply
      ? pass("assistant-reply-live", { ms: replyMs })
      : fail("assistant-reply-live", "no reply or tool card without reload"),
  );

  // Approval card appears live, approve live
  await sendTyped(page, "帮我发一张回客券", 10);
  const approveAt = now();
  await page.locator("[data-approval-key=amount], .approval-card").first().waitFor({
    state: "attached",
    timeout: 90_000,
  });
  const amount = page.locator("[data-approval-key=amount]");
  if (await amount.count()) {
    await amount.scrollIntoViewIfNeeded();
    await amount.click({ clickCount: 3, force: true });
    await page.keyboard.type("20", { delay: 10 });
  }
  const approveMs = now() - approveAt;
  const card = page.locator(".approval-card").first();
  await card.getByRole("button", { name: "批准并执行" }).click({ force: true });
  const issuedMs = await waitThread(page, () => threadHas(page, /已发出/), 50_000, "coupon issued");
  const issued20 = await threadHas(page, /已发出 20 元/);
  results.push(pass("approval-live", { appearMs: approveMs, issuedMs, issued20 }));
  if (!issued20) {
    results[results.length - 1] = fail(
      "approval-live",
      `card in ${approveMs}ms but issued text was not 20 元`,
    );
  }

  // +1天 live board card, +1小时 live update, 外卖渠道占比 without reopening
  await openDev(page);
  await page.getByRole("button", { name: "+1 天" }).click();
  const briefMs = await waitThread(
    page,
    async () => {
      const text = await page
        .locator(".thread-view")
        .innerText()
        .catch(() => "");
      return (
        /活看板|今日简报/.test(text) &&
        (await page.getByRole("button", { name: "打开" }).count()) > 0
      );
    },
    90_000,
    "今日简报 card",
  );
  results.push(pass("brief-card-live", { ms: briefMs }));
  await page.getByRole("button", { name: "打开" }).first().click();
  await page.locator(".artifact-pane").waitFor({ state: "visible", timeout: 10_000 });
  await waitMs(500);
  const before = await page.locator(".artifact-pane").innerText();
  const beforeRev = before.match(/¥[\d,]+/);
  await openDev(page);
  await page.getByRole("button", { name: "+1 小时" }).click();
  const hourMs = await waitThread(
    page,
    async () => {
      const text = await page
        .locator(".artifact-pane")
        .innerText()
        .catch(() => "");
      if (!beforeRev) return text !== before && text.length > 40;
      return text.includes("实时") && text !== before;
    },
    20_000,
    "board update after +1小时",
  );
  results.push(pass("board-hour-live", { ms: hourMs }));

  await sendTyped(page, "把日报里加个外卖渠道占比", 10);
  const channelMs = await waitThread(
    page,
    async () => {
      const text = await page
        .locator(".artifact-pane")
        .innerText()
        .catch(() => "");
      return /外卖渠道占比/.test(text);
    },
    90_000,
    "channel widget in open pane",
  );
  results.push(pass("channel-widget-live", { ms: channelMs }));

  // Handoff labels
  const install = await page.request.post(`${BASE}/api/merchants/wang-noodle/employees/install`, {
    data: { templateId: "reviews", paid: true, merchantId: "wang-noodle" },
  });
  if (!install.ok()) {
    results.push(fail("handoff-install", `HTTP ${install.status()}`));
  } else {
    await waitMs(800);
    await page.locator(".employee", { hasText: "店长助理" }).first().click();
    await waitMs(400);
    await openDev(page);
    await page.getByRole("button", { name: "写入差评" }).click();
    const handedMs = await waitThread(
      page,
      () => threadHas(page, "已转交给差评管家"),
      40_000,
      "已转交给差评管家",
    );
    results.push(pass("manager-handoff-line", { ms: handedMs }));
    await page.locator(".employee", { hasText: "差评管家" }).first().click();
    await waitMs(500);
    const labelMs = await waitThread(
      page,
      () => threadHas(page, "由店长助理转交"),
      20_000,
      "由店长助理转交",
    );
    results.push(pass("reviews-handoff-label", { ms: labelMs }));
  }
} catch (error) {
  results.push(fail("uncaught", error.message || String(error)));
  await page.screenshot({ path: "/tmp/e2e-live-error.png" }).catch(() => {});
  console.error(error);
} finally {
  await browser.close();
}

const failed = results.filter((item) => !item.ok);
console.log("\n=== e2e-live summary ===");
for (const item of results) {
  const timing =
    item.ms != null
      ? ` ${item.ms}ms`
      : item.appearMs != null
        ? ` appear ${item.appearMs}ms issued ${item.issuedMs}ms`
        : "";
  console.log(
    `${item.ok ? "PASS" : "FAIL"} ${item.name}${timing}${item.message ? ` — ${item.message}` : ""}`,
  );
}
console.log(failed.length ? `\n${failed.length} failed` : `\nall ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
