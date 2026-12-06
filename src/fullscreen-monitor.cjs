'use strict';

// Lightweight Windows Fullscreen Do-Not-Disturb Monitor.
// Runs a single tiny Per-Monitor-DPI-Aware PowerShell Win32 probe polling GetForegroundWindow()
// every ~1.8s (NEVER reads window titles or URLs, excludes Shell/Desktop/own PID).
// Compares DWM visible frame bounds against the physical monitor rect in one coordinate space
// and debounces entry so Alt-Tab or maximized desktop apps never false-trigger.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn: nativeSpawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { powershellExecutable } = require('./windows-system.cjs');

const FULLSCREEN_WORKER_SCRIPT = String.raw`
param([int]$OwnPid = 0, [int]$IntervalMs = 1800)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class MaidFullscreenProbe {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
  public struct MONITORINFO {
    public int cbSize;
    public RECT rcMonitor;
    public RECT rcWork;
    public uint dwFlags;
  }

  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint dwFlags);
  [DllImport("user32.dll", CharSet = CharSet.Auto)] static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

  const int GWL_STYLE = -16;
  const int WS_CAPTION = 0x00C00000;
  const int WS_THICKFRAME = 0x00040000;
  const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
  const uint MONITOR_DEFAULTTONEAREST = 2;

  static readonly HashSet<string> IGNORED_CLASSES = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "NotifyIconOverflowWindow",
    "MultitaskingViewFrame",
    "TaskListThumbnailWnd",
    "XamlExplorerHostIslandWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "ForegroundStaging"
  };

  public static void InitDpi() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
  }

  public static string SampleJson(int ownPid) {
    IntPtr hwnd = GetForegroundWindow();
    if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd) || IsIconic(hwnd)) {
      return "{\"fullscreen\":false}";
    }
    uint pid = 0;
    GetWindowThreadProcessId(hwnd, out pid);
    if (pid == 0 || (ownPid > 0 && pid == (uint)ownPid)) {
      return "{\"fullscreen\":false}";
    }
    var clsBuf = new StringBuilder(128);
    GetClassName(hwnd, clsBuf, clsBuf.Capacity);
    string cls = clsBuf.ToString();
    if (string.IsNullOrEmpty(cls) || IGNORED_CLASSES.Contains(cls)) {
      return "{\"fullscreen\":false}";
    }
    IntPtr mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
    if (mon == IntPtr.Zero) return "{\"fullscreen\":false}";
    var mi = new MONITORINFO();
    mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(mon, ref mi)) return "{\"fullscreen\":false}";

    RECT r;
    if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) != 0) {
      if (!GetWindowRect(hwnd, out r)) return "{\"fullscreen\":false}";
    }

    RECT m = mi.rcMonitor;
    RECT w = mi.rcWork;
    bool coversMonitor =
      r.Left <= m.Left + 2 &&
      r.Top <= m.Top + 2 &&
      r.Right >= m.Right - 2 &&
      r.Bottom >= m.Bottom - 2;
    if (!coversMonitor) {
      return "{\"fullscreen\":false}";
    }

    // If taskbar is auto-hidden (rcMonitor == rcWork), distinguish normal maximized titled desktop windows
    bool taskbarHidden =
      Math.Abs(m.Left - w.Left) <= 2 &&
      Math.Abs(m.Top - w.Top) <= 2 &&
      Math.Abs(m.Right - w.Right) <= 2 &&
      Math.Abs(m.Bottom - w.Bottom) <= 2;
    if (taskbarHidden) {
      int style = GetWindowLong(hwnd, GWL_STYLE);
      bool hasStandardTitleBar = ((style & WS_CAPTION) == WS_CAPTION) && ((style & WS_THICKFRAME) != 0);
      if (hasStandardTitleBar && IsZoomed(hwnd)) {
        return "{\"fullscreen\":false}";
      }
    }

    int mw = Math.Max(0, m.Right - m.Left);
    int mh = Math.Max(0, m.Bottom - m.Top);
    return string.Format(
      "{{\"fullscreen\":true,\"monitorRect\":{{\"x\":{0},\"y\":{1},\"width\":{2},\"height\":{3}}}}}",
      m.Left, m.Top, mw, mh
    );
  }
}
'@

[MaidFullscreenProbe]::InitDpi()
$sleepMs = [Math]::Max(800, [Math]::Min(5000, $IntervalMs))
while ($true) {
  try {
    [Console]::Out.WriteLine([MaidFullscreenProbe]::SampleJson($OwnPid))
    [Console]::Out.Flush()
  } catch {
    [Console]::Out.WriteLine('{"fullscreen":false}')
    [Console]::Out.Flush()
  }
  Start-Sleep -Milliseconds $sleepMs
}
`;

