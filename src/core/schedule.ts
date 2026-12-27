import cd from "chinese-days";
import type { DiscountPromo, DiscountSchedule } from "./types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DiscountState {
  active: boolean;
  /** Epoch ms of the next ON/OFF transition after nowMs. */
  nextChangeAtMs: number;
}

function shiftedDate(nowMs: number, utcOffsetMin: number): Date {
  return new Date(nowMs + utcOffsetMin * 60_000);
}

function dateKey(localShifted: Date): string {
  const y = localShifted.getUTCFullYear();
  const m = String(localShifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(localShifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** True when the given UTC+8 (or rule-local) calendar date is a Chinese public holiday. */
export function isChinesePublicHoliday(date: string): boolean {
  try {
    const detail = cd.getDayDetail(date);
    if (!detail || typeof detail.name !== "string") return false;
    // chinese-days marks regular weekends as non-working too ("Saturday"/"Sunday").
    // A weekday non-working day is a public holiday or compensatory rest day;
    // treating compensatory rest days as off-peak is safe for this promotion.
    const names = new Set(["Saturday", "Sunday"]);
    return detail.work === false && ![...names].some((n) => detail.name.includes(n));
  } catch {
    return false;
  }
}

/** Off-peak all day: weekends (including makeup workdays) and Chinese public holidays. */
export function isHolidayOffPeakDay(schedule: DiscountSchedule, nowMs: number): boolean {
  if (!schedule.holidayAware) return false;
  const local = shiftedDate(nowMs, schedule.utcOffsetMin);
  const dow = local.getUTCDay();
  if (dow === 0 || dow === 6) return true;
  return isChinesePublicHoliday(dateKey(local));
}

export function isScheduleActive(schedule: DiscountSchedule, nowMs: number): boolean {
  if (isHolidayOffPeakDay(schedule, nowMs)) return true;
  const local = shiftedDate(nowMs, schedule.utcOffsetMin);
  const dow = local.getUTCDay();
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return schedule.windows.some((w) => w.days.includes(dow) && minutes >= w.startMin && minutes < w.endMin);
}

/** Current ON/OFF state and the exact next transition (boundary or holiday midnight). */
export function discountState(schedule: DiscountSchedule, nowMs: number): DiscountState {
  const active = isScheduleActive(schedule, nowMs);
  const offsetMs = schedule.utcOffsetMin * 60_000;
  const localNow = shiftedDate(nowMs, schedule.utcOffsetMin);
  const localDayStart = Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate());
  const candidates: number[] = [];

  // Look ahead 10 local days: enough for a weekend plus adjacent holidays.
  for (let d = 0; d <= 10; d++) {
    const dayStartUtc = localDayStart + d * DAY_MS - offsetMs;
    candidates.push(dayStartUtc); // local midnight: weekday/weekend/holiday changes
    const dayDow = new Date(localDayStart + d * DAY_MS).getUTCDay();
    for (const w of schedule.windows) {
      if (!w.days.includes(dayDow)) continue;
      candidates.push(localDayStart + d * DAY_MS + w.startMin * 60_000 - offsetMs);
      candidates.push(localDayStart + d * DAY_MS + w.endMin * 60_000 - offsetMs);
    }
  }

  const sorted = [...new Set(candidates)].filter((t) => t > nowMs).sort((a, b) => a - b);
  for (const t of sorted) {
    if (isScheduleActive(schedule, t) !== active) return { active, nextChangeAtMs: t };
  }
  return { active, nextChangeAtMs: nowMs + DAY_MS };
}

export interface PromoGroup {
  promo: string;
  percent: number;
  models: string[];
  schedule: DiscountSchedule;
  state: DiscountState;
}

export function groupDiscounts(promos: DiscountPromo[], nowMs: number): PromoGroup[] {
  const groups = new Map<string, PromoGroup>();
  for (const d of promos) {
    const existing = groups.get(d.promo);
    if (existing) {
      existing.models = [...new Set([...existing.models, ...d.models])];
    } else {
      groups.set(d.promo, {
        promo: d.promo,
        percent: d.percent,
        models: [...d.models],
        schedule: d.schedule,
        state: discountState(d.schedule, nowMs),
      });
    }
  }
  return [...groups.values()];
}
