# Security Policy

## Supported release

Security fixes target the latest published release and the `main` branch.

## Report a vulnerability

Please use this repository's **Security → Report a vulnerability** tab (GitHub private security advisories) to report security issues privately.

Describe the affected version and platform, security impact, reproduction steps, and any proposed fix. Use synthetic examples and never include credentials, account identifiers, personal paths, raw transcript logs, or local control tokens.

## Security boundaries

- Local usage and conversation status are parsed read-only from local Antigravity transcripts (`~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl`) and hook state (`~/.antigravity-maid-widget/hook-state.json`). Authentication credentials are never read.
- Prompt and response body text are never retained in usage metrics or sent over the network.
- The local control HTTP server binds strictly to loopback (`127.0.0.1`) and requires a per-launch random Bearer token stored in `~/.antigravity-maid-widget/control.json`.
- Native plugin installation (`npm run install:plugin`) only installs into `~/.gemini/config/plugins/antigravity-maid-widget/` when explicitly run by the user.
