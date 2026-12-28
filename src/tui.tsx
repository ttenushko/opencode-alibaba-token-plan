/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";
import { makeTranslate, resolveLocale, type Translate } from "./core/i18n.ts";
import { groupDiscounts } from "./core/schedule.ts";
import type { TokenPlanStatus } from "./core/types.ts";
import { TokenPlanRpc } from "./rpc.ts";

const PLUGIN_ID = "alibaba-token-plan";
const ACTIVITY_THROTTLE_MS = 15_000;
const GREEN = "#4ADE80";
const AMBER = "#FBBF24";
const RED = "#F87171";
const ORANGE = "#FB923C";
const NEUTRAL = "#9CA3AF";

function muted(ctx: any): string {
  return ctx?.theme?.text?.muted ?? "#888888";
}

function fmtNum(n: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(n);
}

function fmtPct(fraction: number): string {
  return `${(fraction * 100).toFixed(2)}%`;
}

function fmtDuration(ms: number, t: Translate): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(totalSec / 86_400);
  const h = Math.floor((totalSec % 86_400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return t("duration.dh", { d, h });
  if (h > 0) return t("duration.hm", { h, m: String(m).padStart(2, "0") });
  if (m > 0) return t("duration.ms", { m, s: String(s).padStart(2, "0") });
  return t("duration.s", { s });
}

function fmtLocalTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

function fmtLocalDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function bar(ratio: number, width = 10): string {
  const clamped = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const filled = Math.round(clamped * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

function health(usedFraction: number, t: Translate): { icon: string; color: string; label: string } {
  const p = usedFraction * 100;
  if (p < 70) return { icon: "●", color: GREEN, label: t("health.ok") };
  if (p < 90) return { icon: "▲", color: AMBER, label: t("health.high") };
  return { icon: "■", color: RED, label: t("health.near") };
}

function promoLabel(promo: string, t: Translate): string {
  if (promo === "night") return t("promo.night");
  if (promo === "off-peak") return t("promo.off-peak");
  return promo;
}

function fmtBoundary(ms: number, nowMs: number, t: Translate): string {
  const at = fmtLocalTime(ms);
  if (ms - nowMs > 86_400_000) return `${t(`weekday.${new Date(ms).getDay()}`)} ${at}`;
  return at;
}

function truncate(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

export default Plugin.define({
  id: PLUGIN_ID,
  setup(ctx) {
    if (!ctx?.ui?.slot) return;

    const t = makeTranslate(resolveLocale((ctx as any)?.options?.locale));
    const [status, setStatus] = createSignal<TokenPlanStatus | null>(null);
    const [rpcError, setRpcError] = createSignal("");
    const [loginState, setLoginState] = createSignal<"ok" | "pending" | "error">("ok");
    const [loginMessage, setLoginMessage] = createSignal("");
    let disposed = false;

    let rpcClient: any = null;
    try {
      rpcClient = (ctx.client as any)?.rpc?.(TokenPlanRpc) ?? null;
    } catch {
      rpcClient = null;
    }

    const poll = async () => {
      if (disposed || !rpcClient?.status) return;
      try {
        const next = await rpcClient.status({});
        if (!disposed && next) {
          setStatus(next as TokenPlanStatus);
          setRpcError("");
        }
      } catch (err) {
        if (!disposed) setRpcError(err instanceof Error ? err.message : String(err));
      }
    };
    void poll();

    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = rpcClient?.events?.on?.("updated", (event: any) => {
        if (!disposed && event?.data) {
          const next = event.data as TokenPlanStatus;
          setStatus(next);
          setRpcError("");
          if (next.state === "ok") {
            setLoginState("ok");
            setLoginMessage("");
          }
        }
      });
    } catch {
      unsubscribe = undefined;
    }

    let unsubscribeLogin: (() => void) | undefined;
    try {
      unsubscribeLogin = rpcClient?.events?.on?.("login", (event: any) => {
        const next = event?.data ?? event;
        if (disposed || !next || typeof next !== "object") return;
        if (next.state === "pending" || next.state === "ok" || next.state === "error") {
          setLoginState(next.state);
          setLoginMessage(typeof next.message === "string" ? next.message : "");
        }
      });
    } catch {
      unsubscribeLogin = undefined;
    }

    const startLogin = async () => {
      if (disposed || !rpcClient?.login) return;
      try {
        const result = await rpcClient.login({ openBrowser: true });
        if (disposed) return;
        if (result?.state === "pending") {
          setLoginState("pending");
          setLoginMessage("");
          ctx.ui?.toast?.show?.({
            title: t("app.title"),
            message: t("tui.login_pending"),
            variant: "info",
          });
        } else if (result?.state === "error") {
          setLoginState("error");
          setLoginMessage(String(result.message || ""));
        } else {
          setLoginState("ok");
          setLoginMessage("");
        }
      } catch (error) {
        if (disposed) return;
        const message = error instanceof Error ? error.message : String(error);
        setLoginState("error");
        setLoginMessage(message);
      }
    };

    const startLogout = async () => {
      if (disposed || !rpcClient?.logout) return;
      try {
        const confirmed = await ctx.ui?.dialog?.confirm?.({
          title: t("tui.logout_command"),
          message: t("tui.logout_confirm"),
          label: { confirm: t("action.sign_out"), cancel: t("action.cancel") },
        });
        if (!confirmed || disposed) return;
        const result = await rpcClient.logout({});
        if (disposed) return;
        if (result?.ok) {
          setLoginState("ok");
          setLoginMessage("");
          ctx.ui?.toast?.show?.({
            title: t("app.title"),
            message: t("tui.signed_out"),
            variant: "info",
          });
        } else {
          const message = String(result?.message || "unknown error");
          ctx.ui?.toast?.show?.({
            title: t("app.title"),
            message: t("tui.logout_failed", { message }),
            variant: "error",
          });
        }
      } catch (error) {
        if (disposed) return;
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui?.toast?.show?.({
          title: t("app.title"),
          message: t("tui.logout_failed", { message }),
          variant: "error",
        });
      }
    };

    const baseCommands = [
      {
        id: "alibaba-token-plan-login",
        title: t("tui.login_command"),
        palette: true as const,
        run: () => {
          void startLogin();
        },
      },
      {
        id: "alibaba-token-plan-logout",
        title: t("tui.logout_command"),
        palette: true as const,
        run: () => {
          void startLogout();
        },
      },
    ];
    try {
      ctx.keymap?.layer?.(() => ({
        commands: [
          { ...baseCommands[0]!, slash: { name: "token-plan-login" } },
          { ...baseCommands[1]!, slash: { name: "token-plan-logout" } },
        ],
      }));
    } catch {
      // Fall back to palette-only commands if the TUI rejects the slash form.
      try {
        ctx.keymap?.layer?.(() => ({ commands: baseCommands }));
      } catch {
        // command registration is best-effort (older TUI builds)
      }
    }

    // Presence signalling (original-like activity gate): the server queries
    // external sources only while the TUI is receiving user input.
    let lastActivityAtMs = 0;
    let activityRetryTimer: ReturnType<typeof setTimeout> | null = null;
    let activityRetryDelayMs = 1000;
    const scheduleActivityRetry = () => {
      if (disposed || activityRetryTimer) return;
      const delay = activityRetryDelayMs;
      activityRetryDelayMs = Math.min(ACTIVITY_THROTTLE_MS, activityRetryDelayMs * 2);
      activityRetryTimer = setTimeout(() => {
        activityRetryTimer = null;
        sendActivity(true);
      }, delay);
    };
    const sendActivity = (force = false) => {
      if (disposed || !rpcClient?.activity) return;
      const now = Date.now();
      if (!force && now - lastActivityAtMs < ACTIVITY_THROTTLE_MS) return;
      lastActivityAtMs = now;
      try {
        Promise.resolve(rpcClient.activity({}))
          .then(() => {
            activityRetryDelayMs = 1000;
            if (activityRetryTimer) {
              clearTimeout(activityRetryTimer);
              activityRetryTimer = null;
            }
          })
          .catch(() => {
            if (lastActivityAtMs === now) lastActivityAtMs = 0;
            scheduleActivityRetry();
          });
      } catch {
        if (lastActivityAtMs === now) lastActivityAtMs = 0;
        scheduleActivityRetry();
      }
    };
    const activityListeners: { target: any; event: string }[] = [];
    const onActivity = () => sendActivity();
    const listenActivity = (target: any, event: string) => {
      if (!target?.on || !target?.off) return;
      try {
        target.on(event, onActivity);
        activityListeners.push({ target, event });
      } catch {
        // renderer event API is best-effort
      }
    };
    const renderer = (ctx as any).renderer;
    listenActivity(renderer?.keyInput, "keypress");
    listenActivity(renderer?.keyInput, "paste");
    listenActivity(renderer, "focus");
    sendActivity(true);

    // No polling and no ticking timer: status updates (including discount
    // boundary transitions) arrive through the RPC `updated` event; the initial
    // `poll()` above runs once on setup.

    const renderDiscounts = (s: TokenPlanStatus, now: number, subtle: string) => {
      if (s.discountsError) {
        return <text fg={ORANGE}>{t("tui.discounts_error", { error: truncate(s.discountsError, 90) })}</text>;
      }
      const groups = groupDiscounts(s.discounts, now);
      if (groups.length === 0) return <text fg={subtle}>{t("tui.discounts_none")}</text>;
      return (
        <box flexDirection="column">
          {groups.map((g) => {
            const at = fmtBoundary(g.state.nextChangeAtMs, now, t);
            const when = g.state.active
              ? t("tui.until", { time: at })
              : t("tui.in", { time: at });
            const color = g.state.active ? GREEN : RED;
            const head = `${g.state.active ? "✓" : "✗"} ${promoLabel(g.promo, t)} ${g.percent}%`;
            return (
              <box flexDirection="column">
                <text fg={color}>{head}</text>
                <text fg={g.state.active ? GREEN : subtle}>{`  ${when}`}</text>
                {g.models.map((model) => (
                  <text fg={g.state.active ? GREEN : subtle}>{`  ${model}`}</text>
                ))}
              </box>
            );
          })}
        </box>
      );
    };

    const renderSidebar = () => {
      const s = status();
      const now = Date.now();
      const subtle = muted(ctx);

      if (!s) {
        const detail = rpcError() ? ` (${truncate(rpcError(), 60)})` : "";
        return (
          <box flexDirection="column">
            <text fg={subtle}>{`${t("app.title")}: ${t("state.loading")}${detail}`}</text>
          </box>
        );
      }

      if (s.state === "no-auth") {
        return (
          <box flexDirection="column">
            <text fg={ORANGE}>{`${t("app.title")}: ${t("state.not_signed_in")}`}</text>
            <text fg={subtle}>
              {loginState() === "pending" ? t("tui.login_pending") : t("tui.login_hint")}
            </text>
            {loginState() === "error" && loginMessage() ? (
              <text fg={ORANGE}>{truncate(t("tui.login_failed", { message: loginMessage() }), 110)}</text>
            ) : null}
            {renderDiscounts(s, now, subtle)}
          </box>
        );
      }

      if (s.state !== "ok") {
        return (
          <box flexDirection="column">
            <text fg={ORANGE}>{`${t("app.title")}: ${t("state.unavailable")}`}</text>
            <text fg={subtle}>{truncate(s.message || rpcError() || t("state.no_details"), 120)}</text>
            {renderDiscounts(s, now, subtle)}
          </box>
        );
      }

      const h = health(s.usedFraction, t);

      return (
        <box flexDirection="column">
          <text fg={subtle}>{`${t("app.title")}${s.refreshing ? " ⏳" : ""} · ${fmtNum(s.usedCredits)}/${fmtNum(s.monthlyCredits)} cr`}</text>
          <text fg={h.color}>{`${h.icon} ${fmtPct(s.usedFraction)} ${t("tui.used")} · ${h.label}`}</text>
          <box flexDirection="row">
            <text fg={subtle}>M </text>
            <text fg={h.color}>{bar(s.usedFraction)}</text>
          </box>
          {s.resetMs > 0 ? <text fg={subtle}>{t("tui.resets", { time: fmtLocalDateTime(s.resetMs) })}</text> : null}
          {renderDiscounts(s, now, subtle)}
        </box>
      );
    };

    const renderCompact = () => {
      const s = status();
      const now = Date.now();
      const subtle = muted(ctx);
      if (!s) return <text fg={subtle}>{`${t("app.title")}: …`}</text>;

      const h = s.state === "ok" ? health(s.usedFraction, t) : null;
      const groups = groupDiscounts(s.discounts, now);
      const quotaText = `${
        h
          ? `${h.icon} ${fmtPct(s.usedFraction)}`
          : s.state === "no-auth"
            ? t("tui.sign_in_short")
            : t("tui.unavailable_short")
      }${s.refreshing ? " ⏳" : ""}`;

      if (groups.length === 0) return <text fg={h ? h.color : ORANGE}>{quotaText}</text>;

      const g = groups.find((x) => x.state.active) ?? groups[0]!;
      const at = fmtBoundary(g.state.nextChangeAtMs, now, t);
      const when = g.state.active
        ? t("tui.until", { time: at })
        : t("tui.in", { time: at });
      return (
        <text fg={g.state.active ? GREEN : RED}>
          {`${quotaText} | ${g.state.active ? "✓" : "✗"} ${promoLabel(g.promo, t)} (${when})`}
        </text>
      );
    };

    ctx.ui.slot({ append: "sidebar.content", render: () => renderSidebar() });
    ctx.ui.slot({
      append: "prompt.footer.status",
      render: (props: any) => (props?.sessionID ? null : renderCompact()),
    });

    return () => {
      disposed = true;
      if (activityRetryTimer) {
        clearTimeout(activityRetryTimer);
        activityRetryTimer = null;
      }
      for (const { target, event } of activityListeners) {
        try {
          target.off(event, onActivity);
        } catch {
          // ignore cleanup errors
        }
      }
      try {
        unsubscribe?.();
      } catch {
        // ignore cleanup errors
      }
      try {
        unsubscribeLogin?.();
      } catch {
        // ignore cleanup errors
      }
    };
  },
});
