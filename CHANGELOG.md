# Changelog

## Unreleased

- Built-in Alibaba Cloud OAuth sign-in without Bailian CLI: the server runs the OAuth PKCE flow in-process (loopback callback server, token/STS/Console-token exchange, `~/.bailian` session save), exposed as `login`/`loginCancel` RPC + `login` event. Desktop GUI shows Sign in / Open browser / Copy link / Cancel when not signed in (no Refresh button in that state) and adds the `Alibaba Token Plan: Sign in` command; TUI adds the `Alibaba Token Plan: Sign in` palette command and `/token-plan-login` slash command. Added login flow and helper tests.
- Added sign-out: `logout` RPC and `logoutAliyun` helper revoke/remove the OAuth session and clear the legacy console token (leaving API keys and OpenAPI credentials intact), then refresh quota to `no-auth`. Desktop GUI header has a **Sign out** button with a confirmation dialog; TUI adds `Alibaba Token Plan: Sign out` / `/token-plan-logout` with confirmation. Fixed discount model lists to wrap inside the card.
- Quota can now be read in-process through `bailian-cli-core` (`zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage`) using the existing `~/.bailian` OAuth/config session, without spawning `bl`; `quotaBackend` (`auto` / `core` / `bl`) selects the backend, with `bl` kept as an optional fallback. Added quota-source unit tests and shared quota mapping helpers.
- Added server plugin integration tests (fake `bl`, mocked help page): refresh/status/activity, preserved values while refreshing, 30 s trailing-debounce reset, no-auth and page-failure fail-closed behavior.
- Extracted Desktop GUI pure helpers into `gui/format.ts` and added unit tests (two-decimal percentages, locale separators, boundary weekday logic, RPC envelope unwrap, stale-event guard, plan tiers, health thresholds).
- Fixed `gui/init.ts` to import the shared format helpers (typecheck again covers all GUI files).

## v0.2.0

- Event-driven quota refresh: trailing 30-second debounce after the last model response instead of periodic `bl` polling; the Desktop GUI receives background refreshes via the RPC `updated` event.
- Discount state transitions are scheduled locally by the server and pushed via the RPC `updated` event.
- Refreshing state keeps the previous quota/discount values visible and prefixes the UI with `⏳`; no status polling fallbacks.
- Desktop GUI: theme-aware (OpenCode semantic tokens) Token Plan side panel, localized en/ru with localized number/date formatting, plan name in the titlebar, manual Refresh button, required two-decimal percentages, green `✓` / red `✗` discount state, boundary time on the second line, models always visible.
- TUI: localized en/ru, `✓`/`✗` discount indicators, no 1-second timer.
- Server debug log (`%TEMP%/opencode-alibaba-token-plan.log` on Windows) and GUI debug snapshot (`plugin-data/alibaba-token-plan-gui/gui-debug.json`).

## v0.1.0

- Initial public version: server RPC + `bl` quota reader, fail-closed discount parser, Chinese holiday-aware schedule, TUI sidebar/compact UI, Desktop GUI card/badge, en/ru catalogs added during development.
