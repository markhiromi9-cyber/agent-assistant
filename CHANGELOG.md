# Changelog

## 1.2.0 — 2026-12-03

- Chat with models from the local Codex or Antigravity CLI. Automatic mode follows the open desktop client and prefers Codex when both are open.
- Choose an Antigravity model once and set its reasoning effort separately. Existing saved variants retain their effective effort after upgrading.

## 0.1.0 — 2026-12-01

- Initial 1:1 port of `codex-maid-widget` to **Google Antigravity** (`antigravity-maid-widget`).
- Added bespoke **Starcat Maid (星喵女仆)** virtual avatar with 4 built-in transparent PNG poses (`星喵-托腮`, `星喵-脆皮`, `星喵-探头`, `星喵-星夜`), matching lavender-violet UI themes, and multi-resolution app/tray icons.
- Implemented incremental local telemetry reader (`src/antigravity-data.cjs`) across Antigravity 2.0, Antigravity IDE, and Antigravity CLI transcripts (`transcript.jsonl`) for 5-hour rolling windows, weekly pools, today/week/last-turn token totals, and turn-completion alerts.
- Implemented Antigravity conversation reader & active conversation detector (`src/conversation-reader.cjs`, `src/active-conversation.cjs`) with real context window percentage, Git uncommitted count, and compaction count.
- Adapted Windows desktop process monitoring & window containment (`src/antigravity-identity.cjs`, `src/antigravity-desktop.cjs`, `src/antigravity-window.cjs`) for `Antigravity.exe` and `Antigravity IDE.exe`.
- Added native Antigravity Plugin (`plugins/antigravity-maid-widget/`) with `plugin.json`, loopback MCP server (`mcp.cjs`), lifecycle hooks (`hooks.json` + `hook-notify.cjs`), agent skill (`SKILL.md`), and one-click installer (`scripts/install-plugin.cjs`).
