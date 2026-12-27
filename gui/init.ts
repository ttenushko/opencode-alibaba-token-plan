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

// The Desktop GUI plugin sandbox has no `Intl`. I18n provides localized
// number/date formatting; the manual code below is only a fallback.
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function manualNumber(n: number, fractionDigits = 1): string {
  const rounded = Math.round(n * 10 ** fractionDigits) / 10 ** fractionDigits;
  const fixed = rounded.toFixed(fractionDigits);
  const [intPart = "0", fracPart] = fixed.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracPart ? `${grouped}.${fracPart}` : grouped;
}

function fmtNumber(I18n: I18nService, n: number, maxFraction = 1): string {
  try {
    return I18n.Number(n, { maxFraction });
  } catch {
    return manualNumber(n, maxFraction);
  }
}

/** Always exactly two decimal places: 3% -> "3.00%" (or "3,00%" in Russian). */
function fmtPct(I18n: I18nService, fraction: number): string {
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

function fmtTime(I18n: I18nService, ms: number): string {
  try {
    return I18n.Date(ms, "time");
  } catch {
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
}

function fmtDateTime(I18n: I18nService, ms: number): string {
  try {
    return I18n.Date(ms, "monthDayTime");
  } catch {
    const d = new Date(ms);
    return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
}

function fmtDuration(I18n: I18nService, ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(totalSec / 86_400);
  const h = Math.floor((totalSec % 86_400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return I18n.T("duration.dh", { d, h });
  if (h > 0) return I18n.T("duration.hm", { h, m: pad2(m) });
  if (m > 0) return I18n.T("duration.ms", { m, s: pad2(s) });
  return I18n.T("duration.s", { s });
}

/** Local HH:MM of a boundary; add a short weekday when it is more than 24h away. */
function fmtBoundary(
  I18n: I18nService,
  tr: (key: string, args?: Record<string, unknown>) => string,
  nowMs: number,
  boundaryMs: number,
): string {
  const time = fmtTime(I18n, boundaryMs);
  if (boundaryMs - nowMs > 86_400_000) {
    return `${tr(`weekday.${new Date(boundaryMs).getDay()}`)} ${time}`;
  }
  return time;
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

function planKey(monthlyCredits: number): string {
  if (monthlyCredits === 20_000) return "plan.lite";
  if (monthlyCredits === 45_000) return "plan.essential";
  if (monthlyCredits === 80_000) return "plan.standard";
  if (monthlyCredits === 200_000) return "plan.pro";
  return "plan.unknown";
}

function health(usedFraction: number): {
  color: "status-success" | "status-warning" | "status-danger";
  tone: "success" | "warning" | "danger";
  key: string;
} {
  const p = usedFraction * 100;
  if (p < 70) return { color: "status-success", tone: "success", key: "health.ok" };
  if (p < 90) return { color: "status-warning", tone: "warning", key: "health.high" };
  return { color: "status-danger", tone: "danger", key: "health.near" };
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const App = ctx.GetService("App");
  const I18n = ctx.GetService("I18n");
  const changed = ctx.CreateSignal();

  let status: TokenPlanStatus | null = null;
  let rpcError = "";
  let inflight = false;
  let busy = false;
  let lastForceAtMs = 0;

  const tr = (key: string, args?: Record<string, unknown>): string => I18n.T(key, args);

  I18n.Changed.Connect(() => changed.Fire());

  // Debug log for troubleshooting the Desktop half. Written to the plugin data
  // dir; the location can be shown with App.PluginDataDir().
  const writeDebug = (event: string) => {
    try {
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
      rpcError = tr("state.server_not_live");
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
    // Show the hourglass only for an actual refresh, not for cached-status reads.
    busy = needsForce;
    changed.Fire();
    let autoRefresh = false;
    try {
      let response;
      if (needsForce) {
        lastForceAtMs = Date.now();
        response = await Server.RpcAsync<TokenPlanStatus>(RPC_ID, "refresh", {}, {});
      } else {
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
          rpcError = tr("state.unexpected_rpc", { value: truncate(JSON.stringify(response.json ?? null), 80) });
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

  const refresh = () => {
    task.spawn(() => fetchStatus(true));
  };

  const promoLabel = (promo: string): string => {
    if (promo === "night") return tr("promo.night");
    if (promo === "off-peak") return tr("promo.off-peak");
    return promo;
  };

  const renderStat = (label: string, value: string) =>
    ui.col({ gap: 2, minW: 110 }, [
      ui.text(label, { size: 11, color: "text-weak" }),
      ui.text(value, { size: 14, weight: "semibold", color: "text-strong" }),
    ]);

  const renderCard = (view: View, t: number) => {
    const s = status;
    const subtle = "text-weak" as const;
    const spinning = busy || !!s?.refreshing;
    // Fixed-width slot: the hourglass appears without shifting the title or badge.
    const hourglass = ui.box({ w: 16, align: "center" }, [
      ui.text(spinning ? REFRESH_ICON : " ", { size: 16, color: "status-warning" }),
    ]);

    if (!s) {
      const loadingChildren: ReturnType<typeof ui.text>[] = [
        ui.row({ w: "full", justify: "between", align: "center", gap: 8 }, [
          ui.row({ gap: 8, align: "center" }, [
            ui.text(tr("app.title"), { size: 18, weight: "semibold", color: "text-strong" }),
            hourglass,
          ]),
        ]),
        ui.text(rpcError ? truncate(rpcError, 140) : tr("state.loading"), {
          size: 12,
          color: rpcError ? "status-warning" : subtle,
        }),
      ];
      if (rpcError) {
        loadingChildren.push(
          ui.button({
            text: tr("action.retry"),
            size: "small",
            onPress: view.Handler(() => refresh()),
          }),
        );
      }
      return ui.col({ w: "full", gap: 10, px: 12, py: 10 }, [
        ui.col({ w: "full", gap: 8, px: 14, py: 12, fill: "surface-1", border: "border-weak", borderWidth: 1 }, loadingChildren),
      ]);
    }

    const planName = tr(planKey(s.monthlyCredits));
    const refreshButton = ui.button({
      text: tr("action.refresh"),
      size: "small",
      onPress: view.Handler(() => refresh()),
    });

    if (s.state === "no-auth" || s.state !== "ok") {
      const loading = s.message === "loading...";
      return ui.col({ w: "full", gap: 10, px: 12, py: 10 }, [
        ui.col({ w: "full", gap: 8, px: 14, py: 12, fill: "surface-1", border: "border-weak", borderWidth: 1 }, [
          ui.row({ w: "full", justify: "between", align: "center", gap: 8 }, [
            ui.row({ gap: 8, align: "center" }, [
              ui.text(planName, { size: 18, weight: "semibold", color: "text-strong" }),
              hourglass,
            ]),
            refreshButton,
          ]),
          s.state === "no-auth"
            ? ui.text(tr("state.not_signed_in"), { size: 13, weight: "semibold", color: "status-warning" })
            : ui.text(loading ? tr("state.loading") : tr("state.unavailable"), {
                size: 13,
                weight: "semibold",
                color: loading ? subtle : "status-warning",
              }),
          ui.text(
            s.state === "no-auth" ? tr("state.login_hint") : truncate(rpcError || s.message || tr("state.no_details"), 160),
            { size: 11, color: subtle },
          ),
        ]),
      ]);
    }

    const h = health(s.usedFraction);
    const daysLeft = s.resetMs > 0 ? Math.max(0, Math.floor((s.resetMs - t) / 86_400_000)) : 0;
    const resetText = s.resetMs > 0 ? fmtDateTime(I18n, s.resetMs) : "—";
    const updatedText = s.fetchedAtMs > 0 ? fmtTime(I18n, s.fetchedAtMs) : "—";

    const headerCard = ui.col(
      { w: "full", gap: 12, px: 14, py: 12, fill: "surface-1", border: "border-weak", borderWidth: 1 },
      [
        ui.row({ w: "full", justify: "between", align: "center", gap: 8 }, [
          ui.row({ gap: 8, align: "center" }, [
            ui.text(planName, { size: 18, weight: "semibold", color: "text-strong" }),
            ui.badge({ text: tr("status.active"), variant: "success" }),
            hourglass,
          ]),
          refreshButton,
        ]),
        ui.row({ w: "full", gap: 20 }, [
          renderStat(tr("stats.remaining"), tr("stats.days", { days: daysLeft })),
          renderStat(tr("stats.resets"), resetText),
        ]),
      ],
    );

    const totalText = fmtNumber(I18n, s.monthlyCredits, 0);
    const quotaCard = ui.col(
      { w: "full", gap: 8, px: 14, py: 12, fill: "surface-1", border: "border-weak", borderWidth: 1 },
      [
        ui.row({ w: "full", justify: "between", align: "center", gap: 8 }, [
          ui.text(tr("quota.title"), { size: 14, weight: "semibold", color: "text-strong" }),
          ui.text(tr("quota.updated", { time: updatedText }), { size: 11, color: subtle }),
        ]),
        ui.row({ w: "full", justify: "between", align: "center", gap: 8 }, [
          ui.text(
            tr("quota.used_line", {
              used: fmtNumber(I18n, s.usedCredits, 1),
              total: totalText,
            }),
            { size: 20, weight: "semibold", color: "text-strong" },
          ),
          ui.text(fmtPct(I18n, s.usedFraction), { size: 16, weight: "semibold", color: h.color }),
        ]),
        ui.progressBar({ value: Math.min(100, Math.max(0, s.usedFraction * 100)), max: 100, tone: h.tone, height: 6 }),
        ui.row({ w: "full", justify: "between", align: "center" }, [
          ui.text(I18n.T("quota.range_start"), { size: 10, color: "text-weaker" }),
          ui.text(tr("quota.range_end", { total: totalText, percent: fmtPct(I18n, 1) }), {
            size: 10,
            color: "text-weaker",
          }),
        ]),
        ui.text(tr("quota.reset", { time: resetText }), { size: 11, color: subtle }),
      ],
    );

    const discountChildren: ReturnType<typeof ui.text>[] = [
      ui.text(tr("discounts.title"), { size: 14, weight: "semibold", color: "text-strong" }),
    ];

    if (s.discountsError) {
      discountChildren.push(
        ui.text(tr("discounts.unavailable", { error: truncate(s.discountsError, 100) }), {
          size: 11,
          color: "status-warning",
        }),
      );
    } else if (s.promos.length === 0) {
      discountChildren.push(ui.text(tr("discounts.none"), { size: 11, color: subtle }));
    } else {
      for (const promo of s.promos) {
        const at = fmtBoundary(I18n, tr, t, promo.nextChangeAtMs);
        const color = promo.active ? "status-success" : "status-danger";
        const when = promo.active
          ? tr("discounts.until", { time: at })
          : tr("discounts.in", { time: at });
        discountChildren.push(
          ui.col({ w: "full", gap: 2, px: 10, py: 8, fill: "surface-2", radius: 6 }, [
            ui.row({ w: "full", justify: "between", align: "center", gap: 8 }, [
              ui.text(`${promo.active ? "✓" : "✗"} ${promoLabel(promo.promo)}`, {
                size: 13,
                weight: "semibold",
                color,
              }),
              ui.text(`${promo.percent}%`, {
                size: 13,
                weight: "semibold",
                color: promo.active ? "status-success" : subtle,
              }),
            ]),
            ui.text(when, { size: 12, color: promo.active ? "status-success" : "text-weak" }),
            ui.text(I18n.List(promo.models), { size: 11, color: promo.active ? "text-base" : subtle }),
          ]),
        );
      }
    }

    const discountCard = ui.col(
      { w: "full", gap: 8, px: 14, py: 12, fill: "surface-1", border: "border-weak", borderWidth: 1 },
      discountChildren,
    );

    return ui.col({ w: "full", gap: 10, px: 12, py: 10 }, [headerCard, quotaCard, discountCard]);
  };

  const renderTitlebar = (t: number) => {
    const s = status;
    const spinning = busy || !!s?.refreshing;
    const planName = s ? tr(planKey(s.monthlyCredits)) : tr("app.title");
    // Hourglass at the very start of the titlebar; a fixed-width leading slot
    // keeps the plan name and other text from shifting while it appears.
    const lead = ui.box({ w: 16, align: "center" }, [
      ui.text(spinning ? REFRESH_ICON : " ", { size: 11, color: "status-warning" }),
    ]);
    const withLead = (label: string, color: "status-warning" | "text-weaker") =>
      ui.row({ gap: 4, align: "center" }, [lead, ui.text(label, { size: 11, color })]);

    if (!s) {
      return withLead(rpcError ? `${planName}: ${truncate(rpcError, 32)}` : `${planName} …`, rpcError ? "status-warning" : "text-weaker");
    }
    if (s.state === "no-auth") {
      return withLead(`${planName}: ${tr("state.not_signed_in")}`, "status-warning");
    }
    if (s.state !== "ok") {
      if (s.message === "loading...") return withLead(`${planName} …`, "text-weaker");
      return withLead(`${planName}: ${truncate(s.message || rpcError || tr("state.unavailable"), 36)}`, "status-warning");
    }

    const h = health(s.usedFraction);
    const promo = s.promos.find((p) => p.active) ?? s.promos[0];
    const baseLabel = `${planName} ${h.tone === "success" ? "●" : h.tone === "warning" ? "▲" : "■"} ${fmtPct(I18n, s.usedFraction)}`;
    const at = promo ? fmtBoundary(I18n, tr, t, promo.nextChangeAtMs) : "";
    const when = promo ? (promo.active ? tr("discounts.until", { time: at }) : tr("discounts.in", { time: at })) : "";
    return ui.row({ gap: 8, align: "center" }, [
      lead,
      ui.text(baseLabel, { size: 11, color: h.color }),
      promo
        ? ui.text(`${promo.active ? "✓" : "✗"} ${promoLabel(promo.promo)} (${when})`, {
            size: 11,
            color: promo.active ? "status-success" : "status-danger",
          })
        : null,
    ]);
  };

  // The server emits `rpc.alibaba-token-plan.updated` when a refresh starts
  // (refreshing: true) and finishes (new fetchedAtMs, refreshing: false), and
  // when a discount boundary timer fires. Accept newer snapshots only, so an
  // event from another plugin instance/location cannot overwrite this window's
  // state with an older or initial "loading..." snapshot. Every event outcome
  // goes to the GUI debug log.
  try {
    Server.OnEvent<any>("rpc.", { allServers: true }).Connect((event) => {
      const type = String(event?.type ?? "");
      if (!type.endsWith("alibaba-token-plan.updated")) return;
      const next = unwrapStatus(event?.data);
      const accepted = !!next && isNewerStatus(next, status);
      writeDebug(`event:${type}:${next?.state ?? "null"}:${accepted ? "accepted" : "ignored"}`);
      if (next && accepted) {
        status = next;
        rpcError = "";
        changed.Fire();
      }
    });
  } catch (err) {
    writeDebug(`event subscription failed: ${err instanceof Error ? err.message : String(err)}`);
  }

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
        () => renderCard(view, Date.now()),
      );
    },
  });

  ctx.AddSlot({
    id: "token-plan-sidebar",
    at: "sidebar.footer",
    order: 50,
    render: (view, _props) => {
      if (!status && !inflight) task.spawn(() => fetchStatus(true));
      return view.Memo(
        "alibaba-token-plan",
        `${changed.Version()}:${status?.fetchedAtMs ?? 0}:${status?.state ?? ""}`,
        () => renderCard(view, Date.now()),
      );
    },
  });

  // Always visible in the title bar, even when the session side panel is closed.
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
    run: () => refresh(),
  });

  // No polling and no ticking timers: the UI changes only when a refresh starts
  // or finishes, or when the server's discount-boundary timer emits `updated`.
});
