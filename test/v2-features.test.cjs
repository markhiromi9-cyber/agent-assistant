'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');

const { parseBeatPayload, demoBeat } = require('../src/beat-service.cjs');
const { MediaService, parseMediaPayload, buildRecordingKey } = require('../src/media-service.cjs');
const { LyricsService, decryptKrc, parseKrc, KRC_XOR_KEY } = require('../src/lyrics-service.cjs');
const { LyricsOffsetStore, clampOffsetMs } = require('../src/lyrics-offset-store.cjs');
const { createLyricsClock } = require('../src/lyrics-clock.js');
const { FullscreenMonitor, parseFullscreenSample, rectsIntersect } = require('../src/fullscreen-monitor.cjs');
const { ColorPickerHistory, formatColorRecord, rgbToHex, rgbToHsl, demoColors } = require('../src/color-picker-history.cjs');
const { sanitize } = require('../src/settings.cjs');

function encodeKrc(plainText) {
  const deflated = zlib.deflateSync(Buffer.from(plainText, 'utf8'));
  const xored = Buffer.alloc(deflated.length);
  for (let i = 0; i < deflated.length; i++) {
    xored[i] = deflated[i] ^ KRC_XOR_KEY[i & 15];
  }
  return Buffer.concat([Buffer.from('krc1', 'ascii'), xored]).toString('base64');
}

test('v2 beat-service: 12-band spectrum parsing clamps values and handles meter/idle null bands', () => {
  const live = parseBeatPayload({
    mode: 'loopback',
    bpm: 128,
    beat: 4.5,
    confidence: 0.9,
    energy: 0.7,
    onset: 0.4,
    hit: true,
    silent: false,
    bands: [-0.1, 0.25, 1.5, NaN, 0.5, 0.6, 0.7, 0.8, 0.9, 0.4, 0.2, 0.1],
  });
  assert.equal(live.bands.length, 12);
  assert.equal(live.bands[0], 0);
  assert.equal(live.bands[1], 0.25);
  assert.equal(live.bands[2], 1);
  assert.equal(live.bands[3], 0);

  const meter = parseBeatPayload({ mode: 'meter', bpm: 110, bands: null });
  assert.equal(meter.bands, null);

  const badLen = parseBeatPayload({ mode: 'loopback', bpm: 110, bands: [0.2, 0.3] });
  assert.equal(badLen.bands, null);

  const demo = demoBeat();
  assert.equal(Array.isArray(demo.bands), true);
  assert.equal(demo.bands.length, 12);
  assert.ok(demo.bands.every(v => Number.isFinite(v) && v >= 0 && v <= 1));
});