function rectsIntersect(a, b) {
  if (!a || !b) return false;
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function parseFullscreenSample(raw) {
  if (!raw || typeof raw !== 'object') return { fullscreen: false, monitorRect: null };
  if (raw.fullscreen !== true) return { fullscreen: false, monitorRect: null };
  const mr = raw.monitorRect;
  if (mr && Number.isFinite(Number(mr.x)) && Number.isFinite(Number(mr.y)) && Number(mr.width) > 0 && Number(mr.height) > 0) {
    return {
      fullscreen: true,
      monitorRect: {
        x: Math.round(Number(mr.x)),
        y: Math.round(Number(mr.y)),
        width: Math.round(Number(mr.width)),
        height: Math.round(Number(mr.height)),
      },
    };
  }
  return { fullscreen: true, monitorRect: null };
}

class FullscreenMonitor {
  constructor({
    platform = process.platform,
    intervalMs = 1800,
    enterDebounceCount = 2,
    ownPid = process.pid,
    spawn = nativeSpawn,
    env = process.env,
    isEnabled = () => true,
    onChange = () => {},
  } = {}) {
    this.platform = platform;
    this.intervalMs = intervalMs;
    this.enterDebounceCount = Math.max(1, enterDebounceCount);
    this.ownPid = ownPid;
    this.spawn = spawn;
    this.env = env;
    this.isEnabled = isEnabled;
    this.onChange = onChange;
    this.child = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.closed = false;
    this.restarts = 0;
    this.restartTimer = null;
    this.heartbeatTimer = null;
    this.consecutiveTrue = 0;
    this.state = { fullscreen: false, monitorRect: null };
  }

  _resetToDesktop() {
    this.consecutiveTrue = 0;
    if (this.state.fullscreen) {
      this.state = { fullscreen: false, monitorRect: null };
      this.onChange(this.snapshot());
    }
  }

  _armHeartbeat(child) {
    clearTimeout(this.heartbeatTimer);
    const timeoutMs = Math.max(5500, this.intervalMs * 3 + 500);
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      if (this.closed || this.child !== child) return;
      this._resetToDesktop();
      try { child.kill(); } catch {}
    }, timeoutMs);
    this.heartbeatTimer.unref?.();
  }

  snapshot() {
    return {
      fullscreen: this.state.fullscreen,
      monitorRect: this.state.monitorRect ? { ...this.state.monitorRect } : null,
    };
  }

  _ensureScriptFile() {
    const hash = crypto.createHash('sha1').update(FULLSCREEN_WORKER_SCRIPT).digest('hex').slice(0, 12);
    const file = path.join(os.tmpdir(), `ag-maid-fs-${hash}.ps1`);
    try {
      if (!fs.existsSync(file)) {
        fs.writeFileSync(file, '\uFEFF' + FULLSCREEN_WORKER_SCRIPT, 'utf8');
      }
    } catch {}
    return file;
  }

  applySample(raw) {
    const sample = parseFullscreenSample(raw);
    const prev = this.state;
    if (sample.fullscreen) {
      this.consecutiveTrue += 1;
      if (this.consecutiveTrue >= this.enterDebounceCount) {
        const nextRect = sample.monitorRect;
        const rectChanged = JSON.stringify(prev.monitorRect) !== JSON.stringify(nextRect);
        if (!prev.fullscreen || rectChanged) {
          this.state = { fullscreen: true, monitorRect: nextRect };
          this.onChange(this.snapshot());
        }
      }
    } else {
      this.consecutiveTrue = 0;
      if (prev.fullscreen) {
        this.state = { fullscreen: false, monitorRect: null };
        this.onChange(this.snapshot());
      }
    }
    return this.snapshot();
  }

  syncEnabled() {
    if (this.closed || this.platform !== 'win32') return this;
    if (this.isEnabled()) {
      this.start();
    } else {
      this._stopWorker();
      this.consecutiveTrue = 0;
      if (this.state.fullscreen) {
        this.state = { fullscreen: false, monitorRect: null };
        this.onChange(this.snapshot());
      }
    }
    return this;
  }

  start() {
    if (this.closed || this.platform !== 'win32' || !this.isEnabled()) return this;
    if (this.child && !this.child.killed && this.child.exitCode === null) return this;
    if (this.restarts > 6) return this;
    this.restarts += 1;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    const scriptFile = this._ensureScriptFile();
    const child = this.spawn(
      powershellExecutable(this.env),
      [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptFile, '-OwnPid', String(this.ownPid), '-IntervalMs', String(this.intervalMs),
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: this.env },
    );
    this.child = child;
    this._armHeartbeat(child);
    child.stdout?.on('data', chunk => {
      this.buffer += this.decoder.write(chunk);
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).replace(/^\uFEFF/, '').trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line || !line.startsWith('{')) continue;
        try {
          this.restarts = 0;
          if (!this.closed && this.isEnabled()) {
            this._armHeartbeat(child);
            this.applySample(JSON.parse(line));
          }
        } catch {}
      }
      if (this.buffer.length > 32 * 1024) this.buffer = '';
    });
    const onExit = () => {
      if (this.child === child) {
        clearTimeout(this.heartbeatTimer);
        this.heartbeatTimer = null;
        this.child = null;
      }
      // Fail open on worker loss so windows never stay stuck hidden after fullscreen exits
      this._resetToDesktop();
      if (!this.closed && this.isEnabled() && this.restarts <= 6) {
        clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          this.start();
        }, 2500);
        this.restartTimer.unref?.();
      }
    };
    child.once('exit', onExit);
    child.once('error', onExit);
    return this;
  }

  _stopWorker() {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = null;
    if (this.child) {
      try { this.child.kill(); } catch {}
      this.child = null;
    }
  }

  close() {
    this.closed = true;
    this._stopWorker();
  }
}

module.exports = {
  FullscreenMonitor,
  FULLSCREEN_WORKER_SCRIPT,
  parseFullscreenSample,
  rectsIntersect,
};
