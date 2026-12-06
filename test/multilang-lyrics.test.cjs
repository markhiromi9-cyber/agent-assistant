'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  LyricsService,
  parseLrc,
  parseMediaTrack,
  normalizeMatchText,
  foldMatchText,
  evaluateCandidate,
  scoreCandidate,
  detectLyricsPrimaryLang,
} = require('../src/lyrics-service.cjs');
const {
  LyricsOverrideStore,
  validateProviderTrackId,
} = require('../src/lyrics-override-store.cjs');
const {
  TranslateService,
  detectSourceLanguage,
} = require('../src/translate-service.cjs');

test('multilang normalization: folds Latin accents/ligatures, apostrophes, Cyrillic ё, Arabic, Kana & Han cleanly', () => {
  assert.equal(foldMatchText("Une vie à t'aimer"), 'une vie a t aimer');
  assert.equal(foldMatchText('Une Vie À T’aimer'), 'une vie a t aimer');
  assert.equal(foldMatchText('Cœur & Straße & Łódź'), 'coeur strasse lodz');
  assert.equal(foldMatchText('Ёжик'), foldMatchText('Ежик'));
  assert.equal(foldMatchText('أَنْتَ عُمْرِي'), foldMatchText('انت عمري'));
  assert.equal(foldMatchText('アイドル'), foldMatchText('あいどる'));
  assert.equal(normalizeMatchText("Une vie à t'aimer"), 'une vie à t aimer');
});

test('multilang parseMediaTrack: franchise dashes, YouTube - Topic, Spotify remasters, pipes, brackets, bilingual parens', () => {
  // 1. YouTube Music "- Topic" with franchise prefix
  const frTopic = parseMediaTrack("Clair Obscur: Expedition 33 - Une vie à t'aimer", 'Lorien Testard - Topic', 'msedge.exe');
  assert.equal(frTopic.primary.title, "Une vie à t'aimer");
  assert.deepEqual(frTopic.primary.artists, ['Lorien Testard']);
  assert.equal(frTopic.primary.artistConfidence, 'strong');
  assert.equal(frTopic.primary.albumHint, 'Clair Obscur: Expedition 33');

  // 2. Spotify Remastered dash suffix MUST NOT hijack title or drop artist!
  const remaster = parseMediaTrack('Bohemian Rhapsody - Remastered 2011', 'Queen', 'Spotify.exe');
  assert.equal(remaster.primary.title, 'Bohemian Rhapsody');
  assert.deepEqual(remaster.primary.artists, ['Queen']);
  assert.equal(remaster.primary.artistConfidence, 'strong');

  // 3. Bilibili bracketed franchise + bilingual slash + unbracketed subtitle noise
  const biliMixed = parseMediaTrack("【33号远征队】Une vie à t'aimer / 用一生去爱 中法双语字幕", '游戏音乐搬运', 'msedge.exe');
  assert.ok(biliMixed.hypotheses.some(h => h.title === "Une vie à t'aimer"), `Expected French title hypothesis, got ${JSON.stringify(biliMixed.hypotheses)}`);

  // 4. Bilibili anime OP prefix + slash artist
  const animeOp = parseMediaTrack('【我推的孩子】OP アイドル / YOASOBI', '动漫音乐', 'msedge.exe');
  assert.ok(animeOp.hypotheses.some(h => h.title === 'アイドル' && h.artists.includes('YOASOBI')));

  // 5. Pipe-separated soundtrack
  const pipe = parseMediaTrack("Une vie à t'aimer | Clair Obscur: Expedition 33 (Original Soundtrack)", 'Sandfall Interactive', 'chrome.exe');
  assert.equal(pipe.primary.title, "Une vie à t'aimer");

  // 6. Parenthetical original foreign title vs Japanese original with English subtitle
  const cnOrig = parseMediaTrack("用一生去爱 (Une vie à t'aimer)", 'Lorien Testard', 'QQMusic.exe');
  assert.equal(cnOrig.primary.title, "Une vie à t'aimer");
  assert.ok(cnOrig.hypotheses.some(h => h.title === '用一生去爱'));

  const jpOrig = parseMediaTrack('夜に駆ける (Into The Night)', 'YOASOBI', 'Spotify.exe');
  assert.equal(jpOrig.primary.title, '夜に駆ける');
  assert.ok(jpOrig.hypotheses.some(h => h.title === 'Into The Night'));

  // 7. Leading track number
  const numbered = parseMediaTrack('01. 动物世界', '薛之谦', 'foobar2000.exe');
  assert.equal(numbered.primary.title, '动物世界');

  // 8. Artist with "- Album"
  const artAlbum = parseMediaTrack("Une vie à t'aimer", 'Lorien Testard - Clair Obscur: Expedition 33', 'QQMusic.exe');
  assert.deepEqual(artAlbum.primary.artists, ['Lorien Testard']);
});

