/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";
import { groupDiscounts } from "./core/schedule.ts";
import type { TokenPlanStatus } from "./core/types.ts";
import { TokenPlanRpc } from "./rpc.ts";

const PLUGIN_ID = "alibaba-token-plan";
const POLL_MS = 5_000;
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

function fmtDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(totalSec / 86_400);
  const h = Math.floor((totalSec % 86_400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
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

function health(usedFraction: number): { icon: string; color: string; label: string } {
  const p = usedFraction * 100;
  if (p < 70) return { icon: "●", color: GREEN, label: "ok" };
  if (p < 90) return { icon: "▲", color: AMBER, label: "high" };
  return { icon: "■", color: RED, label: "near limit" };
}

function promoLabel(promo: string): string {
  if (promo === "night") return "night";
  if (promo === "off-peak") return "off-peak";
  return promo;
}

function truncate(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

export default Plugin.define({
  id: PLUGIN_ID,
  setup(ctx) {
    if (!ctx?.ui?.slot) return;

    const [status, setStatus] = createSignal<TokenPlanStatus | null>(null);
    const [nowMs, setNowMs] = createSignal(Date.now());
    const [rpcError, setRpcError] = createSignal("");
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
          setStatus(event.data as TokenPlanStatus);
          setRpcError("");
        }
      });
    } catch {
      unsubscribe = undefined;
    }

    const pollTimer = setInterval(() => {
      setNowMs(Date.now());
      void poll();
    }, POLL_MS);
    const tickTimer = setInterval(() => setNowMs(Date.now()), 1000);

    const renderDiscounts = (s: TokenPlanStatus, t: number, subtle: string) => {
      if (s.discountsError) {
        return <text fg={ORANGE}>{`discounts: ${truncate(s.discountsError, 90)}`}</text>;
      }
      const groups = groupDiscounts(s.discounts, t);
      if (groups.length === 0) return <text fg={subtle}>discounts: none</text>;
      return (
        <box flexDirection="column">
          {groups.map((g) => {
            const remaining = fmtDuration(g.state.nextChangeAtMs - t);
            const at = fmtLocalTime(g.state.nextChangeAtMs);
            const line = g.state.active
              ? `${promoLabel(g.promo)} ${g.percent}% ON · until ${at} (${remaining})`
              : `${promoLabel(g.promo)} ${g.percent}% OFF · in ${remaining} (at ${at})`;
            const color = g.state.active ? GREEN : ORANGE;
            return (
              <box flexDirection="column">
                <text fg={color}>{line}</text>
                {g.models.map((model) => (
                  <text fg={g.state.active ? GREEN : subtle}>{` ${model}`}</text>
                ))}
              </box>
            );
          })}
        </box>
      );
    };

    const renderSidebar = () => {
      const s = status();
      const t = nowMs();
      const subtle = muted(ctx);

      if (!s) {
        const detail = rpcError() ? ` (${truncate(rpcError(), 60)})` : "";
        return (
          <box flexDirection="column">
            <text fg={subtle}>{`Token Plan: loading…${detail}`}</text>
          </box>
        );
      }

      if (s.state === "no-auth") {
        return (
          <box flexDirection="column">
            <text fg={ORANGE}>Token Plan: not signed in</text>
            <text fg={subtle}>run: bl auth login --console</text>
            {renderDiscounts(s, t, subtle)}
          </box>
        );
      }

      if (s.state !== "ok") {
        return (
          <box flexDirection="column">
            <text fg={ORANGE}>Token Plan: unavailable</text>
            <text fg={subtle}>{truncate(s.message || rpcError() || "no details", 120)}</text>
            {renderDiscounts(s, t, subtle)}
          </box>
        );
      }

      const h = health(s.usedFraction);

      return (
        <box flexDirection="column">
          <text fg={subtle}>{`Token Plan · ${fmtNum(s.usedCredits)}/${fmtNum(s.monthlyCredits)} cr`}</text>
          <text fg={h.color}>{`${h.icon} ${fmtPct(s.usedFraction)} used · ${h.label}`}</text>
          <box flexDirection="row">
            <text fg={subtle}>M </text>
            <text fg={h.color}>{bar(s.usedFraction)}</text>
          </box>
          {s.resetMs > 0 ? <text fg={subtle}>{`↻ ${fmtLocalDateTime(s.resetMs)}`}</text> : null}
          {renderDiscounts(s, t, subtle)}
        </box>
      );
    };

    const renderCompact = () => {
      const s = status();
      const t = nowMs();
      const subtle = muted(ctx);
      if (!s) return <text fg={subtle}>Token Plan: …</text>;

      const h = s.state === "ok" ? health(s.usedFraction) : null;
      const groups = groupDiscounts(s.discounts, t);
      const quotaText = h
        ? `${h.icon} ${fmtPct(s.usedFraction)}`
        : s.state === "no-auth"
          ? "Token: sign in"
          : "Token: unavailable";

      if (groups.length === 0) return <text fg={h ? h.color : ORANGE}>{quotaText}</text>;

      const g = groups.find((x) => x.state.active) ?? groups[0]!;
      const remaining = fmtDuration(g.state.nextChangeAtMs - t);
      const state = g.state.active ? `ON ${remaining}` : `OFF in ${remaining}`;
      return (
        <text fg={g.state.active ? GREEN : ORANGE}>
          {`${quotaText} | ${promoLabel(g.promo)} ${state}`}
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
      clearInterval(pollTimer);
      clearInterval(tickTimer);
      try {
        unsubscribe?.();
      } catch {
        // ignore cleanup errors
      }
    };
  },
});
