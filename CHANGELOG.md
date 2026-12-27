# Changelog

## Unreleased

- Lower default model-response debounce from 60 s to 30 s (`responseDebounceSeconds`).

## v0.2.0

- Event-driven quota refresh: trailing 1-minute debounce after the last model response instead of periodic `bl` polling.
- Discount state transitions are scheduled locally by the server and pushed via the RPC `updated` event.
- Refreshing state keeps the previous quota/discount values visible and prefixes the UI with `⏳`; no status polling fallbacks.
- Desktop GUI: theme-aware (OpenCode semantic tokens) Token Plan side panel, localized en/ru with localized number/date formatting, plan name in the titlebar, manual Refresh button, required two-decimal percentages, green `✓` / red `✗` discount state, boundary time on the second line, models always visible.
- TUI: localized en/ru, `✓`/`✗` discount indicators, no 1-second timer.
- Server debug log (`%TEMP%/opencode-alibaba-token-plan.log` on Windows) and GUI debug snapshot (`plugin-data/alibaba-token-plan-gui/gui-debug.json`).

## v0.1.0

- Initial public version: server RPC + `bl` quota reader, fail-closed discount parser, Chinese holiday-aware schedule, TUI sidebar/compact UI, Desktop GUI card/badge, en/ru catalogs added during development.
