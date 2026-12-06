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
  $rate = 1.0
  try {
    if ($null -ne $pb -and $null -ne $pb.PlaybackRate -and [double]$pb.PlaybackRate -gt 0) {
      $rate = [double]$pb.PlaybackRate
    }
  } catch {}
  $posMs = 0
  $startMs = 0
  $endMs = 0
  $updatedUtcMs = 0
  $hasTimeline = $false
  try {
    $tl = $session.GetTimelineProperties()
    if ($null -ne $tl) {
      $posMs = [Math]::Max(0, [long][Math]::Round($tl.Position.TotalMilliseconds))
      $startMs = [Math]::Max(0, [long][Math]::Round($tl.StartTime.TotalMilliseconds))
      $endMs = [Math]::Max(0, [long][Math]::Round($tl.EndTime.TotalMilliseconds))
      if ($tl.LastUpdatedTime.Year -gt 1970) {
        $updatedUtcMs = [long]$tl.LastUpdatedTime.ToUnixTimeMilliseconds()
      }
      if ($endMs -gt 0 -or $posMs -gt 0) { $hasTimeline = $true }
    }
  } catch {}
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
    positionMs = $posMs
    startMs = $startMs
    durationMs = $endMs
    lastUpdatedUtcMs = $updatedUtcMs
    playbackRate = $rate
    hasTimeline = $hasTimeline
    canToggle = if ($null -ne $controls) { [bool]($controls.IsPlayPauseToggleEnabled -or $controls.IsPlayEnabled -or $controls.IsPauseEnabled) } else { $true }
    canNext = if ($null -ne $controls) { [bool]$controls.IsNextEnabled } else { $true }
    canPrevious = if ($null -ne $controls) { [bool]$controls.IsPreviousEnabled } else { $true }
  }
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $line = $line.Trim()
  if (-not $line) { continue }
  $reqId = 0
  $cmd = $line
  if ($line -match '^(\d+):(.+)$') {
    $reqId = [int]$Matches[1]
    $cmd = $Matches[2].Trim()
  }
  try {
    if ($cmd -eq 'query') {
      $res = Read-MediaState
      if ($reqId -gt 0) { $res.reqId = $reqId }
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
      if ($reqId -gt 0) { $state.reqId = $reqId }
      [Console]::Out.WriteLine((ConvertTo-Json -InputObject $state -Compress))
    } else {
      $err = @{ available = $false; active = $false; status = 'stopped'; ok = $false }
      if ($reqId -gt 0) { $err.reqId = $reqId }
      [Console]::Out.WriteLine((ConvertTo-Json -InputObject $err -Compress))
    }
  } catch {
    $err = @{ available = $false; active = $false; status = 'stopped'; ok = $false }
    if ($reqId -gt 0) { $err.reqId = $reqId }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $err -Compress))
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

function buildRecordingKey(media) {
  if (!media || !media.active || !media.title) return '';
  const src = String(media.appName || media.appId || 'unknown').toLowerCase().trim();
  const title = String(media.title || '').normalize('NFKC').toLowerCase().trim();
  const artist = String(media.artist || '').normalize('NFKC').toLowerCase().trim();
  const dur = Number(media.durationMs) || 0;
  // Coarse 5s duration bucket separates studio recordings from longer YouTube official MVs
  const durBucket = dur >= 10_000 ? Math.round(dur / 5000) * 5 : 0;
  return `${src}||${title}||${artist}||${durBucket}`;
}

function parseMediaPayload(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      available: false, active: false, status: 'stopped', title: '', artist: '', album: '', appId: '', appName: '', recordingKey: '',
      positionMs: 0, startMs: 0, durationMs: 0, lastUpdatedUtcMs: 0, playbackRate: 1, hasTimeline: false, sampledAtMs: Date.now(),
      canToggle: false, canNext: false, canPrevious: false,
    };
  }
  const status = normalizeStatus(raw.status);
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 120) : '';
  const artist = typeof raw.artist === 'string' ? raw.artist.trim().slice(0, 100) : '';
  const album = typeof raw.album === 'string' ? raw.album.trim().slice(0, 100) : '';
  const appId = typeof raw.appId === 'string' ? raw.appId.trim().slice(0, 160) : '';
  const active = Boolean((status === 'playing' || status === 'paused') && (title || artist || appId));
  const positionMs = active && Number.isFinite(Number(raw.positionMs)) && Number(raw.positionMs) >= 0 ? Math.round(Number(raw.positionMs)) : 0;
  const startMs = active && Number.isFinite(Number(raw.startMs)) && Number(raw.startMs) >= 0 ? Math.round(Number(raw.startMs)) : 0;
  const durationMs = active && Number.isFinite(Number(raw.durationMs)) && Number(raw.durationMs) >= 0 ? Math.round(Number(raw.durationMs)) : 0;
  const lastUpdatedUtcMs = active && Number.isFinite(Number(raw.lastUpdatedUtcMs)) && Number(raw.lastUpdatedUtcMs) > 0 ? Math.round(Number(raw.lastUpdatedUtcMs)) : 0;
  const playbackRate = active && Number.isFinite(Number(raw.playbackRate)) && Number(raw.playbackRate) > 0 && Number(raw.playbackRate) <= 4 ? Number(raw.playbackRate) : 1;
  const hasTimeline = active && (raw.hasTimeline === true || durationMs > 0 || positionMs > 0);
  const appName = active ? formatAppName(appId) : '';
  const result = {
    available: raw.available !== false,
    active,
    status: active ? status : 'stopped',
    title: active ? title : '',
    artist: active ? artist : '',
    album: active ? album : '',
    appId: active ? appId : '',
    appName,
    positionMs,
    startMs,
    durationMs,
    lastUpdatedUtcMs,
    playbackRate,
    hasTimeline,
    sampledAtMs: Date.now(),
    canToggle: raw.canToggle !== false,
    canNext: raw.canNext !== false,
    canPrevious: raw.canPrevious !== false,
    ...(typeof raw.ok === 'boolean' ? { ok: raw.ok } : {}),
  };
  result.recordingKey = buildRecordingKey(result);
  return result;
}

