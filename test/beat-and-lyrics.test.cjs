'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { BeatDetectorService, parseBeatPayload, demoBeat } = require('../src/beat-service.cjs');
const { parseMediaPayload, projectMediaPositionMs, demoMedia } = require('../src/media-service.cjs');
const { createLyricsClock } = require('../src/lyrics-clock.js');
const { T2S_MAP } = require('../src/t2s-map.cjs');
const {
  LyricsService,
  parseLrc,
  parseYrc,
  buildTimedTokens,
  enrichRowTimings,
  parsePlainLyrics,
  alignAuxTrack,
  parseMediaTrack,
  foldHan,
  cleanQueryTitle,
  cleanQueryArtist,
  scoreCandidate,
  detectLyricsPrimaryLang,
  findActiveLineIndex,
  demoLyrics,
} = require('../src/lyrics-service.cjs');
const { TranslateService } = require('../src/translate-service.cjs');
const { CharacterLibrary } = require('../src/character-library.cjs');
const { sanitize, MODES, computeLyricsStageAnchor } = require('../src/settings.cjs');

test('beat-service: parseBeatPayload clamps values and demoBeat is valid', () => {
  const parsed = parseBeatPayload({
    mode: 'loopback',
    bpm: 240,
    beat: 12.345,
    confidence: 1.5,
    energy: -0.2,
    onset: 0.88,
    hit: true,
    silent: false,
    ts: 1700000000000,
  });
  assert.equal(parsed.mode, 'loopback');
  assert.equal(parsed.bpm, 190);
  assert.equal(parsed.confidence, 1);
  assert.equal(parsed.energy, 0);
  assert.equal(parsed.hit, true);
  assert.equal(parsed.silent, false);

  const demo = demoBeat();
  assert.equal(demo.mode, 'demo');
  assert.ok(demo.bpm >= 60 && demo.bpm <= 190);
  assert.ok(demo.rate > 1 && demo.rate < 3.5);
  assert.equal(demo.silent, false);

  const svc = new BeatDetectorService({ platform: 'darwin' });
  svc.setActive(true);
  assert.equal(svc.snapshot().mode, 'idle');
  svc.close();
});

test('media-service: timeline fields parse cleanly and projectMediaPositionMs extrapolates playback', () => {
  const raw = parseMediaPayload({
    available: true,
    active: true,
    status: 'playing',
    title: 'Lemon',
    artist: '米津玄師',
    positionMs: 12000,
    startMs: 0,
    durationMs: 255000,
    lastUpdatedUtcMs: 100000,
    playbackRate: 1,
    hasTimeline: true,
  });
  assert.equal(raw.hasTimeline, true);
  assert.equal(raw.positionMs, 12000);
  assert.equal(raw.durationMs, 255000);

  assert.equal(projectMediaPositionMs(raw, 102500), 14500);
  assert.equal(projectMediaPositionMs({ ...raw, status: 'paused' }, 102500), 12000);
  assert.equal(projectMediaPositionMs(raw, 999999), 255000);

  const demo = demoMedia();
  assert.equal(demo.hasTimeline, true);
  assert.ok(demo.durationMs > 60_000);
});

test('lyrics-service: parseLrc supports multi-timestamps, [offset:], and deduplication', () => {
  const rows = parseLrc([
    '[ti:Test Song]',
    '[offset:200]',
    '[00:01.00][00:05.50]Repeated Chorus',
    '[00:02.25]Second Line',
    '[00:02.25]Second Line',
  ].join('\n'));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => [r.id, r.timeMs, r.original]), [
    [0, 800, 'Repeated Chorus'],
    [1, 2050, 'Second Line'],
    [2, 5300, 'Repeated Chorus'],
  ]);
  assert.equal(findActiveLineIndex(rows, 500), -1);
  assert.equal(findActiveLineIndex(rows, 900), 0);
  assert.equal(findActiveLineIndex(rows, 2100), 1);
  assert.equal(findActiveLineIndex(rows, 9999), 2);
  assert.equal(parsePlainLyrics('Line A\n\nLine B').length, 2);
});

