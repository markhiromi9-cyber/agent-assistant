'use strict';

// Detects the currently active Antigravity conversation.
// Priority 1: Live Antigravity hook state (~/.antigravity-maid-widget/hook-state.json)
// Priority 2: Most recently modified transcript.jsonl across Antigravity surfaces
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { defaultAntigravityRoots } = require('./antigravity-data.cjs');
const { resolveCodexHome, discoverCodexRollouts } = require('./codex-data.cjs');

const validId = value => typeof value === 'string' && /^(?:codex:)?[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(value);

class ActiveConversationDetector {
  constructor({ dataDir = null, antigravityRoots = null, antigravityHome = null, codexHome = null, enableCodex = null, getSettings = null, filesystem = fsp, now = Date.now } = {}) {
    this.dataDir = dataDir ? path.resolve(dataDir) : null;
    this.roots = Array.isArray(antigravityRoots)
      ? antigravityRoots.map(r => typeof r === 'string' ? { surface: 'Antigravity', dir: path.resolve(r) } : r)
      : antigravityHome
        ? [{ surface: 'Antigravity', dir: path.resolve(antigravityHome) }]
        : defaultAntigravityRoots();
    const isolatedTest = Boolean(antigravityRoots || antigravityHome) && !codexHome && enableCodex !== true;
    this.codexHomeOverride = codexHome ? path.resolve(codexHome) : null;
    this.codexAllowed = !isolatedTest;
    this.getSettings = typeof getSettings === 'function' ? getSettings : () => ({});
    this.filesystem = filesystem;
    this.now = now;
  }

  _codexHome() {
    if (!this.codexAllowed) return null;
    const settings = this.getSettings() || {};
    if (settings.codexEnabled === false && !this.codexHomeOverride) return null;
    return this.codexHomeOverride || resolveCodexHome({ codexHome: settings.codexHome || '' });
  }

  async resolve() {
    let bestHook = null;
    // 1. Check live hook-state.json (written by Antigravity SessionStart/PreInvocation/Stop hooks)
    if (this.dataDir) {
      try {
        const file = path.join(this.dataDir, 'hook-state.json');
        const stat = fs.statSync(file);
        if (stat.isFile() && stat.size <= 128 * 1024) {
          const state = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (validId(state?.conversationId)) {
            const parsedTs = Date.parse(state.updatedAt);
            const hookTs = Number.isFinite(parsedTs) ? Math.max(parsedTs, stat.mtimeMs) : stat.mtimeMs;
            bestHook = {
              status: 'ready',
              threadId: state.conversationId,
              source: 'antigravity-hook',
              mtimeMs: hookTs,
              versionKey: `hook:${state.conversationId}:${state.updatedAt || stat.mtimeMs}`,
            };
          }
        }
      } catch { /* Fall through to transcript recency detection. */ }
    }

    // 2. Scan both Antigravity transcripts and Codex rollouts; pick whichever is newest
    let newest = null;
    for (const root of this.roots) {
      const brainDir = path.join(root.dir, 'brain');
      let entries;
      try { entries = await this.filesystem.readdir(brainDir, { withFileTypes: true }); }
      catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory() || !validId(entry.name) || entry.name === 'tempmediaStorage') continue;
        const transcriptPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const stat = await this.filesystem.stat(transcriptPath);
          if (stat.isFile() && (!newest || stat.mtimeMs > newest.mtimeMs)) {
            newest = { threadId: entry.name, source: 'recent-transcript', mtimeMs: stat.mtimeMs, size: stat.size };
          }
        } catch {}
      }
    }

    const codexHome = this._codexHome();
    if (codexHome) {
      const codexFiles = await discoverCodexRollouts(codexHome, { maxAgeDays: 14, filesystem: this.filesystem });
      const top = codexFiles[0];
      if (top && (!newest || top.mtimeMs > newest.mtimeMs)) {
        newest = { threadId: `codex:${top.id}`, source: 'codex-rollout', mtimeMs: top.mtimeMs, size: top.size };
      }
    }

    if (bestHook && (!newest || bestHook.mtimeMs >= newest.mtimeMs)) {
      const { mtimeMs, ...result } = bestHook;
      return result;
    }
    if (!newest) return { status: 'unavailable', reason: 'no-active-transcript' };
    return {
      status: 'ready',
      threadId: newest.threadId,
      source: newest.source,
      versionKey: `${newest.source}:${newest.threadId}:${newest.mtimeMs}:${newest.size}`,
    };
  }
}

module.exports = { ActiveConversationDetector };
