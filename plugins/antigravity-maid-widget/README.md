# Antigravity Maid Widget Plugin

This directory is a native **Antigravity Plugin** bundle containing:

- `plugin.json`: Plugin manifest for Antigravity Customizations
- `mcp_config.json` + `mcp.cjs`: Local loopback MCP server (`get_widget_status`, `control_widget`)
- `hooks.json` + `hook-notify.cjs`: Antigravity lifecycle hooks (`SessionStart`, `PreInvocation`, `PostInvocation`, `Stop`) that keep the widget synced with your active conversation and trigger a "duang" bounce when a turn finishes
- `skills/antigravity-maid/SKILL.md`: Agent skill for inspecting and controlling the widget

## Install

From the repository root:

```bash
npm run install:plugin
```

Or on Windows, double-click `install-plugin.cmd`. This copies the plugin into `~/.gemini/config/plugins/antigravity-maid-widget/` with the absolute path configured for `mcp.cjs`.
