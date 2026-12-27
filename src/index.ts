import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Plugin } from "@opencode/plugin";
import { fetchQuota, initialStatus } from "./core/bl.ts";
import { parseDiscounts } from "./core/discounts.ts";
import { groupDiscounts } from "./core/schedule.ts";
import type { DiscountPromo, TokenPlanStatus } from "./core/types.ts";
import { TokenPlanRpc } from "./rpc.ts";

const PLUGIN_ID = "alibaba-token-plan";
const DEFAULT_CONSOLE_SITE = "international";
const DEFAULT_DISCOUNT_URL = "https://www.alibabacloud.com/help/en/model-studio/token-plan-personal-overview";
const DEFAULT_QUOTA_REFRESH_SECONDS = 60;
const DEFAULT_DISCOUNT_REFRESH_HOURS = 6;
const DEFAULT_ACTIVITY_TTL_SECONDS = 300;
const SCHEDULER_TICK_MS = 5_000;
const DISCOUNT_TIMEOUT_MS = 20_000;
const DEBUG_LOG = process.env.ALIBABA_TOKEN_PLAN_DEBUG_LOG?.trim() || join(tmpdir(), "opencode-alibaba-token-plan.log");

function debugLog(scope: string, message: string, data?: unknown) {
  try {
    const suffix = data === undefined ? "" : ` ${JSON.stringify(data)}`;
    appendFileSync(DEBUG_LOG, `${new Date().toISOString()} [${scope}] ${message}${suffix}\n`);
  } catch {
    // logging must never break quota handling
  }
}

interface PluginConfig {
  monthlyCredits: number;
  consoleSite: string;
  discountUrl: string;
  quotaRefreshMs: number;
  discountRefreshMs: number;
  activityTtlMs: number;
}

