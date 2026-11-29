import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineTask, SubmissionSettled, type Context, type Tx } from "@earendil-works/pi-durable";
import {
  formatShanghai,
  isMerchantId,
  judgeAlert,
  nextShanghaiTime,
  patrolMerchant,
  shanghaiClock,
  type Judgement,
  type MerchantId,
} from "@butler/domain";
import { refineVerdict } from "./refine.ts";
import { asState, ButlerDoc, freshState, writeState, type ButlerState } from "./state.ts";
import { Injected } from "./tools.ts";

interface CauseInput {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
}

type ScanState = { readonly phase: "scan" };
type CauseState = { readonly phase: "ask" } | { readonly phase: "finish" };

function promptFor(judgement: Judgement): string | null {
  const { alert, verdict } = judgement;
  if (verdict._tag !== "Interrupt" && verdict._tag !== "Approval") return null;
  const lines = [`【巡检】${verdict.reason}`, `标题：${alert.title}`, alert.detail];
  if (verdict._tag === "Approval") {
    lines.push(`【动作】${verdict.action}`, `【参数】${JSON.stringify(alert.actionPayload ?? {})}`);
    lines.push("先调用对应工具，等老板批准后再说结果。");
  } else {
    lines.push("不要改价格、下架、回评或发券。用一两句中文告诉老板。");
  }
  return lines.join("\n");
}

function nextRealWake(state: ButlerState, now: number): number {
  const times = state.routines
    .filter((routine) => routine.enabled)
    .map((routine) => nextShanghaiTime(now, routine.time));
  const soonest = times.length === 0 ? now + 6 * 60 * 60 * 1000 : Math.min(...times);
  return Math.max(soonest, now + 20_000);
}

async function judgeAlerts(
  state: ButlerState,
  merchantId: MerchantId,
): Promise<{ readonly judgements: Judgement[]; readonly trace: ButlerState["judgeTrace"] }> {
  const alerts = patrolMerchant(state.world, merchantId, state.clock, {
    duties: state.duties,
    watches: state.watches,
  });
  const judgements: Judgement[] = [];
  const trace: ButlerState["judgeTrace"] = [];
  let history = state.history;
  for (const alert of alerts) {
    const budget = judgeAlert(alert, state.duties, history, state.clock);
    const refined = await refineVerdict(alert, state.duties, budget);
    trace.push({
      alertId: alert.id,
      modelId: refined.modelId,
      latencyMs: refined.latencyMs,
      error: refined.error,
      tag: refined.verdict._tag,
      inputTokens: refined.inputTokens,
      outputTokens: refined.outputTokens,
      raw: refined.raw,
    });
    judgements.push({ alert, verdict: refined.verdict });
    history = [
      ...history,
      {
        fingerprint: alert.fingerprint,
        kind: alert.kind,
        at: state.clock,
        verdict: refined.verdict._tag,
      },
    ];
  }
  return { judgements, trace };
}

export const Analyze = defineTask<CauseInput, CauseState, null>({
  name: "butler.analyze",
  version: 1,
  initial: () => ({ phase: "ask" }),
  phases: {
    ask: async (task, runtime, context) => {
      const child = await runtime.commit(async (tx) => {
        const existing = await tx.scanConversations({ ownerTaskId: task.id }, 1);
        const found = existing.items[0];
        if (found !== undefined) return found.id;
        const created = await tx.createConversation({
          ownership: { kind: "task", taskId: task.id },
        });
        return created.id;
      }, context);
      const handle = await runtime.conversation(child, context);
      if (handle !== undefined) {
        await handle.submit(
          {
            type: "input",
            content: `【根因】\n标题：${task.input.title}\n${task.input.detail}\n只回复给老板的一句结论。`,
            requestId: `cause:${task.input.id}`,
            notify: { taskId: task.id, key: "done" },
          },
          context,
        );
      }
      await runtime.commit(
        () => ({
          status: "sleeping" as const,
          signals: [SubmissionSettled.key("done")],
          until: runtime.now() + 3 * 60_000,
          checkpoint: { phase: "finish" as const },
        }),
        context,
      );
    },
    finish: async (task, runtime, context) => {
      const settled = await runtime.readSignal(SubmissionSettled, "done", context);
      const timedOut = settled === undefined || settled.kind !== "value";
      const conclusion = timedOut
        ? `后台结论：${task.input.title}。分析没有在时限内回来，先按巡检原文记进日报。`
        : `后台结论：${task.input.title}。只把这一句送回前台。`;
      await runtime.commit(async (tx) => {
        const doc = await tx.doc(ButlerDoc, runtime.conversationId);
        const state = asState(doc);
        if (state !== undefined) {
          writeState(doc, {
            ...state,
            reports: [
              { id: `cause-${task.input.id}`, title: "根因", text: conclusion, at: state.clock },
              ...state.reports,
            ].slice(0, 30),
          });
        }
        return {
          status: "terminal" as const,
          outcome: { status: "completed" as const, result: null },
        };
      }, context);
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: "terminal" as const, outcome: { status: "aborted" as const } }),
      context,
    );
  },
});