test('multilang evaluateCandidate: aliases, cross-script tolerance, short-title & cover-band guards, and duration edition gate', () => {
  // NetEase tns Chinese title alias matches French recording
  const tnsEv = evaluateCandidate('用一生去爱', 'Lorien Testard', 660_000, "Une vie à t'aimer", 'Lorien Testard, Alice Duport-Percier', 660_000, {
    titleAliases: ['用一生去爱'],
  });
  assert.ok(tnsEv.score >= 120, `Expected alias score >= 120, got ${tnsEv.score}`);

  // Cross-script localized artist on distinctive title ("Love wins all" + "李知恩" vs "IU") is unresolved, NOT conflicting
  const crossEv = evaluateCandidate('Love wins all', '李知恩', 271_000, 'Love wins all', 'IU', 271_000);
  assert.equal(crossEv.artistStatus, 'unresolved');
  assert.ok(crossEv.score >= 70);

  // Short generic title with unresolved cross-script artist MUST be blocked from auto-accept!
  const shortGuard = evaluateCandidate('Hello', '张三', 295_000, 'Hello', 'Adele', 295_000);
  assert.equal(shortGuard.isShortTitle, true);
  assert.ok(shortGuard.score < 35, `Short title unresolved cross-script must be < 35, got ${shortGuard.score}`);

  // Short artist "IU" MUST NOT match "IU Cover Band"!
  const coverBand = evaluateCandidate('Love wins all', 'IU', 271_000, 'Love wins all', 'IU Cover Band', 271_000);
  assert.equal(coverBand.artistStatus, 'conflicting');
  assert.ok(coverBand.score < 35, `IU must not match IU Cover Band, got ${coverBand.score}`);

  // Duration edition gate: 169s short cut vs 660s full OST sets durationMismatch = true
  const wrongCut = evaluateCandidate("Une vie à t'aimer", 'Lorien Testard', 169_000, "Une vie à t'aimer", 'Lorien Testard', 660_000);
  const exactCut = evaluateCandidate("Une vie à t'aimer", 'Lorien Testard', 169_000, "Une vie à t'aimer", 'Lorien Testard', 169_000);
  assert.equal(wrongCut.durationMismatch, true);
  assert.equal(exactCut.durationMismatch, false);
  assert.ok(exactCut.score > wrongCut.score + 70);

  // Bidirectional variant check: live query penalizes studio candidate
  const studioForLive = scoreCandidate('Lemon (Live)', 'Kenshi Yonezu', 255_000, 'Lemon', 'Kenshi Yonezu', 255_000);
  const liveForLive = scoreCandidate('Lemon (Live)', 'Kenshi Yonezu', 255_000, 'Lemon (Live)', 'Kenshi Yonezu', 255_000);
  assert.ok(liveForLive > studioForLive);
});

