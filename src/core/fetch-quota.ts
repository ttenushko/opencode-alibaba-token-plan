import { fetchQuotaViaBl } from "./bl.ts";
import { fetchQuotaViaCore } from "./bailian-core.ts";
import type { QuotaResult } from "./quota.ts";

export type QuotaBackend = "auto" | "core" | "bl";
export type QuotaFetcher = (consoleSite: string, monthlyCredits: number) => Promise<QuotaResult>;

export interface QuotaFetchers {
  core: QuotaFetcher;
  bl: QuotaFetcher;
}

const DEFAULT_FETCHERS: QuotaFetchers = {
  core: fetchQuotaViaCore,
  bl: fetchQuotaViaBl,
};

export function normalizeQuotaBackend(raw: unknown): QuotaBackend {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return value === "core" || value === "bl" || value === "auto" ? value : "auto";
}

/**
 * Resolve quota through the selected backend.
 *
 * - `core`: in-process `bailian-cli-core` console call (no child process).
 * - `bl`: spawn the Bailian CLI (legacy path).
 * - `auto`: try `core` first; only fall back to `bl` when `core` reports
 *   `unavailable` (e.g. module load/config problem), not on `no-auth` because
 *   both backends read the same `~/.bailian` session.
 */
export async function fetchQuota(
  backend: QuotaBackend,
  consoleSite: string,
  monthlyCredits: number,
  fetchers: QuotaFetchers = DEFAULT_FETCHERS,
): Promise<QuotaResult> {
  if (backend === "core") {
    return { ...(await fetchers.core(consoleSite, monthlyCredits)), via: "core" };
  }
  if (backend === "bl") {
    return { ...(await fetchers.bl(consoleSite, monthlyCredits)), via: "bl" };
  }

  const coreResult = await fetchers.core(consoleSite, monthlyCredits);
  if (coreResult.state === "ok" || coreResult.state === "no-auth") {
    return { ...coreResult, via: "core" };
  }

  const blResult = await fetchers.bl(consoleSite, monthlyCredits);
  if (blResult.state === "ok") return { ...blResult, via: "bl" };

  // In auto mode a missing `bl` should not hide the more relevant core error.
  if (/Bailian CLI `bl` is unavailable/i.test(blResult.message)) {
    return { ...coreResult, via: "core" };
  }
  return {
    ...coreResult,
    via: "core",
    message: `${coreResult.message}; bl fallback: ${blResult.message}`.slice(0, 300),
  };
}
