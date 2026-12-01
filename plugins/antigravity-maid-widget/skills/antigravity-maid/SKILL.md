---
name: antigravity-maid
description: Check status and local token usage from the running Antigravity Maid desktop widget, or trigger actions like bounce, refresh, show, hide, and settings.
---

# Antigravity Maid Widget Skill

Use the `antigravity-maid-widget` MCP server tools when the user asks about their desktop maid widget or wants to interact with it:

- **`get_widget_status`**: Read the live local snapshot from the running desktop widget (5-hour rolling window estimate, today/weekly/last-turn local token counts, active character, and window visibility). Report missing fields honestly without inventing billing amounts.
- **`control_widget`**: Pass `{"action": "show" | "hide" | "refresh" | "bounce" | "settings"}` to interact with the desktop companion.

If the tool reports that the desktop widget is not running, let the user know they can launch it with `start.cmd` (or `npm start`) in the project directory.