test('multilang detectLyricsPrimaryLang & TranslateService: detects French/Russian/Arabic/Thai/Portuguese & translates French -> EN', async () => {
  assert.equal(detectLyricsPrimaryLang([
    { original: '作词 : Lorien Testard' },
    { original: "Arrête de m'aimer" },
    { original: "Je t'aimerai toujours" },
    { original: 'Lâche ce pinceau, quitte cette toile' },
  ]), 'fr');
  assert.equal(detectLyricsPrimaryLang([{ original: 'Тёплое место, но улицы ждут отпечатков наших ног' }]), 'ru');
  assert.equal(detectLyricsPrimaryLang([{ original: 'حبيبي يا نور العين يا ساكن خيالي' }]), 'ar');
  assert.equal(detectLyricsPrimaryLang([{ original: 'แค่ผ่านมา เพียงสบตา เหมือนว่าใจ ลอยหลุดไป' }]), 'th');
  assert.equal(detectLyricsPrimaryLang([
    { original: 'Olha que coisa mais linda, mais cheia de graça' },
    { original: 'É ela menina que vem e que passa' },
  ]), 'pt');
  assert.equal(detectSourceLanguage("Arrête de m'aimer, je t'aimerai toujours"), 'fr');

  // MyMemory fallback uses accurate French source code & chunks > 450 UTF-8 bytes without truncating!
  const calls = [];
  const tr = new TranslateService({
    fetchImpl: async url => {
      calls.push(url);
      if (url.includes('translate.googleapis.com')) throw new Error('google-offline');
      const u = new URL(url);
      return {
        ok: true,
        async json() {
          return { responseStatus: 200, responseData: { translatedText: `[${u.searchParams.get('langpair')}] ${u.searchParams.get('q')}` } };
        },
      };
    },
  });
  const longFrench = "Arrête de m'aimer, je t'aimerai toujours. ".repeat(16);
  const res = await tr.translate(longFrench, { target: 'en', sourceHint: 'fr' });
  assert.equal(res.ok, true);
  assert.equal(res.provider, 'mymemory');
  assert.ok(calls.filter(c => c.includes('mymemory')).length >= 2, 'Expected UTF-8 byte chunking');
  assert.ok(calls.some(c => decodeURIComponent(c).includes('fr|en')), 'Expected fr|en langpair');
});

