import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchQuota } from "../src/core/fetch-quota.ts";
import {
  emptyQuota,
  isQuotaAuthMessage,
  quotaFromUsage,
  type QuotaResult,
} from "../src/core/quota.ts";

function ok(via: "core" | "bl" | undefined, usedFraction = 0.05): QuotaResult {
  return {
    state: "ok",
    message: "",
    usedFraction,
    resetMs: 1800460800000,
    usedCredits: 4000,
    remainingCredits: 76000,
    via,
  };
}

function noAuth(): QuotaResult {
  return emptyQuota("no-auth", "No console access token found.", 80_000);
}

function unavailable(message: string): QuotaResult {
  return emptyQuota("unavailable", message, 80_000);
}

test("quotaFromUsage maps the Token Plan console payload", () => {
  const result = quotaFromUsage(
    {
      per1MonthPercentage: 0.037562723967,
      per1MonthResetTime: 1800460800000,
      per1MonthUsedCredits: 3005.01791736,
      per1MonthTotalCredits: 80000,
    },
    80_000,
  );
  assert.equal(result.state, "ok");
  assert.equal(result.usedFraction, 0.037562723967);
  assert.equal(result.resetMs, 1800460800000);
  assert.equal(result.usedCredits, Math.round(80_000 * 0.037562723967 * 100) / 100);
  assert.equal(result.remainingCredits, Math.round((80_000 - result.usedCredits) * 100) / 100);
});

test("quotaFromUsage rejects payloads without the monthly fields", () => {
  const result = quotaFromUsage({ per1MonthPercentage: 0.1 }, 80_000);
  assert.equal(result.state, "unavailable");
  assert.match(result.message, /per1MonthPercentage/);
});

test("isQuotaAuthMessage detects credential errors", () => {
  assert.equal(isQuotaAuthMessage("not authenticated"), true);
  assert.equal(isQuotaAuthMessage("The Aliyun OAuth session is missing."), true);
  assert.equal(isQuotaAuthMessage("network timeout"), false);
});

test("auto backend uses core when it succeeds and does not call bl", async () => {
  let blCalls = 0;
  const result = await fetchQuota("auto", "international", 80_000, {
    core: async () => ok(undefined, 0.1),
    bl: async () => {
      blCalls++;
      return ok(undefined, 0.2);
    },
  });
  assert.equal(result.state, "ok");
  assert.equal(result.via, "core");
  assert.equal(result.usedFraction, 0.1);
  assert.equal(blCalls, 0);
});

test("auto backend does not fall back to bl on no-auth", async () => {
  let blCalls = 0;
  const result = await fetchQuota("auto", "international", 80_000, {
    core: async () => noAuth(),
    bl: async () => {
      blCalls++;
      return ok(undefined);
    },
  });
  assert.equal(result.state, "no-auth");
  assert.equal(result.via, "core");
  assert.equal(blCalls, 0);
});

test("auto backend falls back to bl when core is unavailable", async () => {
  const result = await fetchQuota("auto", "international", 80_000, {
    core: async () => unavailable("bailian-cli-core is unavailable: cannot load"),
    bl: async () => ok(undefined, 0.3),
  });
  assert.equal(result.state, "ok");
  assert.equal(result.via, "bl");
  assert.equal(result.usedFraction, 0.3);
});

test("auto backend keeps the core error when bl is also missing", async () => {
  const result = await fetchQuota("auto", "international", 80_000, {
    core: async () => unavailable("network timeout"),
    bl: async () => unavailable("Bailian CLI `bl` is unavailable. Install: npm install -g bailian-cli"),
  });
  assert.equal(result.state, "unavailable");
  assert.equal(result.via, "core");
  assert.equal(result.message, "network timeout");
});

test("auto backend reports both errors when bl ran and failed", async () => {
  const result = await fetchQuota("auto", "international", 80_000, {
    core: async () => unavailable("core failed"),
    bl: async () => unavailable("bl failed"),
  });
  assert.equal(result.state, "unavailable");
  assert.match(result.message, /core failed/);
  assert.match(result.message, /bl fallback: bl failed/);
});

test("explicit core and bl backends skip the other fetcher", async () => {
  let coreCalls = 0;
  let blCalls = 0;
  const fetchers = {
    core: async () => {
      coreCalls++;
      return ok(undefined);
    },
    bl: async () => {
      blCalls++;
      return ok(undefined);
    },
  };

  const coreResult = await fetchQuota("core", "international", 80_000, fetchers);
  assert.equal(coreResult.via, "core");
  assert.equal(coreCalls, 1);
  assert.equal(blCalls, 0);

  const blResult = await fetchQuota("bl", "international", 80_000, fetchers);
  assert.equal(blResult.via, "bl");
  assert.equal(coreCalls, 1);
  assert.equal(blCalls, 1);
});