function positiveNumber(raw: unknown): number | undefined {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function loadConfig(options: unknown): PluginConfig {
  const opts = (options && typeof options === "object" ? options : {}) as Record<string, unknown>;
  const monthlyCredits =
    positiveNumber(opts.monthlyCredits) ??
    positiveNumber(process.env.ALIBABA_TOKEN_PLAN_MONTHLY_CREDITS) ??
    positiveNumber(process.env.TOKEN_PLAN_MONTHLY_CREDITS) ??
    80_000;

  const consoleSite =
    (typeof opts.consoleSite === "string" && /^[a-z0-9-]+$/.test(opts.consoleSite) && opts.consoleSite) ||
    (process.env.ALIBABA_TOKEN_PLAN_CONSOLE_SITE?.trim() || DEFAULT_CONSOLE_SITE);

  const discountUrl =
    (typeof opts.discountUrl === "string" && opts.discountUrl.trim()) ||
    process.env.ALIBABA_TOKEN_PLAN_DISCOUNT_URL?.trim() ||
    DEFAULT_DISCOUNT_URL;

  const quotaRefreshSeconds = positiveNumber(opts.quotaRefreshSeconds) ?? DEFAULT_QUOTA_REFRESH_SECONDS;
  const discountRefreshHours = positiveNumber(opts.discountRefreshHours) ?? DEFAULT_DISCOUNT_REFRESH_HOURS;
  const activityTtlSeconds =
    positiveNumber(opts.activityTtlSeconds) ??
    positiveNumber(process.env.ALIBABA_TOKEN_PLAN_ACTIVITY_TTL_SECONDS) ??
    positiveNumber(process.env.TOKEN_PLAN_ACTIVITY_TTL_S) ??
    DEFAULT_ACTIVITY_TTL_SECONDS;

  return {
    monthlyCredits,
    consoleSite,
    discountUrl,
    quotaRefreshMs: quotaRefreshSeconds * 1000,
    discountRefreshMs: discountRefreshHours * 60 * 60 * 1000,
    activityTtlMs: activityTtlSeconds * 1000,
  };
}

async function fetchDiscounts(url: string): Promise<{ promos: DiscountPromo[]; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOUNT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "user-agent": "opencode-alibaba-token-plan" },
    });
    if (!response.ok) return { promos: [], error: `official page returned HTTP ${response.status}` };
    const result = parseDiscounts(await response.text());
    return result.ok ? { promos: result.promos, error: "" } : { promos: [], error: result.error };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { promos: [], error: message || "failed to fetch official page" };
  } finally {
    clearTimeout(timer);
  }
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const location = (ctx as any).location?.directory ?? "";
    const config = loadConfig(ctx.options);
    debugLog("setup", "plugin loaded", { location, config: { ...config, discountUrl: config.discountUrl } });
    let status: TokenPlanStatus = initialStatus(config.monthlyCredits);
    let disposed = false;
    let inFlight: Promise<TokenPlanStatus> | null = null;
    let lastQuotaAttemptAtMs = 0;
    let lastDiscountAttemptAtMs = 0;
    let lastActivityAtMs = 0;
    let tickTimer: ReturnType<typeof setInterval> | null = null;
    let registration: {
      dispose?: () => void | Promise<void>;
      events?: { emit?: (name: "updated", data: any) => void | Promise<void> };
    } | null = null;

    const snapshot = (): TokenPlanStatus => {
      const now = Date.now();
      const promos = groupDiscounts(status.discounts, now).map((g) => ({
        promo: g.promo,
        percent: g.percent,
        models: [...g.models],
        active: g.state.active,
        nextChangeAtMs: g.state.nextChangeAtMs,
      }));
      return {
        ...status,
        promos,
        discounts: status.discounts.map((d) => ({
          ...d,
          models: [...d.models],
          schedule: {
            ...d.schedule,
            windows: d.schedule.windows.map((w) => ({ ...w, days: [...w.days] })),
          },
        })),
      };
    };

    const emitUpdated = () => {
      if (disposed) return;
      try {
        void registration?.events?.emit?.("updated", snapshot());
      } catch {
        // The TUI still polls status, so a missed event is not fatal.
      }
    };

    const ensureFresh = (forceQuota: boolean, forceDiscounts: boolean): Promise<TokenPlanStatus> => {
      if (inFlight) return inFlight;
      const now = Date.now();
      const quotaDue =
        forceQuota || lastQuotaAttemptAtMs === 0 || now - lastQuotaAttemptAtMs >= config.quotaRefreshMs;
      const discountsDue =
        forceDiscounts || lastDiscountAttemptAtMs === 0 || now - lastDiscountAttemptAtMs >= config.discountRefreshMs;
      debugLog("ensureFresh", "requested", { location, quotaDue, discountsDue, inFlight: lastQuotaAttemptAtMs > 0 });
      if (!quotaDue && !discountsDue) return Promise.resolve(snapshot());

      if (quotaDue) lastQuotaAttemptAtMs = now;
      if (discountsDue) lastDiscountAttemptAtMs = now;

      inFlight = (async () => {
        const quota = quotaDue ? await fetchQuota(config.consoleSite, config.monthlyCredits) : null;
        if (disposed) return snapshot();

        if (quota) {
          debugLog("quota", quota.state, { location, message: quota.message, usedFraction: quota.usedFraction });
          status = {
            ...status,
            state: quota.state,
            message: quota.message,
            usedFraction: quota.usedFraction,
            resetMs: quota.resetMs,
            usedCredits: quota.usedCredits,
            remainingCredits: quota.remainingCredits,
            fetchedAtMs: Date.now(),
          };
          if (quota.state !== "ok") {
            // Like the original plugin: no successful quota read means no discounts either.
            status = { ...status, discounts: [], discountsError: "quota unavailable" };
            console.warn(`[alibaba-token-plan] quota unavailable: ${quota.message}`);
          }
        }

        // Discounts are loaded only after a successful quota read, matching the original plugin.
        const discounts = discountsDue && status.state === "ok" ? await fetchDiscounts(config.discountUrl) : null;
        if (disposed) return snapshot();
        if (discounts) {
          debugLog("discounts", discounts.error ? "error" : "ok", {
            location,
            error: discounts.error,
            promos: discounts.promos.length,
          });
          status = {
            ...status,
            discounts: discounts.promos,
            discountsError: discounts.error,
          };
        }
        emitUpdated();
        return snapshot();
      })().finally(() => {
        inFlight = null;
      });
      return inFlight;
    };

    // Original-like activity gate: external requests happen only while the TUI is active.
    const tick = () => {
      if (disposed || lastActivityAtMs === 0) return;
      if (Date.now() - lastActivityAtMs > config.activityTtlMs) return;
      debugLog("tick", "active", { location });
      void ensureFresh(false, false).catch(() => {});
    };

    registration = await ctx.rpc.register(TokenPlanRpc, {
      // Pure cache read. The TUI also polls it as a fallback for missed events.
      status: async () => {
        debugLog("rpc.status", "called", { location, state: status.state, message: status.message });
        return snapshot();
      },
      // Explicit refresh used by the Desktop GUI on mount and by its Refresh command.
      refresh: async () => {
        debugLog("rpc.refresh", "called", { location });
        return await ensureFresh(true, true);
      },
      // TUI/GUI presence signal (setup, keypress, paste, focus).
      activity: async () => {
        lastActivityAtMs = Date.now();
        debugLog("rpc.activity", "called", { location, state: status.state });
        tick();
        return { ok: true };
      },
    });

    tickTimer = setInterval(tick, SCHEDULER_TICK_MS);
    emitUpdated();

    return () => {
      disposed = true;
      if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
      try {
        void registration?.dispose?.();
      } catch {
        // ignore cleanup errors
      }
      registration = null;
    };
  },
});
