---
name: antigravity-maid
description: Check status, live weather, affection level, and local token usage from the running Antigravity Maid desktop widget, control actions (bounce, celebrate, feed, refresh, show, hide, settings), or play mini-games (fortune, dice, lunch picker, rock-paper-scissors, Pomodoro timer).
---

# Agent 助手 (Agent Assistant) Skill

Use the `antigravity-maid-widget` MCP server tools when the user asks about or wants to play with their desktop Agent 助手 companion (supports built-in **星喵-脆皮** and **银龙女仆** avatars):

- **`get_widget_status`**: Read the live local snapshot from the running desktop widget (live weather, affection level/stats, Pomodoro state, today/weekly/last-turn local token counts, active character, and window visibility). Report missing fields honestly without inventing billing amounts.
- **`control_widget`**: Pass `{"action": "show" | "hide" | "refresh" | "bounce" | "celebrate" | "feed" | "wander" | "laser" | "settings"}` to interact with the desktop companion.
- **`play_with_maid`**: Trigger interactive desktop entertainment right on Starcat Maid:
  - `{"mode": "fortune", "reroll": false}` — draw today's coding fortune (or set `reroll: true` for a fresh draw).
  - `{"mode": "dice", "sides": 20}` or `{"mode": "coin"}` or `{"mode": "lunch"}` — roll dice, flip a coin, or pick what to eat.
  - `{"mode": "rps", "choice": "rock" | "paper" | "scissors"}` — play Rock-Paper-Scissors against Starcat and track win streaks.
  - `{"mode": "feed", "snack": "fish" | "catnip"}` — feed Starcat a snack to boost affection XP with heart particles.
  - `{"mode": "celebrate"}` — trigger a celebratory sparkle burst and happy bounce.
  - `{"mode": "pomodoro", "minutes": 25}` — start a desktop Pomodoro focus/break timer (or `minutes: 0` to reset).
  - `{"mode": "ambient", "preset": "rain" | "ocean" | "fire" | "cafe" | "off", "volume": 0.4}` — play or stop synthesized focus white noise right from the desktop companion.
  - `{"mode": "todo", "text": "Review PR #42"}` — pin a quick checklist task to Starcat's Desk Helper bubble.
  - `{"mode": "wander", "enabled": true, "speed": "cozy"}` — let Starcat stroll autonomously along the bottom edge of your screen (`slow` / `cozy` / `lively`), or set `enabled: false` to rest.
  - `{"mode": "laser", "enabled": true}` — turn on the glowing red laser pointer dot on the cursor so Starcat sprints after it with her 4-frame walk cycle and pounces for XP!
  - `{"mode": "media", "command": "toggle" | "next" | "previous" | "play" | "pause"}` — control currently playing Windows system music (Spotify, NetEase, QQ Music, browsers) via SMTC.

If the tool reports that the desktop widget is not running, let the user know they can launch it from their desktop shortcut or via `start.cmd` / `npm start`.