test('v2 lyrics-service: KuGou KRC decrypt/parse, language alignment, safety bounds & LRC fallback', async () => {
  const langPayload = Buffer.from(JSON.stringify({
    content: [
      {
        type: 1,
        lyricContent: [
          ['First line translation'],
          [],
          ['Second line translation'],
        ],
      },
      {
        type: 0,
        lyricContent: [
          ['xing ', 'guang'],
          [],
          ['luo ', 'xia'],
        ],
      },
    ],
  }), 'utf8').toString('base64');

  const krcPlain = [
    '[id:$00000000]',
    '[ar:周杰伦]',
    '[ti:晴天]',
    `[language:${langPayload}]`,
    '[1200,1800]<0,600,0>星<600,600,0>光<1200,600,0>啊',
    '[3500,500]<0,500,0>   ',
    '[4200,2000]<0,900,0>落<900,1100,0>下',
  ].join('\r\n');

  const encoded = encodeKrc(krcPlain);
  const decrypted = decryptKrc(encoded);
  assert.ok(decrypted && decrypted.includes('[1200,1800]'));

  const parsed = parseKrc(decrypted);
  assert.equal(parsed.rows.length, 2, 'blank row skipped without breaking translation index alignment');
  assert.equal(parsed.rows[0].original, '星光啊');
  assert.equal(parsed.rows[0].timeMs, 1200);
  assert.equal(parsed.rows[0].endMs, 3000);
  assert.equal(parsed.rows[0].tokens.length, 3);
  // Relative token offsets converted ONCE to absolute ms
  assert.equal(parsed.rows[0].tokens[0].startMs, 1200);
  assert.equal(parsed.rows[0].tokens[0].endMs, 1800);
  assert.equal(parsed.rows[0].tokens[1].startMs, 1800);
  assert.equal(parsed.rows[0].tokens[2].startMs, 2400);
  assert.equal(parsed.rows[0].tokens[2].endMs, 3000);
  assert.equal(parsed.nativeZh[0], 'First line translation');
  assert.equal(parsed.nativeZh[1], 'Second line translation');
  assert.equal(parsed.romaji[0], 'xing guang');
  assert.equal(parsed.romaji[1], 'luo xia');

  // Corrupt [language:] must NOT drop main KRC lyrics
  const corruptLang = parseKrc('[language:%%%INVALID_BASE64%%%]\n[1000,1000]<0,500,0>你<500,500,0>好');
  assert.equal(corruptLang.rows.length, 1);
  assert.equal(corruptLang.rows[0].original, '你好');

  // Invalid magic and oversized zip-bomb payloads must fail closed safely
  assert.equal(decryptKrc(Buffer.from('NOTKRC123456').toString('base64')), '');
  const giant = 'A'.repeat(300_000);
  assert.equal(decryptKrc(encodeKrc(giant)), '');

  // KuGou federation tries fmt=krc first (word-timed) and falls back to fmt=lrc on failure
  const krcCalls = [];
  const svcKrc = new LyricsService({
    fetchImpl: async url => {
      krcCalls.push(url);
      if (url.includes('mobileservice.kugou.com')) {
        return { ok: true, async json() { return { data: { info: [{ songname: '晴天', singername: '周杰伦', duration: 269, hash: 'H1' }] } }; } };
      }
      if (url.includes('krcs.kugou.com/search')) {
        return { ok: true, async json() { return { candidates: [{ id: '1', accesskey: 'K1' }] }; } };
      }
      if (url.includes('krcs.kugou.com/download') && url.includes('fmt=krc')) {
        return { ok: true, async json() { return { fmt: 'krc', content: encoded }; } };
      }
      return { ok: true, async json() { return { result: { songs: [] } }; } };
    },
  });
  const snapKrc = await svcKrc.syncForMedia({
    active: true, title: '晴天', artist: '周杰伦', durationMs: 269000, recordingKey: 'src||晴天||周杰伦||54',
  }, 'original');
  assert.equal(snapKrc.provider, 'kugou-krc');
  assert.equal(snapKrc.isWordTimed, true);
  assert.equal(snapKrc.rows[0].tokens[1].startMs, 1800);

  // Fallback to fmt=lrc when fmt=krc returns corrupt content
  const lrcB64 = Buffer.from('[00:01.20]星光啊\n[00:04.20]落下', 'utf8').toString('base64');
  const svcFallback = new LyricsService({
    fetchImpl: async url => {
      if (url.includes('mobileservice.kugou.com')) {
        return { ok: true, async json() { return { data: { info: [{ songname: '晴天', singername: '周杰伦', duration: 269, hash: 'H2' }] } }; } };
      }
      if (url.includes('krcs.kugou.com/search')) {
        return { ok: true, async json() { return { candidates: [{ id: '2', accesskey: 'K2' }] }; } };
      }
      if (url.includes('fmt=krc')) {
        return { ok: true, async json() { return { fmt: 'krc', content: 'BAD_BASE64' }; } };
      }
      if (url.includes('fmt=lrc')) {
        return { ok: true, async json() { return { fmt: 'lrc', content: lrcB64 }; } };
      }
      return { ok: true, async json() { return { result: { songs: [] } }; } };
    },
  });
  const snapFallback = await svcFallback.syncForMedia({
    active: true, title: '晴天', artist: '周杰伦', durationMs: 269000, recordingKey: 'src||晴天||周杰伦||54',
  }, 'original');
  assert.equal(snapFallback.provider, 'kugou');
  assert.equal(snapFallback.rows.length, 2);
});

