import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MERCHANTS,
  runScenario,
  SCENARIO_IDS,
  type Dashboard,
  type ScenarioId,
} from "@butler/domain";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
  hasGeminiKey,
  listGeminiModels,
  PREFERRED_AGENT_MODELS,
  PREFERRED_JUDGE_MODELS,
} from "./models.ts";
import { openMerchant } from "./session.ts";

function printMock(): void {
  console.log("\n== 模拟模式：规则判断 ==");
  for (const id of SCENARIO_IDS) {
    const result = runScenario(id);
    const line = result.runs.map((run) => `${run.merchantId}:${run.loudest}`).join("  ");
    console.log(`${id}  ${line}`);
  }
}

async function waitDash(handle: Awaited<ReturnType<typeof openMerchant>>, scenario: ScenarioId) {
  const started = Date.now();
  const target = (await handle.dashboard()).revision;
  while (Date.now() - started < 90_000) {
    const dash = await handle.dashboard();
    // Zero alerts still complete the scan (loudest is Silent). Do not wait for judgements.
    if (dash.lastScannedRevision >= target) return { dash, waitedMs: Date.now() - started };
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`${scenario} 没有等到判断结果`);
}

async function waitCards(
  handle: Awaited<ReturnType<typeof openMerchant>>,
  dash: Dashboard,
): Promise<Dashboard> {
  if (dash.loudest !== "Interrupt" && dash.loudest !== "Approval") return dash;
  const started = Date.now();
  let latest = dash;
  while (Date.now() - started < 45_000) {
    latest = await handle.dashboard();
    const hasText = latest.messages.some(
      (message) => message.role === "butler" && message.text.length > 0,
    );
    const hasCard = latest.approvals.length > 0;
    if (hasText || hasCard) return latest;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return latest;
}

function formatTokens(dash: Dashboard): string {
  const input = dash.judgeTrace.reduce((sum, item) => sum + (item.inputTokens ?? 0), 0);
  const output = dash.judgeTrace.reduce((sum, item) => sum + (item.outputTokens ?? 0), 0);
  const have = dash.judgeTrace.some(
    (item) => item.inputTokens !== null || item.outputTokens !== null,
  );
  return have ? ` tokens in=${input} out=${output}` : "";
}

function printSamples(scenario: ScenarioId, merchantId: string, dash: Dashboard): void {
  if (dash.judgements.length === 0) {
    console.log(`  样例 ${scenario}/${merchantId} 判断 ${dash.loudest}：（本轮没有触发告警）`);
  }
  for (const judgement of dash.judgements) {
    console.log(
      `  样例 ${scenario}/${merchantId} 判断 ${judgement.verdict._tag}：${judgement.alert.title}｜${judgement.verdict.reason}`,
    );
    if (judgement.alert.detail) console.log(`    详情：${judgement.alert.detail}`);
  }
  for (const report of dash.reports.slice(0, 3)) {
    console.log(`  样例 ${scenario}/${merchantId} ${report.title}：${report.text}`);
  }
  for (const card of dash.approvals.slice(0, 2)) {
    console.log(`  样例 ${scenario}/${merchantId} 审批卡 ${card.title}：${card.detail}`);
  }
  const butler = [...dash.messages]
    .reverse()
    .find((message) => message.role === "butler" && message.text.length > 0);
  if (butler) console.log(`  样例 ${scenario}/${merchantId} 前台：${butler.text}`);
}

async function closeSoon(
  handle: Awaited<ReturnType<typeof openMerchant>>,
  ms = 3_000,
): Promise<void> {
  await Promise.race([handle.close(), new Promise<void>((resolve) => setTimeout(resolve, ms))]);
}

async function openHandles(directory: string) {
  return Promise.all(
    MERCHANTS.map(async (merchant) =>
      openMerchant({
        merchantId: merchant.id,
        storage: await openNodeSqliteStorage(join(directory, `${merchant.id}.sqlite`)),
        runtime: "node",
        mode: "gemini",
      }),
    ),
  );
}

async function printGemini(): Promise<void> {
  console.log("\n== Gemini ==");
  if (!hasGeminiKey()) {
    console.log("GEMINI_API_KEY 不在环境里，跳过真模型。");
    return;
  }
  const listed = await listGeminiModels(process.env.GEMINI_API_KEY ?? "");
  const judge =
    process.env.GEMINI_JUDGE_MODEL?.trim() ||
    PREFERRED_JUDGE_MODELS.find((id) => listed.includes(id)) ||
    "(未命中)";
  const agent =
    process.env.GEMINI_AGENT_MODEL?.trim() ||
    PREFERRED_AGENT_MODELS.find((id) => listed.includes(id)) ||
    "(未命中)";
  console.log(`模型列表 ${listed.length} 个；判断模型 ${judge}；前台模型 ${agent}`);
  console.log(
    "运行时：本地 SQLite（scenario 脚本不走 celld；每个场景单独开库，避免上一条未批的审批卡住巡检）",
  );
  const directory = await mkdtemp(join(tmpdir(), "butler-gemini-"));
  const latencies: number[] = [];
  const tokenIns: number[] = [];
  try {
    for (const scenario of SCENARIO_IDS) {
      const scenarioDir = join(directory, scenario);
      const handles = await openHandles(scenarioDir);
      try {
        const started = Date.now();
        await Promise.all(handles.map((handle) => handle.inject(scenario)));
        const rows = [];
        for (const handle of handles) {
          const result = await waitDash(handle, scenario);
          const enriched = await waitCards(handle, result.dash);
          const latency = enriched.judgeTrace.reduce((sum, item) => sum + item.latencyMs, 0);
          latencies.push(...enriched.judgeTrace.map((item) => item.latencyMs));
          for (const item of enriched.judgeTrace) {
            if (item.inputTokens !== null) tokenIns.push(item.inputTokens);
          }
          const errors = enriched.judgeTrace.map((item) => item.error).filter(Boolean);
          rows.push(
            `${handle.merchantId}:${enriched.loudest} judge ${latency}ms${formatTokens(enriched)}${errors.length ? ` ERR ${errors[0]}` : ""}`,
          );
          printSamples(scenario, handle.merchantId, enriched);
        }
        console.log(`${scenario}  wall ${Date.now() - started}ms  ${rows.join("  ")}`);
      } finally {
        await Promise.all(handles.map((handle) => closeSoon(handle)));
      }
    }
    const judgeAvg =
      latencies.length === 0
        ? 0
        : Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
    const tokenAvg =
      tokenIns.length === 0 ? 0 : Math.round(tokenIns.reduce((a, b) => a + b, 0) / tokenIns.length);
    const tokenSum = tokenIns.reduce((a, b) => a + b, 0);
    console.log(`判断延迟 次数=${latencies.length} 平均=${judgeAvg}ms 明细=${latencies.join(",")}`);
    console.log(
      `判断 token 次数=${tokenIns.length} 平均输入=${tokenAvg} 合计输入=${tokenSum} 输出均为 0（Decisions API）`,
    );
    const chatDir = join(directory, "chat");
    const [noodle] = await openHandles(chatDir);
    if (noodle) {
      try {
        const chatStarted = Date.now();
        await noodle.chat("今天怎么样？用一句话。", "gemini-scenario-chat");
        const until = Date.now() + 40_000;
        let replied = false;
        while (Date.now() < until) {
          const dash = await noodle.dashboard();
          if (
            dash.messages.some((message) => message.role === "butler" && message.text.length > 0)
          ) {
            replied = true;
            console.log(
              `前台回复 ${Date.now() - chatStarted}ms：${dash.messages.filter((message) => message.role === "butler").at(-1)?.text}`,
            );
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (!replied) console.log(`前台回复超时 ${Date.now() - chatStarted}ms`);
      } finally {
        await closeSoon(noodle);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

printMock();
await printGemini();