test('lyrics-service: alignAuxTrack enforces 450ms tolerance and skips t=0 credit lines', () => {
  const main = parseLrc([
    '[00:00.00]作词 : aimerrhythm',
    '[00:04.20]星が消えた夜に',
    '[00:09.00]君を想う',
  ].join('\n'));
  const zh = parseLrc([
    '[00:00.25]在星光消逝的夜晚',
    '[00:04.30]在星光消逝的夜晚',
    '[00:12.00]远超容差不应匹配',
  ].join('\n'));
  const map = alignAuxTrack(main, zh);
  assert.equal(map[0], undefined, 'credit line must not steal lyric translation');
  assert.equal(map[1], '在星光消逝的夜晚');
  assert.equal(map[2], undefined, 'delta > 450ms must not match');
});

test('lyrics-service: YouTube/Bilibili title & artist cleanup and variant scoring', () => {
  assert.equal(cleanQueryTitle('Aimer「星の消えた夜に -rit. ver.-」MUSIC VIDEO（2026）'), '星の消えた夜に');
  assert.equal(cleanQueryArtist('Aimer Official YouTube Channel'), 'Aimer');
  assert.equal(cleanQueryTitle('Lemon (Official MV) [HD]'), 'Lemon');

  const studio = scoreCandidate('Lemon', '米津玄師', 255000, 'Lemon', '米津玄師', 255000);
  const remix = scoreCandidate('Lemon', '米津玄師', 255000, 'Lemon (DJ Remix Live)', 'Cover Band', 180000);
  assert.ok(studio > remix + 40, `Expected studio (${studio}) >> remix (${remix})`);
  assert.equal(detectLyricsPrimaryLang([{ original: '星が消えた夜に' }]), 'ja');
  assert.equal(detectLyricsPrimaryLang([{ original: '별빛이 내려와' }]), 'ko');
  assert.equal(detectLyricsPrimaryLang([{ original: '星光落在发梢' }]), 'zh-CN');
  assert.equal(detectLyricsPrimaryLang([{ original: 'Starlight falls tonight' }]), 'en');
});

test('translate-service: translateLinesBatch deduplicates chorus lines and caches results', async () => {
  let fetchCalls = 0;
  const tr = new TranslateService({
    fetchImpl: async () => {
      fetchCalls++;
      return {
        ok: true,
        async json() {
          return [[['第一句\n第二句', 'Line one\nLine two', null, null, 1]]];
        },
      };
    },
  });
  const map = await tr.translateLinesBatch(['Line one', 'Line two', 'Line one'], { target: 'zh-CN' });
  assert.equal(fetchCalls, 1);
  assert.equal(map.get('Line one'), '第一句');
  assert.equal(map.get('Line two'), '第二句');

  // Second call hits LRU cache -> 0 extra fetches
  const map2 = await tr.translateLinesBatch(['Line one', 'Line two'], { target: 'zh-CN' });
  assert.equal(fetchCalls, 1);
  assert.equal(map2.get('Line two'), '第二句');
});

test('lyrics-service: resolves NetEase native bilingual + romaji and translates on demand to EN/JA/KO', async () => {
  const tr = new TranslateService({
    fetchImpl: async url => {
      const target = new URL(url).searchParams.get('tl');
      return {
        ok: true,
        async json() {
          if (target === 'en') return [[['On a starless night\nThinking of you', 'orig', null, null, 1]]];
          return [[['별 없는 밤에\n너를 생각해', 'orig', null, null, 1]]];
        },
      };
    },
  });
  const svc = new LyricsService({
    translateService: tr,
    fetchImpl: async url => {
      if (url.includes('cloudsearch')) {
        return {
          ok: true,
          async json() {
            return { result: { songs: [{ id: 42, name: '星の消えた夜に', ar: [{ name: 'Aimer' }], dt: 240000 }] } };
          },
        };
      }
      if (url.includes('/api/song/lyric')) {
        return {
          ok: true,
          async json() {
            return {
              lrc: { lyric: '[00:05.00]星が消えた夜に\n[00:10.00]君を想う' },
              tlyric: { lyric: '[00:05.00]在星光消逝的夜晚\n[00:10.00]思念着你' },
              romalrc: { lyric: '[00:05.00]hoshi ga kieta yoru ni\n[00:10.00]kimi wo omou' },
            };
          },
        };
      }
      return { ok: false, status: 404, async json() { return {}; } };
    },
  });

  const snap = await svc.syncForMedia({ active: true, title: 'Aimer「星の消えた夜に」MV', artist: 'Aimer Official YouTube Channel', durationMs: 240000 }, 'bilingual');
  assert.equal(snap.status, 'ready');
  assert.equal(snap.provider, 'netease');
  assert.equal(snap.synced, true);
  assert.equal(snap.hasNativeZh, true);
  assert.equal(snap.hasRomaji, true);
  assert.equal(snap.translations['zh-CN'][0], '在星光消逝的夜晚');
  assert.equal(snap.translations.romaji[1], 'kimi wo omou');

  const enSnap = await svc.setLanguage('en');
  assert.equal(enSnap.language, 'en');
  assert.equal(enSnap.translations.en[0], 'On a starless night');
  assert.equal(enSnap.translations.en[1], 'Thinking of you');

  const demo = demoLyrics('bilingual');
  assert.equal(demo.rows.length, 5);
  assert.ok(demo.translations['zh-CN'][0]);
  assert.ok(demo.translations.ja[0]);
  assert.ok(demo.translations.ko[0]);
  assert.ok(demo.translations.romaji[0]);
});

