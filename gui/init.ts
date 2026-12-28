import plugin from "@opencode/plugin";
import ui from "@opencode/ui";
import {
  fmtBoundary,
  fmtDateTime,
  fmtNumber,
  fmtPct,
  fmtTime,
  health,
  IDLE_LOGIN,
  isNewerStatus,
  planKey,
  truncate,
  unwrapLogin,
  unwrapLogout,
  unwrapStatus,
  type LoginInfo,
  type TokenPlanStatus,
} from "./format.ts";

const RPC_ID = "alibaba-token-plan";
const REFRESH_ICON = "⏳";

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const App = ctx.GetService("App");
  const I18n = ctx.GetService("I18n");
  const System = ctx.GetService("System");
  const Dialog = ctx.GetService("Dialog");
  const changed = ctx.CreateSignal();

  let status: TokenPlanStatus | null = null;
  let rpcError = "";
  let inflight = false;
  let busy = false;
  let lastForceAtMs = 0;
  let login: LoginInfo = { ...IDLE_LOGIN };
  let loginBusy = false;
  let loginInflight = false;
  let logoutBusy = false;
  let linkCopied = false;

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
        login: {
          state: login.state,
          message: login.message,
          hasUrl: Boolean(login.authUrl),
          busy: loginBusy,
          logoutBusy,
        },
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
            if (next.state === "ok") {
              login = { ...IDLE_LOGIN };
              linkCopied = false;
            }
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

  const openExternal = (url: string) => {
    try {
      System.OpenExternal(url);
    } catch {
      // opening the browser is best-effort; Copy link remains available
    }
  };

  const copyLink = (url: string) => {
    try {
      System.CopyText(url);
      linkCopied = true;
      changed.Fire();
    } catch {
      // clipboard failures must not break the panel
    }
  };

  const startLogin = () => {
    if (loginInflight) return;
    task.spawn(async () => {
      if (!Server.IsLive()) {
        rpcError = tr("state.server_not_live");
        writeDebug("login: server not live");
        changed.Fire();
        return;
      }
      loginInflight = true;
      loginBusy = true;
      linkCopied = false;
      changed.Fire();
      try {
        const response = await Server.RpcAsync<LoginInfo>(RPC_ID, "login", { openBrowser: false }, {});
        if (response.ok) {
          const next = unwrapLogin(response.json);
          if (next) {
            login = next;
            rpcError = "";
            if (next.state === "pending" && next.authUrl) openExternal(next.authUrl);
          } else {
            rpcError = tr("state.unexpected_rpc", { value: truncate(JSON.stringify(response.json ?? null), 80) });
          }
        } else {
          rpcError = response.error ?? `HTTP ${response.status}`;
        }
      } catch (err) {
        rpcError = err instanceof Error ? err.message : String(err);
      } finally {
        loginInflight = false;
        loginBusy = false;
        writeDebug("login");
        changed.Fire();
      }
    });
  };

  const cancelLogin = () => {
    task.spawn(async () => {
      try {
        const response = await Server.RpcAsync<{ ok: boolean }>(RPC_ID, "loginCancel", {}, {});
        if (response.ok) {
          login = { state: "error", authUrl: "", expiresAtMs: 0, message: "sign-in was cancelled" };
          linkCopied = false;
          changed.Fire();
        }
      } catch {
        // the login event from the server will report the outcome
      }
    });
  };

  const signOut = () => {
    if (logoutBusy) return;
    task.spawn(async () => {
      if (!Server.IsLive()) {
        rpcError = tr("state.server_not_live");
        writeDebug("logout: server not live");
        changed.Fire();
        return;
      }
      try {
        const confirmed = await Dialog.ConfirmAsync({
          title: tr("login.sign_out_title"),
          body: tr("login.sign_out_confirm"),
          confirmLabel: tr("action.sign_out"),
          cancelLabel: tr("action.cancel"),
          destructive: true,
        });
        if (!confirmed) return;
      } catch {
        return;
      }
      logoutBusy = true;
      changed.Fire();
      try {
        const response = await Server.RpcAsync<{ ok: boolean; message: string }>(RPC_ID, "logout", {}, {});
        if (response.ok) {
          const result = unwrapLogout(response.json);
          if (result?.ok) {
            login = { ...IDLE_LOGIN };
            linkCopied = false;
            rpcError = "";
          } else {
            rpcError = tr("login.sign_out_failed", {
              message: result?.message || response.error || "unknown error",
            });
          }
        } else {
          rpcError = response.error ?? `HTTP ${response.status}`;
        }
      } catch (err) {
        rpcError = err instanceof Error ? err.message : String(err);
      } finally {
        logoutBusy = false;
        writeDebug("logout");
        changed.Fire();
      }
    });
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
    const loginPendingControls = () =>
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.button({
          text: tr("action.open_browser"),
          size: "small",
          onPress: view.Handler(() => openExternal(login.authUrl)),
        }),
        ui.button({
          text: linkCopied ? tr("action.link_copied") : tr("action.copy_link"),
          size: "small",
          onPress: view.Handler(() => copyLink(login.authUrl)),
        }),
        ui.button({
          text: tr("action.cancel"),
          size: "small",
          onPress: view.Handler(() => cancelLogin()),
        }),
      ]);

    if (s.state !== "ok") {
      const loading = s.message === "loading...";
      const noAuth = s.state === "no-auth";
      const loginPending = login.state === "pending" && Boolean(login.authUrl);
      const children: any[] = [
        ui.row({ w: "full", justify: "between", align: "center", gap: 8 }, [
          ui.row({ gap: 8, align: "center" }, [
            ui.text(planName, { size: 18, weight: "semibold", color: "text-strong" }),
            hourglass,
          ]),
          // No quota to refresh without a login; only show the sign-in action.
          noAuth ? null : refreshButton,
        ]),
      ];
      if (noAuth) {
        children.push(
          ui.text(tr("state.not_signed_in"), { size: 13, weight: "semibold", color: "status-warning" }),
        );
        if (loginPending) {
          children.push(
            ui.text(tr("login.pending"), { size: 12, weight: "semibold", color: "text-strong" }),
            ui.text(tr("login.pending_hint"), { size: 11, color: subtle }),
            loginPendingControls(),
          );
        } else {
          children.push(
            ui.row({ w: "full", gap: 6, align: "center" }, [
              ui.button({
                text: loginBusy ? tr("action.signing_in") : tr("action.sign_in"),
                variant: "primary",
                size: "small",
                loading: loginBusy,
                onPress: view.Handler(() => startLogin()),
              }),
            ]),
          );
          if (login.state === "error" && login.message) {
            children.push(
              ui.text(tr("login.failed", { message: truncate(login.message, 140) }), {
                size: 11,
                color: "status-warning",
              }),
            );
          } else {
            children.push(ui.text(tr("state.login_hint"), { size: 11, color: subtle }));
          }
        }
      } else {
        children.push(
          ui.text(loading ? tr("state.loading") : tr("state.unavailable"), {
            size: 13,
            weight: "semibold",
            color: loading ? subtle : "status-warning",
          }),
          ui.text(truncate(rpcError || s.message || tr("state.no_details"), 160), { size: 11, color: subtle }),
        );
      }
      return ui.col({ w: "full", gap: 10, px: 12, py: 10 }, [
        ui.col(
          { w: "full", gap: 8, px: 14, py: 12, fill: "surface-1", border: "border-weak", borderWidth: 1 },
          children,
        ),
      ]);
    }

    const h = health(s.usedFraction);
    const daysLeft = s.resetMs > 0 ? Math.max(0, Math.floor((s.resetMs - t) / 86_400_000)) : 0;
    const resetText = s.resetMs > 0 ? fmtDateTime(I18n, s.resetMs) : "—";
    const updatedText = s.fetchedAtMs > 0 ? fmtTime(I18n, s.fetchedAtMs) : "—";

    const signOutButton = ui.button({
      text: tr("action.sign_out"),
      variant: "outline",
      size: "small",
      loading: logoutBusy,
      disabled: logoutBusy,
      onPress: view.Handler(() => signOut()),
    });

    const headerCard = ui.col(
      { w: "full", gap: 12, px: 14, py: 12, fill: "surface-1", border: "border-weak", borderWidth: 1 },
      [
        ui.row({ w: "full", justify: "between", align: "center", gap: 8 }, [
          ui.row({ gap: 8, align: "center" }, [
            ui.text(planName, { size: 18, weight: "semibold", color: "text-strong" }),
            ui.badge({ text: tr("status.active"), variant: "success" }),
            hourglass,
          ]),
          ui.row({ gap: 6, align: "center" }, [signOutButton, refreshButton]),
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
            ui.text(I18n.List(promo.models), {
              size: 11,
              color: promo.active ? "text-base" : subtle,
              w: "full",
              wrap: true,
            }),
          ]),
        );
      }
    }

    const discountCard = ui.col(
      { w: "full", gap: 8, px: 14, py: 12, fill: "surface-1", border: "border-weak", borderWidth: 1 },
      discountChildren,
    );

    const cards: any[] = [headerCard];
    if (login.state === "pending" && login.authUrl) {
      cards.push(
        ui.col({ w: "full", gap: 6, px: 14, py: 10, fill: "surface-1", border: "border-weak", borderWidth: 1 }, [
          ui.text(tr("login.pending"), { size: 12, weight: "semibold", color: "text-strong" }),
          ui.text(tr("login.pending_hint"), { size: 11, color: subtle }),
          loginPendingControls(),
        ]),
      );
    } else if (login.state === "error" && login.message) {
      cards.push(
        ui.col({ w: "full", gap: 4, px: 14, py: 10, fill: "surface-1", border: "border-weak", borderWidth: 1 }, [
          ui.text(tr("login.failed", { message: truncate(login.message, 160) }), {
            size: 11,
            color: "status-warning",
          }),
        ]),
      );
    }
    cards.push(quotaCard, discountCard);
    return ui.col({ w: "full", gap: 10, px: 12, py: 10 }, cards);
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
      if (type.endsWith("alibaba-token-plan.login")) {
        const next = unwrapLogin(event?.data);
        if (!next) return;
        const accept =
          next.state === "ok" ||
          (next.state === "pending" && Boolean(next.authUrl) && (loginBusy || login.state === "pending")) ||
          (next.state === "error" && (loginBusy || login.state === "pending"));
        writeDebug(`event:${type}:${next.state}:${accept ? "accepted" : "ignored"}`);
        if (accept) {
          login = next;
          if (next.state !== "pending") linkCopied = false;
          changed.Fire();
        }
        return;
      }
      if (!type.endsWith("alibaba-token-plan.updated")) return;
      const next = unwrapStatus(event?.data);
      const accepted = !!next && isNewerStatus(next, status);
      writeDebug(`event:${type}:${next?.state ?? "null"}:${accepted ? "accepted" : "ignored"}`);
      if (next && accepted) {
        status = next;
        rpcError = "";
        if (next.state === "ok") {
          login = { ...IDLE_LOGIN };
          linkCopied = false;
        }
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

  ctx.AddCommand({
    id: "sign-in",
    title: "Alibaba Token Plan: Sign in",
    run: () => startLogin(),
  });

  ctx.AddCommand({
    id: "sign-out",
    title: "Alibaba Token Plan: Sign out",
    run: () => signOut(),
  });

  // No polling and no ticking timers: the UI changes only when a refresh starts
  // or finishes, or when the server's discount-boundary timer emits `updated`.
});