test('multilang providers: QQ Music synced+trans, Enhanced LRC word tags, LRCLIB 2MiB & plain/get non-suppression, Lyrics.ovh fallback', async () => {
  // 1. Enhanced LRC <mm:ss.xx> word timestamps
  const enhanced = parseLrc('[00:10.00] <00:10.00>Arrête <00:11.00>de <00:11.50>m\'aimer');
  assert.equal(enhanced.length, 1);
  assert.equal(enhanced[0].original, "Arrête de m'aimer");
  assert.equal(enhanced[0].tokens.length, 3);
  assert.equal(enhanced[0].tokens[1].startMs, 11_000);

  // 2. QQ Music search + synced LRC + native trans
  const qqLrcB64 = Buffer.from("[00:26.89]Arrête de m'aimer\n[00:32.16]Je t'aimerai toujours", 'utf8').toString('base64');
  const qqTrB64 = Buffer.from('[00:26.89]不要再爱我了\n[00:32.16]我会永远爱你', 'utf8').toString('base64');
  const svcQq = new LyricsService({
    fetchImpl: async url => {
      if (url.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
        return {
          ok: true,
          async json() {
            return {
              code: 0,
              req: {
                code: 0,
                data: {
                  body: {
                    song: {
                      list: [{ mid: '003TnEzD0HWsjr', name: "Une vie à t'aimer", singer: [{ name: 'Lorien Testard' }], interval: 660 }],
                    },
                  },
                },
              },
            };
          },
        };
      }
      if (url.includes('fcg_query_lyric_new.fcg')) {
        return { ok: true, async json() { return { code: 0, retcode: 0, lyric: qqLrcB64, trans: qqTrB64 }; } };
      }
      return { ok: true, async json() { return { result: { songs: [] }, data: { info: [] } }; } };
    },
  });
  const qqSnap = await svcQq.syncForMedia({
    active: true,
    title: "Une vie à t'aimer",
    artist: 'Lorien Testard',
    durationMs: 660_000,
    recordingKey: 'qq||une-vie||660',
  }, 'bilingual');
  assert.equal(qqSnap.status, 'ready');
  assert.equal(qqSnap.provider, 'qq');
  assert.equal(qqSnap.primaryLang, 'fr');
  assert.equal(qqSnap.translations['zh-CN'][0], '不要再爱我了');

  // 3. LRCLIB plain /api/get MUST NOT suppress synced /api/search, and 600KB search payload MUST succeed!
  const filler = 'x'.repeat(580 * 1024);
  const svcLr = new LyricsService({
    fetchImpl: async url => {
      if (url.includes('lrclib.net/api/get')) {
        return {
          ok: true,
          async text() {
            return JSON.stringify({ id: 10, trackName: "Une vie à t'aimer", artistName: 'Lorien Testard', duration: 169, plainLyrics: "Arrête de m'aimer" });
          },
        };
      }
      if (url.includes('lrclib.net/api/search')) {
        return {
          ok: true,
          async text() {
            return JSON.stringify([
              { id: 11, trackName: "Une vie à t'aimer", artistName: 'Lorien Testard', duration: 660, syncedLyrics: "[00:26.53]Wrong 660s cut\n" + filler },
              { id: 12, trackName: "Une vie à t'aimer", artistName: 'Lorien Testard', duration: 169, syncedLyrics: "[00:01.00]Arrête de m'aimer\n[00:05.00]Je t'aimerai toujours" },
            ]);
          },
        };
      }
      return { ok: true, async json() { return { result: { songs: [] }, data: { info: [] }, code: 0, req: { code: 0, data: { body: { song: { list: [] } } } } }; } };
    },
  });
  const lrSnap = await svcLr.syncForMedia({
    active: true,
    title: "Une vie à t'aimer",
    artist: 'Lorien Testard',
    durationMs: 169_000,
    recordingKey: 'lr||une-vie||170',
  }, 'original');
  assert.equal(lrSnap.status, 'ready');
  assert.equal(lrSnap.provider, 'lrclib');
  assert.equal(lrSnap.synced, true);
  assert.equal(lrSnap.rows[0].original, "Arrête de m'aimer");

  // 4. Lyrics.ovh last-resort plain fallback when all 4 synced providers miss
  const svcOvh = new LyricsService({
    fetchImpl: async url => {
      if (url.includes('api.lyrics.ovh/v1/')) {
        return { ok: true, async json() { return { lyrics: "Obscure verse one\nObscure verse two" }; } };
      }
      return { ok: true, async json() { return []; } };
    },
  });
  const ovhSnap = await svcOvh.syncForMedia({
    active: true,
    title: 'Obscure Indie Ballad',
    artist: 'Unknown Folk Singer',
    durationMs: 210_000,
    recordingKey: 'ovh||obscure||210',
  }, 'original');
  assert.equal(ovhSnap.status, 'ready');
  assert.equal(ovhSnap.provider, 'lyrics-ovh');
  assert.equal(ovhSnap.synced, false);
  assert.equal(ovhSnap.rows.length, 2);
});

test('multilang lifecycle regressions: setLanguage during loading never stalls, partial native translation fills gaps, French translates to EN', async () => {
  let releaseNetEase;
  const gate = new Promise(r => { releaseNetEase = r; });
  const translatedBatches = [];
  const fakeTranslate = {
    async translateLinesBatch(lines, opts) {
      translatedBatches.push({ lines, target: opts.target, sourceHint: opts.sourceHint });
      const m = new Map();
      for (const l of lines) m.set(l, `[${opts.target}] ${l}`);
      return m;
    },
  };

  const svc = new LyricsService({
    translateService: fakeTranslate,
    fetchImpl: async url => {
      if (url.includes('music.163.com/api/cloudsearch')) {
        await gate;
        return {
          ok: true,
          async json() {
            return { result: { songs: [{ id: 2692439142, name: "Une vie à t'aimer", ar: [{ name: 'Lorien Testard' }], dt: 660_000 }] } };
          },
        };
      }
      if (url.includes('music.163.com/api/song/lyric')) {
        return {
          ok: true,
          async json() {
            return {
              lrc: {
                lyric: "[00:27.00]Arrête de m'aimer\n[00:32.00]Je t'aimerai toujours\n[00:37.00]Lâche ce pinceau, quitte cette toile\n[00:42.00]Dans chaque couleur, une part de lui",
              },
              // Partial native Chinese translation (only 1 of 4 rows -> must fill the remaining 3!)
              tlyric: {
                lyric: '[00:27.00]不要再爱我了',
              },
            };
          },
        };
      }
      return { ok: true, async json() { return []; } };
    },
  });

  // Start lookup in 'bilingual', then switch to 'en' WHILE still loading!
  const p = svc.syncForMedia({
    active: true,
    title: "Une vie à t'aimer",
    artist: 'Lorien Testard',
    durationMs: 660_000,
    recordingKey: 'race||une-vie||660',
  }, 'bilingual');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(svc.snapshot().status, 'loading');
  await svc.setLanguage('en');
  releaseNetEase();
  const snap = await p;

  assert.equal(snap.status, 'ready', 'setLanguage during loading must NEVER stall lookup!');
  assert.equal(snap.language, 'en');
  assert.equal(snap.primaryLang, 'fr');
  assert.ok(snap.translations.en && snap.translations.en[0].startsWith('[en] '), 'French song MUST translate to English!');

  // Switching back to bilingual preserves row 0 native zh-CN and fills missing rows 1..3!
  const biSnap = await svc.setLanguage('bilingual');
  assert.equal(biSnap.translations['zh-CN'][0], '不要再爱我了');
  assert.ok(biSnap.translations['zh-CN'][1].startsWith('[zh-CN] '), 'Partial native translation must fill missing gaps!');
  assert.ok(translatedBatches.some(b => b.target === 'en' && b.sourceHint === 'fr'));
});

