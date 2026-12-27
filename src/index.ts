import { Plugin } from "@opencode/plugin";
import { fetchQuota, initialStatus } from "./core/bl.ts";
import { parseDiscounts } from "./core/discounts.ts";
import type { DiscountPromo, TokenPlanStatus } from "./core/types.ts";
import { TokenPlanRpc } from "./rpc.ts";

const PLUGIN_ID = "alibaba-token-plan";
const DEFAULT_CONSOLE_SITE = "international";
const DEFAULT_DISCOUNT_URL = "https://www.alibabacloud.com/help/en/model-studio/token-plan-personal-overview";
const DEFAULT_QUOTA_REFRESH_SECONDS = 60;
const DEFAULT_DISCOUNT_REFRESH_HOURS = 6;
const DISCOUNT_TIMEOUT_MS = 20_000;

interface PluginConfig {
  monthlyCredits: number;
  consoleSite: string;
  discountUrl: string;
  quotaRefreshMs: number;
  discountRefreshMs: number;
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

  return {
    monthlyCredits,
    consoleSite,
    discountUrl,
    quotaRefreshMs: quotaRefreshSeconds * 1000,
    discountRefreshMs: discountRefreshHours * 60 * 60 * 1000,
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
    const config = loadConfig(ctx.options);
    let status: TokenPlanStatus = initialStatus(config.monthlyCredits);
    let disposed = false;
    let inFlight: Promise<TokenPlanStatus> | null = null;
    let lastQuotaAttemptAtMs = 0;
    let lastDiscountAttemptAtMs = 0;
    let registration: {
      dispose?: () => void | Promise<void>;
      events?: { emit?: (name: "updated", data: any) => void | Promise<void> };
    } | null = null;

    const snapshot = (): TokenPlanStatus => ({
      ...status,
      discounts: status.discounts.map((d) => ({
        ...d,
        models: [...d.models],
        schedule: {
          ...d.schedule,
          windows: d.schedule.windows.map((w) => ({ ...w, days: [...w.days] })),
        },
      })),
    });

    const emitUpdated = () => {
      if (disposed) return;
      try {
        void registration?.events?.emit?.("updated", snapshot());
      } catch {
        // The TUI still polls status, so a missed event is not fatal.
      }
    };

    const ensureFresh = (force: boolean): Promise<TokenPlanStatus> => {
      if (inFlight) return inFlight;
      const now = Date.now();
      const quotaDue = force || lastQuotaAttemptAtMs === 0 || now - lastQuotaAttemptAtMs >= config.quotaRefreshMs;
      const discountsDue =
        force || lastDiscountAttemptAtMs === 0 || now - lastDiscountAttemptAtMs >= config.discountRefreshMs;
      if (!quotaDue && !discountsDue) return Promise.resolve(snapshot());

      if (quotaDue) lastQuotaAttemptAtMs = now;
      if (discountsDue) lastDiscountAttemptAtMs = now;

      inFlight = (async () => {
        const [quota, discounts] = await Promise.all([
          quotaDue ? fetchQuota(config.consoleSite, config.monthlyCredits) : Promise.resolve(null),
          discountsDue ? fetchDiscounts(config.discountUrl) : Promise.resolve(null),
        ]);
        if (disposed) return snapshot();

        if (quota) {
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
        }
        if (discounts) {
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

    registration = await ctx.rpc.register(TokenPlanRpc, {
      status: async () => {
        void ensureFresh(false);
        return snapshot();
      },
      refresh: async () => await ensureFresh(true),
    });

    emitUpdated();

    return () => {
      disposed = true;
      try {
        void registration?.dispose?.();
      } catch {
        // ignore cleanup errors
      }
      registration = null;
    };
  },
});
