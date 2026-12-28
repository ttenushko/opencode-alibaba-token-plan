# Changelog

## v0.3.0

- Quota is now read in-process through `bailian-cli-core` (`zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage`) using the existing `~/.bailian` OAuth/config session, without spawning `bl`; new `quotaBackend` option (`auto` / `core` / `bl`, env `ALIBABA_TOKEN_PLAN_QUOTA_BACKEND`) keeps `bl` as an optional fallback.
- Built-in Alibaba Cloud OAuth sign-in and sign-out without Bailian CLI or `npx`: the server runs the OAuth PKCE flow in-process (loopback callback server, token/STS/Console-token exchange, `~/.bailian` session save), exposed as `login` / `loginCancel` / `logout` RPC methods and a `login` event. Sign-out revokes/removes the OAuth session and clears the legacy console token without touching model API keys or OpenAPI credentials.
- Desktop GUI: **Sign in** button when not signed in (Refresh hidden in that state), a pending card with Open browser / Copy link / Cancel, a **Sign out** button with confirmation when signed in, wrapped discount model lists, and localized en/ru strings. Adds `Alibaba Token Plan: Sign in` / `Sign out` commands.
- TUI: `Alibaba Token Plan: Sign in` / `Sign out` palette commands and `/token-plan-login` / `/token-plan-logout` slash commands (sign-out asks for confirmation).
- Tests and tooling: server plugin integration tests (fake `bl`, mocked page, RPC refresh/status/activity/login/logout), quota-source tests, login/logout flow tests, and pure GUI helper tests in `gui/format.ts` (43 tests total).

## v0.2.0

- Event-driven quota refresh: trailing 30-second debounce after the last model response instead of periodic `bl` polling; the Desktop GUI receives background refreshes via the RPC `updated` event.
- Discount state transitions are scheduled locally by the server and pushed via the RPC `updated` event.
- Refreshing state keeps the previous quota/discount values visible and prefixes the UI with `⏳`; no status polling fallbacks.
- Desktop GUI: theme-aware (OpenCode semantic tokens) Token Plan side panel, localized en/ru with localized number/date formatting, plan name in the titlebar, manual Refresh button, required two-decimal percentages, green `✓` / red `✗` discount state, boundary time on the second line, models always visible.
- TUI: localized en/ru, `✓`/`✗` discount indicators, no 1-second timer.
- Server debug log (`%TEMP%/opencode-alibaba-token-plan.log` on Windows) and GUI debug snapshot (`plugin-data/alibaba-token-plan-gui/gui-debug.json`).

## v0.1.0

- Initial public version: server RPC + `bl` quota reader, fail-closed discount parser, Chinese holiday-aware schedule, TUI sidebar/compact UI, Desktop GUI card/badge, en/ru catalogs added during development.