test('LyricsOverrideStore & manual candidate selection: validates IDs, persists atomically, handles stale race, and bumps lyricsRevision', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maid-override-'));
  try {
    assert.equal(validateProviderTrackId('netease', '2692439142'), '2692439142');
    assert.equal(validateProviderTrackId('netease', '../evil'), '');
    assert.equal(validateProviderTrackId('qq', '003TnEzD0HWsjr'), '003TnEzD0HWsjr');
    assert.equal(validateProviderTrackId('qq', 'bad/mid?x=1'), '');

    const store = new LyricsOverrideStore({ dataDir: dir });
    const saved = store.set('rec||1', { provider: 'lrclib', providerTrackId: '32184222', title: "Une vie à t'aimer", artist: 'Lorien Testard', durationMs: 169_000 });
    assert.ok(saved);
    const reloaded = new LyricsOverrideStore({ dataDir: dir });
    assert.equal(reloaded.get('rec||1').providerTrackId, '32184222');

    const svc = new LyricsService({
      overrideStore: reloaded,
      fetchImpl: async url => {
        if (url.includes('lrclib.net/api/get/32184222')) {
          return { ok: true, async json() { return { id: 32184222, trackName: "Une vie à t'aimer", artistName: 'Lorien Testard', duration: 169, syncedLyrics: "[00:01.00]Pinned Cut Line" }; } };
        }
        if (url.includes('music.163.com/api/song/lyric?id=2692439142')) {
          return { ok: true, async json() { return { lrc: { lyric: "[00:27.00]NetEase Full Line" } }; } };
        }
        return { ok: true, async json() { return []; } };
      },
    });

    // Persisted override takes precedence on syncForMedia!
    const snap1 = await svc.syncForMedia({
      active: true,
      title: 'Weird Bilibili Title',
      artist: 'Random Uploader',
      durationMs: 169_000,
      recordingKey: 'rec||1',
    }, 'original');
    assert.equal(snap1.status, 'ready');
    assert.equal(snap1.manualOverride, true);
    assert.equal(snap1.rows[0].original, 'Pinned Cut Line');
    const rev1 = snap1.lyricsRevision;

    // Stale selection (track switched while downloading) MUST NOT publish or overwrite store!
    const staleRes = await svc.applyCandidateSelection(
      { provider: 'netease', providerTrackId: '2692439142', title: "Une vie à t'aimer", artist: 'Lorien Testard', durationMs: 660_000 },
      { recordingKey: 'rec||1', isStillCurrent: () => false },
    );
    assert.equal(staleRes.ok, false);
    assert.equal(staleRes.stale, true);
    assert.equal(reloaded.get('rec||1').providerTrackId, '32184222');

    // Valid selection replaces lyrics, persists new override, and bumps lyricsRevision!
    const okRes = await svc.applyCandidateSelection(
      { provider: 'netease', providerTrackId: '2692439142', title: "Une vie à t'aimer", artist: 'Lorien Testard', durationMs: 660_000 },
      { recordingKey: 'rec||1', isStillCurrent: () => true },
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.lyrics.rows[0].original, 'NetEase Full Line');
    assert.ok(okRes.lyrics.lyricsRevision > rev1);
    assert.equal(reloaded.get('rec||1').providerTrackId, '2692439142');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('codex adversarial regressions: edition gates (LRCLIB/KuGou), studio>live ranking, unknown Latin->EN, 4/5 translation fill, Enhanced LRC prefix, candidate artist alias', async () => {
  // #12 Enhanced LRC preserves opening word before first inline <mm:ss.xx> tag!
  const enh = parseLrc('[00:10.00]First <00:11.00>second <00:12.00>third');
  assert.equal(enh.length, 1);
  assert.equal(enh[0].original, 'First second third');
  assert.equal(enh[0].tokens.length, 3);
  assert.equal(enh[0].tokens[0].text.trim(), 'First');
  assert.equal(enh[0].tokens[0].startMs, 10_000);

  // #10 Candidate-side artist alias "방탄소년단 (BTS)" matches short title "Butter" + "BTS"!
  const btsEv = evaluateCandidate('Butter', 'BTS', 164_000, 'Butter', '방탄소년단 (BTS)', 164_000);
  assert.equal(btsEv.artistStatus, 'confirmed');
  assert.ok(btsEv.score >= 120, `Expected confirmed alias score >= 120, got ${btsEv.score}`);

  // #5 Unknown Latin-script (Indonesian) returns 'und', NOT 'en', so English translation runs!
  assert.equal(detectLyricsPrimaryLang([{ original: 'Kita berjalan bersama sampai pagi' }]), 'und');

  // #1 LRCLIB duration-mismatched 660s entry with plainLyrics MUST NOT leak 300s synced timestamps into 169s track!
  const svcLr = new LyricsService({
    fetchImpl: async url => {
      if (url.includes('lrclib.net/api/search')) {
        return {
          ok: true,
          async json() {
            return [{
              id: 77,
              trackName: "Une vie à t'aimer",
              artistName: 'Lorien Testard',
              duration: 660,
              syncedLyrics: '[05:00.00]Five minute line',
              plainLyrics: 'Plain verse line',
            }];
          },
        };
      }
      return { ok: true, async json() { return []; } };
    },
  });
  const lrSnap = await svcLr.syncForMedia({
    active: true, title: "Une vie à t'aimer", artist: 'Lorien Testard', durationMs: 169_000, recordingKey: 'adv||lr169',
  }, 'original');
  assert.equal(lrSnap.synced, false, 'Duration-mismatched 660s LRCLIB entry must NEVER publish synced timestamps for 169s track!');
  if (lrSnap.status === 'ready') assert.equal(lrSnap.rows[0].timeMs, -1);

  // #2 KuGou 169s catalog entry with 660s lyric candidate MUST reject 660s lyric edition!
  const svcKg = new LyricsService({
    fetchImpl: async url => {
      if (url.includes('mobileservice.kugou.com')) {
        return { ok: true, async json() { return { data: { info: [{ songname: "Une vie à t'aimer", singername: 'Lorien Testard', duration: 169, hash: 'kg169hash' }] } }; } };
      }
      if (url.includes('krcs.kugou.com/search')) {
        return { ok: true, async json() { return { candidates: [{ id: '999', accesskey: 'K9', duration: 660_000, score: 60 }] }; } };
      }
      if (url.includes('krcs.kugou.com/download')) {
        return { ok: true, async json() { return { content: Buffer.from('[05:00.00]Five min KuGou').toString('base64') }; } };
      }
      return { ok: true, async json() { return []; } };
    },
  });
  const kgSnap = await svcKg.syncForMedia({
    active: true, title: "Une vie à t'aimer", artist: 'Lorien Testard', durationMs: 169_000, recordingKey: 'adv||kg169',
  }, 'original');
  assert.notEqual(kgSnap.provider, 'kugou', 'KuGou 660s lyric candidate must be rejected for 169s track!');

  // #3 Exact studio recording (score=132 plain) beats synced live take (score=90)!
  const svcRank = new LyricsService();
  const pick = svcRank._pickBestResult([
    { provider: 'lrclib', score: 90, synced: true, isWordTimed: false, rows: [{ id: 0, timeMs: 1000, original: 'Live' }] },
    { provider: 'netease', score: 132, synced: false, isWordTimed: false, rows: [{ id: 0, timeMs: -1, original: 'Studio' }] },
  ]);
  assert.equal(pick.provider, 'netease');

  // #11 4/5 native translations MUST still translate the 5th missing row!
  const translatedLines = [];
  const svcFill = new LyricsService({
    translateService: {
      async translateLinesBatch(lines, opts) {
        translatedLines.push(...lines);
        const m = new Map();
        for (const l of lines) m.set(l, `[${opts.target}] ${l}`);
        return m;
      },
    },
    fetchImpl: async url => {
      if (url.includes('music.163.com/api/cloudsearch')) {
        return { ok: true, async json() { return { result: { songs: [{ id: 5001, name: 'Kita Berjalan', ar: [{ name: 'Indo Band' }], dt: 200_000 }] } }; } };
      }
      if (url.includes('music.163.com/api/song/lyric')) {
        return {
          ok: true,
          async json() {
            return {
              lrc: { lyric: '[00:01.00]Kita berjalan\n[00:05.00]Bersama sampai pagi\n[00:10.00]Langit sangat cerah\n[00:15.00]Angin berhembus pelan\n[00:20.00]Mimpi menjadi nyata' },
              tlyric: { lyric: '[00:01.00]我们同行\n[00:05.00]直到天明\n[00:10.00]天空晴朗\n[00:15.00]微风轻拂' },
            };
          },
        };
      }
      return { ok: true, async json() { return []; } };
    },
  });
  const fillSnap = await svcFill.syncForMedia({
    active: true, title: 'Kita Berjalan', artist: 'Indo Band', durationMs: 200_000, recordingKey: 'adv||indo',
  }, 'bilingual');
  assert.equal(fillSnap.primaryLang, 'und');
  assert.equal(fillSnap.translations['zh-CN'][0], '我们同行');
  assert.equal(fillSnap.translations['zh-CN'][4], '[zh-CN] Mimpi menjadi nyata');
  assert.deepEqual(translatedLines, ['Mimpi menjadi nyata']);
  // Switching to English MUST translate unknown Latin (Indonesian) lyrics!
  const enSnap = await svcFill.setLanguage('en');
  assert.equal(enSnap.translations.en[0], '[en] Kita berjalan');
});

test('codex adversarial regressions: override failure fails closed, language preserved during pick, track switch during translation, temporary pin failure retries', async () => {
  // #7 Throwing override store fails closed and preserves existing lyrics!
  const throwingStore = {
    get: () => null,
    has: () => false,
    set: () => { throw new Error('disk-full'); },
  };
  const svcErr = new LyricsService({
    overrideStore: throwingStore,
    fetchImpl: async url => {
      if (url.includes('lrclib.net/api/get/123')) {
        return { ok: true, async json() { return { id: 123, trackName: 'Song', artistName: 'Art', duration: 200, syncedLyrics: '[00:01.00]New' }; } };
      }
      return { ok: true, async json() { return []; } };
    },
  });
  const failRes = await svcErr.applyCandidateSelection(
    { provider: 'lrclib', providerTrackId: '123', title: 'Song', artist: 'Art', durationMs: 200_000 },
    { recordingKey: 'err||1', persist: true },
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.error, 'save-failed');
  assert.equal(svcErr.snapshot().status, 'idle');

  // #6 Language switch during manual download is preserved + track switch during translation acknowledges committed track A!
  let releaseDownload;
  const dlGate = new Promise(r => { releaseDownload = r; });
  let releaseTrans;
  const trGate = new Promise(r => { releaseTrans = r; });
  const svcRace = new LyricsService({
    translateService: {
      async translateLinesBatch(lines) {
        await trGate;
        const m = new Map();
        for (const l of lines) m.set(l, `TR:${l}`);
        return m;
      },
    },
    fetchImpl: async url => {
      if (url.includes('lrclib.net/api/get/101')) {
        await dlGate;
        return { ok: true, async json() { return { id: 101, trackName: 'Track A', artistName: 'Art A', duration: 200, syncedLyrics: '[00:01.00]Bonjour le monde' }; } };
      }
      if (url.includes('lrclib.net/api/get')) {
        return { ok: true, async json() { return { id: 202, trackName: 'Track B', artistName: 'Art B', duration: 200, syncedLyrics: '[00:01.00]Track B line' }; } };
      }
      return { ok: true, async json() { return []; } };
    },
  });
  svcRace.current.language = 'original';
  const pickP = svcRace.applyCandidateSelection(
    { provider: 'lrclib', providerTrackId: '101', title: 'Track A', artist: 'Art A', durationMs: 200_000 },
    { recordingKey: 'rec||A', title: 'Track A', artist: 'Art A', lang: 'original', persist: false },
  );
  await new Promise(r => setTimeout(r, 10));
  // User switches language to Japanese while Track A candidate is downloading!
  await svcRace.setLanguage('ja');
  releaseDownload();
  await new Promise(r => setTimeout(r, 20));
  // Playback switches to Track B while Track A is awaiting translation!
  const switchB = svcRace.syncForMedia({ active: true, title: 'Track B', artist: 'Art B', durationMs: 200_000, recordingKey: 'rec||B' }, 'ja');
  releaseTrans();
  const [pickRes, snapB] = await Promise.all([pickP, switchB]);
  assert.equal(pickRes.ok, true);
  assert.equal(pickRes.recordingKey, 'rec||A');
  assert.equal(pickRes.lyrics.trackKey, 'rec||A', 'Must acknowledge Track A, never Track B!');
  assert.equal(pickRes.lyrics.language, 'ja', 'Language switched during download must be preserved!');
  assert.equal(snapB.trackKey, 'rec||B');

  // #8 Temporary pin provider failure exposes hasOverride=true and retries pin once fallback TTL expires!
  let pinAvailable = false;
  const memStore = new LyricsOverrideStore();
  memStore.set('pin||1', { provider: 'lrclib', providerTrackId: '888', title: 'Song', artist: 'Art', durationMs: 200_000 });
  const svcPin = new LyricsService({
    overrideStore: memStore,
    fetchImpl: async url => {
      if (url.includes('lrclib.net/api/get/888')) {
        if (!pinAvailable) throw new Error('temp-down');
        return { ok: true, async json() { return { id: 888, trackName: 'Song', artistName: 'Art', duration: 200, syncedLyrics: '[00:01.00]Pinned Recovered' }; } };
      }
      if (url.includes('music.163.com/api/cloudsearch')) {
        return { ok: true, async json() { return { result: { songs: [{ id: 777, name: 'Song', ar: [{ name: 'Art' }], dt: 200_000 }] } }; } };
      }
      if (url.includes('music.163.com/api/song/lyric')) {
        return { ok: true, async json() { return { lrc: { lyric: '[00:01.00]Auto Fallback' } }; } };
      }
      return { ok: true, async json() { return []; } };
    },
  });
  const fallSnap = await svcPin.syncForMedia({ active: true, title: 'Song', artist: 'Art', durationMs: 200_000, recordingKey: 'pin||1' }, 'original');
  assert.equal(fallSnap.rows[0].original, 'Auto Fallback');
  assert.equal(fallSnap.manualOverride, false);
  assert.equal(fallSnap.hasOverride, true, 'Stored pin existence must stay visible even during fallback!');
  // Expire fallback retry TTL, recover pin provider, stop & replay -> must retry saved pin!
  svcPin.cache.get('pin||1')._expiresAt = Date.now() - 1;
  pinAvailable = true;
  await svcPin.syncForMedia({ active: false });
  const recSnap = await svcPin.syncForMedia({ active: true, title: 'Song', artist: 'Art', durationMs: 200_000, recordingKey: 'pin||1' }, 'original');
  assert.equal(recSnap.manualOverride, true);
  assert.equal(recSnap.rows[0].original, 'Pinned Recovered');
});
