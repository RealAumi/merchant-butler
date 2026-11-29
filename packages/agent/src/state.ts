import { defineDoc, type ConversationId, type JsonObject } from "@earendil-works/pi-durable";
import {
  dutiesFor,
  emptySideEffectLog,
  hydrateWorld,
  merchantById,
  seedMemory,
  seedRoutines,
  seedWatches,
  enrichWorld,
  seedWorld,
  shanghaiClock,
  type ArtifactRecord,
  type DutyFile,
  type EmployeeId,
  type EmployeeTemplate,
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

export interface InstalledRef {
  templateId: EmployeeId;
  conversationId: number;
  unread: number;
  lastReadAt: number;
  lastText: string;
  lastAt: number;
  installedAt: number;
  paidUntil: number | null;
  uninstalled: boolean;
}

export interface PendingHandoff {
  id: string;
  from: EmployeeId;
  to: EmployeeId;
  toConversationId: number;
  text: string;
  at: number;
  admitted: boolean;
}

/** Session-scoped shop: shared living data and the employee roster. */
export interface MerchantState {
  ready: boolean;
  merchantId: MerchantId;
  clock: number;
  clockAnchors: { real: number; clock: number }[];
  world: World;
  effects: SideEffectLog;
  resumed: boolean;
  revision: number;
  lastScannedRevision: number;
  installed: InstalledRef[];
  activeEmployeeId: EmployeeId;
  handoffs: PendingHandoff[];
}

/** Conversation-scoped state of one digital employee. */
export interface ButlerState {
  ready: boolean;
  merchantId: MerchantId;
  employeeId: EmployeeId;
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
  artifacts: ArtifactRecord[];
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

export const MerchantDoc = defineDoc<JsonObject>({
  kind: "butler.merchant",
  version: 1,
  scope: "session",
  initial: () => ({ ready: false }) as unknown as JsonObject,
  checkpointWhen: () => false,
});

export function asState(value: JsonObject | undefined): ButlerState | undefined {
  if (value === undefined || value["ready"] !== true) return undefined;
  const state = value as unknown as ButlerState;
  return {
    ...state,
    employeeId: state.employeeId || "manager",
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
    artifacts: state.artifacts ?? [],
    world: state.world ? hydrateWorld(state.world) : state.world,
  };
}

export function asMerchant(value: JsonObject | undefined): MerchantState | undefined {
  if (value === undefined || value["ready"] !== true) return undefined;
  const state = value as unknown as MerchantState;
  return {
    ...state,
    world: state.world ? hydrateWorld(state.world) : state.world,
    clockAnchors: state.clockAnchors?.length
      ? state.clockAnchors
      : [{ real: Date.now(), clock: state.clock }],
    installed: (state.installed ?? []).map((item) => ({
      ...item,
      conversationId: Number(item.conversationId),
    })),
    activeEmployeeId: state.activeEmployeeId || "manager",
    handoffs: (state.handoffs ?? []).map((item) => ({
      ...item,
      toConversationId: Number(item.toConversationId),
    })),
    revision: state.revision ?? 0,
    lastScannedRevision: state.lastScannedRevision ?? -1,
    resumed: Boolean(state.resumed),
  };
}

export function applyShop(employee: ButlerState, shop: MerchantState): ButlerState {
  return {
    ...employee,
    world: shop.world,
    clock: shop.clock,
    clockAnchors: shop.clockAnchors,
    effects: shop.effects,
    resumed: shop.resumed,
    revision: shop.revision,
    lastScannedRevision: shop.lastScannedRevision,
  };
}

export function patchShop(shop: MerchantState, state: ButlerState): MerchantState {
  return {
    ...shop,
    world: state.world,
    clock: state.clock,
    clockAnchors: state.clockAnchors,
    effects: state.effects,
    resumed: state.resumed,
    revision: state.revision,
    lastScannedRevision: state.lastScannedRevision,
  };
}

export function freshMerchant(
  merchantId: MerchantId,
  now: number,
  managerConversationId: string,
): MerchantState {
  return {
    ready: true,
    merchantId,
    clock: now,
    clockAnchors: [{ real: now, clock: now }],
    world: enrichWorld(seedWorld(now), now),
    effects: emptySideEffectLog(),
    resumed: false,
    revision: 0,
    lastScannedRevision: -1,
    installed: [
      {
        templateId: "manager",
        conversationId: managerConversationId,
        unread: 0,
        lastReadAt: now,
        lastText: "",
        lastAt: now,
        installedAt: now,
        paidUntil: null,
        uninstalled: false,
      },
    ],
    activeEmployeeId: "manager",
    handoffs: [],
  };
}

export function freshEmployee(
  merchantId: MerchantId,
  template: EmployeeTemplate,
  now: number,
  shop?: MerchantState,
): ButlerState {
  const merchant = merchantById(merchantId);
  const duties =
    template.id === "manager" ? structuredClone(merchant.duties) : dutiesFor(template.concerns);
  const memory =
    template.id === "manager"
      ? merchant.memory.map((fact) => ({ ...fact }))
      : seedMemory(template.starterMemory, now);
  const routines =
    template.id === "manager"
      ? merchant.routines.map((routine) => ({ ...routine }))
      : seedRoutines(template, now);
  return {
    ready: true,
    merchantId,
    employeeId: template.id,
    clock: shop?.clock ?? now,
    duties,
    memory,
    routines,
    watches: seedWatches(template, now),
    threads: [{ id: "main", title: template.name, createdAt: now, lastAt: now }],
    activeThreadId: "main",
    approvalEdits: {},
    threadMarks: [{ at: now, threadId: "main" }],
    clockAnchors: shop?.clockAnchors ?? [{ real: now, clock: now }],
    history: [],
    judgements: [],
    world: shop?.world ?? seedWorld(now),
    effects: shop?.effects ?? emptySideEffectLog(),
    reports: [],
    artifacts: [],
    daxiang: [],
    resumed: false,
    wakeKey: "1",
    patrolTaskId: "",
    lastBriefDay: shanghaiClock(shop?.clock ?? now).dayKey,
    judgeTrace: [],
    revision: shop?.revision ?? 0,
    lastScannedRevision: -1,
  };
}

export function freshState(merchantId: MerchantId, now: number): ButlerState {
  const merchant = merchantById(merchantId);
  const template = {
    id: "manager" as const,
    name: "店长助理",
    defaultRoutines: [] as const,
    defaultWatches: [] as const,
    starterMemory: [] as const,
    concerns: merchant.duties.concerns,
  };
  return {
    ...freshEmployee(merchantId, template as EmployeeTemplate, now),
    duties: structuredClone(merchant.duties),
    memory: merchant.memory.map((fact) => ({ ...fact })),
    routines: merchant.routines.map((routine) => ({ ...routine })),
    watches: [],
  };
}

export function writeState(target: JsonObject, state: ButlerState): void {
  Object.assign(target, state);
}

export function writeMerchant(target: JsonObject, state: MerchantState): void {
  Object.assign(target, state);
}

export type DocAddress = ConversationId;
