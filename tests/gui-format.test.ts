import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fmtBoundary,
  fmtDateTime,
  fmtNumber,
  fmtPct,
  fmtTime,
  health,
  isNewerStatus,
  manualNumber,
  planKey,
  truncate,
  unwrapLogin,
  unwrapLogout,
  unwrapStatus,
  type I18nLike,
  type TokenPlanStatus,
} from "../gui/format.ts";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Mimics the Desktop I18n service without relying on the GUI sandbox. */
function fakeI18n(locale: "en" | "ru"): I18nLike {
  const tag = locale === "ru" ? "ru-RU" : "en-US";
  return {
    Number(value, format) {
      const style = format?.style ?? "decimal";
      return new Intl.NumberFormat(tag, {
        style,
        maximumFractionDigits: format?.maxFraction ?? 3,
      }).format(value);
    },
    Date(ms, style) {
      const d = new Date(ms);
      const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
      return style === "time" ? time : `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${time}`;
    },
  };
}

function makeStatus(overrides: Partial<TokenPlanStatus> = {}): TokenPlanStatus {
  return {
    state: "ok",
    message: "",
    usedFraction: 0.0342,
    resetMs: Date.now() + 86_400_000,
    monthlyCredits: 80_000,
    usedCredits: 2_736,
    remainingCredits: 77_264,
    fetchedAtMs: 1_000,
    refreshing: false,
    discountsError: "",
    promos: [],
    ...overrides,
  };
}

test("fmtPct always shows two decimals and uses the locale separator", () => {
  const en = fakeI18n("en");
  const ru = fakeI18n("ru");
  assert.equal(fmtPct(en, 0.03), "3.00%");
  assert.equal(fmtPct(en, 0.032), "3.20%");
  assert.equal(fmtPct(en, 0.0342), "3.42%");
  assert.equal(fmtPct(en, 0), "0.00%");
  assert.equal(fmtPct(en, 1), "100.00%");
  assert.equal(fmtPct(en, 0.03499), "3.50%");
  assert.equal(fmtPct(ru, 0.03), "3,00%");
  assert.equal(fmtPct(ru, 0.0342), "3,42%");
});

test("manualNumber groups thousands and rounds", () => {
  assert.equal(manualNumber(1_234_567.89, 1), "1,234,567.9");
  assert.equal(manualNumber(80_000, 0), "80,000");
  assert.equal(manualNumber(0.04, 1), "0.0");
  assert.equal(manualNumber(42, 1), "42.0");
});

test("fmtNumber and date formatters use I18n and have safe fallbacks", () => {
  const en = fakeI18n("en");
  const ru = fakeI18n("ru");
  assert.equal(fmtNumber(en, 1234.56, 1), "1,234.6");
  assert.equal(fmtNumber(ru, 1234.56, 1).replace(/\s/g, " "), "1 234,6");

  const ms = new Date(2026, 11, 27, 19, 5, 0).getTime();
  assert.equal(fmtTime(en, ms), "19:05");
  assert.equal(fmtDateTime(en, ms), "12/27 19:05");

  const broken: I18nLike = {
    Number() {
      throw new Error("no Intl");
    },
    Date() {
      throw new Error("no Intl");
    },
  };
  assert.equal(fmtPct(broken, 0.0342), "3.42%");
  assert.equal(fmtTime(broken, ms), "19:05");
  assert.equal(fmtDateTime(broken, ms), "12/27 19:05");
  assert.equal(fmtNumber(broken, 1234.56, 1), "1,234.6");
});

test("fmtBoundary adds a weekday only when the boundary is more than 24h away", () => {
  const en = fakeI18n("en");
  const tr = (key: string) => {
    const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const n = Number(key.split(".")[1]);
    return names[n] ?? key;
  };
  const now = new Date(2026, 11, 25, 18, 0, 0).getTime();
  const in20h = now + 20 * 3_600_000;
  const in30h = now + 30 * 3_600_000;
  assert.equal(fmtBoundary(en, tr, now, in20h), fmtTime(en, in20h));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(in30h).getDay()];
  assert.equal(fmtBoundary(en, tr, now, in30h), `${weekday} ${fmtTime(en, in30h)}`);
});

