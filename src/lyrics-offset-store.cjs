'use strict';

// Atomic LRU persistence for per-recording lyrics timing offsets (delayMs).
// Positive delayMs delays lyrics (lyricPosition = mediaPosition - delayMs),
// ideal for YouTube Official MVs with story intros before vocals begin.
const fs = require('node:fs');
const path = require('node:path');

const MAX_ENTRIES = 200;
const MIN_OFFSET_MS = -60_000;
const MAX_OFFSET_MS = 60_000;

function clampOffsetMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round(n / 100) * 100;
  return Math.max(MIN_OFFSET_MS, Math.min(MAX_OFFSET_MS, rounded));
}

class LyricsOffsetStore {
  constructor({ dataDir = null } = {}) {
    this.file = dataDir ? path.join(dataDir, 'lyrics-offsets.json') : null;
    this.map = new Map();
    this.revision = 0;
    this._load();
  }

  _load() {
    if (!this.file) return;
    try {
      if (!fs.existsSync(this.file)) return;
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
      for (const item of entries.slice(-MAX_ENTRIES)) {
        if (typeof item?.key === 'string' && item.key && Number.isFinite(Number(item.offsetMs))) {
          const val = clampOffsetMs(item.offsetMs);
          if (val !== 0) this.map.set(item.key, val);
        }
      }
    } catch {}
  }

  _save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const entries = [];
    for (const [key, offsetMs] of this.map.entries()) {
      if (offsetMs !== 0) entries.push({ key, offsetMs });
    }
    const payload = JSON.stringify({ version: 1, entries }, null, 2) + '\n';
    const tmp = `${this.file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  get(key) {
    if (typeof key !== 'string' || !key) return 0;
    if (!this.map.has(key)) return 0;
    const val = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key, offsetMs) {
    if (typeof key !== 'string' || !key) return 0;
    const clamped = clampOffsetMs(offsetMs);
    const prevEntries = [...this.map.entries()];
    if (clamped === 0) {
      this.map.delete(key);
    } else {
      if (this.map.has(key)) this.map.delete(key);
      this.map.set(key, clamped);
      while (this.map.size > MAX_ENTRIES) {
        const oldest = this.map.keys().next().value;
        this.map.delete(oldest);
      }
    }
    try {
      this._save();
    } catch (err) {
      this.map = new Map(prevEntries);
      throw err;
    }
    this.revision += 1;
    return clamped;
  }

  nudge(key, deltaMs) {
    const cur = this.get(key);
    return this.set(key, cur + (Number(deltaMs) || 0));
  }

  reset(key) {
    return this.set(key, 0);
  }
}

module.exports = {
  LyricsOffsetStore,
  clampOffsetMs,
  MIN_OFFSET_MS,
  MAX_OFFSET_MS,
};
