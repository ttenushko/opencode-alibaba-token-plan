import type { TokenPlanState, TokenPlanStatus } from "./types.ts";

export type QuotaSource = "core" | "bl";

export interface QuotaResult {
  state: TokenPlanState;
  message: string;
  usedFraction: number;
  resetMs: number;
  usedCredits: number;
  remainingCredits: number;
  /** Which backend produced this result (set by the dispatcher). */
  via?: QuotaSource;
}

export const QUOTA_SITE_PATTERN = /^[a-z0-9-]+$/;

export function emptyQuota(state: TokenPlanState, message: string, monthlyCredits: number): QuotaResult {
  return {
    state,
    message,
    usedFraction: 0,
    resetMs: 0,
    usedCredits: 0,
    remainingCredits: monthlyCredits,
  };
}

/** Heuristic shared by both backends: auth/session errors become `no-auth`. */
export function isQuotaAuthMessage(message: string): boolean {
  return /token|auth|credential|login|unauthor|sign in|session|oauth/i.test(message);
}

/**
 * Map the raw Token Plan usage payload (already unwrapped from the console
 * envelope) into our quota fields. Keep the configured `monthlyCredits` as the
 * denominator so plan totals stay user-controlled.
 */
export function quotaFromUsage(data: Record<string, unknown>, monthlyCredits: number): QuotaResult {
  const fraction = data.per1MonthPercentage;
  const resetMs = data.per1MonthResetTime;
  if (
    typeof fraction !== "number" ||
    !Number.isFinite(fraction) ||
    typeof resetMs !== "number" ||
    !Number.isFinite(resetMs)
  ) {
    return emptyQuota(
      "unavailable",
      "unexpected Token Plan usage response (expected per1MonthPercentage and per1MonthResetTime)",
      monthlyCredits,
    );
  }

  const usedFraction = Math.max(0, fraction);
  const usedCredits = Math.round(monthlyCredits * usedFraction * 100) / 100;
  const remainingCredits = Math.round(Math.max(0, monthlyCredits - usedCredits) * 100) / 100;
  return {
    state: "ok",
    message: "",
    usedFraction,
    resetMs,
    usedCredits,
    remainingCredits,
  };
}

export function initialStatus(monthlyCredits: number): TokenPlanStatus {
  return {
    state: "unavailable",
    message: "loading...",
    usedFraction: 0,
    resetMs: 0,
    monthlyCredits,
    usedCredits: 0,
    remainingCredits: monthlyCredits,
    fetchedAtMs: 0,
    refreshing: false,
    discounts: [],
    discountsError: "loading...",
    promos: [],
  };
}
