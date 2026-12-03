'use strict';

// Privacy-first in-memory Clipboard History Manager.
// Keeps up to 15 recent unique text snippets with Pin, Copy-Back, Delete, and Clear.
// Automatically skips sensitive secret patterns (API keys, JWTs, private keys) so
// credentials are never retained in clipboard history.
const crypto = require('node:crypto');

const MAX_ITEMS = 15;
const MAX_TEXT_CHARS = 4000;

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bgh[pousr]_[0-9A-Za-z]{28,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/,
];

function isSensitiveText(text) {
  if (typeof text !== 'string') return true;
  return SECRET_PATTERNS.some(re => re.test(text));
}

function makePreview(text) {
  return String(text || '').replace(/\r?\n+/g, ' ↵ ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function demoClipboard() {
  const now = Date.now();
  return [
    { id: 'demo-clip-1', text: 'npm run test && npm run smoke', preview: 'npm run test && npm run smoke', pinned: true, copiedAt: now - 120_000, chars: 29 },
    { id: 'demo-clip-2', text: 'git log --oneline -n 10', preview: 'git log --oneline -n 10', pinned: false, copiedAt: now - 60_000, chars: 23 },
    { id: 'demo-clip-3', text: 'https://github.com/markhiromi9-cyber/agent-assistant', preview: 'https://github.com/markhiromi9-cyber/agent-assistant', pinned: false, copiedAt: now - 15_000, chars: 52 },
  ];
}

class ClipboardHistoryManager {
  constructor({
    readText = () => '',
    writeText = () => {},
    isEnabled = () => true,
    onUpdate = () => {},
    intervalMs = 900,
    now = () => Date.now(),
  } = {}) {
    this.readText = readText;
    this.writeText = writeText;
    this.isEnabled = isEnabled;
    this.onUpdate = onUpdate;
    this.intervalMs = intervalMs;
    this.now = now;
    this.items = [];
    this.lastSeenText = null;
    this.timer = null;
    this.closed = false;
  }

  _sorted() {
    const pinned = this.items.filter(it => it.pinned);
    const unpinned = this.items.filter(it => !it.pinned);
    this.items = [...pinned, ...unpinned].slice(0, MAX_ITEMS);
  }

  snapshot() {
    return this.items.map(it => ({
      id: it.id,
      preview: it.preview,
      pinned: it.pinned,
      copiedAt: it.copiedAt,
      chars: it.chars,
    }));
  }

  capture(rawText) {
    if (this.closed || !this.isEnabled()) return false;
    if (typeof rawText !== 'string') return false;
    const trimmed = rawText.trim();
    if (!trimmed || rawText.length > MAX_TEXT_CHARS) return false;
    if (rawText === this.lastSeenText) return false;
    this.lastSeenText = rawText;
    if (isSensitiveText(rawText)) return false;

    const existingIdx = this.items.findIndex(it => it.text === rawText);
    const ts = this.now();
    if (existingIdx !== -1) {
      const [existing] = this.items.splice(existingIdx, 1);
      existing.copiedAt = ts;
      this.items.unshift(existing);
    } else {
      this.items.unshift({
        id: 'clip-' + crypto.randomBytes(6).toString('hex'),
        text: rawText,
        preview: makePreview(rawText),
        pinned: false,
        copiedAt: ts,
        chars: rawText.length,
      });
    }
    this._sorted();
    this.onUpdate(this.snapshot());
    return true;
  }

  poll() {
    if (this.closed || !this.isEnabled()) return false;
    try {
      const current = this.readText();
      return this.capture(current);
    } catch {
      return false;
    }
  }

  copy(id) {
    const item = this.items.find(it => it.id === id);
    if (!item) return { ok: false };
    try {
      this.lastSeenText = item.text;
      this.writeText(item.text);
      item.copiedAt = this.now();
      this.items = [item, ...this.items.filter(it => it.id !== id)];
      this._sorted();
      this.onUpdate(this.snapshot());
      return { ok: true, preview: item.preview };
    } catch {
      return { ok: false };
    }
  }

  togglePin(id) {
    const item = this.items.find(it => it.id === id);
    if (!item) return { ok: false };
    item.pinned = !item.pinned;
    this._sorted();
    this.onUpdate(this.snapshot());
    return { ok: true, pinned: item.pinned };
  }

  remove(id) {
    const before = this.items.length;
    this.items = this.items.filter(it => it.id !== id);
    if (this.items.length !== before) {
      this.onUpdate(this.snapshot());
      return { ok: true };
    }
    return { ok: false };
  }

  clear({ includePinned = false } = {}) {
    this.items = includePinned ? [] : this.items.filter(it => it.pinned);
    this.onUpdate(this.snapshot());
    return { ok: true, remaining: this.items.length };
  }

  start() {
    if (this.closed || this.timer) return this;
    // Seed initial clipboard text silently without jumping if already present
    try {
      const initial = this.readText();
      if (typeof initial === 'string' && initial.trim() && !isSensitiveText(initial)) {
        this.capture(initial);
      }
    } catch {}
    this.timer = setInterval(() => this.poll(), this.intervalMs);
    this.timer.unref?.();
    return this;
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = null;
  }
}

module.exports = {
  ClipboardHistoryManager,
  isSensitiveText,
  makePreview,
  demoClipboard,
  MAX_ITEMS,
};
