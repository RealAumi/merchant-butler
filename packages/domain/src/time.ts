/** Asia/Shanghai wall clock. China has no daylight saving. */

const SHANGHAI = "Asia/Shanghai";

export interface ShanghaiClock {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly minutesOfDay: number;
  readonly dayKey: string;
}

export function shanghaiClock(epochMs: number): ShanghaiClock {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: SHANGHAI,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(new Date(epochMs));
  const pick = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((part) => part.type === type);
    return found === undefined ? 0 : Number(found.value);
  };
  const year = pick("year");
  const month = pick("month");
  const day = pick("day");
  const hour = pick("hour");
  const minute = pick("minute");
  return {
    year,
    month,
    day,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    dayKey: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  };
}

export function parseHm(value: string): number {
  const [hourRaw, minuteRaw] = value.split(":");
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    throw new Error(`Bad time: ${value}`);
  }
  return hour * 60 + minute;
}

export function inWindows(
  epochMs: number,
  windows: readonly { readonly start: string; readonly end: string }[],
): boolean {
  const minute = shanghaiClock(epochMs).minutesOfDay;
  return windows.some((window) => {
    const start = parseHm(window.start);
    const end = parseHm(window.end);
    if (end > start) return minute >= start && minute < end;
    return minute >= start || minute < end;
  });
}

/** Next epoch (ms) strictly after `from` whose Shanghai time matches HH:MM. */
export function nextShanghaiTime(fromMs: number, hm: string): number {
  const target = parseHm(hm);
  const clock = shanghaiClock(fromMs);
  let delta = target - clock.minutesOfDay;
  if (delta <= 0) delta += 24 * 60;
  return fromMs + delta * 60_000;
}

export function formatShanghai(epochMs: number): string {
  const clock = shanghaiClock(epochMs);
  return `${clock.dayKey} ${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`;
}
