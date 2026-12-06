# Agent Assistant (Agent 助手)

**English** | [简体中文](README.zh-CN.md)

Choose a Codex or Antigravity model in Chat Settings, then select its reasoning effort. Automatic mode follows the open client and prefers Codex when both are open. [Download the latest Windows app and plugin](https://github.com/markhiromi9-cyber/agent-assistant/releases/latest)

A lightweight, transparent desktop companion for **Google Antigravity** (Antigravity 2.0, Antigravity IDE, and Antigravity CLI), replicated 1:1 from [Feeesack/codex-maid-widget](https://github.com/Feeesack/codex-maid-widget) and featuring two bespoke built-in anime avatars (**Starcat · Fragile 星喵-脆皮** & **Silver Dragon Maid 银龙女仆**), each with a custom 4-frame walking cycle and matching bubble palette.

<img src="assets/icons/app-128.png" width="76" alt="Agent Assistant application icon">

## Screenshots

| 640×188 Floating Karaoke Stage + 12-Band Spectrum · Starcat (`v2.0.0`) | 640×188 Floating Karaoke Stage + 12-Band Spectrum · Silver Dragon Maid (`v2.0.0`) |
| --- | --- |
| [<img src="docs/screenshots/lyrics-stage.png" width="405" alt="Spacious 640x188 unscaled floating starry neon artistic karaoke bubble with smooth feathered progressive reveal and 12-band WASAPI FFT live audio spectrum">](docs/screenshots/lyrics-stage.png) | [<img src="docs/screenshots/lyrics-stage-dragon.png" width="405" alt="Spacious 640x188 unscaled floating moonlit sapphire calligraphic karaoke bubble with 12-band live audio spectrum for Silver Dragon Maid">](docs/screenshots/lyrics-stage-dragon.png) |

| Desk Helper · Music + 12-Band Spectrum (`v2.0.0`) | Starcat · Live Clock & Weather | Expressive Laser Pounce (`v0.10.0`) | Screen OCR, Translate & Color Swatches (`v2.0.0`) |
| --- | --- | --- | --- |
| [<img src="docs/screenshots/widget-music.png" width="195" alt="Desk Helper Music tab with live 12-band WASAPI FFT equalizer spectrum and Starcat wearing headphones">](docs/screenshots/widget-music.png) | [<img src="docs/screenshots/widget-weather.png" width="195" alt="Agent Assistant desktop widget showing live clock and weather">](docs/screenshots/widget-weather.png) | [<img src="docs/screenshots/widget-pounce.png" width="195" alt="Bespoke mid-air forward pounce sprite with shockwave ring when catching the red laser dot">](docs/screenshots/widget-pounce.png) | [<img src="docs/screenshots/widget-ocr.png" width="195" alt="Windows native offline screen region OCR, fast translation, and Ctrl+Alt+C screen color picker swatches">](docs/screenshots/widget-ocr.png) |

| Silver Dragon Maid · Karaoke (`v1.4.0`) | Efficiency Tools: Clipboard (`v0.10.0`) | Efficiency Tools: Typing KPM (`v0.10.0`) | Desk Helper (CPU/RAM · Music · Noise · Todo) |
| --- | --- | --- | --- |
| [<img src="docs/screenshots/widget-dragon-music.png" width="195" alt="Silver Dragon Maid wearing gothic headphones with celestial calligraphic progressive lyrics bubble">](docs/screenshots/widget-dragon-music.png) | [<img src="docs/screenshots/widget-clipboard.png" width="195" alt="Privacy-first Clipboard History Manager with pin and one-click copy-back">](docs/screenshots/widget-clipboard.png) | [<img src="docs/screenshots/widget-typing.png" width="195" alt="Anonymous Typing Rhythm KPM sparkline tracker with BongoCat-style bounce">](docs/screenshots/widget-typing.png) | [<img src="docs/screenshots/widget-desk.png" width="195" alt="Desk Helper showing live CPU/RAM vitals, music controls, ambient white noise, and quick todo">](docs/screenshots/widget-desk.png) |

## Features

- **🌍 `v2.1.0` Universal Multi-Language Lyrics Engine & `🔍` Manual Lyrics Switcher (Hardened via 12-Finding Codex Adversarial Review)**:
  - **5-Provider Federated Resolution (NetEase + KuGou KRC + QQ Music + LRCLIB + Lyrics.ovh)**: Added **QQ Music** (synced LRC + native Chinese translations) and **Lyrics.ovh** plain fallback; raised LRCLIB search streaming budget to 2 MiB (fixing silent truncation on popular/long tracks like *Une vie à t'aimer*), added `?q=` fuzzy full-text fallback, and added Enhanced LRC `<mm:ss.xx>` word-timestamp parsing.
  - **Universal Script Folding & Messy Metadata Parsing**: Handles French (`à/é/ç/œ/’`), German (`ü/ß`), Spanish, Portuguese, Italian, Russian (`ё→е`), Arabic (tashkeel/alef normalization), Thai, Vietnamese, Japanese (kana folding), Korean, and Trad/Simp Chinese — parsing YouTube `- Topic` channels, franchise/OST prefixes (`Clair Obscur: Expedition 33 - Une vie à t'aimer`), Spotify `Remastered` suffixes, Bilibili `【Franchise】Title / Alt Subtitles`, parenthetical original titles, NetEase `tns/alia` aliases, and cross-script/alias artist matching (`李知恩` ↔ `IU`, `방탄소년단 (BTS)` ↔ `BTS`).
  - **Independent Duration Edition Gate & Complete Multilingual Translation**: Separates short cuts (`169s`) from full soundtracks (`660s`) so mismatched timestamps are never injected; detects French, German, Spanish, Portuguese, Italian, Russian, Arabic, Thai, Vietnamese, and unknown Latin scripts (`und`) accurately so English & bilingual translation work for every song and fill any gaps in partial native translations.
  - **🔍 Manual Lyrics Search & Persistent Per-Recording Override (`lyrics-overrides.json`)**: Click `🔍` on the floating lyrics stage or lyrics page to search NetEase, KuGou, QQ Music, and LRCLIB side-by-side with duration-match badges, pin any edition atomically per `recordingKey`, or restore automatic matching in one click.
- **🌈 `v2.0.0` Music Stage & Desktop Powerhouse Upgrade (Hardened via Codex Adversarial Review)**:
  - **12-Band Real-Time WASAPI FFT Audio Spectrum Visualizer**: Fixed Windows WASAPI COM `[PreserveSig]` interop & `WAVE_FORMAT_EXTENSIBLE` decoding with an adaptive `1024–8192`-point Hann-windowed Cooley-Tukey FFT (`8–192 kHz` accurate band resolution with zero aliasing above Nyquist). Renders a translucent 12-bar live harmonic visualizer inside both the `640×188` floating lyrics stage and Desk Helper's **🎵 Music** tab (GPU-composited `scaleY`, respects `prefers-reduced-motion`).
  - **KuGou Native `.krc` Word-by-Word Karaoke + Embedded Translations**: Decrypts bounded KuGou `.krc` syllable-timed lyrics (magic validation, size & zip-bomb caps, embedded `[language:]` Chinese translations & romaji alignment across both full and compact layouts, automatic `fmt=lrc` fallback) with a subtle `✦` word-timed badge on the stage!
  - **Per-Recording Lyrics Timing Offset Nudger (`-0.5s / ⏱ / +0.5s`, `Shift` = `±2.0s`)**: Hover the floating lyrics stage (or inline singing bubble) to shift lyrics earlier or later for official YouTube MVs with story intros; offsets persist atomically per recording (`lyrics-offsets.json`, 200-entry LRU) with dual `recordingKey + trackGeneration` staleness guards, SMTC `reqId` correlation, and immediate paused redraw.
  - **🎬 Smart Fullscreen Do-Not-Disturb Auto-Hide**: Lightweight Per-Monitor-DPI-Aware Windows fullscreen detector automatically hides both the companion and floating lyrics stage when a fullscreen game, video, or presentation occupies the same monitor — with 2-sample debounce, fail-open worker watchdog, and clean single-owner visibility that preserves manual `Ctrl+Alt+M` hiding and restores instantly on exit.
  - **🎨 Global Hotkey Screen Color Picker (`Ctrl+Alt+C`)**: Freezes the exact native-resolution display under your cursor with a crisp **15×15 pixel magnifier loupe**, live **`Tab`/`Space`** switching across **HEX / RGB / HSL**, **1px arrow-key nudging**, one-click copy, and a recent swatch bar inside **Efficiency Tools → 📸 OCR**.
- **🎧 Flicker-Free 640×188 Floating Artistic Karaoke Stage, Full Trad/Simp Chinese Sync & Silky Beat Sway (`v1.6.1`)**:
  - **Rock-Solid 640×188 DIP Auto-Switching Floating Karaoke Stage**: Automatically transitions to the full 1:1 unscaled artistic lyrics stage above your companion whenever playback starts and cleanly restores your normal bubble the moment playback pauses or stops. Caches requested DIP geometry and preserves active karaoke DOM nodes across broadcasts so high-DPI (125%/150%) Windows desktops experience zero flashing, powered by a shared monotonic playback clock (`lyrics-clock.js`) that never freezes even when opened mid-song.
  - **2,500+ Pinned Trad→Simp Dictionary & Multi-Hypothesis KuGou + NetEase + LRCLIB Engine**: Accurately identifies YouTube Official MVs (`Artist English【Title】HD MV`), Bilibili (`【Artist】Title`), lyrics channels (`Artist - Title『snippet』`), swapped `Title - Artist`, and OST parentheticals while distinguishing browser uploader channels from true performers and prioritizing word-timed NetEase `yrc` & KuGou synced LRC!
  - **Pure Beat-Synced Left-Right Pendulum Sway (Zero Jitter)**: Windows WASAPI loopback PCM beat engine tracks real system audio BPM (`65–180 BPM`) with a strictly monotonic frequency-trim PLL (zero microphone permission, zero backward jumps, zero vertical kick trembling), paired with bespoke headphone listening expressions (`starcat-fragile-music.png` / `silver-dragon-maid-music.png`).
- **📸 Hotkey Region Screen OCR (Windows Native Offline) + Instant Translation (`v0.11.0`)**:
  - Press **`Ctrl+Alt+O`** (or click **📸 Snip** in **Efficiency Tools → 📸 OCR** / Tray menu) to freeze the active display, drag-select any screen region, and run **Windows 10/11 native offline OCR (`Windows.Media.Ocr`)** with automatic 2× small-font upscaling & CJK spacing cleanup — extracted text is automatically copied into your clipboard & **📋 Clipboard History**!
  - Press **`Ctrl+Alt+T`** (or hold **`Shift`** while dragging during `Ctrl+Alt+O`, or enable **Auto-translate after screen OCR** in Settings) to immediately run zero-key bidirectional **CN ↔ EN translation** (Google Translate `gtx` with automatic MyMemory failover + LRU cache).
  - Also supports one-click **📋 Translate Clipboard** (handles BOTH copied text and copied screenshot images!) plus a `🌐` quick-translate icon on every item inside **Clipboard History**.
- **🎯 Expressive Red Laser Pounce Choreography (`v0.10.0`)**:
  - Bespoke transparent mid-air forward-lunging **pounce sprites** for BOTH built-in avatars (`starcat-fragile-pounce.png` & `silver-dragon-maid-pounce.png`)!
  - Catching the red laser dot triggers a silky 3-stage direction-aware lunge (coil back → mid-air arc leap → paws-down pin-down impact), golden-crimson shockwave rings on both the character and red dot, `🎯 Got it!` badge, and paw/star burst particles.
- **📋 Privacy-First Clipboard History Manager (`v0.10.0`)**:
  - Dedicated **Efficiency Tools → 📋 Clipboard** bubble tab keeps up to **15** recent unique copied text snippets strictly in RAM (never persisted to disk, never exposed over MCP) with **Pin (`📌`)**, one-click **Copy Back**, delete, and clear unpinned.
  - Automatically skips sensitive secrets (`PRIVATE KEY`, `sk-...`, `AIza...`, `ghp_...`, `AKIA...`, JWTs) so credentials never enter history.
- **⌨️ Anonymous Typing Rhythm & KPM Tracker (`v0.10.0`)**:
  - Dedicated **Efficiency Tools → ⌨️ Typing** bubble tab displays live 15-second rolling **KPM**, a 12-bar animated rhythm sparkline, rhythm tier badges (`☕ Idle` → `⌨️ Typing` → `⚡ In Flow` → `🔥 Blazing`), today's keystrokes, and all-time peak KPM — while your companion bounces rhythmically to your typing speed and cheers (`+5 XP`) on blazing bursts or every 1,000 keys!
  - **Strict Privacy by Design**: counts ONLY anonymous keydown pulse counts (never reads or records which keys or characters were pressed; zero global keyboard hooks).
- **🔌 Dual-Agent Simultaneous Connection: Antigravity + Local Codex (`v0.9.0`)**:
  - Connects to **Google Antigravity** (`~/.gemini/antigravity*`) AND **OpenAI Codex** (`~/.codex`) **at the exact same time** (zero credentials read): merges daily/weekly/latest-turn token totals, inspects both `[AG]` and `[Codex]` conversations (real context window %, Git uncommitted files, compactions), detects live Codex working & turn-completion celebrations (`duang!`), and offers a one-click **Connect Codex MCP** button in **Settings → General** so Codex can also control your companion!
- **🎵 System Music Sync, Rhythm Dance & Mini Playback Controls (`v0.9.0`)**:
  - Reads Windows Now Playing via native SMTC (NetEase Cloud Music, QQ Music, Spotify, Edge/Chrome, PotPlayer, etc.) using a single lightweight persistent worker.
  - While music plays, your companion gently dances to the beat with floating `♪ ♫ ♬` note particles, shows a clickable live track pill on the Clock & Weather bubble, and embeds a **🎵 Music** mini-controller (**⏮ / ⏯ / ⏭**) right inside **Desk Helper** (plus tray & MCP `media` commands).
- **1:1 Desktop Companion Experience**: Transparent floating window with continuous breathing, paired press/release bounce animations, five selectable interaction sound presets, screen-midpoint mirror flipping, bottom-corner snapping, optional bottom-corner head peeking (independent bottom/side sliders), always-on-top, click-through, live opacity & scale previews, and bilingual (**简体中文 / English**) UI.
- **Dual Built-In Avatars + Custom Character Library (`v0.8.0`)**:
  - **星喵-脆皮 (*Starcat · Fragile*)**: Transparent seated sprite + 4-frame transparent walk cycle + pastel lavender-berry bubble palette.
  - **银龙女仆 (*Silver Dragon Maid*)**: Transparent chin-in-hands seated sprite + 4-frame transparent walk cycle (with dragon horns, gothic maid dress, wings & tail) + cool icy periwinkle-indigo bubble palette. Switch anytime from the tray menu or **Settings → Appearance**.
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
- **🔴 Red Laser Pointer / Cursor-Chase Toy (`v0.7.0`)**:
  - Press **`Ctrl+Alt+L`**, click **🔴 Laser** in **Starcat Playground → 🐾 Pet**, toggle from the system tray, or trigger via MCP (`play_with_maid` / `control_widget`): spawns a glowing click-through neon-red laser dot under your cursor!
  - Starcat sprints smoothly along your screen edge at up to `310 px/s` using her **4-frame walking cycle** (accelerated stride + trailing `🐾` paw prints), hops eagerly (`🔴 Lower it, meow!`) if you dangle the dot overhead, **pounces** with celebration sparkles + **+3 XP** when you lower it within reach, and automatically rests if the cursor stays still for 30 seconds.
- **Autonomous Desktop Wandering + Custom 4-Frame Walk Cycle (`v0.6.1`)**:
  - Toggle **🐾 Autonomous Desktop Wandering** in **Settings → Interaction & Sound**, the system tray menu, or via MCP (`play_with_maid` / `control_widget`): Starcat stands up from her sitting pose into a bespoke **4-frame transparent walking animation** facing her real travel direction, with speed-matched stride cadence, trailing pastel `🐾` paw prints, and smooth sit-down transitions when resting.
  - Politely pauses the instant your mouse hovers over her or her bubble, rests after manual drags, and auto-pauses during sleep or stay-inside-window mode. Choose from **Slow**, **Cozy**, or **Lively** speeds.
- **Live Agent States, Idle Sleep & Drag-and-Drop File Eater (`v0.5.0`)**:
  - **Real-Time Agent Presence**: Reacts to Antigravity lifecycle hooks (`PreInvocation` / `PostInvocation` / `Stop`) with an animated **⚡ Working** sway badge while tools run and a sparkle celebration on turn completion.
  - **Auto Idle Sleep (`z Z z`)**: Automatically curls into a cozy sleep animation with floating `zZz` bubbles after 5 minutes away from keyboard, waking instantly when you return (toggleable in Settings).
  - **Drag-and-Drop File Eater**: Drag unwanted files from Explorer directly onto Starcat to safely move them to the OS Recycle Bin (`shell.trashItem`, with system-folder guardrails) while earning **+5 affection XP**.
  - **Desk Helper Bubble (PC Vitals · Ambient White Noise · Quick Todo)**:
    - Live **CPU % / RAM GB / Uptime** monitor with automatic high-load alerts.
    - Pure **Web Audio** procedural focus soundscapes (**🌧️ Rain**, **🌊 Ocean**, **🔥 Fireplace**, **☕ Cafe**) with zero audio file bloat and background playback.
    - Quick sticky **Todo checklist** persisted locally (`+4 XP` per completed task) + configurable **Hydration & Eye-Rest** reminders + time-of-day greetings.
- **Starcat Playground & Interactive Fun (`v0.4.0`)**:
  - **Daily Coding Fortune & Decision Oracle**: Draw a deterministic daily programmer fortune (*Great Luck* → *Break Luck*, Do / Avoid tips, reroll option), roll a **D20**, flip a **decision coin**, or let Starcat solve **"What to eat?"**.
  - **Rock-Paper-Scissors vs Starcat**: Play RPS directly inside the bubble with animated reveals, win-streak tracking, and cute reactions.
  - **Petting Particles, Rapid-Tap Combos & Affection Leveling**: Clicking Starcat spawns floating pastel heart/star particles (toggleable in **Settings → Interaction & Sound**), triggers 3× / 8× / 15× combo easter eggs, and lets you feed **Dried Fish (`🐟`)** or **Catnip (`🌿`)** to level up persistent affection (`Lv.1–Lv.99` with titles, saved locally in `~/.antigravity-maid-widget/fun-state.json`).
  - **Focus Pomodoro Timer (`25m / 15m / 5m`)**: Built-in countdown with progress bar, today's `🍅` counter, a live mini-pill on the Clock & Weather page while running, and a celebratory bounce + hydration reminder on finish.
- **Native Antigravity Plugin (MCP + Lifecycle Hooks + Skill)**:
  - Ships in `plugins/antigravity-maid-widget/` with `plugin.json`, `mcp_config.json`, `hooks.json` (`SessionStart`, `PreInvocation`, `PostInvocation`, `Stop`), and `skills/antigravity-maid/SKILL.md`.
  - Exposes **`get_widget_status`**, **`control_widget`** (`show` / `hide` / `refresh` / `bounce` / `celebrate` / `feed` / `wander` / `laser` / `settings`), and **`play_with_maid`** (`fortune` / `dice` / `coin` / `lunch` / `rps` / `feed` / `celebrate` / `pomodoro` / `ambient` / `todo` / `wander` / `laser`) directly inside Antigravity chat.
  - Loopback-only control server (`127.0.0.1` + per-session random Bearer token in `~/.antigravity-maid-widget/control.json`).
- **Configurable Bubble Pages & Optional Companion Chat**:
  - Reorder, hide, and star any of the 11 core bubble pages (**Clock & Weather**, **Desk Helper**, **Singing Lyrics**, **Efficiency Tools**, **Starcat Playground**, **Focus Pomodoro**, **Conversation**, **Today**, **This Week**, **Latest Turn**, **Maid's Note**) via drag-and-drop (SortableJS) or keyboard.
  - Includes the optional Companion Chat & Memory manager (`chat-page.html`) supporting both `agy` CLI and Google AI Studio `GEMINI_API_KEY`.

## Quick Start

Requires **Node.js 22+** (Windows or macOS).

```bash
git clone https://github.com/markhiromi9-cyber/agent-assistant.git
cd agent-assistant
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
3. MCP tools `get_widget_status`, `control_widget`, and `play_with_maid` inside Antigravity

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
| Toggle red laser pointer toy | `Ctrl+Alt+L` |
| Region screen OCR (extract text) | `Ctrl+Alt+O` |
| Region screen OCR + instant translate | `Ctrl+Alt+T` |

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
