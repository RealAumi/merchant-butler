import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MERCHANTS, runScenario, SCENARIO_IDS, type ScenarioId } from "@butler/domain";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { hasGeminiKey, listGeminiModels, PREFERRED_AGENT_MODELS, PREFERRED_JUDGE_MODELS } from "./models.ts";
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
  while (Date.now() - started < 25_000) {
    const dash = await handle.dashboard();
    if (dash.judgements.length > 0 || dash.judgeTrace.length > 0) return { dash, waitedMs: Date.now() - started };
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`${scenario} 没有等到判断结果`);
}

async function printGemini(): Promise<void> {
  console.log("\n== Gemini ==");
  if (!hasGeminiKey()) {
    console.log("GEMINI_API_KEY 不在环境里，跳过真模型。");
    return;
  }
  const listed = await listGeminiModels(process.env.GEMINI_API_KEY ?? "");
  const judge = process.env.GEMINI_JUDGE_MODEL?.trim() || PREFERRED_JUDGE_MODELS.find((id) => listed.includes(id)) || "(未命中)";
  const agent = process.env.GEMINI_AGENT_MODEL?.trim() || PREFERRED_AGENT_MODELS.find((id) => listed.includes(id)) || "(未命中)";
  console.log(`模型列表 ${listed.length} 个；判断模型 ${judge}；前台模型 ${agent}`);
  const directory = await mkdtemp(join(tmpdir(), "butler-gemini-"));
  try {
    const handles = await Promise.all(MERCHANTS.map(async (merchant) => openMerchant({
      merchantId: merchant.id,
      storage: await openNodeSqliteStorage(join(directory, `${merchant.id}.sqlite`)),
      runtime: "node",
      mode: "gemini",
    })));
    for (const scenario of SCENARIO_IDS) {
      const started = Date.now();
      await Promise.all(handles.map((handle) => handle.inject(scenario)));
      const rows = [];
      for (const handle of handles) {
        const result = await waitDash(handle, scenario);
        const latency = result.dash.judgeTrace.reduce((sum, item) => sum + item.latencyMs, 0);
        const errors = result.dash.judgeTrace.map((item) => item.error).filter(Boolean);
        rows.push(`${handle.merchantId}:${result.dash.loudest} judge ${latency}ms${errors.length ? ` ERR ${errors[0]}` : ""}`);
      }
      console.log(`${scenario}  wall ${Date.now() - started}ms  ${rows.join("  ")}`);
    }
    const noodle = handles[0];
    if (noodle) {
      const chatStarted = Date.now();
      await noodle.chat("今天怎么样？用一句话。", "gemini-scenario-chat");
      const until = Date.now() + 40_000;
      let replied = false;
      while (Date.now() < until) {
        const dash = await noodle.dashboard();
        if (dash.messages.some((message) => message.role === "butler" && message.text.length > 0)) {
          replied = true;
          console.log(`前台回复 ${Date.now() - chatStarted}ms：${dash.messages.filter((message) => message.role === "butler").at(-1)?.text}`);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (!replied) console.log(`前台回复超时 ${Date.now() - chatStarted}ms`);
    }
    await Promise.all(handles.map((handle) => handle.close()));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

printMock();
await printGemini();