test('lyrics-service: parseYrc and buildTimedTokens produce monotonic progressive karaoke tokens', () => {
  const yrc = parseYrc('[1200,2400](1200,600,0)星(1800,600,0)光(2400,1200,0)闪烁');
  assert.equal(yrc.length, 1);
  assert.equal(yrc[0].original, '星光闪烁');
  assert.equal(yrc[0].tokens.length, 3);
  assert.equal(yrc[0].tokens[0].startMs, 1200);
  assert.equal(yrc[0].tokens[2].endMs, 3600);

  const tokens = buildTimedTokens('星光落在耳畔，hello world', 1000, 4200);
  assert.ok(tokens.length >= 8);
  assert.equal(tokens[0].startMs, 1000);
  assert.equal(tokens[tokens.length - 1].endMs, 4200);
  for (let i = 1; i < tokens.length; i++) {
    assert.ok(tokens[i].startMs >= tokens[i - 1].startMs, 'tokens must be monotonic');
  }

  const enriched = enrichRowTimings([
    { id: 0, timeMs: 1000, original: '第一句歌词' },
    { id: 1, timeMs: 30000, original: '间奏后的第二句' },
  ], 40000);
  assert.ok(enriched[0].endMs < 10000, 'short line should not stretch across 29s instrumental gap');
  assert.ok(enriched[0].tokens.length >= 5);
});

test('lyrics-service: Chinese YouTube lyrics channel parsing, Trad/Simp folding, wrong-singer rejection, and KuGou federation', async () => {
  assert.equal(foldHan('翻轉星空'), '翻转星空');
  assert.equal(foldHan('陳奕迅'), '陈奕迅');

  const ytZh = parseMediaTrack(
    '林小珂, BayBoy - 翻轉星空『我經歷過一段星海接觸踏入一段 多平淡多短暫停多感嘆不完』【Lyrics Video】',
    'Boba Beats'
  );
  assert.equal(ytZh.primary.title, '翻轉星空');
  assert.deepEqual(ytZh.primary.artists, ['林小珂', 'BayBoy']);
  assert.equal(ytZh.primary.artistSource, 'title-parsed');

  const book = parseMediaTrack('周杰伦《晴天》官方高清MV', '杰威尔音乐');
  assert.equal(book.primary.title, '晴天');
  assert.deepEqual(book.primary.artists, ['周杰伦']);

  // Wrong singer with exact folded title MUST be rejected, while real KuGou match wins!
  const wrongScore = scoreCandidate(ytZh.primary, '', 238341, '翻转星空', '姚晚晴', 219800);
  const rightScore = scoreCandidate(ytZh.primary, '', 238341, '翻转星空', '林小珂、BayBoy', 238000);
  assert.ok(wrongScore < 35, `Wrong singer should be rejected (<35), got ${wrongScore}`);
  assert.ok(rightScore > 100, `Exact KuGou match should score >100, got ${rightScore}`);

  // Replay live SMTC event with wrong NetEase candidate vs real KuGou candidate; ensure zero searches contain snippet or uploader!
  const searchedUrls = [];
  const lrcB64 = Buffer.from('[00:08.50]翻转星空下的约定\n[00:14.20]星光落在耳畔', 'utf8').toString('base64');
  const svc = new LyricsService({
    fetchImpl: async url => {
      searchedUrls.push(decodeURIComponent(url));
      if (url.includes('music.163.com/api/cloudsearch')) {
        return {
          ok: true,
          async json() {
            return { result: { songs: [{ id: 3424656063, name: '翻转星空', ar: [{ name: '姚晚晴' }], dt: 219800 }] } };
          },
        };
      }
      if (url.includes('mobileservice.kugou.com')) {
        return {
          ok: true,
          async json() {
            return { data: { info: [{ songname: '翻转星空', singername: '林小珂、BayBoy', duration: 238, hash: '22c05c89' }] } };
          },
        };
      }
      if (url.includes('krcs.kugou.com/search')) {
        return { ok: true, async json() { return { candidates: [{ id: '94154699', accesskey: 'TESTKEY' }] }; } };
      }
      if (url.includes('krcs.kugou.com/download')) {
        return { ok: true, async json() { return { fmt: 'lrc', content: lrcB64 }; } };
      }
      return { ok: false, status: 404, async json() { return {}; } };
    },
  });

  const snap = await svc.syncForMedia({
    active: true,
    title: '林小珂, BayBoy - 翻轉星空『我經歷過一段星海接觸踏入一段 多平淡多短暫停多感嘆不完』【Lyrics Video】',
    artist: 'Boba Beats',
    durationMs: 238341,
  }, 'original');
  assert.equal(snap.status, 'ready');
  assert.equal(snap.provider, 'kugou');
  assert.equal(snap.synced, true);
  assert.equal(snap.rows[0].original, '翻转星空下的约定');
  assert.ok(searchedUrls.every(u => !u.includes('Boba Beats') && !u.includes('我經歷過')), `Polluted search query detected: ${JSON.stringify(searchedUrls)}`);
});