test('v2 media-service: reqId drops stale timed-out replies and buildRecordingKey distinguishes MV vs studio', async () => {
  const studio = parseMediaPayload({
    available: true, active: true, status: 'playing', title: '动物世界', artist: '薛之谦', appId: 'cloudmusic.exe', durationMs: 230_000,
  });
  const mv = parseMediaPayload({
    available: true, active: true, status: 'playing', title: '动物世界', artist: '薛之谦', appId: 'MSEdge', durationMs: 297_000,
  });
  assert.notEqual(studio.recordingKey, mv.recordingKey);
  assert.equal(buildRecordingKey(studio), studio.recordingKey);

  // Mock PowerShell child process to verify stale reqId rejection
  const fakeChild = new EventEmitter();
  fakeChild.stdout = new EventEmitter();
  fakeChild.stderr = new EventEmitter();
  const written = [];
  fakeChild.stdin = {
    writable: true,
    destroyed: false,
    write(line) { written.push(line.trim()); },
  };
  fakeChild.killed = false;
  fakeChild.exitCode = null;
  fakeChild.kill = () => { fakeChild.killed = true; };

  const svc = new MediaService({
    platform: 'win32',
    spawn: () => fakeChild,
  });
  svc._ensureWorker();

  // Advance reqId to 2 so we test BOTH stale reqId=1 AND invalid reqId=0
  svc.nextReqId = 2;
  const pNext = svc._send('next', 2000);
  assert.equal(written.length, 1);
  const [reqIdStr, cmdStr] = written[0].split(':');
  assert.equal(cmdStr, 'next');
  const reqId = Number(reqIdStr);
  assert.equal(reqId, 2);

  // Inject stale replies (reqId=1 and reqId=0) -> MUST be ignored!
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({ reqId: 1, ok: false, stale: true }) + '\n'));
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({ reqId: 0, ok: false, stale: true }) + '\n'));
  let resolvedEarly = false;
  pNext.then(() => { resolvedEarly = true; });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(resolvedEarly, false, 'stale reqId reply must NOT resolve active command');

  // Now send matching reqId reply -> resolves cleanly!
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({ reqId, ok: true, available: true, active: true, status: 'playing', title: '晴天' }) + '\n'));
  const res = await pNext;
  assert.equal(res.ok, true);
  assert.equal(res.title, '晴天');
  svc.close();
});

