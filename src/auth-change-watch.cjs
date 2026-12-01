'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Watches Antigravity hook-state.json and quota-snapshot.json in dataDir so
// the widget refreshes immediately whenever an Antigravity hook fires.
function watchStateChanges({ dataDir, onChange, debounceMs = 250 } = {}) {
  if (!dataDir || typeof onChange !== 'function') return () => {};
  let timer = null;
  let closed = false;
  let watcher = null;
  const watched = new Set(['hook-state.json', 'quota-snapshot.json']);
  const trigger = () => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => { if (!closed) onChange(); }, debounceMs);
  };
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    watcher = fs.watch(dataDir, { persistent: false }, (_eventType, filename) => {
      if (!filename || watched.has(path.basename(String(filename)))) trigger();
    });
    watcher.on('error', () => {});
  } catch { /* Graceful fallback to periodic polling. */ }
  return () => {
    closed = true;
    clearTimeout(timer);
    try { watcher?.close(); } catch {}
  };
}

module.exports = { watchStateChanges };
