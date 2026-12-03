'use strict';

// Privacy-safe Global Typing Rhythm & KPM (Keystrokes Per Minute) Engine.
// Counts ONLY anonymous keydown pulse counts (never reads or records which keys
// or characters were pressed; uses GetAsyncKeyState rising-edge counter without
// installing any global keyboard hook). Persists only aggregate daily totals.
const fs = require('node:fs');
const path = require('node:path');
const { spawn: nativeSpawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { powershellExecutable } = require('./windows-system.cjs');

const TYPING_WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MaidKeyPulse {
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
    static readonly int[] Keys = new int[] {
        0x08, 0x09, 0x0D, 0x20,
        0x30,0x31,0x32,0x33,0x34,0x35,0x36,0x37,0x38,0x39,
        0x41,0x42,0x43,0x44,0x45,0x46,0x47,0x48,0x49,0x4A,0x4B,0x4C,0x4D,
        0x4E,0x4F,0x50,0x51,0x52,0x53,0x54,0x55,0x56,0x57,0x58,0x59,0x5A,
        0xBA,0xBB,0xBC,0xBD,0xBE,0xBF,0xC0,0xDB,0xDC,0xDD,0xDE
    };
    static readonly bool[] Prev = new bool[Keys.Length];
    static bool Primed = false;
    public static int Sample() {
        int count = 0;
        for (int i = 0; i < Keys.Length; i++) {
            bool down = (GetAsyncKeyState(Keys[i]) & 0x8000) != 0;
            if (Primed && down && !Prev[i]) count++;
            Prev[i] = down;
        }
        Primed = true;
        return count;
    }
}
'@
[void][MaidKeyPulse]::Sample()
$acc = 0
$lastEmit = [Environment]::TickCount
while ($true) {
    $acc += [MaidKeyPulse]::Sample()
    $now = [Environment]::TickCount
    if (($now - $lastEmit) -ge 900) {
        if ($acc -gt 0) {
            [Console]::Out.WriteLine(('{"keys":' + $acc + '}'))
            [Console]::Out.Flush()
            $acc = 0
        }
        $lastEmit = $now
    }
    Start-Sleep -Milliseconds 35
}
`;

const WINDOW_MS = 15_000;
const SPARKLINE_BUCKETS = 12;

function todayKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function classifyRhythm(kpm) {
  if (kpm >= 180) return { level: 'blazing', labelZh: '🔥 暴走编码', labelEn: '🔥 Blazing' };
  if (kpm >= 95) return { level: 'fast', labelZh: '⚡ 手感火热', labelEn: '⚡ In Flow' };
  if (kpm >= 25) return { level: 'steady', labelZh: '⌨️ 稳步敲码', labelEn: '⌨️ Typing' };
  return { level: 'idle', labelZh: '☕ 休息待机', labelEn: '☕ Idle' };
}

function demoTyping() {
  return {
    enabled: true,
    available: true,
    kpm: 132,
    todayKeys: 3840,
    totalKeys: 28450,
    peakKpm: 216,
    level: 'fast',
    labelZh: '⚡ 手感火热',
    labelEn: '⚡ In Flow',
    bars: [22, 40, 55, 48, 72, 85, 66, 90, 78, 62, 84, 70],
  };
}

class TypingRhythmService {
  constructor({
    dataDir = null,
    platform = process.platform,
    spawn = nativeSpawn,
    env = process.env,
    isEnabled = () => true,
    onUpdate = () => {},
    onMilestone = () => {},
    now = () => Date.now(),
  } = {}) {
    this.dataDir = dataDir;
    this.filePath = dataDir ? path.join(dataDir, 'typing-stats.json') : null;
    this.platform = platform;
    this.spawn = spawn;
    this.env = env;
    this.isEnabled = isEnabled;
    this.onUpdate = onUpdate;
    this.onMilestone = onMilestone;
    this.now = now;

    this.persisted = this._load();
    this.samples = []; // { ts, count } inside rolling 15s window
    this.bars = new Array(SPARKLINE_BUCKETS).fill(0);
    this.child = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.decayTimer = null;
    this.saveTimer = null;
    this.closed = false;
    this.restarts = 0;
    this.lastBlazingNoticeAt = 0;
    this.lastMilestoneBucket = Math.floor((this.persisted.todayKeys || 0) / 1000);
  }

  _load() {
    const today = todayKey(this.now());
    const fallback = { version: 1, date: today, todayKeys: 0, totalKeys: 0, peakKpm: 0 };
    if (!this.filePath) return fallback;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const sameDay = raw?.date === today;
      return {
        version: 1,
        date: today,
        todayKeys: sameDay && Number.isSafeInteger(raw?.todayKeys) && raw.todayKeys >= 0 ? raw.todayKeys : 0,
        totalKeys: Number.isSafeInteger(raw?.totalKeys) && raw.totalKeys >= 0 ? raw.totalKeys : 0,
        peakKpm: Number.isSafeInteger(raw?.peakKpm) && raw.peakKpm >= 0 ? raw.peakKpm : 0,
      };
    } catch {
      return fallback;
    }
  }

  _scheduleSave() {
    if (!this.filePath || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this._saveSync();
    }, 3000);
    this.saveTimer.unref?.();
  }

  _saveSync() {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.persisted, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  _rollDateIfNeeded(nowMs) {
    const today = todayKey(nowMs);
    if (this.persisted.date !== today) {
      this.persisted.date = today;
      this.persisted.todayKeys = 0;
      this.lastMilestoneBucket = 0;
    }
  }

  _computeKpm(nowMs) {
    const cutoff = nowMs - WINDOW_MS;
    this.samples = this.samples.filter(s => s.ts >= cutoff);
    if (!this.samples.length) return 0;
    const sum = this.samples.reduce((acc, s) => acc + s.count, 0);
    const spanMs = Math.max(4000, nowMs - this.samples[0].ts + 900);
    return Math.min(900, Math.round((sum / spanMs) * 60_000));
  }

  recordPulse(count, nowMs = this.now()) {
    const n = Number.isInteger(count) && count > 0 ? Math.min(count, 40) : 0;
    if (!n || this.closed || !this.isEnabled()) return this.snapshot(nowMs);
    this._rollDateIfNeeded(nowMs);
    this.samples.push({ ts: nowMs, count: n });
    this.persisted.todayKeys += n;
    this.persisted.totalKeys += n;

    const kpm = this._computeKpm(nowMs);
    if (kpm > this.persisted.peakKpm) this.persisted.peakKpm = kpm;

    this.bars.shift();
    this.bars.push(Math.min(100, Math.round((kpm / 220) * 100)));
    this._scheduleSave();

    const snap = this.snapshot(nowMs);
    this.onUpdate(snap);

    const bucket = Math.floor(this.persisted.todayKeys / 1000);
    if (bucket > this.lastMilestoneBucket && bucket > 0) {
      this.lastMilestoneBucket = bucket;
      this.onMilestone({ kind: 'keys', todayKeys: this.persisted.todayKeys, kpm });
    } else if (kpm >= 180 && nowMs - this.lastBlazingNoticeAt > 180_000) {
      this.lastBlazingNoticeAt = nowMs;
      this.onMilestone({ kind: 'blazing', todayKeys: this.persisted.todayKeys, kpm });
    }
    return snap;
  }

  snapshot(nowMs = this.now()) {
    this._rollDateIfNeeded(nowMs);
    const enabled = this.isEnabled() !== false;
    const kpm = enabled ? this._computeKpm(nowMs) : 0;
    const rhythm = classifyRhythm(kpm);
    return {
      enabled,
      available: this.platform === 'win32',
      kpm,
      todayKeys: this.persisted.todayKeys,
      totalKeys: this.persisted.totalKeys,
      peakKpm: this.persisted.peakKpm,
      level: rhythm.level,
      labelZh: rhythm.labelZh,
      labelEn: rhythm.labelEn,
      bars: [...this.bars],
    };
  }

  resetToday() {
    this.persisted.todayKeys = 0;
    this.samples = [];
    this.bars = new Array(SPARKLINE_BUCKETS).fill(0);
    this.lastMilestoneBucket = 0;
    this._saveSync();
    const snap = this.snapshot();
    this.onUpdate(snap);
    return snap;
  }

  _ensureWorker() {
    if (this.closed || this.platform !== 'win32' || !this.isEnabled()) return null;
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    if (this.restarts > 5) return null;
    this.restarts++;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    const encoded = Buffer.from(TYPING_WORKER_SCRIPT, 'utf16le').toString('base64');
    const child = this.spawn(
      powershellExecutable(this.env),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: this.env },
    );
    this.child = child;
    child.stdout?.on('data', chunk => {
      this.buffer += this.decoder.write(chunk);
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).replace(/^\uFEFF/, '').trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        try {
          const parsed = JSON.parse(line);
          if (Number.isInteger(parsed?.keys) && parsed.keys > 0) {
            this.restarts = 0;
            this.recordPulse(parsed.keys);
          }
        } catch {}
      }
      if (this.buffer.length > 32 * 1024) this.buffer = '';
    });
    const cleanup = () => { if (this.child === child) this.child = null; };
    child.once('exit', cleanup);
    child.once('error', cleanup);
    return child;
  }

  syncEnabled() {
    if (this.closed) return;
    if (this.isEnabled()) {
      this._ensureWorker();
    } else if (this.child) {
      try { this.child.kill(); } catch {}
      this.child = null;
      this.samples = [];
      this.bars = new Array(SPARKLINE_BUCKETS).fill(0);
      this.onUpdate(this.snapshot());
    }
  }

  start() {
    if (this.closed || this.decayTimer) return this;
    this.syncEnabled();
    this.decayTimer = setInterval(() => {
      if (this.closed) return;
      if (this.samples.length) {
        const prevLen = this.samples.length;
        const kpm = this._computeKpm(this.now());
        if (this.samples.length !== prevLen || kpm === 0) {
          this.bars.shift();
          this.bars.push(Math.min(100, Math.round((kpm / 220) * 100)));
          this.onUpdate(this.snapshot());
        }
      }
    }, 2500);
    this.decayTimer.unref?.();
    return this;
  }

  close() {
    this.closed = true;
    clearInterval(this.decayTimer);
    this.decayTimer = null;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this._saveSync();
    if (this.child) {
      try { this.child.kill(); } catch {}
      this.child = null;
    }
  }
}

module.exports = {
  TypingRhythmService,
  TYPING_WORKER_SCRIPT,
  classifyRhythm,
  demoTyping,
};
