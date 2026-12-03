'use strict';

// Windows System Media Transport Controls (SMTC) integration via one persistent
// lightweight PowerShell WinRT worker. Zero native compilation, zero polling churn,
// works across NetEase Cloud Music, QQ Music, Spotify, Edge/Chrome, PotPlayer, etc.
const { spawn: nativeSpawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { powershellExecutable } = require('./windows-system.cjs');

const MEDIA_WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$script:AsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`1' + String.raw`'
})[0]
function Await-WinRt($WinRtTask, $ResultType) {
  $asTask = $script:AsTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  if (-not $netTask.Wait(2500)) { return $null }
  return $netTask.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
$script:Mgr = Await-WinRt ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

function Read-MediaState {
  if ($null -eq $script:Mgr) {
    return @{ available = $false; active = $false; status = 'stopped'; title = ''; artist = ''; album = ''; appId = '' }
  }
  $session = $script:Mgr.GetCurrentSession()
  if ($null -eq $session) {
    return @{ available = $true; active = $false; status = 'stopped'; title = ''; artist = ''; album = ''; appId = '' }
  }
  $pb = $session.GetPlaybackInfo()
  $status = if ($null -ne $pb) { "$($pb.PlaybackStatus)".ToLower() } else { 'stopped' }
  $controls = if ($null -ne $pb) { $pb.Controls } else { $null }
  $props = $null
  try {
    $props = Await-WinRt ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  } catch {}
  return @{
    available = $true
    active = ($status -eq 'playing' -or $status -eq 'paused')
    status = $status
    title = if ($null -ne $props -and $null -ne $props.Title) { "$($props.Title)" } else { '' }
    artist = if ($null -ne $props -and $null -ne $props.Artist) { "$($props.Artist)" } else { '' }
    album = if ($null -ne $props -and $null -ne $props.AlbumTitle) { "$($props.AlbumTitle)" } else { '' }
    appId = if ($null -ne $session.SourceAppUserModelId) { "$($session.SourceAppUserModelId)" } else { '' }
    canToggle = if ($null -ne $controls) { [bool]($controls.IsPlayPauseToggleEnabled -or $controls.IsPlayEnabled -or $controls.IsPauseEnabled) } else { $true }
    canNext = if ($null -ne $controls) { [bool]$controls.IsNextEnabled } else { $true }
    canPrevious = if ($null -ne $controls) { [bool]$controls.IsPreviousEnabled } else { $true }
  }
}

while ($null -ne ($cmd = [Console]::In.ReadLine())) {
  $cmd = $cmd.Trim()
  if (-not $cmd) { continue }
  try {
    if ($cmd -eq 'query') {
      $res = Read-MediaState
      [Console]::Out.WriteLine((ConvertTo-Json -InputObject $res -Compress))
    } elseif ($cmd -in @('toggle', 'play', 'pause', 'next', 'previous')) {
      $ok = $false
      $session = if ($null -ne $script:Mgr) { $script:Mgr.GetCurrentSession() } else { $null }
      if ($null -ne $session) {
        if ($cmd -eq 'toggle') { $ok = [bool](Await-WinRt ($session.TryTogglePlayPauseAsync()) ([bool])) }
        elseif ($cmd -eq 'play') { $ok = [bool](Await-WinRt ($session.TryPlayAsync()) ([bool])) }
        elseif ($cmd -eq 'pause') { $ok = [bool](Await-WinRt ($session.TryPauseAsync()) ([bool])) }
        elseif ($cmd -eq 'next') { $ok = [bool](Await-WinRt ($session.TrySkipNextAsync()) ([bool])) }
        elseif ($cmd -eq 'previous') { $ok = [bool](Await-WinRt ($session.TrySkipPreviousAsync()) ([bool])) }
      }
      Start-Sleep -Milliseconds 120
      $state = Read-MediaState
      $state.ok = $ok
      [Console]::Out.WriteLine((ConvertTo-Json -InputObject $state -Compress))
    } else {
      [Console]::Out.WriteLine('{"available":false,"active":false,"status":"stopped","ok":false}')
    }
  } catch {
    [Console]::Out.WriteLine('{"available":false,"active":false,"status":"stopped","ok":false}')
  }
  [Console]::Out.Flush()
}
`;

const KNOWN_APPS = [
  [/cloudmusic/i, '网易云音乐'],
  [/qqmusic/i, 'QQ 音乐'],
  [/kugou/i, '酷狗音乐'],
  [/kuwo/i, '酷我音乐'],
  [/spotify/i, 'Spotify'],
  [/applemusic|itunes/i, 'Apple Music'],
  [/yesplaymusic/i, 'YesPlayMusic'],
  [/lx-music/i, '落雪音乐'],
  [/foobar2000/i, 'foobar2000'],
  [/potplayer/i, 'PotPlayer'],
  [/vlc/i, 'VLC'],
  [/musicbee/i, 'MusicBee'],
  [/aimp/i, 'AIMP'],
  [/bilibili/i, 'Bilibili'],
  [/msedge|edge/i, 'Edge'],
  [/chrome/i, 'Chrome'],
  [/firefox/i, 'Firefox'],
  [/brave/i, 'Brave'],
  [/arc/i, 'Arc'],
  [/electron/i, 'Desktop'],
];

function formatAppName(appId) {
  if (typeof appId !== 'string' || !appId.trim()) return '';
  const trimmed = appId.trim();
  for (const [pattern, label] of KNOWN_APPS) {
    if (pattern.test(trimmed)) return label;
  }
  const base = trimmed.split(/[\\!]/).pop() || trimmed;
  return base.replace(/\.exe$/i, '').slice(0, 24);
}

function normalizeStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (s === 'playing') return 'playing';
  if (s === 'paused') return 'paused';
  return 'stopped';
}

function parseMediaPayload(raw) {
  if (!raw || typeof raw !== 'object') {
    return { available: false, active: false, status: 'stopped', title: '', artist: '', album: '', appId: '', appName: '', canToggle: false, canNext: false, canPrevious: false };
  }
  const status = normalizeStatus(raw.status);
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 120) : '';
  const artist = typeof raw.artist === 'string' ? raw.artist.trim().slice(0, 100) : '';
  const album = typeof raw.album === 'string' ? raw.album.trim().slice(0, 100) : '';
  const appId = typeof raw.appId === 'string' ? raw.appId.trim().slice(0, 160) : '';
  const active = Boolean((status === 'playing' || status === 'paused') && (title || artist || appId));
  return {
    available: raw.available !== false,
    active,
    status: active ? status : 'stopped',
    title: active ? title : '',
    artist: active ? artist : '',
    album: active ? album : '',
    appId: active ? appId : '',
    appName: active ? formatAppName(appId) : '',
    canToggle: raw.canToggle !== false,
    canNext: raw.canNext !== false,
    canPrevious: raw.canPrevious !== false,
    ...(typeof raw.ok === 'boolean' ? { ok: raw.ok } : {}),
  };
}

function mediaSignature(m) {
  return JSON.stringify([m.available, m.active, m.status, m.title, m.artist, m.appName, m.canToggle, m.canNext, m.canPrevious]);
}

function demoMedia() {
  return {
    available: true,
    active: true,
    status: 'playing',
    title: 'Starlight Coding Lo-Fi',
    artist: 'Starcat Radio',
    album: 'Midnight Commits',
    appId: 'Spotify.exe',
    appName: 'Spotify',
    canToggle: true,
    canNext: true,
    canPrevious: true,
  };
}

class MediaService {
  constructor({
    platform = process.platform,
    intervalMs = 2200,
    timeoutMs = 3500,
    spawn = nativeSpawn,
    env = process.env,
    isEnabled = () => true,
    onUpdate = () => {},
  } = {}) {
    this.platform = platform;
    this.intervalMs = intervalMs;
    this.timeoutMs = timeoutMs;
    this.spawn = spawn;
    this.env = env;
    this.isEnabled = isEnabled;
    this.onUpdate = onUpdate;
    this.child = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.queue = [];
    this.timer = null;
    this.closed = false;
    this.restarts = 0;
    this.current = parseMediaPayload({ available: platform === 'win32', active: false, status: 'stopped' });
    this.lastSig = mediaSignature(this.current);
  }

  snapshot() {
    return { ...this.current };
  }

  _ensureWorker() {
    if (this.closed || this.platform !== 'win32') return null;
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    if (this.restarts > 6) return null;
    this.restarts++;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    const encoded = Buffer.from(MEDIA_WORKER_SCRIPT, 'utf16le').toString('base64');
    const child = this.spawn(
      powershellExecutable(this.env),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: this.env },
    );
    this.child = child;
    child.stdout?.on('data', chunk => {
      this.buffer += this.decoder.write(chunk);
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).replace(/^\uFEFF/, '').trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line || !line.startsWith('{')) continue;
        const next = this.queue.shift();
        if (!next) continue;
        clearTimeout(next.timer);
        try { next.resolve(JSON.parse(line)); }
        catch { next.resolve(null); }
      }
      if (this.buffer.length > 64 * 1024) this.buffer = '';
    });
    const cleanup = () => {
      if (this.child === child) this.child = null;
      while (this.queue.length) {
        const item = this.queue.shift();
        clearTimeout(item.timer);
        item.resolve(null);
      }
    };
    child.once('exit', cleanup);
    child.once('error', cleanup);
    return child;
  }

  _send(command) {
    if (this.closed || this.platform !== 'win32') return Promise.resolve(null);
    const child = this._ensureWorker();
    if (!child || !child.stdin?.writable) return Promise.resolve(null);
    return new Promise(resolve => {
      const entry = { resolve, timer: null };
      entry.timer = setTimeout(() => {
        const idx = this.queue.indexOf(entry);
        if (idx !== -1) this.queue.splice(idx, 1);
        resolve(null);
      }, this.timeoutMs);
      entry.timer.unref?.();
      this.queue.push(entry);
      try {
        child.stdin.write(command + '\n');
      } catch {
        const idx = this.queue.indexOf(entry);
        if (idx !== -1) this.queue.splice(idx, 1);
        clearTimeout(entry.timer);
        resolve(null);
      }
    });
  }

  _apply(parsed) {
    const next = parseMediaPayload(parsed);
    const sig = mediaSignature(next);
    this.current = next;
    if (sig !== this.lastSig) {
      this.lastSig = sig;
      this.onUpdate(this.snapshot());
    }
    return this.snapshot();
  }

  async poll() {
    if (this.closed) return this.snapshot();
    if (!this.isEnabled()) {
      return this._apply({ available: this.platform === 'win32', active: false, status: 'stopped' });
    }
    const raw = await this._send('query');
    if (raw) {
      this.restarts = 0;
      return this._apply(raw);
    }
    return this.snapshot();
  }

  async control(command) {
    const allowed = ['toggle', 'play', 'pause', 'next', 'previous'];
    const normalized = command === 'play-pause' ? 'toggle' : command;
    if (!allowed.includes(normalized)) {
      return { ok: false, media: this.snapshot() };
    }
    if (this.closed || this.platform !== 'win32') {
      return { ok: false, media: this.snapshot() };
    }
    const raw = await this._send(normalized);
    if (!raw) return { ok: false, media: this.snapshot() };
    const media = this._apply(raw);
    return { ok: raw.ok !== false, media };
  }

  start() {
    if (this.closed || this.platform !== 'win32' || this.timer) return this;
    const loop = async () => {
      if (this.closed) return;
      try { await this.poll(); } catch {}
      if (!this.closed) {
        this.timer = setTimeout(loop, this.intervalMs);
        this.timer.unref?.();
      }
    };
    void loop();
    return this;
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = null;
    while (this.queue.length) {
      const item = this.queue.shift();
      clearTimeout(item.timer);
      item.resolve(null);
    }
    if (this.child) {
      try { this.child.stdin?.end(); } catch {}
      try { this.child.kill(); } catch {}
      this.child = null;
    }
  }
}

module.exports = {
  MediaService,
  MEDIA_WORKER_SCRIPT,
  formatAppName,
  parseMediaPayload,
  demoMedia,
};
