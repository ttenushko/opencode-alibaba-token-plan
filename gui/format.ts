// Pure formatting/status helpers for the Desktop GUI. Kept separate from
// init.ts so they can be unit-tested without the OpenCode GUI sandbox.

export interface PromoState {
  promo: string;
  percent: number;
  models: string[];
  active: boolean;
  nextChangeAtMs: number;
}

export interface TokenPlanStatus {
  state: "ok" | "no-auth" | "unavailable";
  message: string;
  usedFraction: number;
  resetMs: number;
  monthlyCredits: number;
  usedCredits: number;
  remainingCredits: number;
  fetchedAtMs: number;
  refreshing?: boolean;
  discountsError: string;
  promos: PromoState[];
}

export interface LoginInfo {
  state: "pending" | "ok" | "error";
  authUrl: string;
  expiresAtMs: number;
  message: string;
}

export const IDLE_LOGIN: LoginInfo = { state: "ok", authUrl: "", expiresAtMs: 0, message: "" };

export interface LogoutResult {
  ok: boolean;
  message: string;
}

export interface I18nLike {
  Number(value: number, format?: { maxFraction?: number; style?: "decimal" | "percent" | "currency" }): string;
  Date(ms: number, style: "time" | "monthDayTime"): string;
}

export type Translate = (key: string, args?: Record<string, unknown>) => string;

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function manualNumber(n: number, fractionDigits = 1): string {
  const rounded = Math.round(n * 10 ** fractionDigits) / 10 ** fractionDigits;
  const fixed = rounded.toFixed(fractionDigits);
  const [intPart = "0", fracPart] = fixed.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracPart ? `${grouped}.${fracPart}` : grouped;
}

export function fmtNumber(I18n: I18nLike, n: number, maxFraction = 1): string {
  try {
    return I18n.Number(n, { maxFraction });
  } catch {
    return manualNumber(n, maxFraction);
  }
}

/** Always exactly two decimal places: 3% -> "3.00%" (or "3,00%" in Russian). */
export function fmtPct(I18n: I18nLike, fraction: number): string {
  try {
    const value = Math.max(0, fraction);
    const hundredths = Math.round(value * 10_000);
    const whole = Math.floor(hundredths / 100);
    const frac = hundredths % 100;
    const wholeText = I18n.Number(whole, { maxFraction: 0 });
    const decimalSep = I18n.Number(1.5).includes(",") ? "," : ".";
    return `${wholeText}${decimalSep}${String(frac).padStart(2, "0")}%`;
  } catch {
    return `${(Math.max(0, fraction) * 100).toFixed(2)}%`;
  }
}

export function fmtTime(I18n: I18nLike, ms: number): string {
  try {
    return I18n.Date(ms, "time");
  } catch {
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
}

export function fmtDateTime(I18n: I18nLike, ms: number): string {
  try {
    return I18n.Date(ms, "monthDayTime");
  } catch {
    const d = new Date(ms);
    return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
}

/** Local HH:MM of a boundary; add a short weekday when it is more than 24h away. */
export function fmtBoundary(I18n: I18nLike, tr: Translate, nowMs: number, boundaryMs: number): string {
  const time = fmtTime(I18n, boundaryMs);
  if (boundaryMs - nowMs > 86_400_000) {
    return `${tr(`weekday.${new Date(boundaryMs).getDay()}`)} ${time}`;
  }
  return time;
}

export function truncate(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

/** Server.RpcAsync returns the HTTP body of /api/rpc, which is `{ output: <method output> }`. */
export function unwrapStatus(json: unknown): TokenPlanStatus | null {
  if (!json || typeof json !== "object") return null;
  const candidate =
    "output" in json && json.output && typeof json.output === "object" ? (json as { output: unknown }).output : json;
  return candidate && typeof candidate === "object" && "state" in candidate ? (candidate as TokenPlanStatus) : null;
}

/** Unwrap a login RPC/event payload (`{ output: <login> }` or direct). */
export function unwrapLogin(json: unknown): LoginInfo | null {
  if (!json || typeof json !== "object") return null;
  const candidate =
    "output" in json && json.output && typeof json.output === "object" ? (json as { output: unknown }).output : json;
  if (!candidate || typeof candidate !== "object") return null;
  const value = candidate as Record<string, unknown>;
  if (value.state !== "pending" && value.state !== "ok" && value.state !== "error") return null;
  if (typeof value.authUrl !== "string" || typeof value.message !== "string") return null;
  if (typeof value.expiresAtMs !== "number") return null;
  return {
    state: value.state,
    authUrl: value.authUrl,
    expiresAtMs: value.expiresAtMs,
    message: value.message,
  };
}

/** Unwrap a logout RPC payload (`{ output: { ok, message } }` or direct). */
export function unwrapLogout(json: unknown): LogoutResult | null {
  if (!json || typeof json !== "object") return null;
  const candidate =
    "output" in json && json.output && typeof json.output === "object" ? (json as { output: unknown }).output : json;
  if (!candidate || typeof candidate !== "object") return null;
  const value = candidate as Record<string, unknown>;
  if (typeof value.ok !== "boolean" || typeof value.message !== "string") return null;
  return { ok: value.ok, message: value.message };
}

/** Guard against stale RPC/event snapshots from another plugin instance/location. */
export function isNewerStatus(next: TokenPlanStatus, current: TokenPlanStatus | null): boolean {
  if (!current) return true;
  const nextAt = next.fetchedAtMs ?? 0;
  const curAt = current.fetchedAtMs ?? 0;
  if (nextAt < curAt) return false;
  // An initial "loading..." snapshot must never replace a good value.
  if (next.state === "unavailable" && next.message === "loading..." && !nextAt && current.state === "ok") return false;
  return true;
}

export function planKey(monthlyCredits: number): string {
  if (monthlyCredits === 20_000) return "plan.lite";
  if (monthlyCredits === 45_000) return "plan.essential";
  if (monthlyCredits === 80_000) return "plan.standard";
  if (monthlyCredits === 200_000) return "plan.pro";
  return "plan.unknown";
}

export function health(usedFraction: number): {
  color: "status-success" | "status-warning" | "status-danger";
  tone: "success" | "warning" | "danger";
  key: string;
} {
  const p = usedFraction * 100;
  if (p < 70) return { color: "status-success", tone: "success", key: "health.ok" };
  if (p < 90) return { color: "status-warning", tone: "warning", key: "health.high" };
  return { color: "status-danger", tone: "danger", key: "health.near" };
}