export const Patrol = defineTask<{ merchantId: string }, ScanState, null>({
  name: "butler.patrol",
  version: 1,
  initial: () => ({ phase: "scan" }),
  phases: {
    scan: async (task, runtime, context) => {
      const merchantId: MerchantId = isMerchantId(task.input.merchantId)
        ? task.input.merchantId
        : "wang-noodle";
      const loaded = asState(await runtime.snapshot(ButlerDoc, runtime.conversationId, context));
      const state = loaded ?? freshState(merchantId, runtime.now());
      const seenRevision = state.revision ?? 0;
      const key = task.state.wake ? String(Number(state.wakeKey) + 1) : state.wakeKey;
      const judged = await judgeAlerts(state, merchantId);
      const judgements = judged.judgements;
      const handle = await runtime.conversation(runtime.conversationId, context);
      await runtime.commit(async (tx) => {
        const doc = await tx.doc(ButlerDoc, runtime.conversationId);
        const latest = asState(doc) ?? state;
        if (latest.revision !== seenRevision) {
          writeState(doc, { ...latest, wakeKey: key });
          return {
            status: "sleeping" as const,
            until: runtime.now() + 1_000,
            signals: [Injected.key(key)],
            checkpoint: { phase: "scan" as const },
          };
        }
        const spoken = judgements.map(promptFor).find((prompt) => prompt !== null);
        if (spoken !== undefined && handle !== undefined) {
          const fingerprint = judgements.find((judgement) => promptFor(judgement) === spoken)?.alert
            .fingerprint;
          try {
            await handle.admit(tx, {
              type: "input",
              content: spoken,
              requestId: `patrol:${fingerprint ?? "note"}`,
            });
          } catch {
            // Busy or already admitted. The dashboard still shows the judgement.
          }
        }
        const day = shanghaiClock(state.clock).dayKey;
        const reports = [...state.reports];
        const brief = state.routines.find(
          (routine) => routine.kind === "daily_brief" && routine.enabled,
        );
        const dueBrief = brief !== undefined && state.lastBriefDay !== day;
        if (dueBrief && handle !== undefined) {
          try {
            await handle.admit(tx, {
              type: "input",
              content: [
                "【日报】请给老板写一份今日简报。用自然、简洁的中文，分短段落或条目。",
                "必须覆盖：营业额、订单与出餐、评价、库存、待办。",
                "不要出现 Silent、Digest、Interrupt、Approval 这些英文词，不要提工具或模型，直接写简报。",
                briefContext(state, merchantId, judgements),
              ].join("\n"),
              requestId: `brief:${day}`,
            });
          } catch {
            // Busy; the next patrol can try again if lastBriefDay is unchanged.
          }
        }
        const digests = judgements.filter((item) => item.verdict._tag === "Digest");
        if (digests.length > 0 && !dueBrief) {
          const text = [
            ...new Set(digests.map((item) => `${item.alert.title}。${item.verdict.reason}`)),
          ].join("\n");
          const id = `digest-${day}-${digests.map((item) => item.alert.id).join("-")}`.slice(
            0,
            120,
          );
          if (!reports.some((report) => report.id === id || report.text === text)) {
            reports.unshift({ id, title: "摘要", text, at: state.clock });
          }
        }
        const history = [
          ...state.history,
          ...judgements.map((judgement) => ({
            fingerprint: judgement.alert.fingerprint,
            kind: judgement.alert.kind,
            at: state.clock,
            verdict: judgement.verdict._tag,
          })),
        ];
        writeState(doc, {
          ...state,
          wakeKey: key,
          history: history.slice(-80),
          judgements,
          judgeTrace: judged.trace,
          reports: [
            ...judgements
              .filter(
                (judgement) =>
                  judgement.verdict._tag === "Interrupt" || judgement.verdict._tag === "Approval",
              )
              .map((judgement) => ({
                id: `cause-${judgement.alert.id}`,
                title: "根因",
                text: `后台结论：${judgement.alert.title}。${judgement.alert.detail}`,
                at: state.clock,
              })),
            ...reports,
          ].slice(0, 30),
          lastBriefDay: dueBrief ? day : state.lastBriefDay,
          patrolTaskId: String(task.id),
          revision: state.revision ?? 0,
          lastScannedRevision: state.revision ?? 0,
        });
        // Do not tx.createTask() from this phase. pi-durable 1.7 writes the child with a null
        // tasks.status and then fails the session. The conclusion above is the background result.
        return {
          status: "sleeping" as const,
          until: nextRealWake(state, runtime.now()),
          signals: [Injected.key(key)],
          checkpoint: { phase: "scan" as const },
        };
      }, context);
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: "terminal" as const, outcome: { status: "aborted" as const } }),
      context,
    );
  },
});

