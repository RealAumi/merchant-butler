import { defineDoc, type ConversationId, type JsonObject } from "@earendil-works/pi-durable";
import {
  emptySideEffectLog,
  merchantById,
  seedWorld,
  shanghaiClock,
  type DutyFile,
  type Judgement,
  type MemoryFact,
  type MerchantId,
  type Routine,
  type SideEffectLog,
  type SurfacedMark,
  type Watch,
  type ChatThread,
  type World,
} from "@butler/domain";

export interface ReportCard {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly at: number;
}

export interface DaxiangLine {
  readonly text: string;
  readonly at: number;
}

/** JSON document stored beside the merchant conversation. */
export interface ButlerState {
  ready: boolean;
  merchantId: MerchantId;
  clock: number;
  duties: DutyFile;
  memory: MemoryFact[];
  routines: Routine[];
  watches: Watch[];
  threads: ChatThread[];
  activeThreadId: string;
  approvalEdits: Record<string, Record<string, string | number | boolean>>;
  threadMarks: { at: number; threadId: string }[];
  clockAnchors: { real: number; clock: number }[];
  history: SurfacedMark[];
  judgements: Judgement[];
  world: World;
  effects: SideEffectLog;
  reports: ReportCard[];
  daxiang: DaxiangLine[];
  resumed: boolean;
  wakeKey: string;
  patrolTaskId: string;
  lastBriefDay: string;
  judgeTrace: JudgeTrace[];
  revision: number;
  lastScannedRevision: number;
}

export interface JudgeTrace {
  readonly alertId: string;
  readonly modelId: string | null;
  readonly latencyMs: number;
  readonly error: string | null;
  readonly tag: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly raw: string;
}

export const ButlerDoc = defineDoc<JsonObject>({
  kind: "butler.state",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ ready: false }) as unknown as JsonObject,
  checkpointWhen: () => false,
});

export function asState(value: JsonObject | undefined): ButlerState | undefined {
  if (value === undefined || value["ready"] !== true) return undefined;
  const state = value as unknown as ButlerState;
  return {
    ...state,
    watches: state.watches ?? [],
    threads: state.threads?.length
      ? state.threads
      : [{ id: "main", title: "新对话", createdAt: state.clock, lastAt: state.clock }],
    activeThreadId: state.activeThreadId || "main",
    approvalEdits: state.approvalEdits ?? {},
    threadMarks: state.threadMarks ?? [
      { at: state.clock, threadId: state.activeThreadId || "main" },
    ],
    lastBriefDay: state.lastBriefDay || shanghaiClock(state.clock).dayKey,
    clockAnchors: state.clockAnchors?.length
      ? state.clockAnchors
      : [{ real: Date.now(), clock: state.clock }],
  };
}

export function freshState(merchantId: MerchantId, now: number): ButlerState {
  const merchant = merchantById(merchantId);
  return {
    ready: true,
    merchantId,
    clock: now,
    duties: structuredClone(merchant.duties),
    memory: merchant.memory.map((fact) => ({ ...fact })),
    routines: merchant.routines.map((routine) => ({ ...routine })),
    watches: [],
    threads: [{ id: "main", title: "新对话", createdAt: now, lastAt: now }],
    activeThreadId: "main",
    approvalEdits: {},
    threadMarks: [{ at: now, threadId: "main" }],
    clockAnchors: [{ real: now, clock: now }],
    history: [],
    judgements: [],
    world: seedWorld(now),
    effects: emptySideEffectLog(),
    reports: [],
    daxiang: [],
    resumed: false,
    wakeKey: "1",
    patrolTaskId: "",
    lastBriefDay: shanghaiClock(now).dayKey,
    judgeTrace: [],
    revision: 0,
    lastScannedRevision: -1,
  };
}

export function writeState(target: JsonObject, state: ButlerState): void {
  Object.assign(target, state);
}

export type DocAddress = ConversationId;
