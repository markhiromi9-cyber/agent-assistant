# Contributing

Thanks for helping improve Antigravity Maid Widget. For user-facing documentation, start with [English](README.md) or [简体中文](README.zh-CN.md).

## Report a problem

Include the version, operating system, expected behavior, actual behavior, and concise reproduction steps. A redacted screenshot can help.

Do not attach account credentials, control tokens, raw Antigravity transcripts, or screenshots with personal information. Report security issues privately as described in [SECURITY.md](SECURITY.md).

## Propose a change

1. For a substantial feature or design change, open an issue to discuss the intended behavior.
2. Work on a focused branch and keep changes relevant to one problem.
3. Follow the surrounding CommonJS/JavaScript style. Add unit tests under `test/` when behavior changes.
4. Run `npm test` and `npm run smoke`; state which checks you ran and what still needs testing.
5. Open a pull request explaining the problem, resulting behavior, and any compatibility or privacy implications. Add screenshots for visible changes using demo data (`npm run demo`).

## Compatibility and privacy expectations

- Preserve saved settings and imported character images in `~/.antigravity-maid-widget` across upgrades.
- Keep local telemetry strictly read-only from documented Antigravity transcripts (`~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl`) and optional lifecycle hook state (`~/.antigravity-maid-widget/hook-state.json`).
- Never read or transmit credentials, auth tokens, or prompt contents.
- Test lifecycle and plugin installation behavior with isolated temporary directories.

## Licenses

Submit only work you have the right to contribute. Original code and documentation contributions are provided under the project's [MIT license](LICENSE). See [ARTWORK_LICENSE.md](ARTWORK_LICENSE.md) and [NOTICE](NOTICE) for artwork and third-party attributions.

Keep both `README.md` and `README.zh-CN.md` aligned when changing user-facing features.
