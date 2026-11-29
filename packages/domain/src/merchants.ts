import {
  MERCHANT_IDS,
  type DutyFile,
  type MemoryFact,
  type MerchantId,
  type MerchantProfile,
  type Routine,
} from "./types.ts";

const noonPeak = [
  { start: "11:00", end: "13:30" },
  { start: "17:00", end: "20:30" },
] as const;

function fact(id: string, text: string, at: number): MemoryFact {
  return { id, text, source: "seed", at };
}

const noodleDuties: DutyFile = {
  concerns: ["reviews", "inventory"],
  thresholds: { badReviewRating: 3, prepMinutes: 18, inventoryUnits: 8, revenueDropPct: 30 },
  businessHours: [{ start: "10:00", end: "21:00" }],
  peakHours: noonPeak,
  peakOnlyP0: true,
  mergeWindowMinutes: 20,
  repeatSuppressMinutes: 180,
};

const jiangnanDuties: DutyFile = {
  concerns: ["prep", "reviews"],
  thresholds: { badReviewRating: 3, prepMinutes: 12, inventoryUnits: 6, revenueDropPct: 30 },
  businessHours: [{ start: "10:30", end: "21:30" }],
  peakHours: [{ start: "11:30", end: "14:00" }],
  peakOnlyP0: true,
  mergeWindowMinutes: 15,
  repeatSuppressMinutes: 120,
};

const bbqDuties: DutyFile = {
  concerns: ["revenue", "inventory"],
  thresholds: { badReviewRating: 2, prepMinutes: 25, inventoryUnits: 10, revenueDropPct: 25 },
  businessHours: [{ start: "17:00", end: "02:00" }],
  peakHours: [{ start: "19:00", end: "23:30" }],
  peakOnlyP0: true,
  mergeWindowMinutes: 30,
  repeatSuppressMinutes: 240,
};

function routines(brief: string, patrols: readonly string[]): Routine[] {
  return [
    { id: "brief", label: "日报", kind: "daily_brief", time: brief, enabled: true },
    ...patrols.map((time, index) => ({
      id: `patrol-${index + 1}`,
      label: `巡检 ${time}`,
      kind: "patrol" as const,
      time,
      enabled: true,
    })),
  ];
}

const SEED_AT = Date.parse("2026-11-29T02:00:00.000Z");

export const MERCHANTS: readonly MerchantProfile[] = [
  {
    id: "wang-noodle",
    name: "老王面馆",
    shop: "望京店",
    boss: "王哥",
    city: "北京",
    duties: noodleDuties,
    memory: [
      fact("m1", "老板不喜欢被叫王总，叫王哥。", SEED_AT),
      fact("m2", "招牌是红烧牛肉面，差评当天必须回。", SEED_AT),
      fact("m3", "牛骨汤底低于 8 份就要提醒，别等断货。", SEED_AT),
    ],
    routines: routines("10:30", ["11:00", "12:30", "17:30"]),
  },
  {
    id: "jiangnan",
    name: "江南小馆",
    shop: "国贸店",
    boss: "陈店长",
    city: "北京",
    duties: jiangnanDuties,
    memory: [
      fact("m1", "出餐超过 12 分钟要告诉陈店长，她在传菜口。", SEED_AT),
      fact("m2", "响油鳝糊是招牌，不要建议下架。", SEED_AT),
      fact("m3", "午市从 11:30 才算高峰，之前的事收进日报。", SEED_AT),
    ],
    routines: routines("10:45", ["11:30", "12:40", "18:00"]),
  },
  {
    id: "night-bbq",
    name: "夜猫烧烤",
    shop: "三里屯店",
    boss: "老周",
    city: "北京",
    duties: bbqDuties,
    memory: [
      fact("m1", "半夜不要打电话，写进日报就行。", SEED_AT),
      fact("m2", "双人烧烤套餐不要随便打折。", SEED_AT),
      fact("m3", "营业额比平时掉两成以上才值得打断。", SEED_AT),
    ],
    routines: routines("16:30", ["19:00", "21:30", "23:00"]),
  },
];

export function merchantById(id: MerchantId): MerchantProfile {
  const found = MERCHANTS.find((merchant) => merchant.id === id);
  if (found === undefined) throw new Error(`Unknown merchant ${id}`);
  return found;
}

export function isMerchantId(value: string): value is MerchantId {
  return (MERCHANT_IDS as readonly string[]).includes(value);
}
