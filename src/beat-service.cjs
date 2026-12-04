'use strict';

// Real-Time Windows WASAPI Loopback PCM Beat & Tempo Tracker.
// Runs in a dedicated hidden PowerShell C# COM worker (separate from SMTC media-service
// so playback commands never block audio analysis). Captures the default multimedia render
// endpoint in shared loopback mode (zero mic permission, zero native npm compilation),
// computes weighted low-pass (45-180 Hz) + midrange onset energy flux, tracks live BPM
// via autocorrelation (65-180 BPM) + unwrapped beat phase, and automatically falls back
// to IAudioMeterInformation if PCM initialization is unavailable.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn: nativeSpawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { powershellExecutable } = require('./windows-system.cjs');

const BEAT_WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)

Add-Type -TypeDefinition @'
using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

[Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"), ComImport] class MaidMMDeviceEnumeratorCom {}
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMaidMMDeviceEnumerator {
  int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMaidMMDevice ppEndpoint);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMaidMMDevice {
  int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
}
[Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMaidAudioClient {
  int Initialize(int ShareMode, uint StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
  int GetBufferSize(out uint pNumBufferFrames);
  int GetStreamLatency(out long phnsLatency);
  int GetCurrentPadding(out uint pNumPaddingFrames);
  int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
  int GetMixFormat(out IntPtr ppDeviceFormat);
  int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
  int Start();
  int Stop();
  int Reset();
  int SetEventHandle(IntPtr eventHandle);
  int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
}
[Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMaidAudioCaptureClient {
  int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
  int ReleaseBuffer(uint NumFramesRead);
  int GetNextPacketSize(out uint pNumFramesInNextPacket);
}
[Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMaidAudioMeterInformation {
  int GetPeakValue(out float pfPeak);
}

public static class MaidBeatEngine {
  static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
  static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
  static readonly Guid IID_IAudioMeterInformation = new Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064");

  const int HOP_MS = 10;          // 100 Hz flux analysis rate
  const int FLUX_HIST = 800;      // 8.0 seconds for BPM autocorrelation
  const int MED_WIN = 150;        // 1.5 seconds adaptive median + MAD window

  static double[] fluxRing = new double[FLUX_HIST];
  static int fluxHead = 0;
  static int fluxCount = 0;
  static double[] scratch = new double[MED_WIN];

  static double lp1 = 0, lp2 = 0, hp1 = 0, prevIn = 0;
  static double prevBassLog = 0, prevMidLog = 0;
  static double bassAcc = 0, midAcc = 0, fullAcc = 0;
  static int hopSamples = 0;

  static double bpm = 112.0;
  static double beatPos = 0.0;
  static double phaseTrim = 0.0;
  static long lastTrimBeat = -1;
  static double confidence = 0.0;
  static double periodicity = 0.0;
  static double lastOnsetStrength = 0.0;
  static long lastOnsetMs = -10000;
  static long lastSoundMs = -10000;
  static long lastTempoMs = 0;
  static long lastEmitMs = 0;
  static double smoothEnergy = 0.0;
  static int streamGen = 0;

  static void ResetFilters() {
    lp1 = lp2 = hp1 = prevIn = 0;
    prevBassLog = prevMidLog = 0;
    bassAcc = midAcc = fullAcc = 0;
    hopSamples = 0;
    fluxHead = 0;
    fluxCount = 0;
    Array.Clear(fluxRing, 0, fluxRing.Length);
    confidence = 0;
    periodicity = 0;
    phaseTrim = 0;
    lastTrimBeat = -1;
    smoothEnergy = 0;
    streamGen++;
  }

  static void EmitJson(string mode, double energy, double onsetStrength, bool isOnset, long nowMs) {
    double rate = Math.Max(0.8, (bpm / 60.0) + phaseTrim);
    string line = string.Format(
      CultureInfo.InvariantCulture,
      "{{\"mode\":\"{0}\",\"bpm\":{1:F1},\"rate\":{2:F4},\"beat\":{3:F4},\"gen\":{4},\"confidence\":{5:F3},\"energy\":{6:F3},\"onset\":{7:F3},\"hit\":{8},\"silent\":{9},\"ts\":{10}}}",
      mode,
      bpm,
      rate,
      beatPos,
      streamGen,
      confidence,
      energy,
      onsetStrength,
      isOnset ? "true" : "false",
      (nowMs - lastSoundMs > 600) ? "true" : "false",
      DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
    );
    Console.Out.WriteLine(line);
    Console.Out.Flush();
  }

  static double EstimateTempo(double hopHz) {
    if (fluxCount < 220) return bpm;
    int n = Math.Min(fluxCount, FLUX_HIST);
    double bestScore = -1.0;
    double bestNorm = 0.0;
    int minLag = Math.Max(6, (int)Math.Round(hopHz * 60.0 / 178.0));
    int maxLag = Math.Min(n / 2, (int)Math.Round(hopHz * 60.0 / 66.0));
    if (maxLag <= minLag) return bpm;
    int bestLag = Math.Max(minLag, Math.Min(maxLag, (int)Math.Round(hopHz * 60.0 / Math.Max(65.0, Math.Min(180.0, bpm)))));
    double prevLag = hopHz * 60.0 / Math.Max(65.0, Math.Min(180.0, bpm));

    double mean = 0;
    for (int i = 0; i < n; i++) mean += fluxRing[(fluxHead - 1 - i + FLUX_HIST) % FLUX_HIST];
    mean /= n;

    double varSum = 0;
    for (int i = 0; i < n; i++) {
      double d = fluxRing[(fluxHead - 1 - i + FLUX_HIST) % FLUX_HIST] - mean;
      varSum += d * d;
    }
    double variance = varSum / Math.Max(1, n);
    if (variance < 1e-8) { periodicity = 0; return bpm; }

    for (int lag = minLag; lag <= maxLag; lag++) {
      double ac = 0;
      int lim = n - lag;
      for (int i = 0; i < lim; i++) {
        double a = fluxRing[(fluxHead - 1 - i + FLUX_HIST) % FLUX_HIST] - mean;
        double b = fluxRing[(fluxHead - 1 - i - lag + FLUX_HIST) % FLUX_HIST] - mean;
        ac += a * b;
      }
      double norm = ac / Math.Max(1, lim);
      double candBpm = (hopHz * 60.0) / lag;
      double prior = 1.0 - 0.16 * Math.Abs(lag - prevLag) / Math.Max(1.0, (double)(maxLag - minLag));
      if (candBpm >= 84 && candBpm <= 146) prior *= 1.08;
      double score = norm * prior;
      if (score > bestScore) {
        bestScore = score;
        bestNorm = norm;
        bestLag = lag;
      }
    }

    periodicity = Math.Max(0.0, Math.Min(1.0, bestNorm / variance));
    if (periodicity < 0.08) return bpm;
    double nextBpm = (hopHz * 60.0) / bestLag;
    if (nextBpm > 152 && Math.Abs(nextBpm / 2.0 - bpm) < 16) nextBpm /= 2.0;
    else if (nextBpm < 76 && Math.Abs(nextBpm * 2.0 - bpm) < 16) nextBpm *= 2.0;
    return Math.Max(65.0, Math.Min(180.0, nextBpm));
  }

  static void ProcessFluxFrame(double bassRms, double midRms, double fullRms, long nowMs, double dtSec, string mode) {
    if (dtSec < 0.004) dtSec = 0.004;
    if (dtSec > 0.12) dtSec = 0.12;
    double bassLog = Math.Log(1e-4 + bassRms * 12.0);
    double midLog = Math.Log(1e-4 + midRms * 10.0);
    double bassFlux = Math.Max(0.0, bassLog - prevBassLog);
    double midFlux = Math.Max(0.0, midLog - prevMidLog);
    prevBassLog = bassLog;
    prevMidLog = midLog;

    // Weight low-end kick (45-180 Hz) heavily while keeping midrange for acoustic/vocal tracks
    double flux = bassFlux * 0.80 + midFlux * 0.20;
    fluxRing[fluxHead] = flux;
    fluxHead = (fluxHead + 1) % FLUX_HIST;
    if (fluxCount < FLUX_HIST) fluxCount++;

    bool audible = fullRms > 0.0045;
    if (audible) lastSoundMs = nowMs;

    double energy = Math.Min(1.0, fullRms * 4.5);
    smoothEnergy = smoothEnergy * 0.78 + energy * 0.22;

    // Smooth frequency-trim PLL: strictly monotonic forward phase (zero backward jumps!)
    double baseRate = Math.Max(1.0, bpm / 60.0);
    phaseTrim *= Math.Exp(-dtSec / 0.80);
    beatPos += Math.Max(0.75, baseRate + phaseTrim) * dtSec;

    bool isOnset = false;
    double onsetStrength = 0.0;
    if (audible && fluxCount >= 20) {
      int w = Math.Min(fluxCount, MED_WIN);
      for (int i = 0; i < w; i++) scratch[i] = fluxRing[(fluxHead - 1 - i + FLUX_HIST) % FLUX_HIST];
      Array.Sort(scratch, 0, w);
      double median = scratch[w / 2];
      for (int i = 0; i < w; i++) scratch[i] = Math.Abs(scratch[i] - median);
      Array.Sort(scratch, 0, w);
      double mad = Math.Max(0.015, scratch[w / 2]);
      double thresh = median + 2.45 * mad;

      if (flux > thresh && (nowMs - lastOnsetMs) >= 180) {
        isOnset = true;
        lastOnsetMs = nowMs;
        onsetStrength = Math.Min(1.0, (flux - median) / Math.Max(0.06, mad * 5.2));
        lastOnsetStrength = onsetStrength;

        // Apply frequency trim at most once per predicted beat; NEVER subtract from beatPos!
        double nearest = Math.Round(beatPos);
        double err = nearest - beatPos;
        if (Math.Abs(err) <= 0.22 && (long)nearest != lastTrimBeat) {
          lastTrimBeat = (long)nearest;
          double maxTrim = 0.08 * baseRate;
          phaseTrim = Math.Max(-maxTrim, Math.Min(maxTrim, err / 0.80));
          confidence = Math.Min(1.0, confidence + 0.14 + 0.10 * onsetStrength);
        }
      }
    }

    if (nowMs - lastSoundMs > 550) {
      confidence = Math.Max(0.0, confidence - 0.06);
      smoothEnergy *= 0.86;
      phaseTrim *= 0.8;
    } else if (audible) {
      double targetConf = Math.Max(0.28, Math.Min(1.0, 0.26 + periodicity * 1.15));
      confidence = confidence * 0.992 + targetConf * 0.008;
    }

    if (nowMs - lastTempoMs >= 800 && (nowMs - lastSoundMs) < 550) {
      lastTempoMs = nowMs;
      double est = EstimateTempo(1.0 / dtSec);
      bpm = bpm * 0.88 + est * 0.12;
    }

    if ((isOnset && (nowMs - lastEmitMs) >= 65) || (nowMs - lastEmitMs) >= 85) {
      lastEmitMs = nowMs;
      EmitJson(mode, smoothEnergy, isOnset ? onsetStrength : 0.0, isOnset, nowMs);
    }
  }

  static void RunMeterFallback(IMaidMMDevice dev, System.Diagnostics.Stopwatch sw) {
    object obj;
    Guid iid = IID_IAudioMeterInformation;
    if (dev.Activate(ref iid, 23, IntPtr.Zero, out obj) != 0 || obj == null) {
      Thread.Sleep(600);
      return;
    }
    var meter = (IMaidAudioMeterInformation)obj;
    long prevMs = sw.ElapsedMilliseconds;
    for (int i = 0; i < 600; i++) {
      float peak = 0;
      int hr = meter.GetPeakValue(out peak);
      if (hr != 0) break;
      long nowMs = sw.ElapsedMilliseconds;
      double dtSec = Math.Max(0.015, Math.Min(0.10, (nowMs - prevMs) / 1000.0));
      prevMs = nowMs;
      ProcessFluxFrame(peak, peak * 0.7, peak, nowMs, dtSec, "meter");
      Thread.Sleep(33);
    }
  }

  public static void RunLoop() {
    var sw = System.Diagnostics.Stopwatch.StartNew();
    int backoffMs = 300;
    while (true) {
      IMaidMMDevice dev = null;
      IMaidAudioClient client = null;
      IMaidAudioCaptureClient cap = null;
      IntPtr fmtPtr = IntPtr.Zero;
      try {
        var enumerator = (IMaidMMDeviceEnumerator)(new MaidMMDeviceEnumeratorCom());
        if (enumerator.GetDefaultAudioEndpoint(0, 1, out dev) != 0 || dev == null) {
          EmitJson("idle", 0, 0, false, sw.ElapsedMilliseconds);
          Thread.Sleep(backoffMs);
          backoffMs = Math.Min(3000, backoffMs + 300);
          continue;
        }
        object clientObj;
        Guid iidClient = IID_IAudioClient;
        if (dev.Activate(ref iidClient, 23, IntPtr.Zero, out clientObj) != 0 || clientObj == null) {
          RunMeterFallback(dev, sw);
          continue;
        }
        client = (IMaidAudioClient)clientObj;
        if (client.GetMixFormat(out fmtPtr) != 0 || fmtPtr == IntPtr.Zero) {
          RunMeterFallback(dev, sw);
          continue;
        }
        short tag = Marshal.ReadInt16(fmtPtr, 0);
        int channels = Math.Max(1, (int)Marshal.ReadInt16(fmtPtr, 2));
        int sampleRate = Math.Max(8000, Marshal.ReadInt32(fmtPtr, 4));
        short bits = Marshal.ReadInt16(fmtPtr, 14);
        bool isFloat32 = (bits == 32 && (tag == 3 || tag == -2));
        bool isInt16 = (bits == 16 && (tag == 1 || tag == -2));

        // AUDCLNT_SHAREMODE_SHARED = 0, AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000
        int hr = client.Initialize(0, 0x00020000u, 1000000L, 0L, fmtPtr, IntPtr.Zero);
        if (hr != 0 || (!isFloat32 && !isInt16)) {
          RunMeterFallback(dev, sw);
          continue;
        }
        object capObj;
        Guid iidCap = IID_IAudioCaptureClient;
        if (client.GetService(ref iidCap, out capObj) != 0 || capObj == null) {
          RunMeterFallback(dev, sw);
          continue;
        }
        cap = (IMaidAudioCaptureClient)capObj;
        if (client.Start() != 0) {
          RunMeterFallback(dev, sw);
          continue;
        }

        backoffMs = 300;
        ResetFilters();
        int hopTarget = Math.Max(64, (sampleRate * HOP_MS) / 1000);
        // 1-pole cascade lowpass (~175 Hz) and gentle highpass (~35 Hz)
        double rcLp = 1.0 / (2.0 * Math.PI * 175.0);
        double alphaLp = (1.0 / sampleRate) / (rcLp + 1.0 / sampleRate);
        double rcHp = 1.0 / (2.0 * Math.PI * 35.0);
        double alphaHp = rcHp / (rcHp + 1.0 / sampleRate);

        float[] floatBuf = new float[0];
        short[] shortBuf = new short[0];

        while (true) {
          uint pkt = 0;
          int hrPkt = cap.GetNextPacketSize(out pkt);
          if (hrPkt != 0) break; // Device invalidated / headphones plugged/unplugged

          if (pkt == 0) {
            long nowMs = sw.ElapsedMilliseconds;
            // Handle absence of loopback packets during total silence
            if (nowMs - lastSoundMs > 500 && nowMs - lastEmitMs >= 160) {
              confidence = Math.Max(0.0, confidence - 0.14);
              smoothEnergy *= 0.72;
              lastEmitMs = nowMs;
              EmitJson("loopback", smoothEnergy, 0, false, nowMs);
            }
            Thread.Sleep(10);
            continue;
          }

          while (pkt > 0) {
            IntPtr data; uint frames; uint flags; ulong dp, qpc;
            int hrBuf = cap.GetBuffer(out data, out frames, out flags, out dp, out qpc);
            if (hrBuf != 0) break;
            try {
              bool silentFlag = (flags & 2u) != 0;
              int nFrames = (int)frames;
              if (silentFlag || nFrames <= 0) {
                for (int f = 0; f < nFrames; f++) {
                  hopSamples++;
                  if (hopSamples >= hopTarget) {
                    ProcessFluxFrame(0, 0, 0, sw.ElapsedMilliseconds, (double)hopSamples / sampleRate, "loopback");
                    bassAcc = midAcc = fullAcc = 0;
                    hopSamples = 0;
                  }
                }
              } else if (isFloat32) {
                int needed = nFrames * channels;
                if (floatBuf.Length < needed) floatBuf = new float[needed];
                Marshal.Copy(data, floatBuf, 0, needed);
                for (int f = 0; f < nFrames; f++) {
                  double mono = 0;
                  int off = f * channels;
                  for (int c = 0; c < channels; c++) mono += floatBuf[off + c];
                  mono /= channels;
                  hp1 = alphaHp * (hp1 + mono - prevIn);
                  prevIn = mono;
                  lp1 += alphaLp * (hp1 - lp1);
                  lp2 += alphaLp * (lp1 - lp2);
                  double bass = lp2;
                  double mid = hp1 - lp2;
                  bassAcc += bass * bass;
                  midAcc += mid * mid;
                  fullAcc += hp1 * hp1;
                  hopSamples++;
                  if (hopSamples >= hopTarget) {
                    double inv = 1.0 / hopSamples;
                    ProcessFluxFrame(Math.Sqrt(bassAcc * inv), Math.Sqrt(midAcc * inv), Math.Sqrt(fullAcc * inv), sw.ElapsedMilliseconds, (double)hopSamples / sampleRate, "loopback");
                    bassAcc = midAcc = fullAcc = 0;
                    hopSamples = 0;
                  }
                }
              } else {
                int needed = nFrames * channels;
                if (shortBuf.Length < needed) shortBuf = new short[needed];
                Marshal.Copy(data, shortBuf, 0, needed);
                for (int f = 0; f < nFrames; f++) {
                  double mono = 0;
                  int off = f * channels;
                  for (int c = 0; c < channels; c++) mono += shortBuf[off + c] / 32768.0;
                  mono /= channels;
                  hp1 = alphaHp * (hp1 + mono - prevIn);
                  prevIn = mono;
                  lp1 += alphaLp * (hp1 - lp1);
                  lp2 += alphaLp * (lp1 - lp2);
                  double bass = lp2;
                  double mid = hp1 - lp2;
                  bassAcc += bass * bass;
                  midAcc += mid * mid;
                  fullAcc += hp1 * hp1;
                  hopSamples++;
                  if (hopSamples >= hopTarget) {
                    double inv = 1.0 / hopSamples;
                    ProcessFluxFrame(Math.Sqrt(bassAcc * inv), Math.Sqrt(midAcc * inv), Math.Sqrt(fullAcc * inv), sw.ElapsedMilliseconds, (double)hopSamples / sampleRate, "loopback");
                    bassAcc = midAcc = fullAcc = 0;
                    hopSamples = 0;
                  }
                }
              }
            } finally {
              cap.ReleaseBuffer(frames);
            }
            if (cap.GetNextPacketSize(out pkt) != 0) { pkt = 0; break; }
          }
        }
      } catch {
        // Recover gracefully on endpoint switch or COM hiccup
      } finally {
        try { if (client != null) client.Stop(); } catch {}
        if (fmtPtr != IntPtr.Zero) { try { Marshal.FreeCoTaskMem(fmtPtr); } catch {} }
        if (cap != null) { try { Marshal.ReleaseComObject(cap); } catch {} }
        if (client != null) { try { Marshal.ReleaseComObject(client); } catch {} }
        if (dev != null) { try { Marshal.ReleaseComObject(dev); } catch {} }
      }
      ResetFilters();
      EmitJson("reconnecting", 0, 0, false, sw.ElapsedMilliseconds);
      Thread.Sleep(backoffMs);
      backoffMs = Math.Min(3000, backoffMs + 300);
    }
  }
}
'@
[MaidBeatEngine]::RunLoop()
`;

function clamp(v, min, max, fallback = min) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
}

function parseBeatPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const bpm = clamp(Number(raw.bpm), 60, 190, 112);
  const rawRate = Number(raw.rate);
  const rate = Number.isFinite(rawRate) && rawRate > 0.5 && rawRate < 4.5 ? rawRate : (bpm / 60);
  const beat = Number.isFinite(Number(raw.beat)) ? Number(raw.beat) : 0;
  const gen = Number.isFinite(Number(raw.gen)) ? Math.max(0, Math.floor(Number(raw.gen))) : 0;
  const confidence = clamp(Number(raw.confidence), 0, 1, 0);
  const energy = clamp(Number(raw.energy), 0, 1, 0);
  const onset = clamp(Number(raw.onset), 0, 1, 0);
  return {
    mode: typeof raw.mode === 'string' ? raw.mode : 'loopback',
    bpm: Math.round(bpm * 10) / 10,
    rate: Math.round(rate * 10000) / 10000,
    beat,
    gen,
    confidence,
    energy,
    onset,
    hit: raw.hit === true,
    silent: raw.silent === true,
    ts: Number.isFinite(Number(raw.ts)) ? Number(raw.ts) : Date.now(),
  };
}

function demoBeat() {
  return {
    mode: 'demo',
    bpm: 118,
    rate: Math.round((118 / 60) * 10000) / 10000,
    beat: 0,
    gen: 1,
    confidence: 0.88,
    energy: 0.62,
    onset: 0.72,
    hit: true,
    silent: false,
    ts: Date.now(),
  };
}

class BeatDetectorService {
  constructor({
    platform = process.platform,
    spawn = nativeSpawn,
    env = process.env,
    isEnabled = () => true,
    onBeat = () => {},
  } = {}) {
    this.platform = platform;
    this.spawn = spawn;
    this.env = env;
    this.isEnabled = isEnabled;
    this.onBeat = onBeat;
    this.child = null;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    this.closed = false;
    this.active = false;
    this.restarts = 0;
    this.restartTimer = null;
    this.latest = { mode: 'idle', bpm: 0, beat: 0, confidence: 0, energy: 0, onset: 0, hit: false, silent: true, ts: 0 };
  }

  snapshot() {
    return { ...this.latest };
  }

  _ensureScriptFile() {
    const hash = crypto.createHash('sha1').update(BEAT_WORKER_SCRIPT).digest('hex').slice(0, 12);
    const file = path.join(os.tmpdir(), `ag-maid-beat-${hash}.ps1`);
    try {
      if (!fs.existsSync(file)) {
        fs.writeFileSync(file, '\uFEFF' + BEAT_WORKER_SCRIPT, 'utf8');
      }
    } catch {}
    return file;
  }

  _spawnWorker() {
    if (this.closed || !this.active || this.platform !== 'win32' || !this.isEnabled()) return null;
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    if (this.restarts > 6) return null;
    this.restarts++;
    this.buffer = '';
    this.decoder = new StringDecoder('utf8');
    const scriptFile = this._ensureScriptFile();
    const child = this.spawn(
      powershellExecutable(this.env),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: this.env },
    );
    this.child = child;
    child.stdout?.on('data', chunk => {
      this.buffer += this.decoder.write(chunk);
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).replace(/^\uFEFF/, '').trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line || !line.startsWith('{')) continue;
        try {
          const parsed = parseBeatPayload(JSON.parse(line));
          if (parsed) {
            this.restarts = 0;
            this.latest = parsed;
            if (this.active && !this.closed && this.isEnabled()) {
              this.onBeat(parsed);
            }
          }
        } catch {}
      }
      if (this.buffer.length > 64 * 1024) this.buffer = '';
    });
    const onExit = () => {
      if (this.child === child) this.child = null;
      if (!this.closed && this.active && this.isEnabled() && this.restarts <= 6) {
        clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          this._spawnWorker();
        }, 1200);
        this.restartTimer.unref?.();
      }
    };
    child.once('exit', onExit);
    child.once('error', onExit);
    return child;
  }

  setActive(active) {
    const next = active === true && !this.closed && this.platform === 'win32' && this.isEnabled();
    if (next === this.active) {
      if (next && !this.child) this._spawnWorker();
      return this;
    }
    this.active = next;
    if (next) {
      this.restarts = 0;
      this._spawnWorker();
    } else {
      this._stopWorker();
      this.latest = { mode: 'idle', bpm: 0, beat: 0, confidence: 0, energy: 0, onset: 0, hit: false, silent: true, ts: Date.now() };
      this.onBeat(this.latest);
    }
    return this;
  }

  _stopWorker() {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (this.child) {
      try { this.child.kill(); } catch {}
      this.child = null;
    }
  }

  close() {
    this.closed = true;
    this.active = false;
    this._stopWorker();
  }
}

module.exports = {
  BeatDetectorService,
  BEAT_WORKER_SCRIPT,
  parseBeatPayload,
  demoBeat,
};
