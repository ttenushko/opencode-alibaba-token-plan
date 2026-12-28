import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Plugin } from "@opencode/plugin";
import { fetchQuota, normalizeQuotaBackend, type QuotaBackend } from "./core/fetch-quota.ts";
import { parseDiscounts } from "./core/discounts.ts";
import { makeTranslate, resolveLocale } from "./core/i18n.ts";
import { logoutAliyun, openLoginUrl, startOAuthLogin, type LoginFlow } from "./core/login.ts";
import { initialStatus } from "./core/quota.ts";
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
const DEFAULT_RESPONSE_DEBOUNCE_SECONDS = 30;
const FALLBACK_TICK_MS = 5_000;
const DISCOUNT_TIMEOUT_MS = 20_000;

interface LoginInfo {
  state: "pending" | "ok" | "error";
  authUrl: string;
  expiresAtMs: number;
  message: string;
}

const IDLE_LOGIN: LoginInfo = { state: "ok", authUrl: "", expiresAtMs: 0, message: "" };

function debugLog(scope: string, message: string, data?: unknown) {
  try {
    const file = process.env.ALIBABA_TOKEN_PLAN_DEBUG_LOG?.trim() || join(tmpdir(), "opencode-alibaba-token-plan.log");
    const suffix = data === undefined ? "" : ` ${JSON.stringify(data)}`;
    appendFileSync(file, `${new Date().toISOString()} [${scope}] ${message}${suffix}\n`);
  } catch {
    // logging must never break quota handling
  }
}

interface PluginConfig {
  monthlyCredits: number;
  quotaBackend: QuotaBackend;
  consoleSite: string;
  discountUrl: string;
  quotaRefreshMs: number;
  discountRefreshMs: number;
  activityTtlMs: number;
  activityRefreshMs: number;
  responseDebounceMs: number;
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

  const quotaBackend = normalizeQuotaBackend(
    opts.quotaBackend ?? process.env.ALIBABA_TOKEN_PLAN_QUOTA_BACKEND,
  );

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
  const responseDebounceSeconds =
    positiveNumber(opts.responseDebounceSeconds) ??
    positiveNumber(process.env.ALIBABA_TOKEN_PLAN_RESPONSE_DEBOUNCE_SECONDS) ??
    DEFAULT_RESPONSE_DEBOUNCE_SECONDS;

