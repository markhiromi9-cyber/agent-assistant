'use strict';

// Windows 10/11 Native Offline OCR + DPI-aware Screen Capture Service.
// Uses a single lazy-started persistent PowerShell WinRT worker (Windows.Media.Ocr)
// so zero external models or native addons are needed. Auto-upscales small regions
// with clean padding for crisp recognition of small UI & code fonts.
const fs = require('node:fs');
const { spawn: nativeSpawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { powershellExecutable } = require('./windows-system.cjs');

const OCR_WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MaidOcrDpi {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
  [void][MaidOcrDpi]::SetProcessDPIAware()
} catch {}

$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Foundation.IAsyncOperation` + '`1' + String.raw`, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]

$script:AsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`1' + String.raw`'
})[0]

function Await-WinRt($WinRtTask, $ResultType) {
  $asTask = $script:AsTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  if (-not $netTask.Wait(8000)) { throw 'OCR WinRT operation timed out' }
  return $netTask.Result
}

function Get-AvailableLanguages {
  try {
    return @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { "$($_.LanguageTag)" })
  } catch {
    return @()
  }
}

$script:EngineCache = @{}
function Get-OcrEngine([string]$LangTag) {
  $key = if ($LangTag) { $LangTag.ToLowerInvariant() } else { 'auto' }
  if ($script:EngineCache.ContainsKey($key)) { return $script:EngineCache[$key] }
  $engine = $null
  if ($LangTag -and $LangTag -ne 'auto') {
    try {
      $langObj = New-Object Windows.Globalization.Language($LangTag)
      if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($langObj)) {
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langObj)
      }
    } catch {}
  }
  if ($null -eq $engine) {
    try { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() } catch {}
  }
  if ($null -eq $engine) {
    $avail = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages)
    if ($avail.Count -gt 0) {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($avail[0])
    }
  }
  if ($null -ne $engine) { $script:EngineCache[$key] = $engine }
  return $engine
}

