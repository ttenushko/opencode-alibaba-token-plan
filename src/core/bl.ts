import { execFile } from "node:child_process";
import {
  QUOTA_SITE_PATTERN,
  emptyQuota,
  isQuotaAuthMessage,
  quotaFromUsage,
  type QuotaResult,
} from "./quota.ts";

const CALLER_NAME = "opencode-alibaba-token-plan";
const DEFAULT_TIMEOUT_MS = 20_000;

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

/** Fallback backend: read `bl usage token-plan` and map its JSON into our status fields. */
export async function fetchQuotaViaBl(consoleSite: string, monthlyCredits: number): Promise<QuotaResult> {
  if (!QUOTA_SITE_PATTERN.test(consoleSite)) {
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
    return emptyQuota(isQuotaAuthMessage(message) ? "no-auth" : "unavailable", message, monthlyCredits);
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
    return emptyQuota(isQuotaAuthMessage(message) ? "no-auth" : "unavailable", message.slice(0, 300), monthlyCredits);
  }

  return quotaFromUsage(data ?? {}, monthlyCredits);
}