  return {
    monthlyCredits,
    quotaBackend,
    consoleSite,
    discountUrl,
    quotaRefreshMs: quotaRefreshSeconds * 1000,
    discountRefreshMs: discountRefreshHours * 60 * 60 * 1000,
    activityTtlMs: activityTtlSeconds * 1000,
    activityRefreshMs: activityRefreshSeconds * 1000,
    responseDebounceMs: responseDebounceSeconds * 1000,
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
    const translate = makeTranslate(resolveLocale((ctx as any)?.options?.locale));
    debugLog("setup", "plugin loaded", { location, config: { ...config, discountUrl: config.discountUrl } });
    let status: TokenPlanStatus = initialStatus(config.monthlyCredits);
    let disposed = false;
    let inFlight: Promise<TokenPlanStatus> | null = null;
    let lastQuotaAttemptAtMs = 0;
    let lastDiscountAttemptAtMs = 0;
    let lastActivityAtMs = 0;
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    let responseTimer: ReturnType<typeof setTimeout> | null = null;
    let discountTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingLogin: LoginFlow | null = null;
    let loginInfo: LoginInfo = { ...IDLE_LOGIN };
    let registration: {
      dispose?: () => void | Promise<void>;
      events?: { emit?: (name: "updated" | "login", data: any) => void | Promise<void> };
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
        const result = registration?.events?.emit?.("updated", snapshot());
        if (result && typeof (result as Promise<void>).then === "function") {
          (result as Promise<void>)
            .then(() => debugLog("rpc.emit", "updated ok", { location, state: status.state }))
            .catch((err) => {
              const message = err instanceof Error ? err.message : String(err);
              debugLog("rpc.emit", "updated failed", { location, message });
            });
        } else {
          debugLog("rpc.emit", "no event emitter", { location });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        debugLog("rpc.emit", "updated threw", { location, message });
      }
    };

    const emitLogin = () => {
      if (disposed) return;
      try {
        const result = registration?.events?.emit?.("login", { ...loginInfo });
        if (result && typeof (result as Promise<void>).then === "function") {
          (result as Promise<void>).catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            debugLog("rpc.emit", "login failed", { location, message });
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        debugLog("rpc.emit", "login threw", { location, message });
      }
    };

    const finishLogin = async (flow: LoginFlow) => {
      const outcome = await flow.completion;
      if (disposed || pendingLogin !== flow) return;
      pendingLogin = null;
      debugLog("login", outcome.ok ? "ok" : "error", { location, message: outcome.message });
      if (outcome.ok) {
        loginInfo = { ...IDLE_LOGIN };
        await ensureFresh(true, true).catch(() => {});
        emitLogin();
      } else {
        loginInfo = { state: "error", authUrl: "", expiresAtMs: 0, message: outcome.message };
        emitLogin();
      }
    };

    // Discount ON/OFF changes are time-based: emit an updated status exactly at
    // the next boundary (night ends, peak starts, holiday midnight, etc.) without
    // querying `bl` or the official page again.
    const scheduleDiscountTransition = () => {
      if (discountTimer) {
        clearTimeout(discountTimer);
        discountTimer = null;
      }
      if (disposed || status.discounts.length === 0) return;
      const now = Date.now();
      const groups = groupDiscounts(status.discounts, now);
      if (groups.length === 0) return;
      const nextAt = Math.min(...groups.map((g) => g.state.nextChangeAtMs));
      const delay = Math.min(Math.max(100, nextAt - now + 100), 2_147_000_000);
      debugLog("discountTransition", "scheduled", { location, nextAt, delayMs: delay });
      discountTimer = setTimeout(() => {
        discountTimer = null;
        if (disposed) return;
        debugLog("discountTransition", "fired", {
          location,
          promos: groupDiscounts(status.discounts, Date.now()).map((g) => ({
            promo: g.promo,
            active: g.state.active,
            nextChangeAtMs: g.state.nextChangeAtMs,
          })),
        });
        emitUpdated();
        scheduleDiscountTransition();
      }, delay);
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

      // Keep the last known values visible while the refresh is running; only
      // the `refreshing` flag changes so clients can show an update indicator.
      status = { ...status, refreshing: true };
      emitUpdated();

      inFlight = (async () => {
        let nextStatus = status;
        try {
          const quota = quotaDue
            ? await fetchQuota(config.quotaBackend, config.consoleSite, config.monthlyCredits)
            : null;
          if (disposed) return snapshot();

          if (quota) {
            debugLog("quota", quota.state, {
              location,
              via: quota.via,
              message: quota.message,
              usedFraction: quota.usedFraction,
            });
            nextStatus = {
              ...nextStatus,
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
              nextStatus = { ...nextStatus, discounts: [], discountsError: "quota unavailable", promos: [] };
              console.warn(`[alibaba-token-plan] quota unavailable: ${quota.message}`);
            }
          }

          // Discounts are loaded only after a successful quota read, matching the original plugin.
          const discounts = discountsDue && nextStatus.state === "ok" ? await fetchDiscounts(config.discountUrl) : null;
          if (disposed) return snapshot();
          if (discounts) {
            debugLog("discounts", discounts.error ? "error" : "ok", {
              location,
              error: discounts.error,
              promos: discounts.promos.length,
            });
            nextStatus = {
              ...nextStatus,
              discounts: discounts.promos,
              discountsError: discounts.error,
            };
          }
        } finally {
          status = { ...nextStatus, refreshing: false };
          inFlight = null;
          scheduleDiscountTransition();
          emitUpdated();
        }
        return snapshot();
      })();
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
    // Trailing debounce: every model response (re)starts a one-minute timer, so
    // a burst of responses/tool steps results in one quota read after it ends.
    const scheduleResponseRefresh = () => {
      if (disposed || !responseHook) return;
      if (responseTimer) clearTimeout(responseTimer);
      responseTimer = setTimeout(() => {
        responseTimer = null;
        if (!disposed) void ensureFresh(true, false).catch(() => {});
      }, config.responseDebounceMs);
      debugLog("responseRefresh", "scheduled", { location, delayMs: config.responseDebounceMs });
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
      // Start (or return the already pending) in-process Alibaba Cloud OAuth login.
      login: async (input) => {
        const openBrowser = Boolean((input as { openBrowser?: boolean } | undefined)?.openBrowser);
        debugLog("rpc.login", "called", {
          location,
          pending: Boolean(pendingLogin),
          openBrowser,
        });
        if (pendingLogin) {
          if (openBrowser && loginInfo.authUrl) openLoginUrl(loginInfo.authUrl);
          return { ...loginInfo };
        }
        try {
          const flow = await startOAuthLogin({ consoleSite: config.consoleSite, t: translate });
          if (disposed) {
            flow.cancel();
            return { state: "error", authUrl: "", expiresAtMs: 0, message: "plugin is shutting down" };
          }
          pendingLogin = flow;
          loginInfo = {
            state: "pending",
            authUrl: flow.authUrl,
            expiresAtMs: flow.expiresAtMs,
            message: "",
          };
          if (openBrowser) openLoginUrl(flow.authUrl);
          emitLogin();
          void finishLogin(flow);
          debugLog("login", "pending", { location, expiresAtMs: flow.expiresAtMs });
          return { ...loginInfo };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          loginInfo = { state: "error", authUrl: "", expiresAtMs: 0, message };
          debugLog("login", "start failed", { location, message });
          emitLogin();
          return { ...loginInfo };
        }
      },
      loginCancel: async () => {
        if (!pendingLogin) return { ok: false };
        const flow = pendingLogin;
        pendingLogin = null;
        flow.cancel();
        loginInfo = { state: "error", authUrl: "", expiresAtMs: 0, message: "sign-in was cancelled" };
        debugLog("rpc.loginCancel", "cancelled", { location });
        emitLogin();
        return { ok: true };
      },
      logout: async () => {
        debugLog("rpc.logout", "called", { location, pending: Boolean(pendingLogin) });
        if (pendingLogin) {
          const flow = pendingLogin;
          pendingLogin = null;
          flow.cancel();
        }
        loginInfo = { ...IDLE_LOGIN };
        emitLogin();
        const outcome = await logoutAliyun({ consoleSite: config.consoleSite });
        debugLog("logout", outcome.ok ? "ok" : "error", { location, message: outcome.message });
        if (outcome.ok) {
          await ensureFresh(true, true).catch(() => {});
        }
        return outcome;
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
      if (pendingLogin) {
        const flow = pendingLogin;
        pendingLogin = null;
        flow.cancel();
      }
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
      if (responseTimer) {
        clearTimeout(responseTimer);
        responseTimer = null;
      }
      if (discountTimer) {
        clearTimeout(discountTimer);
        discountTimer = null;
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