function Capture-ScreenRegion($x, $y, $w, $h, $outPath) {
  $bmp = New-Object System.Drawing.Bitmap([int]$w, [int]$h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $gfx = $null
  try {
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    $gfx.CopyFromScreen([int]$x, [int]$y, 0, 0, $bmp.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
    $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    return @{ ok = $true; width = [int]$w; height = [int]$h }
  } finally {
    if ($null -ne $gfx) { $gfx.Dispose() }
    $bmp.Dispose()
  }
}

function Recognize-ImageFile($imgPath, $rx, $ry, $rw, $rh, $langTag) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $engine = Get-OcrEngine $langTag
  $avail = Get-AvailableLanguages
  if ($null -eq $engine) {
    return @{ ok = $false; error = 'no-ocr-language'; availableLanguages = $avail }
  }
  $bytes = [System.IO.File]::ReadAllBytes($imgPath)
  $srcStream = New-Object System.IO.MemoryStream(, $bytes)
  $srcBmp = $null
  $prepBmp = $null
  $outStream = $null
  $winrtStream = $null
  try {
    $srcBmp = New-Object System.Drawing.Bitmap($srcStream)
    $cx = [Math]::Max(0, [Math]::Min($srcBmp.Width - 1, [int][Math]::Floor($rx * $srcBmp.Width)))
    $cy = [Math]::Max(0, [Math]::Min($srcBmp.Height - 1, [int][Math]::Floor($ry * $srcBmp.Height)))
    $cw = [Math]::Max(4, [Math]::Min($srcBmp.Width - $cx, [int][Math]::Ceiling($rw * $srcBmp.Width)))
    $ch = [Math]::Max(4, [Math]::Min($srcBmp.Height - $cy, [int][Math]::Ceiling($rh * $srcBmp.Height)))

    $scale = 1
    if (($cw -lt 760 -or $ch -lt 240) -and ($cw * 2 -le 3200) -and ($ch * 2 -le 3200)) {
      $scale = 2
    }
    $pad = 12
    $dstW = [int]($cw * $scale + $pad * 2)
    $dstH = [int]($ch * $scale + $pad * 2)
    $prepBmp = New-Object System.Drawing.Bitmap($dstW, $dstH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $gfx = [System.Drawing.Graphics]::FromImage($prepBmp)
    try {
      $bgColor = $srcBmp.GetPixel($cx, $cy)
      $gfx.Clear($bgColor)
      $gfx.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $gfx.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $gfx.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $srcRect = New-Object System.Drawing.Rectangle($cx, $cy, $cw, $ch)
      $dstRect = New-Object System.Drawing.Rectangle($pad, $pad, [int]($cw * $scale), [int]($ch * $scale))
      $gfx.DrawImage($srcBmp, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
    } finally {
      $gfx.Dispose()
    }

    $outStream = New-Object System.IO.MemoryStream
    $prepBmp.Save($outStream, [System.Drawing.Imaging.ImageFormat]::Png)
    $outStream.Position = 0
    $winrtStream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($outStream)
    $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($winrtStream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $softwareBitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocrResult = Await-WinRt ($engine.RecognizeAsync($softwareBitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @()
    foreach ($line in $ocrResult.Lines) {
      if ($null -ne $line -and $line.Text) { $lines += "$($line.Text)" }
    }
    $sw.Stop()
    return @{
      ok = $true
      lines = $lines
      language = "$($engine.RecognizerLanguage.LanguageTag)"
      availableLanguages = $avail
      elapsedMs = [int]$sw.ElapsedMilliseconds
    }
  } finally {
    if ($null -ne $winrtStream) { try { $winrtStream.Dispose() } catch {} }
    if ($null -ne $outStream) { $outStream.Dispose() }
    if ($null -ne $prepBmp) { $prepBmp.Dispose() }
    if ($null -ne $srcBmp) { $srcBmp.Dispose() }
    $srcStream.Dispose()
  }
}

while ($null -ne ($rawLine = [Console]::In.ReadLine())) {
  $rawLine = $rawLine.Trim()
  if (-not $rawLine) { continue }
  try {
    $req = ConvertFrom-Json -InputObject $rawLine
    if ($req.cmd -eq 'info') {
      $langs = Get-AvailableLanguages
      $res = @{ ok = $true; available = ($langs.Count -gt 0); languages = $langs }
    } elseif ($req.cmd -eq 'capture') {
      $res = Capture-ScreenRegion $req.x $req.y $req.w $req.h $req.out
    } elseif ($req.cmd -eq 'ocr') {
      $rx = if ($null -ne $req.rx) { [double]$req.rx } else { 0.0 }
      $ry = if ($null -ne $req.ry) { [double]$req.ry } else { 0.0 }
      $rw = if ($null -ne $req.rw) { [double]$req.rw } else { 1.0 }
      $rh = if ($null -ne $req.rh) { [double]$req.rh } else { 1.0 }
      $lang = if ($req.lang) { [string]$req.lang } else { 'auto' }
      $res = Recognize-ImageFile ([string]$req.path) $rx $ry $rw $rh $lang
    } else {
      $res = @{ ok = $false; error = 'unknown-command' }
    }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $res -Compress -Depth 4))
  } catch {
    $errObj = @{ ok = $false; error = "$($_.Exception.Message)" }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $errObj -Compress))
  }
  [Console]::Out.Flush()
}
`;

// Windows OCR (zh-Hans / ja / ko) inserts spaces between adjacent CJK glyphs.
// Strip spaces strictly between CJK characters & CJK punctuation while preserving
// normal spacing between Latin words and code tokens.
const CJK_CHAR = '[\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff]';
const CJK_PUNCT = '[，。！？；：、（）【】《》「」『』·—…]';
const RE_CJK_CJK = new RegExp(`(${CJK_CHAR})[ \\t]+(?=${CJK_CHAR})`, 'g');
const RE_CJK_PUNCT_BEFORE = new RegExp(`[ \\t]+(?=${CJK_PUNCT})`, 'g');
const RE_CJK_PUNCT_AFTER = new RegExp(`(${CJK_PUNCT})[ \\t]+(?=${CJK_CHAR})`, 'g');

function toStringArray(value) {
  if (Array.isArray(value)) return value.map(v => String(v ?? '')).filter(Boolean);
  if (typeof value === 'string' && value) return [value];
  return [];
}

function cleanOcrLine(line) {
  let out = String(line || '').trim();
  if (!out) return '';
  // Repeat CJK collapse once so alternating runs collapse fully
  out = out.replace(RE_CJK_CJK, '$1').replace(RE_CJK_CJK, '$1');
  out = out.replace(RE_CJK_PUNCT_BEFORE, '').replace(RE_CJK_PUNCT_AFTER, '$1');
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

function cleanOcrText(lines) {
  if (typeof lines === 'string') lines = lines.split(/\r?\n/);
  if (!Array.isArray(lines)) return '';
  return lines.map(cleanOcrLine).filter(Boolean).join('\n').trim();
}

function demoOcr() {
  return {
    available: true,
    busy: false,
    phase: 'ready', // 'idle' | 'capturing' | 'recognizing' | 'translating' | 'ready' | 'error'
    sourceText: 'Fast Offline OCR & Translation',
    translatedText: '极速离线截屏取字与翻译',
    sourceLang: 'en',
    targetLang: 'zh-CN',
    directionLabel: 'EN → 中文',
    ocrLanguage: 'zh-Hans-CN',
    provider: 'google',
    error: '',
    updatedAt: Date.now(),
  };
}

class OcrService {
  constructor({
    platform = process.platform,
    timeoutMs = 12_000,
    spawn = nativeSpawn,
    env = process.env,
  } = {}) {
    this.platform = platform;
    this.timeoutMs = timeoutMs;
    this.spawn = spawn;
    this.env = env;
    this.child = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.queue = [];
    this.closed = false;
    this.restarts = 0;
  }

  _ensureWorker() {
    if (this.closed || this.platform !== 'win32') return null;
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    if (this.restarts > 6) return null;
    this.restarts++;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    const encoded = Buffer.from(OCR_WORKER_SCRIPT, 'utf16le').toString('base64');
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
        catch { next.resolve({ ok: false, error: 'invalid-json' }); }
      }
      if (this.buffer.length > 256 * 1024) this.buffer = '';
    });
    const cleanup = () => {
      if (this.child === child) this.child = null;
      while (this.queue.length) {
        const item = this.queue.shift();
        clearTimeout(item.timer);
        item.resolve({ ok: false, error: 'worker-exited' });
      }
    };
    child.once('exit', cleanup);
    child.once('error', cleanup);
    return child;
  }

  _send(payload) {
    if (this.closed || this.platform !== 'win32') {
      return Promise.resolve({ ok: false, error: 'unsupported-platform' });
    }
    const child = this._ensureWorker();
    if (!child || !child.stdin?.writable) {
      return Promise.resolve({ ok: false, error: 'worker-unavailable' });
    }
    return new Promise(resolve => {
      const cleanupPath = payload?.cmd === 'capture' && typeof payload.out === 'string' ? payload.out : null;
      const entry = { resolve, timer: null, cleanupPath };
      entry.timer = setTimeout(() => {
        const idx = this.queue.indexOf(entry);
        if (idx !== -1) this.queue.splice(idx, 1);
        if (cleanupPath) {
          const unlinkSafe = () => { try { fs.unlinkSync(cleanupPath); } catch {} };
          unlinkSafe();
          // Terminate the timed-out writer worker and re-unlink once exited so a delayed write cannot leak full-screen PNGs in TEMP!
          if (this.child === child) {
            this.child = null;
            child.once('exit', unlinkSafe);
            try { child.kill(); } catch {}
          }
        }
        resolve({ ok: false, error: 'timeout' });
      }, this.timeoutMs);
      entry.timer.unref?.();
      this.queue.push(entry);
      try {
        child.stdin.write(JSON.stringify(payload) + '\n');
      } catch {
        const idx = this.queue.indexOf(entry);
        if (idx !== -1) this.queue.splice(idx, 1);
        clearTimeout(entry.timer);
        if (cleanupPath) { try { fs.unlinkSync(cleanupPath); } catch {} }
        resolve({ ok: false, error: 'write-failed' });
      }
    });
  }

  async getInfo() {
    if (this.platform !== 'win32') return { ok: false, available: false, languages: [] };
    const res = await this._send({ cmd: 'info' });
    if (res?.ok) this.restarts = 0;
    const languages = toStringArray(res?.languages);
    return {
      ok: res?.ok === true,
      available: res?.available === true || languages.length > 0,
      languages,
    };
  }

  async captureScreen({ x, y, width, height, outPath }) {
    if (!outPath || !Number.isFinite(width) || !Number.isFinite(height) || width < 4 || height < 4) {
      return { ok: false, error: 'invalid-bounds' };
    }
    const res = await this._send({
      cmd: 'capture',
      x: Math.round(x || 0),
      y: Math.round(y || 0),
      w: Math.round(width),
      h: Math.round(height),
      out: outPath,
    });
    if (res?.ok) this.restarts = 0;
    return res || { ok: false, error: 'capture-failed' };
  }

  async recognizeFile(imgPath, { rect = null, lang = 'auto' } = {}) {
    if (!imgPath || !fs.existsSync(imgPath)) {
      return { ok: false, error: 'file-missing', text: '', lines: [] };
    }
    const rx = rect && Number.isFinite(rect.rx) ? Math.max(0, Math.min(0.999, rect.rx)) : 0;
    const ry = rect && Number.isFinite(rect.ry) ? Math.max(0, Math.min(0.999, rect.ry)) : 0;
    const rw = rect && Number.isFinite(rect.rw) ? Math.max(0.001, Math.min(1 - rx, rect.rw)) : 1;
    const rh = rect && Number.isFinite(rect.rh) ? Math.max(0.001, Math.min(1 - ry, rect.rh)) : 1;
    const res = await this._send({ cmd: 'ocr', path: imgPath, rx, ry, rw, rh, lang });
    if (!res?.ok) {
      return {
        ok: false,
        error: res?.error || 'ocr-failed',
        text: '',
        lines: [],
        availableLanguages: toStringArray(res?.availableLanguages),
      };
    }
    this.restarts = 0;
    const lines = toStringArray(res.lines);
    const text = cleanOcrText(lines);
    return {
      ok: true,
      text,
      lines,
      language: typeof res.language === 'string' ? res.language : '',
      availableLanguages: toStringArray(res.availableLanguages),
      elapsedMs: Number(res.elapsedMs) || 0,
    };
  }

  close() {
    this.closed = true;
    while (this.queue.length) {
      const item = this.queue.shift();
      clearTimeout(item.timer);
      item.resolve({ ok: false, error: 'closed' });
    }
    if (this.child) {
      try { this.child.stdin?.end(); } catch {}
      try { this.child.kill(); } catch {}
      this.child = null;
    }
  }
}

module.exports = {
  OcrService,
  OCR_WORKER_SCRIPT,
  cleanOcrLine,
  cleanOcrText,
  demoOcr,
};