test('lyrics-service: complete T2S map, YouTube MV【Title】, Bilibili【Artist】, swapped order, OST parens, and weak channel artist', async () => {
  assert.ok(Object.keys(T2S_MAP).length >= 2400, `Expected full T2S dictionary (>=2400), got ${Object.keys(T2S_MAP).length}`);
  assert.equal(foldHan('薛之謙 動物世界 鍾漢良 以後 鄧紫棋 林俊傑 周杰倫'), '薛之谦 动物世界 钟汉良 以后 邓紫棋 林俊杰 周杰伦');
  assert.equal(foldHan('林芸 姐 干 台 里 后 发 钟'), '林芸 姐 干 台 里 后 发 钟');

  // YouTube official MV "Artist【Title】HD Official MV" with bilingual artist + MV longer duration
  const mv = parseMediaTrack('薛之謙 Joker Xue【動物世界】HD 高清官方歌詞版 MV', '海蝶音樂/太合音樂 Taihe Music-精選', 'MSEdge');
  assert.equal(mv.primary.title, '動物世界');
  assert.equal(mv.primary.artistConfidence, 'strong');
  assert.ok(mv.primary.artists.includes('薛之謙'));
  const mvScore = scoreCandidate(mv.primary, '', 297000, '动物世界', '薛之谦', 230000);
  const mvWrongScore = scoreCandidate(mv.primary, '', 297000, '动物世界', '某翻唱歌手', 230000);
  assert.ok(mvScore >= 90, `Official MV with strong title+artist should score >=90, got ${mvScore}`);
  assert.ok(mvWrongScore < 35, `Wrong singer must still be rejected (<35), got ${mvWrongScore}`);

  // Bilibili "【Artist】Title"
  const bili = parseMediaTrack('【薛之谦】动物世界', 'Bilibili', 'MSEdge');
  assert.equal(bili.primary.title, '动物世界');
  assert.deepEqual(bili.primary.artists, ['薛之谦']);

  // OST parenthetical must NOT hijack song title with drama name!
  const ost = parseMediaTrack('动物世界 (电视剧《测试》主题曲)', '薛之谦', 'cloudmusic.exe');
  assert.equal(ost.primary.title, '动物世界');
  assert.deepEqual(ost.primary.artists, ['薛之谦']);

  // Plain title + browser uploader channel -> weak artist metadata does NOT reject the real singer
  const plainBrowser = parseMediaTrack('动物世界', 'Boba Beats', 'MSEdge');
  assert.equal(plainBrowser.primary.artistConfidence, 'weak');
  assert.ok(scoreCandidate(plainBrowser.primary, '', 230000, '动物世界', '薛之谦', 230000) >= 80);

  // Swapped "Title - Artist" resolves via secondary hypothesis with NetEase YRC fixture (id 468517654)
  let allowSuccess = false;
  const svc = new LyricsService({
    fetchImpl: async url => {
      const dec = decodeURIComponent(url);
      if (dec.includes('music.163.com/api/cloudsearch')) {
        if (!allowSuccess || !dec.includes('动物世界')) return { ok: true, async json() { return { result: { songs: [] } }; } };
        return {
          ok: true,
          async json() {
            return { result: { songs: [{ id: 468517654, name: '动物世界', ar: [{ name: '薛之谦' }], dt: 230000 }] } };
          },
        };
      }
      if (dec.includes('/api/song/lyric')) {
        return {
          ok: true,
          async json() {
            return {
              yrc: { lyric: '[10770,2360](10770,280,0)东(11050,230,0)打(11280,160,0)一(11440,200,0)下(11640,260,0)西(11900,300,0)戳(12200,280,0)一(12480,650,0)下' },
              lrc: { lyric: '[00:10.91]东打一下西戳一下' },
            };
          },
        };
      }
      return { ok: true, async json() { return { data: { info: [] } }; } };
    },
  });

  // First call misses with durationMs=0 -> cached briefly; upgrading durationMs retries & succeeds!
  const miss = await svc.syncForMedia({ active: true, title: '动物世界 - 薛之谦', artist: '网易云音乐', appId: 'MSEdge', durationMs: 0 }, 'original');
  assert.equal(miss.status, 'not-found');
  allowSuccess = true;
  const hit = await svc.syncForMedia({ active: true, title: '动物世界 - 薛之谦', artist: '网易云音乐', appId: 'MSEdge', durationMs: 230000 }, 'original');
  assert.equal(hit.status, 'ready');
  assert.equal(hit.provider, 'netease-yrc');
  assert.equal(hit.synced, true);
  assert.equal(hit.rows[0].original, '东打一下西戳一下');
  assert.equal(hit.rows[0].tokens.length, 8);
});

