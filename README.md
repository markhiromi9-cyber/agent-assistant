# Antigravity Maid Widget

**English** | [简体中文](README.zh-CN.md)

A lightweight, transparent desktop companion for **Google Antigravity** (Antigravity 2.0, Antigravity IDE, and Antigravity CLI), replicated 1:1 from [Feeesack/codex-maid-widget](https://github.com/Feeesack/codex-maid-widget) and featuring a bespoke **Starcat Maid (星喵女仆)** virtual avatar.

<img src="assets/icons/app-128.png" width="76" alt="Antigravity Maid Widget application icon">

## Screenshots

| Live Clock & Weather + Starcat Maid | Maid's Note Bubble | Settings & Character Library |
| --- | --- | --- |
| [<img src="docs/screenshots/widget-weather.png" width="240" alt="Starcat Maid desktop widget showing live clock and weather">](docs/screenshots/widget-weather.png) | [<img src="docs/screenshots/widget-phrase.png" width="240" alt="Starcat Maid custom phrase bubble">](docs/screenshots/widget-phrase.png) | [<img src="docs/screenshots/settings-appearance.png" width="260" alt="Settings window with Starcat Fragile character library">](docs/screenshots/settings-appearance.png) |

## Features

- **1:1 Desktop Companion Experience**: Transparent floating window with continuous breathing, paired press/release bounce animations, five selectable interaction sound presets, screen-midpoint mirror flipping, bottom-corner snapping, optional bottom-corner head peeking (independent bottom/side sliders), always-on-top, click-through, live opacity & scale previews, and bilingual (**简体中文 / English**) UI.
- **Starcat Fragile Avatar + Custom Character Library**:
  - Built-in transparent **星喵-脆皮** (*Starcat · Fragile*) sprite with matching pastel lavender-berry bubble palette and multi-size app/tray icons.
  - Supports multi-file import of custom PNG/WebP/GIF/JPG characters with automatic pixel-color theme matching.
- **Live Clock & Weather (Zero API Key)**:
  - Real-time ticking clock (`HH:MM:SS`) with localized date and weekday right inside the default bubble.
  - Live weather powered by **Open-Meteo** with automatic **MET Norway (`api.met.no`)** / **wttr.in** failover (completely free, no API key required): vector weather icons, current temperature (`°C` / `°F`), daily high/low range, humidity, feels-like temperature, and wind speed.
  - Supports both automatic IP geolocation and manual city search (Chinese or English city names in **Settings → General → Clock & Weather**) with local offline caching.
- **Local Antigravity Telemetry & Turn Alerts**:
  - Incrementally reads local transcripts across `~/.gemini/antigravity/brain`, `~/.gemini/antigravity-ide/brain`, and `~/.gemini/antigravity-cli/brain` (today / weekly / latest-turn token totals and real `input_tokens + cache_read_tokens` context window usage).
  - Plays a cheerful bounce + audio cue ("duang!") whenever a new turn completes.
- **Conversation Inspector**:
  - Auto-detects the active conversation (via Antigravity hooks or latest transcript) or lets you manually pick from up to 30 recent local conversations.
  - Displays project/workspace name, real context window usage, Git uncommitted file count, and recorded compaction count.
- **Window & Desktop Integration**:
  - Optional **Launch with Antigravity** (Windows background helper) and **Stay inside the Antigravity window** (follows Antigravity Desktop / IDE bounds and minimize/restore state).
- **Native Antigravity Plugin (MCP + Lifecycle Hooks + Skill)**:
  - Ships in `plugins/antigravity-maid-widget/` with `plugin.json`, `mcp_config.json`, `hooks.json` (`SessionStart`, `PreInvocation`, `PostInvocation`, `Stop`), and `skills/antigravity-maid/SKILL.md`.
  - Loopback-only control server (`127.0.0.1` + per-session random Bearer token in `~/.antigravity-maid-widget/control.json`).
- **Configurable Bubble Pages & Optional Companion Chat**:
  - Reorder, hide, and star any of the 6 core bubble pages (**Clock & Weather**, **Conversation**, **Today**, **This Week**, **Latest Turn**, **Maid's Note**) via drag-and-drop (SortableJS) or keyboard.
  - Includes the optional Companion Chat & Memory manager (`chat-page.html`) supporting both `agy` CLI and Google AI Studio `GEMINI_API_KEY`.

## Quick Start

Requires **Node.js 22+** (Windows or macOS).

```bash
git clone https://github.com/markhiromi9-cyber/antigravity-maid-widget.git
cd antigravity-maid-widget
npm install
npm start
```

Preview with synthetic demo data:

```bash
npm run demo
```

On Windows, you can also double-click `start.cmd` after running `npm install`.

### Install the Native Antigravity Plugin (MCP + Hooks)

```bash
npm run install:plugin
```

(Or double-click `install-plugin.cmd` on Windows.)

This installs the bundle into `~/.gemini/config/plugins/antigravity-maid-widget/`, enabling:
1. Instant turn-completion "duang!" notifications via `Stop` hook
2. Real-time active conversation & workspace sync for the Conversation bubble page
3. MCP tools `get_widget_status` and `control_widget` inside Antigravity

To uninstall the plugin later:

```bash
node scripts/install-plugin.cjs --uninstall
```

## Controls & Shortcuts

| Action | Control |
| --- | --- |
| Move | Drag the character or bubble |
| Refresh | Click the bubble or refresh button |
| Switch bubble page | Previous / next arrows |
| Bounce / interact | Click the character or heart; press `Q` or `Space` while focused |
| Settings | Gear icon, right-click, or tray menu |
| Show / hide | `Ctrl+Alt+M` |
| Bounce | `Ctrl+Alt+Q` |
| Toggle click-through | `Ctrl+Alt+Shift+M` |

## Testing & Building

```bash
npm test          # Run unit tests (antigravity data, conversation reader, hooks, MCP, library, settings)
npm run probe     # Inspect live local Antigravity transcript telemetry in terminal
npm run smoke     # Headless Electron smoke test for widget and settings UI
npm run icons     # Re-render all PNG & Windows ICO sizes from assets/app-icon-master.png
npm run build     # Package Windows x64 portable app into release/
```

## Privacy & Data Scope

- Weather queries use free, keyless public weather endpoints (`open-meteo.com`, `api.met.no`, `wttr.in`) and optional IP geolocation (`ipwho.is` / `get.geojs.io`) only when no custom city is configured.
- Local usage telemetry is read exclusively from `~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl` and `~/.antigravity-maid-widget/hook-state.json`.
- Prompt text is never retained in usage totals; credentials and auth tokens are never read.
- Settings, weather cache, imported characters, and runtime control files live in `~/.antigravity-maid-widget` (override via `ANTIGRAVITY_MAID_HOME`).

## Acknowledgements & License

- Built as a 1:1 Antigravity adaptation of **[Feeesack/codex-maid-widget](https://github.com/Feeesack/codex-maid-widget)** (MIT License). See [LICENSE](LICENSE) and [NOTICE](NOTICE).
- UI icons from [Hugeicons](https://github.com/hugeicons/hugeicons) (MIT), animations from [Motion](https://github.com/motiondivision/motion) (MIT), drag-sorting from [SortableJS](https://github.com/SortableJS/Sortable) (MIT), and audio samples from [Kenney](https://kenney.nl/assets/interface-sounds) (CC0).
- See [ARTWORK_LICENSE.md](ARTWORK_LICENSE.md) for character artwork notes.
- Community project, unaffiliated with Google.
