import type { DiscountPromo, DiscountSchedule, ScheduleWindow } from "./types.ts";

const DAYS_ALL = [0, 1, 2, 3, 4, 5, 6];
const DAYS_WEEKDAYS = [1, 2, 3, 4, 5];
const DAYS_WEEKEND = [0, 6];
const DAY_MINUTES = 24 * 60;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  minus: "\u2212",
  hellip: "\u2026",
  rsquo: "\u2019",
  lsquo: "\u2018",
  ldquo: "\u201c",
  rdquo: "\u201d",
};

export type DiscountParseResult =
  | { ok: true; promos: DiscountPromo[] }
  | { ok: false; error: string };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (whole, entity: string) => {
    if (entity[0] === "#") {
      const hex = entity[1]?.toLowerCase() === "x";
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

/** Convert the help-page HTML into one-line-per-block plain text. */
export function htmlToText(html: string): string {
  const withoutHidden = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const withBreaks = withoutHidden
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:li|p|div|tr|section|h[1-6]|ul|ol|table)>/gi, "\n");
  const noTags = withBreaks.replace(/<[^>]+>/g, " ");
  return decodeEntities(noTags)
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function parseClock(hText: string, mText: string, allowEndOfDay: boolean): number | null {
  const h = Number.parseInt(hText, 10);
  const m = Number.parseInt(mText, 10);
  if (!Number.isFinite(h) || !Number.isFinite(m) || m < 0 || m > 59) return null;
  if (allowEndOfDay && h === 24 && m === 0) return DAY_MINUTES;
  if (h < 0 || h > 23) return null;
  return h * 60 + m;
}

function parseUtcOffset(raw: string): number | null {
  const m = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(raw.trim());
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const hours = Number.parseInt(m[2] ?? "", 10);
  const minutes = m[3] ? Number.parseInt(m[3], 10) : 0;
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours > 14 || minutes > 59) return null;
  const total = hours * 60 + minutes;
  if (total > 14 * 60) return null;
  return sign * total;
}

function normalizeWindows(windows: ScheduleWindow[]): ScheduleWindow[] | null {
  if (windows.length === 0) return null;
  const out: ScheduleWindow[] = [];
  for (const w of windows) {
    if (!Number.isInteger(w.startMin) || !Number.isInteger(w.endMin)) return null;
    if (w.startMin < 0 || w.endMin > DAY_MINUTES || w.startMin >= w.endMin) return null;
    const days = [...new Set(w.days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
    if (days.length === 0 || days.length !== new Set(w.days).size) return null;
    out.push({ days, startMin: w.startMin, endMin: w.endMin });
  }
  out.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  for (let i = 0; i < out.length; i++) {
    const a = out[i]!;
    for (let j = i + 1; j < out.length; j++) {
      const b = out[j]!;
      if (!a.days.some((d) => b.days.includes(d))) continue;
      if (a.startMin < b.endMin && b.startMin < a.endMin) return null;
    }
  }
  return out;
}

function dailySchedule(utcOffsetMin: number, startMin: number, endMin: number): DiscountSchedule | null {
  if (startMin === endMin) return null;
  const windows: ScheduleWindow[] =
    startMin < endMin
      ? [{ days: DAYS_ALL, startMin, endMin }]
      : [
          { days: DAYS_ALL, startMin, endMin: DAY_MINUTES },
          { days: DAYS_ALL, startMin: 0, endMin },
        ];
  const normalized = normalizeWindows(windows);
  return normalized ? { utcOffsetMin, holidayAware: false, windows: normalized } : null;
}

function parseModels(raw: string): string[] | null {
  const cleaned = raw.replace(/,\s*and\s+/g, ", ").replace(/\s+and\s+/g, ", ");
  const models = cleaned
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (models.length === 0) return null;
  for (const model of models) {
    if (!/^[a-z][a-z0-9.-]*$/.test(model)) return null;
  }
  return [...new Set(models)];
}

function parsePercent(raw: string): number | null {
  const n = Number.parseInt(raw, 10);
  return Number.isInteger(n) && n >= 1 && n <= 99 ? n : null;
}

function parseNight(block: string, promo: string): DiscountPromo | null {
  const m = /^Between\s+(\d{1,2}):(\d{2})\s+and\s+(\d{1,2}):(\d{2})\s+\(UTC([^)]+)\),\s+(.+?)\s+enjoy\s+(\d{1,2})%\s+off\.?$/i.exec(
    block,
  );
  if (!m) return null;
  const start = parseClock(m[1]!, m[2]!, false);
  const end = parseClock(m[3]!, m[4]!, true);
  const offset = parseUtcOffset(m[5]!);
  const models = parseModels(m[6]!);
  const percent = parsePercent(m[7]!);
  if (start === null || end === null || offset === null || !models || percent === null) return null;
  const schedule = dailySchedule(offset, start, end);
  if (!schedule) return null;
  return { promo, percent, models, window: block, schedule };
}

function parseOffPeak(block: string): DiscountPromo | null {
  const m = /^(.+?),\s*Monday\s+to\s+Friday\s+\(UTC([^)]+)\),\s*are\s+peak\s+hours;\s*all\s+other\s+times\s+are\s+off-peak\s+hours\.\s*Weekends\s*\(including\s+makeup\s+workdays\)\s+and\s+Chinese\s+public\s+holidays\s+are\s+off-peak\s+all\s+day\.\s*Calls\s+to\s+(.+?)\s+enjoy\s+(\d{1,2})%\s+off\s+during\s+off-peak\s+hours\.?$/i.exec(
    block,
  );
  if (!m) return null;
  const offset = parseUtcOffset(m[2]!);
  const models = parseModels(m[3]!);
  const percent = parsePercent(m[4]!);
  if (offset === null || !models || percent === null) return null;

  const peakText = m[1]!;
  const rangeRe = /(\d{1,2}):(\d{2})\s*[\-\u2013\u2014\u2212]\s*(\d{1,2}):(\d{2})/g;
  const peaks: [number, number][] = [];
  let leftover = peakText;
  for (const r of peakText.matchAll(rangeRe)) {
    const start = parseClock(r[1]!, r[2]!, false);
    const end = parseClock(r[3]!, r[4]!, true);
    if (start === null || end === null || start >= end) return null;
    peaks.push([start, end]);
    leftover = leftover.replace(r[0], " ");
  }
  if (peaks.length === 0) return null;
  if (leftover.replace(/\b(and)\b/gi, " ").replace(/[,;\s]+/g, "") !== "") return null;

  peaks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (let i = 1; i < peaks.length; i++) {
    if (peaks[i]![0] < peaks[i - 1]![1]) return null;
  }

  const weekdayWindows: ScheduleWindow[] = [];
  let cursor = 0;
  for (const [start, end] of peaks) {
    if (cursor < start) weekdayWindows.push({ days: DAYS_WEEKDAYS, startMin: cursor, endMin: start });
    cursor = Math.max(cursor, end);
  }
  if (cursor < DAY_MINUTES) weekdayWindows.push({ days: DAYS_WEEKDAYS, startMin: cursor, endMin: DAY_MINUTES });
  weekdayWindows.push({ days: DAYS_WEEKEND, startMin: 0, endMin: DAY_MINUTES });

  const windows = normalizeWindows(weekdayWindows);
  if (!windows) return null;
  return {
    promo: "off-peak",
    percent,
    models,
    window: block,
    schedule: { utcOffsetMin: offset, holidayAware: true, windows },
  };
}