test('lyrics-clock: mid-song pre-boot SMTC anchor advances cleanly and missing timestamps never snap back', () => {
  let wall = 1_796_396_101_400;
  let perf = 250; // Stage window just opened 250ms ago while song is 180s in!
  const clock = createLyricsClock({ nowWall: () => wall, nowPerf: () => perf });

  // Mid-song Edge SMTC sample (lastUpdatedUtcMs predates window boot by 180.5s!)
  clock.sync({
    active: true, status: 'playing', title: '动物世界', artist: '薛之谦', trackGeneration: 1,
    hasTimeline: true, positionMs: 36, durationMs: 230_000, lastUpdatedUtcMs: wall - 180_508, playbackRate: 1,
  });
  assert.equal(Math.round(clock.positionMs(perf)), 180_544);
  perf += 1200;
  wall += 1200;
  assert.equal(Math.round(clock.positionMs(perf)), 181_744, 'must advance smoothly instead of freezing at 36ms!');

  // Minor (<900ms) SMTC poll drift must NOT bounce the clock backwards
  clock.sync({
    active: true, status: 'playing', title: '动物世界', artist: '薛之谦', trackGeneration: 1,
    hasTimeline: true, positionMs: 181_300, durationMs: 230_000, lastUpdatedUtcMs: wall, playbackRate: 1,
  });
  assert.equal(Math.round(clock.positionMs(perf)), 181_744);

  // Real user seek (>900ms) immediately snaps to the new position
  clock.sync({
    active: true, status: 'playing', title: '动物世界', artist: '薛之谦', trackGeneration: 1,
    hasTimeline: true, positionMs: 42_000, durationMs: 230_000, lastUpdatedUtcMs: wall, playbackRate: 1,
  });
  assert.equal(Math.round(clock.positionMs(perf)), 42_000);

  // Missing lastUpdatedUtcMs (0) across repeated broadcasts must NEVER snap backwards to samplePosMs!
  clock.sync({
    active: true, status: 'playing', title: '晴天', artist: '周杰伦', trackGeneration: 2,
    hasTimeline: true, positionMs: 12_000, durationMs: 269_000, lastUpdatedUtcMs: 0, sampledAtMs: wall, playbackRate: 1,
  });
  perf += 3500;
  wall += 3500;
  clock.sync({
    active: true, status: 'playing', title: '晴天', artist: '周杰伦', trackGeneration: 2,
    hasTimeline: true, positionMs: 12_000, durationMs: 269_000, lastUpdatedUtcMs: 0, sampledAtMs: wall, playbackRate: 1,
  });
  assert.equal(Math.round(clock.positionMs(perf)), 15_500);

  // Pause freezes smoothly; resume advances from paused position
  clock.sync({
    active: true, status: 'paused', title: '晴天', artist: '周杰伦', trackGeneration: 2,
    hasTimeline: true, positionMs: 15_500, durationMs: 269_000, lastUpdatedUtcMs: wall, playbackRate: 1,
  });
  perf += 5000;
  wall += 5000;
  assert.equal(Math.round(clock.positionMs(perf)), 15_500);
});

