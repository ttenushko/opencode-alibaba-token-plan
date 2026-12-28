import type { Identity } from "bailian-cli-core";
import {
  QUOTA_SITE_PATTERN,
  emptyQuota,
  isQuotaAuthMessage,
  quotaFromUsage,
  type QuotaResult,
} from "./quota.ts";

/** Must match the `bailian-cli-core` version pinned in package.json. */
const CORE_VERSION = "2.28.0";

const TOKEN_PLAN_USAGE_API = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage";
const REQUEST_TIMEOUT_SECONDS = 20;

/** Mirrors the `bl` product identity so console tracking headers stay consistent. */
export const CORE_IDENTITY: Identity = {
  binName: "bl",
  version: CORE_VERSION,
  npmPackage: "bailian-cli",
  clientName: "bailian-cli",
};

function errorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    const candidate = error as { message?: unknown; reason?: unknown };
    if (typeof candidate.message === "string" && candidate.message.trim()) return candidate.message.trim();
    if (typeof candidate.reason === "string" && candidate.reason.trim()) return candidate.reason.trim();
  }
  return error instanceof Error ? error.message : String(error);
}

function isAuthError(error: unknown, message: string): boolean {
  if (error && typeof error === "object") {
    const reason = (error as { reason?: unknown }).reason;
    if (typeof reason === "string" && /auth|token|oauth|session|credential|login/i.test(reason)) return true;
  }
  return isQuotaAuthMessage(message);
}

/**
 * Primary backend: call the same console API as `bl usage token-plan` straight
 * from `bailian-cli-core`, using the existing `~/.bailian` config/OAuth session.
 */
export async function fetchQuotaViaCore(consoleSite: string, monthlyCredits: number): Promise<QuotaResult> {
  if (!QUOTA_SITE_PATTERN.test(consoleSite)) {
    return emptyQuota("unavailable", `invalid console site "${consoleSite}"`, monthlyCredits);
  }

  let core: typeof import("bailian-cli-core");
  try {
    core = await import("bailian-cli-core");
  } catch (error) {
    return emptyQuota("unavailable", `bailian-cli-core is unavailable: ${errorMessage(error)}`, monthlyCredits);
  }

  try {
    const flags = { consoleSite: consoleSite as "domestic" | "international", timeout: REQUEST_TIMEOUT_SECONDS };
    const preControlPlane = core.resolvePreControlPlane(process.env);
    const sources = core.buildSources(flags, undefined, preControlPlane);
    const settings = core.buildSettings(sources);

    // OAuth profiles have no legacy access_token, so resolveConsole may throw;
    // in that case the provider mints/renews the console token below.
    let consoleCred: ReturnType<typeof core.resolveConsole> | undefined;
    try {
      consoleCred = core.resolveConsole(sources, { includeLegacyToken: true });
    } catch {
      consoleCred = undefined;
    }

    const provider = core.createOpenApiCredentialProvider(sources, {
      identity: CORE_IDENTITY,
      timeout: settings.timeout,
    });
    const client = new core.Client({
      identity: CORE_IDENTITY,
      settings,
      ...core.resolveModelBaseUrlState(sources),
      ...(consoleCred ? { consoleCred } : {}),
      openApiProvider: provider,
      resolveConsoleOpenApiCredential: () => provider.getCredential("console"),
    });

    const raw = await client.console<unknown>(TOKEN_PLAN_USAGE_API, {}, { readOnly: true });
    const envelope = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    return quotaFromUsage(core.unwrapResponse(envelope), monthlyCredits);
  } catch (error) {
    const message = errorMessage(error).slice(0, 300) || "bailian-cli-core quota request failed";
    return emptyQuota(isAuthError(error, message) ? "no-auth" : "unavailable", message, monthlyCredits);
  }
}
