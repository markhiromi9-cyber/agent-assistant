'use strict';

// Atomic LRU persistence for user-pinned lyrics selections per recordingKey.
// Allows users to override auto-matched lyrics (or switch between song cuts/editions)
// via the manual lyrics picker ("🔍 换词") and remember that choice across restarts.
const fs = require('node:fs');
const path = require('node:path');

const MAX_ENTRIES = 200;
const MAX_FILE_BYTES = 512 * 1024;
const ALLOWED_PROVIDERS = new Set(['netease', 'kugou', 'qq', 'lrclib']);

function cleanStr(v, maxLen) {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, maxLen);
}

function validateProviderTrackId(provider, id) {
  const s = cleanStr(String(id ?? ''), 128);
  if (!s) return '';
  if (provider === 'netease' || provider === 'lrclib') {
    return /^\d{1,20}$/.test(s) ? s : '';
  }
  if (provider === 'kugou') {
    return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : '';
  }
  if (provider === 'qq') {
    return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : '';
  }
  return '';
}

function sanitizeOverrideEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const key = cleanStr(raw.key || raw.recordingKey, 260);
  const provider = cleanStr(raw.provider, 24).toLowerCase();
  if (!key || !ALLOWED_PROVIDERS.has(provider)) return null;
  const providerTrackId = validateProviderTrackId(provider, raw.providerTrackId);
  if (!providerTrackId) return null;
  const rawLyricId = cleanStr(String(raw.providerLyricId ?? ''), 64);
  const providerLyricId = rawLyricId && /^[A-Za-z0-9_-]{1,64}$/.test(rawLyricId) ? rawLyricId : '';
  const durRaw = Number(raw.durationMs);
  const durationMs = Number.isFinite(durRaw) && durRaw >= 0 && durRaw <= 86_400_000 ? Math.round(durRaw) : 0;
  const updatedRaw = Number(raw.updatedAt);
  const updatedAt = Number.isFinite(updatedRaw) && updatedRaw > 0 ? Math.round(updatedRaw) : Date.now();
  return {
    key,
    provider,
    providerTrackId,
    providerLyricId,
    keyword: cleanStr(raw.keyword, 180),
    title: cleanStr(raw.title, 160),
    artist: cleanStr(raw.artist, 160),
    durationMs,
    updatedAt,
  };
}

class LyricsOverrideStore {
  constructor({ dataDir = null } = {}) {
    this.file = dataDir ? path.join(dataDir, 'lyrics-overrides.json') : null;
    this.map = new Map();
    this.revision = 0;
    this._load();
  }

  _load() {
    if (!this.file) return;
    try {
      if (!fs.existsSync(this.file)) return;
      const stat = fs.statSync(this.file);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return;
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
      for (const item of entries.slice(-MAX_ENTRIES)) {
        const clean = sanitizeOverrideEntry(item);
        if (clean) this.map.set(clean.key, clean);
      }
    } catch {}
  }

  _save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const entries = [...this.map.values()];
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
    if (typeof key !== 'string' || !key) return null;
    if (!this.map.has(key)) return null;
    const val = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, val);
    return { ...val };
  }

  has(key) {
    return typeof key === 'string' && key.length > 0 && this.map.has(key);
  }

  set(key, entry) {
    const clean = sanitizeOverrideEntry({ ...entry, key, updatedAt: Date.now() });
    if (!clean) return null;
    const prevEntries = [...this.map.entries()];
    if (this.map.has(clean.key)) this.map.delete(clean.key);
    this.map.set(clean.key, clean);
    while (this.map.size > MAX_ENTRIES) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    try {
      this._save();
    } catch (err) {
      this.map = new Map(prevEntries);
      throw err;
    }
    this.revision += 1;
    return { ...clean };
  }

  delete(key) {
    if (typeof key !== 'string' || !key || !this.map.has(key)) return false;
    const prevEntries = [...this.map.entries()];
    this.map.delete(key);
    try {
      this._save();
    } catch (err) {
      this.map = new Map(prevEntries);
      throw err;
    }
    this.revision += 1;
    return true;
  }

  size() {
    return this.map.size;
  }
}

module.exports = {
  LyricsOverrideStore,
  ALLOWED_PROVIDERS,
  validateProviderTrackId,
  sanitizeOverrideEntry,
};