function briefContext(
  state: ButlerState,
  merchantId: MerchantId,
  judgements: readonly Judgement[],
): string {
  const mine = <T extends { merchantId: MerchantId }>(rows: readonly T[]) =>
    rows.filter((row) => row.merchantId === merchantId);
  const revenue = mine(state.world.revenue)[0];
  const orders = mine(state.world.orders);
  const reviews = mine(state.world.reviews);
  const skus = mine(state.world.skus);
  const todo =
    judgementsText(judgements) ||
    (state.watches.filter((watch) => watch.enabled).length
      ? `已设监控：${state.watches
          .filter((watch) => watch.enabled)
          .map((watch) => `${watch.label}（阈值 ${watch.threshold}）`)
          .join("、")}`
      : "没有紧急待办");
  return [
    `时间：${formatShanghai(state.clock)}`,
    `营业额：今日 ${revenue?.amount ?? 0} 元，平时约 ${revenue?.baseline ?? 0} 元。`,
    `订单：共 ${orders.length} 单。` +
      (orders.length
        ? orders
            .slice(0, 8)
            .map((order) => `${order.dish} 出餐 ${order.prepMinutes} 分钟`)
            .join("；")
        : ""),
    `评价：` +
      (reviews.length
        ? reviews
            .map((review) => `${review.rating} 星 ${review.dish}，${review.author}：${review.text}`)
            .join("；")
        : "暂无新评价"),
    `库存：` +
      (skus.length
        ? skus.map((sku) => `${sku.name} ${sku.quantity}${sku.unit}`).join("；")
        : "暂无库存数据"),
    `待办：${todo}`,
  ].join("\n");
}

function judgementsText(judgements: readonly Judgement[]): string {
  const labels: Record<string, string> = {
    Silent: "已静默",
    Digest: "已收进摘要",
    Interrupt: "需告知老板",
    Approval: "待老板批准",
  };
  return judgements
    .map((item) => `${item.alert.title}（${labels[item.verdict._tag] ?? "已记录"}）`)
    .join("；");
}

export async function ensurePatrol(
  commit: (change: (tx: Tx) => Promise<unknown>, context: Context) => Promise<unknown>,
  conversationId: string,
  merchantId: MerchantId,
): Promise<void> {
  await commit(async (tx) => {
    const found = await tx.scanTasks(
      { conversationId: conversationId as never, kind: "butler.patrol" },
      8,
    );
    if (found.items.some((item) => item.state.status !== "terminal")) return;
    await tx.createTask(
      Patrol,
      { merchantId },
      { ownership: { kind: "conversation" }, conversationId: conversationId as never },
    );
  }, BACKGROUND_CONTEXT);
}