test('v2 lyrics-offset-store & lyrics-clock: LRU persistence, clamping, and delayMs sign convention', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-offset-'));
  try {
    const store = new LyricsOffsetStore({ dataDir: dir });
    assert.equal(store.get('k1'), 0);
    assert.equal(store.nudge('k1', 500), 500);
    assert.equal(store.nudge('k1', 2000), 2500);
    assert.equal(store.revision, 2);
    assert.equal(clampOffsetMs(99_999), 60_000);
    assert.equal(clampOffsetMs(-99_999), -60_000);

    // Reload from disk verifies atomic persistence
    const reloaded = new LyricsOffsetStore({ dataDir: dir });
    assert.equal(reloaded.get('k1'), 2500);
    assert.equal(reloaded.reset('k1'), 0);
    assert.equal(reloaded.get('k1'), 0);

    // LRU cap <= 200
    for (let i = 0; i < 210; i++) reloaded.set(`track-${i}`, 500);
    assert.equal(reloaded.map.size, 200);
    assert.equal(reloaded.get('track-0'), 0, 'oldest entry evicted');
    assert.equal(reloaded.get('track-209'), 500, 'newest entry retained');

    // Clock delayMs convention: +1500ms delays lyrics (lyricPos = mediaPos - 1500)
    let wall = 1_796_400_000_000;
    let perf = 1000;
    const clock = createLyricsClock({ nowWall: () => wall, nowPerf: () => perf });
    assert.equal(clock.positionMs(perf, 1500), -1, 'unknown position stays -1');
    clock.sync({
      active: true, status: 'playing', title: 'MV', artist: 'A', trackGeneration: 1,
      hasTimeline: true, positionMs: 10_000, durationMs: 200_000, lastUpdatedUtcMs: wall, playbackRate: 1,
    });
    assert.equal(Math.round(clock.positionMs(perf, 0)), 10_000);
    assert.equal(Math.round(clock.positionMs(perf, 1500)), 8_500, 'positive offset delays lyrics');
    assert.equal(Math.round(clock.positionMs(perf, -1500)), 11_500, 'negative offset advances lyrics');
    assert.equal(Math.round(clock.positionMs(perf, 20_000)), 0, 'clamps cleanly at 0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2 fullscreen-monitor: debounce, rectsIntersect, and settings fullscreenAutoHide default', () => {
  assert.equal(sanitize({}).fullscreenAutoHide, true);
  assert.equal(sanitize({ fullscreenAutoHide: false }).fullscreenAutoHide, false);

  assert.equal(rectsIntersect({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1080 }), true);
  assert.equal(rectsIntersect({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1920, height: 1080 }), false, 'adjacent monitor edge must not intersect');

  const events = [];
  const mon = new FullscreenMonitor({
    platform: 'darwin',
    enterDebounceCount: 2,
    onChange: ev => events.push(ev),
  });
  // Single transient fullscreen sample must NOT trigger suppression
  mon.applySample({ fullscreen: true, monitorRect: { x: 0, y: 0, width: 1920, height: 1080 } });
  assert.equal(events.length, 0);
  // Second consecutive sample triggers suppression
  mon.applySample({ fullscreen: true, monitorRect: { x: 0, y: 0, width: 1920, height: 1080 } });
  assert.equal(events.length, 1);
  assert.equal(events[0].fullscreen, true);
  assert.deepEqual(events[0].monitorRect, { x: 0, y: 0, width: 1920, height: 1080 });
  // Exit triggers immediately on first false sample
  mon.applySample({ fullscreen: false });
  assert.equal(events.length, 2);
  assert.equal(events[1].fullscreen, false);
  assert.equal(parseFullscreenSample({ fullscreen: true, monitorRect: { x: 0, y: 0, width: 2560, height: 1440 } }).monitorRect.width, 2560);
  mon.close();
});

test('v2 color-picker-history: RGB/HEX/HSL formatting, deduplication, and 12-item cap', () => {
  assert.equal(rgbToHex(125, 104, 214), '#7D68D6');
  assert.equal(rgbToHex(300, -5, 0), '#FF0000');
  assert.deepEqual(rgbToHsl(255, 0, 0), { h: 0, s: 100, l: 50 });

  const rec = formatColorRecord({ r: 125, g: 104, b: 214, format: 'hsl' });
  assert.equal(rec.hex, '#7D68D6');
  assert.equal(rec.rgb, 'rgb(125, 104, 214)');
  assert.ok(rec.hsl.startsWith('hsl('));
  assert.equal(rec.copyText, rec.hsl);

  const hist = new ColorPickerHistory();
  hist.record({ r: 10, g: 20, b: 30, format: 'hex' });
  hist.record({ r: 40, g: 50, b: 60, format: 'rgb' });
  hist.record({ r: 10, g: 20, b: 30, format: 'hex' }); // dedup moves to front
  assert.equal(hist.snapshot().length, 2);
  assert.equal(hist.snapshot()[0].hex, '#0A141E');

  for (let i = 0; i < 20; i++) hist.record({ r: i * 10, g: i * 5, b: i * 3 });
  assert.equal(hist.snapshot().length, 12);
  assert.equal(demoColors().length, 4);
});

test('v2 codex regressions: KRC plain lines + compact romaji, offset rollback/tmp cleanup, manual sync + offset, fullscreen fail-open, OCR timeout cleanup', async () => {
  // 1. KRC preserves line-timed plain rows (no <rel,dur,0> tags) AND aligns compact type-0 romanization across blank rows
  const compactLang = Buffer.from(JSON.stringify({
    content: [
      { type: 1, lyricContent: [['第一句译文'], [], ['第二句译文']] },
      { type: 0, lyricContent: [['yi ', 'ju'], ['er ', 'ju']] }, // compact (2 items for 2 retained rows)
    ],
  }), 'utf8').toString('base64');
  const mixedKrc = [
    `[language:${compactLang}]`,
    '[1000,1500]<0,700,0>一<700,800,0>句',
    '[2600,400]<0,400,0>   ',
    '[3200,1800]纯时间行歌词',
  ].join('\n');
  const parsed = parseKrc(mixedKrc);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[1].original, '纯时间行歌词', 'line-timed plain KRC line must not be dropped');
  assert.ok(parsed.rows[1].tokens.length >= 5, 'plain KRC line synthesizes progressive tokens');
  assert.equal(parsed.nativeZh[0], '第一句译文');
  assert.equal(parsed.nativeZh[1], '第二句译文');
  assert.equal(parsed.romaji[0], 'yi ju');
  assert.equal(parsed.romaji[1], 'er ju', 'compact romaji must not shift past blank timed row');

  // 2. LyricsOffsetStore rolls back, leaves revision unchanged, and cleans up .tmp on save failure
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-offset-fail-'));
  try {
    // Make lyrics-offsets.json a directory so fs.renameSync fails with EPERM/EISDIR!
    fs.mkdirSync(path.join(badDir, 'lyrics-offsets.json'));
    const store = new LyricsOffsetStore({ dataDir: badDir });
    const prevRev = store.revision;
    assert.throws(() => store.nudge('rec||A||B||200', 500));
    assert.equal(store.revision, prevRev, 'failed save must not advance revision');
    assert.equal(store.get('rec||A||B||200'), 0, 'failed save must roll back in-memory map');
    const leftovers = fs.readdirSync(badDir).filter(f => f.endsWith('.tmp'));
    assert.equal(leftovers.length, 0, 'failed save must clean up temp file');
  } finally {
    fs.rmSync(badDir, { recursive: true, force: true });
  }

  // 3. Manual lyric sync converts clicked lyric time into media time with active offset (including while paused!)
  let wall = 1_796_400_000_000;
  let perf = 500;
  const clock = createLyricsClock({ nowWall: () => wall, nowPerf: () => perf });
  clock.sync({ active: true, status: 'paused', title: 'NoTimeline', artist: 'X', trackGeneration: 1, hasTimeline: false });
  clock.setManualPosition(10_000, 2, 2000);
  assert.equal(Math.round(clock.positionMs(perf, 2000)), 10_000, 'clicked line must stay at 10s, not jump to 8s');
  assert.equal(Math.round(clock.positionMs(perf, 2500)), 9_500, 'subsequent paused nudge still shifts lyric time');
  clock.setManualPosition(0, 0, -2000);
  assert.equal(Math.round(clock.positionMs(perf, -2000)), 0, 'negative offset manual anchor stays valid at 0ms');

  // 4. FullscreenMonitor fails open immediately on worker exit so windows never stay stuck hidden
  const fsEvents = [];
  const fakeFsChild = new EventEmitter();
  fakeFsChild.stdout = new EventEmitter();
  fakeFsChild.killed = false;
  fakeFsChild.exitCode = null;
  fakeFsChild.kill = () => { fakeFsChild.killed = true; };
  const mon = new FullscreenMonitor({
    platform: 'win32',
    enterDebounceCount: 2,
    spawn: () => fakeFsChild,
    onChange: ev => fsEvents.push(ev),
  });
  mon.start();
  const sampleLine = JSON.stringify({ fullscreen: true, monitorRect: { x: 0, y: 0, width: 1920, height: 1080 } }) + '\n';
  fakeFsChild.stdout.emit('data', Buffer.from(sampleLine));
  fakeFsChild.stdout.emit('data', Buffer.from(sampleLine));
  assert.equal(mon.snapshot().fullscreen, true);
  // Worker crashes/exits -> must immediately fail open!
  fakeFsChild.emit('exit', 1);
  assert.equal(mon.snapshot().fullscreen, false);
  assert.equal(fsEvents[fsEvents.length - 1].fullscreen, false);
  mon.close();

  // 5. OcrService captureScreen timeout terminates hung worker and cleans up outPath even if written right before exit
  const { OcrService } = require('../src/ocr-service.cjs');
  const tmpOut = path.join(os.tmpdir(), `ag-timeout-cap-${Date.now()}.png`);
  let killed = false;
  const hungChild = new EventEmitter();
  hungChild.stdout = new EventEmitter();
  hungChild.stdin = { writable: true, write() {} };
  hungChild.killed = false;
  hungChild.exitCode = null;
  hungChild.kill = () => {
    killed = true;
    hungChild.killed = true;
    // Simulate delayed write finishing right before process exit
    fs.writeFileSync(tmpOut, 'secret-screen');
    hungChild.emit('exit', 1);
  };
  const ocr = new OcrService({ platform: 'win32', timeoutMs: 40, spawn: () => hungChild });
  const capRes = await ocr.captureScreen({ x: 0, y: 0, width: 100, height: 100, outPath: tmpOut });
  assert.equal(capRes.ok, false);
  assert.equal(capRes.error, 'timeout');
  assert.equal(killed, true, 'timed-out capture worker must be terminated');
  assert.equal(fs.existsSync(tmpOut), false, 'timed-out full-screen PNG must be unlinked from TEMP');
  ocr.close();
});