test('character-library & settings: both built-in avatars expose musicUrl and settings include lyrics options', () => {
  assert.ok(MODES.includes('lyrics'));
  assert.equal(sanitize({}).autoLyricsBubble, true);
  assert.equal(sanitize({}).lyricsStageSize, 'large');
  const s = sanitize({ lyricsLang: 'ja', autoLyricsBubble: false, lyricsStageSize: 'medium', lyricsStageOffset: { x: 40, y: -20 }, mode: 'lyrics' });
  assert.equal(s.mode, 'lyrics');
  assert.equal(s.lyricsLang, 'ja');
  assert.equal(s.autoLyricsBubble, false);
  assert.equal(s.lyricsStageSize, 'medium');
  assert.deepEqual(s.lyricsStageOffset, { x: 40, y: -20 });
  assert.equal(sanitize({ lyricsLang: 'invalid', lyricsStageSize: 'huge' }).lyricsStageSize, 'large');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-music-lib-'));
  const lib = new CharacterLibrary({
    dataDir,
    assetRoot: path.join(__dirname, '..', 'assets'),
  });
  const starcat = lib.get('starcat-fragile');
  const dragon = lib.get('silver-dragon-maid');
  assert.ok(starcat.musicUrl.includes('starcat-fragile-music.png'), 'starcat musicUrl missing');
  assert.ok(dragon.musicUrl.includes('silver-dragon-maid-music.png'), 'dragon musicUrl missing');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'characters', 'starcat-fragile-music.png')));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'assets', 'characters', 'silver-dragon-maid-music.png')));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('settings: computeLyricsStageAnchor keeps bubble fixed over head, slides pointer near edges, and flips below at screen top', () => {
  const area = { x: 0, y: 0, width: 1707, height: 912 };
  const sizeLarge = { width: 640, height: 188 };

  // Center of screen: centered over head with pointerRatio = 0.5 and placement = above
  const mid = computeLyricsStageAnchor({
    widgetBounds: { x: 700, y: 400, width: 228, height: 288 },
    mirror: false,
    area,
    size: sizeLarge,
  });
  assert.equal(mid.placement, 'above');
  assert.equal(mid.width, 640);
  assert.equal(mid.height, 188);
  assert.ok(Math.abs(mid.pointerRatio - 0.5) < 0.01);
  assert.equal(mid.x + Math.round(mid.pointerRatio * mid.width), 700 + Math.round(220 * 0.6));

  // Bottom-right corner: bubble clamps inside screen while pointer tail slides right over the character's head!
  const corner = computeLyricsStageAnchor({
    widgetBounds: { x: 1479, y: 624, width: 228, height: 288 },
    mirror: false,
    area,
    size: sizeLarge,
  });
  assert.equal(corner.placement, 'above');
  assert.equal(corner.x, 1707 - 640 - 8);
  assert.ok(corner.pointerRatio > 0.8, `Expected pointerRatio > 0.8 near right edge, got ${corner.pointerRatio}`);
  const cornerHeadX = 1479 + 220 * 0.6;
  assert.ok(Math.abs((corner.x + corner.pointerRatio * corner.width) - cornerHeadX) <= 2);

  // Near top edge of screen: flips cleanly below character instead of covering her face!
  const top = computeLyricsStageAnchor({
    widgetBounds: { x: 800, y: 10, width: 228, height: 288 },
    mirror: false,
    area,
    size: sizeLarge,
  });
  assert.equal(top.placement, 'below');
  assert.ok(top.y >= 10 + Math.round(478 * 0.6), `Expected bubble below feet, got y=${top.y}`);
});