function projectMediaPositionMs(media, nowMs = Date.now()) {
  if (!media || !media.active || !media.hasTimeline) return null;
  let pos = Math.max(0, Number(media.positionMs) || 0);
  if (media.status === 'playing') {
    const anchor = media.lastUpdatedUtcMs > 0 ? media.lastUpdatedUtcMs : (media.sampledAtMs || nowMs);
    const delta = Math.max(0, Math.min(300_000, nowMs - anchor));
    pos += delta * (Number(media.playbackRate) || 1);
  }
  if (media.durationMs > 0) pos = Math.min(media.durationMs, pos);
  return Math.round(pos);
}

function mediaSignature(m) {
  return JSON.stringify([m.available, m.active, m.status, m.title, m.artist, m.appName, m.durationMs, m.playbackRate, m.hasTimeline, m.canToggle, m.canNext, m.canPrevious]);
}

function demoMedia() {
  const now = Date.now();
  return {
    available: true,
    active: true,
    status: 'playing',
    title: 'Starlight Coding Lo-Fi',
    artist: 'Starcat Radio',
    album: 'Midnight Commits',
    appId: 'Spotify.exe',
    appName: 'Spotify',
    recordingKey: 'spotify||starlight coding lo-fi||starcat radio||195',
    positionMs: 16_300,
    startMs: 0,
    durationMs: 196_000,
    lastUpdatedUtcMs: now,
    playbackRate: 1,
    hasTimeline: true,
    sampledAtMs: now,
    trackGeneration: 1,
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
    this.nextReqId = 1;
    this.timer = null;
    this.closed = false;
    this.restarts = 0;
    this.trackGeneration = 0;
    this.lastTrackKey = '';
    this.zeroFreshStuckCount = 0;
    this.current = parseMediaPayload({ available: platform === 'win32', active: false, status: 'stopped' });
    this.current.trackGeneration = 0;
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
        let parsedJson = null;
        try { parsedJson = JSON.parse(line); } catch {}
        // Match by explicit reqId first so late replies from timed-out queries NEVER answer a newer command!
        let idx = -1;
        if (parsedJson && Object.hasOwn(parsedJson, 'reqId')) {
          if (!Number.isInteger(parsedJson.reqId) || parsedJson.reqId <= 0) continue;
          idx = this.queue.findIndex(item => item.reqId === parsedJson.reqId);
          if (idx === -1) continue; // Stale reply for an already-timed-out request -> safely drop!
        } else if (this.queue.length > 0) {
          idx = 0;
        }
        if (idx === -1) continue;
        const [next] = this.queue.splice(idx, 1);
        clearTimeout(next.timer);
        next.resolve(parsedJson);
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
      const reqId = this.nextReqId++;
      const entry = { reqId, resolve, timer: null };
      entry.timer = setTimeout(() => {
        const idx = this.queue.indexOf(entry);
        if (idx !== -1) this.queue.splice(idx, 1);
        resolve(null);
      }, this.timeoutMs);
      entry.timer.unref?.();
      this.queue.push(entry);
      try {
        child.stdin.write(`${reqId}:${command}\n`);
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
    const prev = this.current;
    const trackKey = next.active ? `${next.title}||${next.artist}||${next.album}` : '';
    const trackChanged = trackKey !== this.lastTrackKey;
    if (trackChanged) {
      this.lastTrackKey = trackKey;
      this.trackGeneration += 1;
      this.zeroFreshStuckCount = 0;
    }
    if (trackChanged || next.status !== prev.status) {
      this.zeroFreshStuckCount = 0;
    }
    // Detect broken player clocks that repeatedly report distinct fresh timestamps stuck at position 0 while playing
    if (next.active && next.status === 'playing' && next.hasTimeline && next.positionMs === 0 &&
        prev.active && prev.status === 'playing' && !trackChanged &&
        next.lastUpdatedUtcMs > 0 && next.lastUpdatedUtcMs !== prev.lastUpdatedUtcMs) {
      this.zeroFreshStuckCount += 1;
    } else if (next.positionMs > 0) {
      this.zeroFreshStuckCount = 0;
    }
    if (this.zeroFreshStuckCount >= 3) {
      next.hasTimeline = false;
    }
    next.trackGeneration = this.trackGeneration;

    const sig = mediaSignature(next);
    const now = Date.now();
    const prevProjected = projectMediaPositionMs(prev, now);
    const nextProjected = projectMediaPositionMs(next, now);
    const timelineJumped = prevProjected !== null && nextProjected !== null && Math.abs(nextProjected - prevProjected) >= 1600;
    const anchorUpdated = next.lastUpdatedUtcMs > 0 && next.lastUpdatedUtcMs !== prev.lastUpdatedUtcMs &&
      (next.positionMs !== prev.positionMs || next.status !== prev.status);

    this.current = next;
    if (sig !== this.lastSig || trackChanged || timelineJumped || anchorUpdated) {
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
  buildRecordingKey,
  projectMediaPositionMs,
  demoMedia,
};