function parseGeneric(block: string, promo: string): DiscountPromo | null {
  const m = /^Between\s+(\d{1,2}):(\d{2})\s+and\s+(\d{1,2}):(\d{2})\s+\(UTC([^)]+)\),\s+(.+?)\s+enjoy\s+(\d{1,2})%\s+off\.?$/i.exec(
    block,
  );
  if (!m) return null;
  const start = parseClock(m[1]!, m[2]!, false);
  const end = parseClock(m[3]!, m[4]!, true);
  const offset = parseUtcOffset(m[5]!);
  const models = parseModels(m[6]!);
  const percent = parsePercent(m[7]!);
  if (start === null || end === null || offset === null || !models || percent === null) return null;
  const schedule = dailySchedule(offset, start, end);
  if (!schedule) return null;
  return { promo, percent, models, window: block, schedule };
}

/**
 * Parse the "Limited-time ... discount" blocks from the official Token Plan page.
 * The parser is fail-closed: any discount block that cannot be understood makes
 * the whole result unavailable instead of returning a partial/incorrect list.
 */
export function parseDiscounts(html: string): DiscountParseResult {
  const text = htmlToText(html);
  const markerRe = /Limited-time\s+([a-z][a-z0-9-]*)\s+discounts?\s*:/g;
  const markers = [...text.matchAll(markerRe)];
  if (markers.length === 0) return { ok: false, error: "no Limited-time discount blocks found on the page" };

  const promos: DiscountPromo[] = [];
  const seenPromos = new Set<string>();
  for (let i = 0; i < markers.length; i++) {
    const marker = markers[i]!;
    const start = (marker.index ?? 0) + marker[0].length;
    const lineEnd = text.indexOf("\n", start);
    const nextMarker = i + 1 < markers.length ? (markers[i + 1]!.index ?? text.length) : text.length;
    const end = Math.min(lineEnd === -1 ? text.length : lineEnd, nextMarker);
    const block = text.slice(start, end).trim();
    const slug = marker[1]!.toLowerCase();
    if (seenPromos.has(slug)) return { ok: false, error: `duplicate discount block for "${slug}"` };

    let parsed: DiscountPromo | null;
    if (slug === "off-peak") parsed = parseOffPeak(block);
    else if (slug === "night") parsed = parseNight(block, slug);
    else parsed = parseGeneric(block, slug);
    if (!parsed) return { ok: false, error: `cannot parse "${slug}" discount block` };

    seenPromos.add(slug);
    promos.push(parsed);
  }
  return { ok: true, promos };
}
