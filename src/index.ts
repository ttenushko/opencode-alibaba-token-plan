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
const DEFAULT_ACTIVITY_REFRESH_SECONDS = 300;
const FALLBACK_TICK_MS = 5_000;
// After a model response, wait briefly so a burst of responses/tool steps
// results in one quota read, and never read quota more often than every 10 s.
const RESPONSE_REFRESH_DEBOUNCE_MS = 3_000;
const RESPONSE_REFRESH_MIN_INTERVAL_MS = 10_000;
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
  activityRefreshMs: number;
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
  const activityRefreshSeconds =
    positiveNumber(opts.activityRefreshSeconds) ??
    positiveNumber(process.env.ALIBABA_TOKEN_PLAN_ACTIVITY_REFRESH_SECONDS) ??
    DEFAULT_ACTIVITY_REFRESH_SECONDS;

  return {
    monthlyCredits,
    consoleSite,
    discountUrl,
    quotaRefreshMs: quotaRefreshSeconds * 1000,
    discountRefreshMs: discountRefreshHours * 60 * 60 * 1000,
    activityTtlMs: activityTtlSeconds * 1000,
    activityRefreshMs: activityRefreshSeconds * 1000,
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
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    let responseTimer: ReturnType<typeof setTimeout> | null = null;
    let responseDueAtMs = 0;
    let registration: {
      dispose?: () => void | Promise<void>;
      events?: { emit?: (name: "updated", data: any) => void | Promise<void> };
    } | null = null;
    let responseHook: { dispose?: () => void | Promise<void> } | null = null;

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

    // Fallback used only if the model-response hook is unavailable (older OpenCode).
    const fallbackTick = () => {
      if (disposed || lastActivityAtMs === 0) return;
      if (Date.now() - lastActivityAtMs > config.activityTtlMs) return;
      void ensureFresh(false, false).catch(() => {});
    };

    // Event-driven optimization: quota only changes after a model call, so
    // refresh after a model HTTP response instead of polling `bl` on a timer.
    const scheduleResponseRefresh = () => {
      if (disposed || !responseHook) return;
      const now = Date.now();
      const minAt = lastQuotaAttemptAtMs > 0 ? lastQuotaAttemptAtMs + RESPONSE_REFRESH_MIN_INTERVAL_MS : 0;
      const dueAt = Math.max(now + RESPONSE_REFRESH_DEBOUNCE_MS, minAt);
      // Keep an earlier pending refresh; it already covers this response.
      if (responseTimer && responseDueAtMs <= dueAt) return;
      if (responseTimer) clearTimeout(responseTimer);
      responseDueAtMs = dueAt;
      responseTimer = setTimeout(
        () => {
          responseTimer = null;
          responseDueAtMs = 0;
          if (!disposed) void ensureFresh(true, false).catch(() => {});
        },
        Math.max(0, dueAt - now),
      );
    };

    registration = await ctx.rpc.register(TokenPlanRpc, {
      // Pure cache read. Clients poll it for UI updates.
      status: async () => {
        debugLog("rpc.status", "called", { location, state: status.state, message: status.message });
        return snapshot();
      },
      // Explicit refresh used by the Desktop GUI on mount and by its Refresh command.
      refresh: async () => {
        debugLog("rpc.refresh", "called", { location });
        return await ensureFresh(true, true);
      },
      // TUI presence signal (setup, keypress, paste, focus). It refreshes only
      // when cached quota is missing or stale, so model responses stay the
      // primary refresh trigger.
      activity: async () => {
        lastActivityAtMs = Date.now();
        debugLog("rpc.activity", "called", { location, state: status.state });
        const stale =
          lastQuotaAttemptAtMs === 0 || Date.now() - lastQuotaAttemptAtMs >= config.activityRefreshMs;
        if (stale) void ensureFresh(false, false).catch(() => {});
        return { ok: true };
      },
    });

    try {
      responseHook = await ctx.session.hook("http.response", (event) => {
        debugLog("hook.http.response", "model response", { location, kind: (event as any)?.kind });
        scheduleResponseRefresh();
      });
      debugLog("hook.http.response", "registered", { location });
    } catch (err) {
      responseHook = null;
      const message = err instanceof Error ? err.message : String(err);
      debugLog("hook.http.response", "registration failed; using activity fallback", { location, message });
      fallbackTimer = setInterval(fallbackTick, FALLBACK_TICK_MS);
    }

    emitUpdated();

    return () => {
      disposed = true;
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
      if (responseTimer) {
        clearTimeout(responseTimer);
        responseTimer = null;
      }
      try {
        void responseHook?.dispose?.();
      } catch {
        // ignore cleanup errors
      }
      responseHook = null;
      try {
        void registration?.dispose?.();
      } catch {
        // ignore cleanup errors
      }
      registration = null;
    };
  },
});
