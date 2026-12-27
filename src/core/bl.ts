import { execFile } from "node:child_process";
import type { TokenPlanStatus, TokenPlanState } from "./types.ts";

const CALLER_NAME = "opencode-alibaba-token-plan";
const DEFAULT_TIMEOUT_MS = 20_000;

export interface QuotaResult {
  state: TokenPlanState;
  message: string;
  usedFraction: number;
  resetMs: number;
  usedCredits: number;
  remainingCredits: number;
}

function emptyQuota(state: TokenPlanState, message: string, monthlyCredits: number): QuotaResult {
  return {
    state,
    message,
    usedFraction: 0,
    resetMs: 0,
    usedCredits: 0,
    remainingCredits: monthlyCredits,
  };
}

function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

export function blBin(): string {
  return process.env.ALIBABA_TOKEN_PLAN_BL_BIN?.trim() || "bl";
}

function quoteForCmd(arg: string): string {
  return /^[A-Za-z0-9_.:/\\+=@-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`;
}

export function runBl(args: string[], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<{ err: Error | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    try {
      const env = { ...process.env, BAILIAN_CALLER_TYPE: "plugin", BAILIAN_CALLER_NAME: CALLER_NAME };
      const options = {
        env,
        encoding: "utf8" as const,
        maxBuffer: 4 * 1024 * 1024,
        timeout: timeoutMs,
        windowsHide: true,
      };

      if (process.platform === "win32") {
        // npm-installed `bl` is a .cmd shim on Windows. Run it through cmd.exe
        // explicitly instead of spawn({ shell: true }) to avoid Node's shell-args warning.
        const line = [blBin(), ...args].map(quoteForCmd).join(" ");
        execFile(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", line], options, (err, stdout, stderr) =>
          resolve({ err, stdout: stdout ?? "", stderr: stderr ?? "" }),
        );
      } else {
        execFile(blBin(), args, options, (err, stdout, stderr) =>
          resolve({ err, stdout: stdout ?? "", stderr: stderr ?? "" }),
        );
      }
    } catch (err) {
      resolve({ err: err instanceof Error ? err : new Error(String(err)), stdout: "", stderr: "" });
    }
  });
}

/** Read `bl usage token-plan` and map its JSON into our status fields. */
export async function fetchQuota(consoleSite: string, monthlyCredits: number): Promise<QuotaResult> {
  if (!/^[a-z0-9-]+$/.test(consoleSite)) {
    return emptyQuota("unavailable", `invalid console site "${consoleSite}"`, monthlyCredits);
  }

  const { err, stdout, stderr } = await runBl([
    "usage",
    "token-plan",
    "--console-site",
    consoleSite,
    "--output",
    "json",
  ]);

  const data = tryParseJson(err ? stderr || stdout : stdout) as Record<string, unknown> | null;

  if (data && typeof data === "object" && data.error) {
    const error = data.error as { message?: unknown; code?: unknown };
    const message = String(error.message ?? error.code ?? "bl returned an error");
    const noAuth = /token|auth|credential|login|unauthor/i.test(message);
    return emptyQuota(noAuth ? "no-auth" : "unavailable", message, monthlyCredits);
  }

  if (err) {
    const message = stderr.trim() || stdout.trim() || err.message;
    const code = (err as NodeJS.ErrnoException).code;
    const missingOrBroken = code === "ENOENT" || (!data && (String(code) === "1" || /\uFFFD/.test(message)));
    if (missingOrBroken) {
      return emptyQuota(
        "unavailable",
        "Bailian CLI `bl` is unavailable. Install: npm install -g bailian-cli; then sign in: bl auth login --console.",
        monthlyCredits,
      );
    }
    const noAuth = /token|auth|credential|login|unauthor/i.test(message);
    return emptyQuota(noAuth ? "no-auth" : "unavailable", message.slice(0, 300), monthlyCredits);
  }

  const fraction = data?.per1MonthPercentage;
  const resetMs = data?.per1MonthResetTime;
  if (typeof fraction !== "number" || !Number.isFinite(fraction) || typeof resetMs !== "number" || !Number.isFinite(resetMs)) {
    return emptyQuota(
      "unavailable",
      "unexpected `bl usage token-plan` response (expected per1MonthPercentage and per1MonthResetTime)",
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
