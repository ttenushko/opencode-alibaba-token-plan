# opencode-alibaba-token-plan

An [OpenCode v2](https://opencode.ai/docs/) plugin for **Alibaba Cloud Model Studio Token Plan (Personal Edition)**. It shows your monthly quota usage and the live discount windows for the models in the OpenCode Desktop GUI, TUI sidebar, and home footer — with built-in Alibaba Cloud sign-in/sign-out and no Python, bash, or Bailian CLI required.

## Features

- **Quota usage**: used/total Credits, percentage, a progress bar, and the quota reset time in your local timezone.
- **Built-in Alibaba Cloud sign-in and sign-out**: no Bailian CLI or `npx` required. When not signed in, the Desktop panel shows a **Sign in** button (and command palette command `Alibaba Token Plan: Sign in`); when signed in, its header has **Sign out** with a confirmation dialog. The TUI exposes both actions via the command palette (`Alibaba Token Plan: Sign in` / `Sign out`) or slash `/token-plan-login` / `/token-plan-logout`. The server runs the OAuth PKCE flow in-process (random loopback callback port, browser authorization, token/STS/Console-token exchange) and saves the session in the standard `~/.bailian` format, so it can be shared with `bl` if you also use it. Sign-out revokes/removes the OAuth session and clears the legacy console token (model API keys and OpenAPI credentials are left untouched).
- **Discount windows**: parses the official Token Plan page for `Limited-time ... discount` blocks (`night`, `off-peak`, and generic daily windows), groups models by promotion, and shows:
  - a green `✓` before an active promotion and a red `✗` before an inactive one; in the panel the first line is `✓ ночной` + `60%`, the second line is the local boundary time (`до 03:00` / `с 17:00`, English `until` / `from`), and the models are listed below (always visible);
  - if the boundary is more than 24 h away, a short weekday is added (`до пн 09:00`); the compact titlebar keeps the inline form `✓ ночной (до 03:00)`;
  - no countdown or per-minute UI refresh; the server's transition timer emits an event exactly when the state flips.
- **Transition timer**: the server schedules a local timer for the next discount boundary (end of night, start of peak, midnight on a Chinese holiday, etc.) and emits an `updated` event exactly when the state flips — no extra quota call or page fetch is needed for that. The Desktop panel and TUI update immediately from the event.
- **Chinese public holidays**: built in via [`chinese-days`](https://www.npmjs.com/package/chinese-days). For the off-peak promotion, weekends (including makeup workdays) and Chinese public holidays are treated as off-peak all day, matching the official rules.
- **Fail-closed discount parser**: if Alibaba changes the page structure, the plugin shows `discounts: unavailable` instead of stale or partial data. The parser is tested against the current page wording.
- **Event-driven refresh**: the server hooks `session.hook("http.response")` and refreshes quota only after model responses. Trailing debounce is **30 seconds**: every response restarts the timer, so a burst of responses/tool steps produces one quota read 30 seconds after the last response. Discounts are refreshed only when stale (default 6 h). If the hook is unavailable in an older OpenCode build, the plugin falls back to the activity-gated polling mode.
- **Updating indicator, no flicker**: while a refresh is running, the previous quota and discount values stay on screen and an `⏳` indicator is prefixed to the titlebar text (`⏳ Standard Plan ● 3.42% …`), the panel/card title (`⏳ Standard Plan`) and the TUI panel/compact line. A server reload/`loading...` snapshot never overwrites the last good value in Desktop.
- **Activity fallback**: TUI keypress/paste/focus still sends `activity`; it triggers a refresh only when cached quota is missing or older than `activityRefreshSeconds` (default 300 s). Discounts are loaded only after a successful quota read; if the session is missing or not signed in, the quota shows an error and discounts show `quota unavailable`.
- **Compact home footer**: on the OpenCode home screen the plugin also renders a one-line summary (`● 9.12% | night ON 2h14m`).
- **OpenCode Desktop GUI**: adds a **Token Plan** tab in the session's right side panel (open it from the `+` menu next to the Context tab), a compact card in the app sidebar footer when that sidebar is visible, and the titlebar badge. The panel follows the OpenCode theme via semantic color tokens and is localized (`gui/locales/en.json`, `gui/locales/ru.json`; follows the OpenCode interface language). It shows the plan name (derived from `monthlyCredits`), an Active badge, remaining days, reset time, used/total Credits with a progress bar, updated time, and compact discount rows (boundary time on the second line, models always visible) with a manual Refresh button. Start Time and Auto-Renewal are intentionally not shown because the quota payload does not expose them. It uses the Desktop GUI plugin API (contract `1.22`, `server-rpc` capability) and asks Desktop for permission before running.
- **No Python, no bash, no CLI**: everything is TypeScript/TSX and runs inside OpenCode. Sign-in and quota reads happen in-process through [`bailian-cli-core`](https://www.npmjs.com/package/bailian-cli-core) (the same OAuth app/console API that `bl` uses) using `~/.bailian`; the `bl` executable is only an optional fallback. Access tokens and STS credentials are short-lived and refreshed automatically by `bailian-cli-core`; a new browser sign-in is only needed if the refresh token expires or is revoked.

## Requirements

- OpenCode v2 (tested with the OpenCode 2.6.7 plugin/runtime API).
- Node.js 22+ for local development/tests.
- A browser for the built-in sign-in (the OAuth callback listens on `127.0.0.1` on a random port). No Bailian CLI installation is needed: the plugin dependencies include `bailian-cli-core`, which handles OAuth, token renewal, and quota reads. If you already have a session in `~/.bailian/config.json` (from `bl auth login --oauth --console-site international` or `bl auth login --console`), the plugin reuses it as-is and you do not need to sign in again. To force the legacy `bl` executable path for quota reads, set `quotaBackend: "bl"` (or `ALIBABA_TOKEN_PLAN_QUOTA_BACKEND=bl`) and make sure `bl --version` works in OpenCode's environment.

## Installation

The package is not published to npm yet. Clone it and install its dependencies:

```sh
git clone https://github.com/ttenushko/opencode-alibaba-token-plan.git
cd opencode-alibaba-token-plan
npm install
```

Then register the local plugin directory in your global `~/.config/opencode/opencode.json` (or project `opencode.json`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-alibaba-token-plan",
      "options": {
        "monthlyCredits": 80000
      }
    },
    // Desktop GUI part. Needed for a bare local checkout because OpenCode does not
    // resolve a local package's own ./gui-experimental export; an npm install uses
    // the single entry above.
    "/absolute/path/to/opencode-alibaba-token-plan/gui"
  ]
}
```

On Windows the config path is `%USERPROFILE%\.config\opencode\opencode.json` (or `opencode.jsonc`).

Restart is not required for config changes; use `/reload` in the TUI (or `opencode reload` / the bundled `opencode-cli reload`) if the plugin does not appear immediately. The TUI sidebar panel is added to `sidebar.content`; the compact summary is added to the home footer. In OpenCode Desktop, enable the plugin when the app lists its requested `server-rpc` capability; the card appears in the session sidebar footer.

## Configuration

Options can be set in the `options` object of the plugin entry or via environment variables (options win over env):

| Option | Environment variable | Default | Description |
|---|---|---|---|
| `monthlyCredits` | `ALIBABA_TOKEN_PLAN_MONTHLY_CREDITS` (legacy: `TOKEN_PLAN_MONTHLY_CREDITS`) | `80000` | Monthly plan quota in Credits, used as the denominator for used/remaining Credits. Plan totals: Lite `20000`, Essential `45000`, Standard `80000`, Pro `200000`. |
| `quotaBackend` | `ALIBABA_TOKEN_PLAN_QUOTA_BACKEND` | `auto` | `auto`: in-process `bailian-cli-core` first, fall back to `bl` only if the core backend is unavailable (not on `no-auth`); `core`: only the in-process backend; `bl`: only the external `bl` executable. |
| `consoleSite` | `ALIBABA_TOKEN_PLAN_CONSOLE_SITE` | `international` | Console site used for the quota request. Use `international` for the Singapore region. |
| `discountUrl` | `ALIBABA_TOKEN_PLAN_DISCOUNT_URL` | official overview page | Page parsed for discount windows. |
| `quotaRefreshSeconds` | — | `60` | Minimum interval between quota queries in the legacy fallback mode (used only when the model-response hook cannot be registered). |
| `discountRefreshHours` | — | `6` | Minimum interval between official-page fetches (only after a successful quota read). |
| `activityTtlSeconds` | `ALIBABA_TOKEN_PLAN_ACTIVITY_TTL_SECONDS` (legacy: `TOKEN_PLAN_ACTIVITY_TTL_S`) | `300` | How long after the last TUI activity the legacy fallback polling mode is allowed to query. |
| `activityRefreshSeconds` | `ALIBABA_TOKEN_PLAN_ACTIVITY_REFRESH_SECONDS` | `300` | On TUI activity, refresh quota only if cached quota is older than this (initial load always refreshes). |
| `responseDebounceSeconds` | `ALIBABA_TOKEN_PLAN_RESPONSE_DEBOUNCE_SECONDS` | `30` | Trailing debounce after a model response before quota is refreshed. |
| `locale` | `ALIBABA_TOKEN_PLAN_LOCALE` (fallback: `LC_ALL`, `LANG`) | auto (`en` unless `ru*`) | TUI language, `en` or `ru`. The Desktop GUI follows the OpenCode interface language automatically via its `locales/en.json` and `locales/ru.json` catalogs. |

`ALIBABA_TOKEN_PLAN_BL_BIN` overrides the `bl` executable path (useful for custom installs or tests). `BAILIAN_CONFIG_DIR` (honored by `bailian-cli-core` and `bl`) relocates the `~/.bailian` directory.

## How it works

- **Server part** (`src/index.ts`, `@opencode/plugin`): registers the `alibaba-token-plan` RPC contract (`status`, `refresh`, `activity`, `login`, `loginCancel`, `logout`), resolves quota through `src/core/fetch-quota.ts` (by default calling the console API `zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage` in-process via `bailian-cli-core` using `~/.bailian/config.json`; optional fallback spawns `bl usage token-plan --console-site <site> --output json`), and registers `session.hook("http.response")`.
- **Sign-in / sign-out flow** (`src/core/login.ts`): binds a temporary loopback HTTP server on `127.0.0.1:<random>/oauth/callback`, builds the Alibaba Cloud OAuth URL with PKCE (`state` + `S256` code challenge), exchanges the authorization code for OAuth tokens and STS credentials, mints/validates the Console token, and saves the session via `bailian-cli-core`'s `makeAuthStore(...).loginAliyun(...)`. The pending flow is exposed through the `login` RPC/event (`authUrl`, `expiresAtMs`, `state`), can be cancelled with `loginCancel`, times out after 15 minutes, and triggers a quota refresh when it succeeds. Callback responses use `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and a restrictive CSP; tokens are never written to the debug log. `logout` cancels any pending login, calls `bailian-cli-core`'s `logout("aliyun")` + `logout("console")` (revoking the refresh token when reachable and deleting the secret-store session), then refreshes quota to `no-auth`. Every model response resets a trailing debounce timer (default 30 s); when it fires, quota is refreshed. Discounts are fetched at most once per `discountRefreshHours` and only after a successful quota read. A refresh sets `refreshing: true` while keeping previous values; on activity, quota is refreshed only if missing or older than `activityRefreshSeconds`. If the hook cannot be registered, a 5 s activity-gated fallback ticker is used. It emits an `updated` RPC event when a refresh starts and finishes.
- **TUI part** (`src/tui.tsx`, `@opencode/plugin/tui`): sends the `activity` RPC on setup and on keypress/paste/focus (throttled to 15 s), reads `status` once on setup, then updates only from the RPC events (`updated`, `login`); there are no polling or ticking timers. Registers the `Alibaba Token Plan: Sign in` / `Sign out` commands in the command palette and `/token-plan-login` / `/token-plan-logout` slash commands (sign-out asks for confirmation); when not signed in it shows a localized hint and any sign-in error. Its strings are localized to English/Russian via `src/core/i18n.ts` (option `locale` or `ALIBABA_TOKEN_PLAN_LOCALE` / `LANG`).
- **Desktop GUI** (`gui/init.ts`): refreshes once on mount and by the `Alibaba Token Plan: Refresh` command, then updates only from the RPC events (`updated`, `login`) (ignoring stale/initial snapshots from other locations). When not signed in, the panel shows **Sign in** (no Refresh button), then **Open browser / Copy link / Cancel** while waiting for authorization; when signed in, the header has **Sign out** with a confirmation dialog. The panel does not show countdowns. There is no periodic status polling and no ticking UI timer; the GUI does not call `bl` itself.
- **Discount parser** (`src/core/discounts.ts`): converts the help-page HTML to plain text, parses `night`, `off-peak`, and generic `Between HH:MM and HH:MM (UTC±N), <models> enjoy N% off` blocks, and validates model lists, offsets, and peak ranges. Unknown or malformed blocks invalidate the whole list.
- **Schedules** (`src/core/schedule.ts`): evaluates active windows in the rule's UTC offset, applies Chinese public holiday rules from `chinese-days`, and finds the next transition by scanning future local midnights and window boundaries.

## Chinese holidays

Official rule for the off-peak promotion: peak hours are 09:00–12:00 and 14:00–18:00 Monday–Friday (UTC+8); all other times are off-peak, and weekends (including makeup workdays) and Chinese public holidays are off-peak all day.

The plugin implements this as:

- Saturday/Sunday → off-peak all day (even if `chinese-days` marks the day as a makeup workday).
- Monday–Friday → if `chinese-days` says the date is a non-working public holiday, off-peak all day; otherwise the weekday windows apply.

`chinese-days` currently contains holiday data through 2026; update the dependency when newer data is released, otherwise holidays in later years will be treated as regular weekdays. Regular weekends still work for any year.

## Known limitations

- The simplified `bl usage token-plan` JSON exposes only the used fraction and reset time, so the plugin uses `monthlyCredits` as the denominator (default 80,000 Credits, Standard). The raw console response also contains `per1MonthTotalCredits` / `per1MonthUsedCredits`; the in-process backend currently keeps the configured `monthlyCredits` so totals remain predictable.
- `bailian-cli-core` is an internal package of Bailian CLI, not a stable public SDK: it is pinned to an exact version (`2.28.0`) and may need updating if Alibaba changes the console API or OAuth config format. If a future pinned version cannot load or parse the session, `quotaBackend: "auto"` falls back to a newer `bl` executable if present.
- Built-in sign-in uses the same public OAuth `client_id` and internal scope (`openid /internal/bailian/cli`) as Bailian CLI. Alibaba could change or restrict that OAuth app/scope; in that case sign in with an updated Bailian CLI (`npx bailian-cli auth login ...`) and the plugin will reuse the resulting `~/.bailian` session. The browser must be able to reach the loopback callback URL (`http://127.0.0.1:<port>/oauth/callback`); if not (e.g. remote/containerized OpenCode with a browser elsewhere), use the CLI login instead. Access tokens/STS expire quickly and are refreshed automatically; the refresh token is long-lived but can be revoked, in which case the panel shows **Sign in** again.
- Discount parsing is intentionally fail-closed and depends on the English help-page wording. If Alibaba changes the text, the plugin shows `discounts: unavailable` until the parser is updated.
- Only public holidays and weekends are considered; special one-off Alibaba promotions outside the parsed patterns are not shown.
- Prices per model and free-quota annotations from the console are not shown yet.
- The Desktop GUI part uses the experimental GUI plugin API (contract `1.22`); it currently adds a compact card to `sidebar.footer` rather than a full standalone panel. A bare local checkout needs the extra `gui` plugin entry shown above; the single-package `./gui-experimental` export is intended for the npm-published package.
- Quota is queried by the server after model responses (trailing 30-second debounce), on initial load, on explicit refresh, or on activity when the cached quota is stale. There is no background daemon and no query while OpenCode is closed.
- If OpenCode cannot register the `http.response` hook, the plugin falls back to the original activity-gated 60 s polling mode.
- Because of the 30-second trailing debounce, the quota shown in the UI may lag behind the very latest model call until 30 seconds have passed without new responses; Alibaba's billing settlement may add a little more delay.

## Development

```sh
npm install
npm run typecheck
npm test
```

Project layout:

```text
gui/
  plugin.toml       Desktop GUI manifest (contract 1.22, server-rpc)
  init.ts           Desktop Token Plan panel, sidebar footer, titlebar badge (RPC client)
  format.ts         pure GUI formatting/status helpers (tested)
  locales/en.json   English Desktop catalog
  locales/ru.json   Russian Desktop catalog
  tsconfig.json     GUI-specific typecheck config
src/
  index.ts          server plugin (RPC, quota refresh, login manager, hook/debounce, timers, caching)
  tui.tsx           TUI plugin (sidebar + compact footer + sign-in command)
  rpc.ts            typed RPC contract and JSON schemas
  core/
    quota.ts        quota result types, response mapping, initial status
    bailian-core.ts primary backend: in-process bailian-cli-core console call
    bl.ts           fallback backend: bl executable bridge
    fetch-quota.ts  backend selection (auto/core/bl) and fallback policy
    login.ts        in-process Alibaba Cloud OAuth PKCE login/logout (callback server + session save/clear)
    discounts.ts    help-page HTML parser (fail-closed)
    schedule.ts     schedule evaluation + Chinese holidays + next transition
    i18n.ts         TUI/server en/ru dictionary and locale detection
    types.ts        shared types
tests/
  discounts.test.ts    parser tests
  schedule.test.ts     timezone/holiday/transition tests
  gui-format.test.ts   percent/date/boundary/unwrap/staleness/plan/health/login helpers
  quota-source.test.ts quota mapping + auto/core/bl backend selection
  login.test.ts        OAuth profile defaults, callback server, code exchange, cancel/timeout/errors
  server.test.ts       plugin integration: fake bl + mocked page, RPC refresh/status/activity/login,
                       keep-previous-values while refreshing, hook trailing debounce, fail-closed cases
```

## Git workflow

- `develop` is the integration branch: all day-to-day development goes there (and it is the default branch).
- `master` holds verified releases only. After checks pass (`npm run typecheck`, `npm test`, manual verification in OpenCode), `develop` is merged into `master` and the release is tagged with a version (`vX.Y.Z`).

## License

MIT