test("truncate normalizes whitespace and abbreviates long strings", () => {
  assert.equal(truncate("  a\n  b  ", 10), "a b");
  assert.equal(truncate("abcdefghij", 5), "abcd…");
  assert.equal(truncate("abcde", 5), "abcde");
});

test("unwrapStatus handles direct statuses, RPC envelopes and garbage", () => {
  const status = makeStatus();
  assert.deepEqual(unwrapStatus(status), status);
  assert.deepEqual(unwrapStatus({ output: status }), status);
  assert.equal(unwrapStatus(null), null);
  assert.equal(unwrapStatus("nope"), null);
  assert.equal(unwrapStatus({ output: {} }), null);
});

test("unwrapLogin handles direct payloads, RPC envelopes and garbage", () => {
  const login = {
    state: "pending" as const,
    authUrl: "https://signin.example/auth",
    expiresAtMs: 1_800_000_000_000,
    message: "",
  };
  assert.deepEqual(unwrapLogin(login), login);
  assert.deepEqual(unwrapLogin({ output: login }), login);
  assert.deepEqual(unwrapLogin({ ...login, state: "ok", authUrl: "", expiresAtMs: 0 }), {
    ...login,
    state: "ok",
    authUrl: "",
    expiresAtMs: 0,
  });
  assert.equal(unwrapLogin(null), null);
  assert.equal(unwrapLogin({ output: {} }), null);
  assert.equal(unwrapLogin({ ...login, state: "bogus" }), null);
  assert.equal(unwrapLogin({ ...login, authUrl: 42 }), null);
  assert.equal(unwrapLogin({ ...login, expiresAtMs: "soon" }), null);
});

test("unwrapLogout handles direct payloads, RPC envelopes and garbage", () => {
  assert.deepEqual(unwrapLogout({ ok: true, message: "" }), { ok: true, message: "" });
  assert.deepEqual(unwrapLogout({ output: { ok: false, message: "nope" } }), { ok: false, message: "nope" });
  assert.equal(unwrapLogout(null), null);
  assert.equal(unwrapLogout({ output: {} }), null);
  assert.equal(unwrapLogout({ ok: "yes", message: "" }), null);
  assert.equal(unwrapLogout({ ok: true }), null);
});

test("isNewerStatus rejects stale and initial loading snapshots", () => {
  const current = makeStatus({ fetchedAtMs: 2_000 });
  assert.equal(isNewerStatus(makeStatus({ fetchedAtMs: 3_000 }), current), true);
  assert.equal(isNewerStatus(makeStatus({ fetchedAtMs: 2_000, refreshing: true }), current), true);
  assert.equal(isNewerStatus(makeStatus({ fetchedAtMs: 1_000 }), current), false);
  assert.equal(
    isNewerStatus(makeStatus({ state: "unavailable", message: "loading...", fetchedAtMs: 0 }), current),
    false,
  );
  assert.equal(
    isNewerStatus(makeStatus({ state: "unavailable", message: "loading...", fetchedAtMs: 0 }), makeStatus({ state: "unavailable", fetchedAtMs: 0 })),
    true,
  );
  assert.equal(isNewerStatus(makeStatus({ fetchedAtMs: 3_000 }), null), true);
});

test("planKey and health thresholds", () => {
  assert.equal(planKey(20_000), "plan.lite");
  assert.equal(planKey(45_000), "plan.essential");
  assert.equal(planKey(80_000), "plan.standard");
  assert.equal(planKey(200_000), "plan.pro");
  assert.equal(planKey(123_456), "plan.unknown");

  assert.equal(health(0.699).key, "health.ok");
  assert.equal(health(0.7).key, "health.high");
  assert.equal(health(0.899).key, "health.high");
  assert.equal(health(0.9).key, "health.near");
  assert.equal(health(1.2).tone, "danger");
});
