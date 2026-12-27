import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDiscounts } from "../src/core/discounts.ts";
import { discountState, groupDiscounts, isChinesePublicHoliday, isScheduleActive } from "../src/core/schedule.ts";
import type { DiscountSchedule } from "../src/core/types.ts";

// UTC+8 timestamps written as UTC ISO strings (local = UTC + 8h).
function utcPlus8(isoLocal: string): number {
  return Date.parse(`${isoLocal}+08:00`);
}

const NIGHT: DiscountSchedule = {
  utcOffsetMin: 480,
  holidayAware: false,
  windows: [
    { days: [0, 1, 2, 3, 4, 5, 6], startMin: 0, endMin: 480 },
    { days: [0, 1, 2, 3, 4, 5, 6], startMin: 1320, endMin: 1440 },
  ],
};

const OFF_PEAK: DiscountSchedule = {
  utcOffsetMin: 480,
  holidayAware: true,
  windows: [
    { days: [1, 2, 3, 4, 5], startMin: 0, endMin: 540 },
    { days: [1, 2, 3, 4, 5], startMin: 720, endMin: 840 },
    { days: [1, 2, 3, 4, 5], startMin: 1080, endMin: 1440 },
    { days: [0, 6], startMin: 0, endMin: 1440 },
  ],
};

test("night discount is 22:00-08:00 UTC+8", () => {
  assert.equal(isScheduleActive(NIGHT, utcPlus8("2026-12-27T23:00:00")), true);
  assert.equal(isScheduleActive(NIGHT, utcPlus8("2026-12-28T07:59:00")), true);
  assert.equal(isScheduleActive(NIGHT, utcPlus8("2026-12-28T08:00:00")), false);
  assert.equal(isScheduleActive(NIGHT, utcPlus8("2026-12-28T12:00:00")), false);
  assert.equal(isScheduleActive(NIGHT, utcPlus8("2026-12-28T22:00:00")), true);

  const state = discountState(NIGHT, utcPlus8("2026-12-27T23:00:00"));
  assert.equal(state.active, true);
  assert.equal(state.nextChangeAtMs, utcPlus8("2026-12-28T08:00:00"));
});

test("off-peak skips weekday peak windows", () => {
  // 2026-12-28 is Monday.
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-12-28T08:59:00")), true);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-12-28T09:00:00")), false);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-12-28T12:00:00")), true);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-12-28T14:00:00")), false);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-12-28T18:00:00")), true);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-12-28T23:59:00")), true);
});

test("off-peak weekends are active all day", () => {
  // 2026-12-26 is Saturday, 2026-12-27 is Sunday.
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-12-26T10:00:00")), true);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-12-27T15:00:00")), true);
});

test("Chinese public holidays are off-peak all day", () => {
  // 2026-10-01 (Thursday) is National Day.
  assert.equal(isChinesePublicHoliday("2026-10-01"), true);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-10-01T10:00:00")), true);
  // 2026-10-10 (Saturday) is a makeup workday, but weekends stay off-peak.
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-10-10T10:00:00")), true);
  // Regular Friday peak remains peak.
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2026-12-25T10:00:00")), false);
});

test("holiday bridges the weekend until Monday 09:00 UTC+8", () => {
  // 2027-01-01 is New Year's Day (Friday). Off-peak starts Thursday 18:00 and
  // continues through the holiday and the weekend, ending Monday 2027-01-04 09:00.
  const start = utcPlus8("2026-12-31T18:00:00");
  assert.equal(isScheduleActive(OFF_PEAK, start), true);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2027-01-01T10:00:00")), true);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2027-01-02T10:00:00")), true);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2027-01-04T08:59:00")), true);
  assert.equal(isScheduleActive(OFF_PEAK, utcPlus8("2027-01-04T09:00:00")), false);

  const state = discountState(OFF_PEAK, start);
  assert.equal(state.active, true);
  assert.equal(state.nextChangeAtMs, utcPlus8("2027-01-04T09:00:00"));
});

test("groupDiscounts merges models by promotion", () => {
  const html = `
  <ul>
    <li><strong>Limited-time night discount</strong>: Between 22:00 and 08:00 (UTC+8), qwen3.8-max and qwen3.8-flash enjoy 60% off.</li>
    <li><strong>Limited-time off-peak discount</strong>: 9:00-12:00 and 14:00-18:00, Monday to Friday (UTC+8), are peak hours; all other times are off-peak hours. Weekends (including makeup workdays) and Chinese public holidays are off-peak all day. Calls to deepseek-v4.1-flash and deepseek-v4-pro enjoy 50% off during off-peak hours.</li>
  </ul>`;
  const parsed = parseDiscounts(html);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const groups = groupDiscounts(parsed.promos, utcPlus8("2026-12-27T23:00:00"));
  assert.equal(groups.length, 2);
  const night = groups.find((g) => g.promo === "night")!;
  const offPeak = groups.find((g) => g.promo === "off-peak")!;
  assert.equal(night.state.active, true);
  assert.equal(offPeak.state.active, true); // Sunday
  assert.deepEqual(offPeak.models, ["deepseek-v4.1-flash", "deepseek-v4-pro"]);
});
