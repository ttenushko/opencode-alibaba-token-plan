import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

const RPC_ID = "alibaba-token-plan";
const REFRESH_ICON = "⏳";

interface PromoState {
  promo: string;
  percent: number;
  models: string[];
  active: boolean;
  nextChangeAtMs: number;
}

interface TokenPlanStatus {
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

// The Desktop GUI plugin sandbox has no `Intl`; format manually.
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function fmtNum(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  const [intPart = "0", fracPart] = rounded.toFixed(Number.isInteger(rounded) ? 0 : 1).split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracPart ? `${grouped}.${fracPart}` : grouped;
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
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtLocalDateTime(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function truncate(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

/** Server.RpcAsync returns the HTTP body of /api/rpc, which is `{ output: <method output> }`. */
function unwrapStatus(json: unknown): TokenPlanStatus | null {
  if (!json || typeof json !== "object") return null;
  const candidate =
    "output" in json && json.output && typeof json.output === "object" ? (json as { output: unknown }).output : json;
  return candidate && typeof candidate === "object" && "state" in candidate ? (candidate as TokenPlanStatus) : null;
}

function promoLabel(promo: string): string {
  if (promo === "night") return "night";
  if (promo === "off-peak") return "off-peak";
  return promo;
}

/** Guard against stale RPC/event snapshots from another plugin instance/location. */
function isNewerStatus(next: TokenPlanStatus, current: TokenPlanStatus | null): boolean {
  if (!current) return true;
  const nextAt = next.fetchedAtMs ?? 0;
  const curAt = current.fetchedAtMs ?? 0;
  if (nextAt < curAt) return false;
  // An initial "loading..." snapshot must never replace a good value.
  if (next.state === "unavailable" && next.message === "loading..." && !nextAt && current.state === "ok") return false;
  return true;
}

function health(usedFraction: number): { color: "status-success" | "status-warning" | "status-danger"; tone: "success" | "warning" | "danger"; label: string } {
  const p = usedFraction * 100;
  if (p < 70) return { color: "status-success", tone: "success", label: "ok" };
  if (p < 90) return { color: "status-warning", tone: "warning", label: "high" };
  return { color: "status-danger", tone: "danger", label: "near limit" };
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const changed = ctx.CreateSignal();

  let status: TokenPlanStatus | null = null;
  let rpcError = "";
  let inflight = false;
  let busy = false;
  let lastForceAtMs = 0;

  // Debug log for troubleshooting the Desktop half. Written to the plugin data
  // dir; the location can be shown with App.PluginDataDir().
  const writeDebug = (event: string) => {
    try {
      const App = ctx.GetService("App");
      const payload = {
        at: new Date().toISOString(),
        event,
        rpcError,
        busy,
        status: status
          ? {
              state: status.state,
              message: status.message,
              fetchedAtMs: status.fetchedAtMs,
              usedFraction: status.usedFraction,
              refreshing: status.refreshing,
              discountsError: status.discountsError,
            }
          : null,
      };
      void App.WriteDataFileAsync("gui-debug.json", JSON.stringify(payload, null, 2)).catch(() => {});
    } catch {
      // diagnostics must never break rendering
    }
  };

  const fetchStatus = async (force: boolean) => {
    if (inflight) return;
    if (!Server.IsLive()) {
      rpcError = "server is not live";
      writeDebug("skip: server not live");
      changed.Fire();
      return;
    }
    // A loading/unavailable state is recovered immediately; a real error is
    // retried with the refresh RPC at most once per 30 seconds.
    const loading = status?.state !== "ok" && status?.message === "loading...";
    const needsForce =
      force || !status || loading || (status.state !== "ok" && Date.now() - lastForceAtMs >= 30_000);
    inflight = true;
    // Show the hourglass only for an actual refresh, not for cheap cached-status polls.
    busy = needsForce;
    changed.Fire();
    let autoRefresh = false;
    try {
      // No directory/server options: always use the window's default location.
      // Passing per-slot props here caused RPC calls to alternate between
      // plugin instances for different locations (one of them still loading).
      let response;
      if (needsForce) {
        lastForceAtMs = Date.now();
        response = await Server.RpcAsync<TokenPlanStatus>(RPC_ID, "refresh", {}, {});
      } else {
        // Cached read only; the server refreshes quota after model responses.
        response = await Server.RpcAsync<TokenPlanStatus>(RPC_ID, "status", {}, {});
      }
      if (response.ok) {
        const next = unwrapStatus(response.json);
        if (next) {
          const initialLoading =
            next.state === "unavailable" && next.message === "loading..." && !next.fetchedAtMs;
          if (initialLoading && status && status.state === "ok") {
            // Server restarted/reloaded: keep the last known value on screen and
            // ask once for a fresh snapshot instead of flashing "TP…".
            autoRefresh = !needsForce;
          } else if (isNewerStatus(next, status)) {
            status = next;
            rpcError = "";
          }
        } else {
          rpcError = `unexpected RPC response: ${truncate(JSON.stringify(response.json ?? null), 80)}`;
        }
      } else {
        rpcError = response.error ?? `HTTP ${response.status}`;
      }
    } catch (err) {
      rpcError = err instanceof Error ? err.message : String(err);
    } finally {
      inflight = false;
      busy = false;
      writeDebug(needsForce ? "refresh" : "poll");
      changed.Fire();
      if (autoRefresh) task.spawn(() => fetchStatus(true));
    }
  };

  const renderCard = (t: number) => {
    const s = status;
    const subtle = "text-weak" as const;
    const spinning = busy || !!s?.refreshing;
    const title = `${spinning ? `${REFRESH_ICON} ` : ""}Token Plan`;

    if (!s) {
      return ui.col({ w: "full", gap: 4, px: 12, py: 8 }, [
        ui.text(title, { size: 12, weight: "semibold", color: "text-strong" }),
        ui.text(rpcError ? truncate(rpcError, 120) : "Loading…", { size: 11, color: rpcError ? "status-warning" : subtle }),
      ]);
    }

    if (s.state === "no-auth") {
      return ui.col({ w: "full", gap: 4, px: 12, py: 8 }, [
        ui.text(title, { size: 12, weight: "semibold", color: "text-strong" }),
        ui.text("Not signed in", { size: 11, color: "status-warning" }),
        ui.text("Run: bl auth login --console", { size: 10, color: subtle }),
      ]);
    }

    if (s.state !== "ok") {
      const loading = s.message === "loading...";
      return ui.col({ w: "full", gap: 4, px: 12, py: 8 }, [
        ui.text(title, { size: 12, weight: "semibold", color: "text-strong" }),
        ui.text(loading ? "Loading…" : "Unavailable", { size: 11, color: loading ? subtle : "status-warning" }),
        ui.text(truncate(rpcError || s.message || "no details", 140), { size: 10, color: subtle }),
      ]);
    }

    const h = health(s.usedFraction);
    const children: ReturnType<typeof ui.text>[] = [
      ui.text(title, { size: 12, weight: "semibold", color: "text-strong" }),
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.text(`${h.tone === "success" ? "●" : h.tone === "warning" ? "▲" : "■"} ${fmtPct(s.usedFraction)} used`, {
          size: 12,
          weight: "semibold",
          color: h.color,
        }),
        ui.text(h.label, { size: 11, color: subtle }),
      ]),
      ui.progressBar({ value: Math.min(100, Math.max(0, s.usedFraction * 100)), max: 100, tone: h.tone, height: 5 }),
      ui.text(`${fmtNum(s.usedCredits)} / ${fmtNum(s.monthlyCredits)} cr`, { size: 11, color: subtle }),
    ];

    if (s.resetMs > 0) {
      children.push(ui.text(`resets ${fmtLocalDateTime(s.resetMs)}`, { size: 11, color: subtle }));
    }

    if (s.discountsError) {
      children.push(ui.text(`discounts: ${truncate(s.discountsError, 90)}`, { size: 11, color: "status-warning" }));
    } else if (s.promos.length === 0) {
      children.push(ui.text("discounts: none", { size: 11, color: subtle }));
    } else {
      for (const promo of s.promos) {
        const remaining = fmtDuration(promo.nextChangeAtMs - t);
        const at = fmtLocalTime(promo.nextChangeAtMs);
        const line = promo.active
          ? `${promoLabel(promo.promo)} ${promo.percent}% ON · until ${at} (${remaining})`
          : `${promoLabel(promo.promo)} ${promo.percent}% OFF · in ${remaining} (at ${at})`;
        children.push(ui.text(line, { size: 11, weight: "semibold", color: promo.active ? "status-success" : "status-warning" }));
        children.push(
          ui.text(promo.models.join(", "), {
            size: 10,
            color: promo.active ? "text-base" : subtle,
          }),
        );
      }
    }

    return ui.col({ w: "full", gap: 4, px: 12, py: 8 }, children);
  };

  const renderTitlebar = (t: number) => {
    const s = status;
    const spinning = busy || !!s?.refreshing;
    const spin = spinning ? `${REFRESH_ICON} ` : "";
    if (!s) {
      return ui.text(rpcError ? `${spin}TP: ${truncate(rpcError, 32)}` : `${spin}TP …`, {
        size: 11,
        color: rpcError ? "status-warning" : "text-weaker",
      });
    }
    if (s.state === "no-auth") return ui.text(`${spin}TP: sign in`, { size: 11, color: "status-warning" });
    if (s.state !== "ok") {
      if (s.message === "loading...") return ui.text(`${spin}TP …`, { size: 11, color: "text-weaker" });
      return ui.text(`${spin}TP: ${truncate(s.message || rpcError || "unavailable", 36)}`, {
        size: 11,
        color: "status-warning",
      });
    }

    const h = health(s.usedFraction);
    const promo = s.promos.find((p) => p.active) ?? s.promos[0];
    let label = `${spin}TP ${h.tone === "success" ? "●" : h.tone === "warning" ? "▲" : "■"} ${fmtPct(s.usedFraction)}`;
    if (promo) {
      const remaining = fmtDuration(promo.nextChangeAtMs - t);
      label += ` · ${promoLabel(promo.promo)} ${promo.active ? "ON" : "OFF"} ${remaining}`;
    }
    return ui.text(label, { size: 11, color: h.color });
  };

  // A real tab in the session's right side panel (next to Context/Контекст),
  // opened from the panel's "+" menu or the New tab view.
  ctx.AddPanel({
    id: "token-plan",
    title: "Token Plan",
    description: "Alibaba Cloud Model Studio quota and discount windows",
    order: 10,
    width: 360,
    render: (view, _props) => {
      if (!status && !inflight) task.spawn(() => fetchStatus(true));
      return view.Memo(
        "alibaba-token-plan-panel",
        `${changed.Version()}:${status?.fetchedAtMs ?? 0}:${status?.state ?? ""}`,
        () => renderCard(Date.now()),
      );
    },
  });

  ctx.AddSlot({
    id: "token-plan-sidebar",
    at: "sidebar.footer",
    order: 50,
    render: (view, props) => {
      if (!status && !inflight) task.spawn(() => fetchStatus(true));
      return view.Memo("alibaba-token-plan", `${changed.Version()}:${status?.fetchedAtMs ?? 0}:${status?.state ?? ""}`, () =>
        renderCard(Date.now()),
      );
    },
  });

  // Always visible in the title bar, even when the session sidebar is collapsed.
  ctx.AddSlot({
    id: "token-plan-titlebar",
    at: "titlebar.end",
    order: 50,
    render: (view, _props) => {
      if (!status && !inflight) task.spawn(() => fetchStatus(true));
      return view.Memo(
        "alibaba-token-plan-titlebar",
        `${changed.Version()}:${status?.fetchedAtMs ?? 0}:${status?.state ?? ""}`,
        () => renderTitlebar(Date.now()),
      );
    },
  });

  ctx.AddCommand({
    id: "refresh",
    title: "Alibaba Token Plan: Refresh",
    run: () => {
      task.spawn(() => fetchStatus(true));
    },
  });

  // The server emits `updated` when a background refresh starts (refreshing:
  // true) and finishes. Accept newer snapshots only, so an event from another
  // plugin instance/location cannot overwrite this window's state with an
  // older or initial "loading..." snapshot.
  try {
    Server.OnEvent<TokenPlanStatus>("rpc.alibaba-token-plan.updated", { allServers: true } as any).Connect((event) => {
      const next = unwrapStatus(event?.data);
      if (next && isNewerStatus(next, status)) {
        status = next;
        rpcError = "";
        writeDebug("event:updated");
        changed.Fire();
      }
    });
  } catch (err) {
    writeDebug(`event subscription failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // No status polling: updates arrive through the RPC event above. The one-second
  // timer only redraws local countdowns/spinner and makes no RPC calls.
  const clockTimer = setInterval(() => changed.Fire(), 1000);
  task.signal.addEventListener("abort", () => {
    clearInterval(clockTimer);
  });
});
