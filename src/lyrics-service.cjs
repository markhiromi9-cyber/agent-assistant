'use strict';

// Synced Multi-Language Lyrics Engine (LRC) for Agent Assistant.
// Resolves songs via NetEase Cloud Music (native original + Chinese translation + Romaji!)
// and LRCLIB (clean global synced LRC fallback), preserves immutable timestamped rows,
// and supports selectable languages: original, bilingual, zh-CN, en, ja, ko, romaji.

const { foldHan } = require('./t2s-map.cjs');

const MAX_TRACK_CACHE = 32;
const LYRICS_LANGUAGES = Object.freeze(['bilingual', 'original', 'zh-CN', 'en', 'ja', 'ko', 'romaji']);
const TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const OFFSET_RE = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
const META_TAG_RE = /^\[(id|ti|ar|al|by|re|ve|length|tool|sign|qq|total|hash|kana):/i;
const VARIANT_RE = /\b(live|remix|cover|dj|instrumental|karaoke|acoustic|sped up|slowed|8d|nightcore)\b|现场|現場|翻唱|伴奏|纯音乐|純音樂|改编|改編/i;
const TERMINAL_LABEL_RE = /\s*[\(\[（【][^)\]）】]*(?:official|mv|music\s*video|lyrics?\s*video|lyrics?|動態歌詞|动态歌词|歌词版|歌詞版|纯享版|純享版|完整版|高音質|高音质|無損|无损|audio|hd|4k|1080p|60fps|ver\.?|version|album|single|feat\.?|ft\.?|cc字幕|中字|中文字幕|日文字幕|雙語字幕|双语字幕)[^)\]）】]*[\)\]）】]/gi;
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/;

function defaultFetchImpl() {
  try {
    const electron = require('electron');
    if (electron?.net && typeof electron.net.fetch === 'function') {
      return (url, opts) => electron.net.fetch(url, opts);
    }
  } catch {}
  return (url, opts) => globalThis.fetch(url, opts);
}

async function fetchJson(fetchFn, url, timeoutMs = 5500, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchFn(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json, text/plain, */*',
        ...headers,
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseLrc(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const rawLines = raw.split(/\r?\n/);
  let offsetMs = 0;
  for (const line of rawLines) {
    const m = OFFSET_RE.exec(line.trim());
    if (m) {
      offsetMs = Number(m[1]) || 0;
      break;
    }
  }
  const entries = [];
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || META_TAG_RE.test(trimmed) || OFFSET_RE.test(trimmed)) continue;
    TIMESTAMP_RE.lastIndex = 0;
    const times = [];
    let match;
    while ((match = TIMESTAMP_RE.exec(trimmed)) !== null) {
      const mins = Number(match[1]) || 0;
      const secs = Number(match[2]) || 0;
      const fracStr = match[3] || '0';
      const fracMs = fracStr.length === 1 ? Number(fracStr) * 100
        : fracStr.length === 2 ? Number(fracStr) * 10
          : Number(fracStr.slice(0, 3));
      const ms = Math.max(0, Math.round((mins * 60 + secs) * 1000 + fracMs - offsetMs));
      times.push(ms);
    }
    if (!times.length) continue;
    const text = trimmed.replace(TIMESTAMP_RE, '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    for (const timeMs of times) {
      entries.push({ timeMs, text });
    }
  }
  entries.sort((a, b) => a.timeMs - b.timeMs);
  // Collapse exact duplicate timestamp+text
  const deduped = [];
  for (const item of entries) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.timeMs === item.timeMs && prev.original === item.text) continue;
    deduped.push({ id: deduped.length, timeMs: item.timeMs, original: item.text });
  }
  return deduped;
}

function parsePlainLyrics(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 240)
    .map((text, idx) => ({ id: idx, timeMs: -1, original: text }));
}

const CREDIT_LINE_RE = /^(?:作词|作曲|编曲|制作人|混音|和声|吉他|贝斯|鼓|弦乐|录音|母带|监制|词|曲|lyricist|composer|arranger)\s*[:：]/i;

function alignAuxTrack(rows, auxRows, maxDeltaMs = 450) {
  const map = Object.create(null);
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(auxRows) || !auxRows.length) return map;
  let j = 0;
  for (const row of rows) {
    if (row.timeMs < 0) continue;
    while (j + 1 < auxRows.length && Math.abs(auxRows[j + 1].timeMs - row.timeMs) <= Math.abs(auxRows[j].timeMs - row.timeMs)) {
      j++;
    }
    const cand = auxRows[j];
    if (!cand) continue;
    const delta = Math.abs(cand.timeMs - row.timeMs);
    if (delta > maxDeltaMs) continue;
    if (CREDIT_LINE_RE.test(row.original) && !CREDIT_LINE_RE.test(cand.original) && delta > 50) continue;
    map[row.id] = cand.original;
  }
  return map;
}

function normalizeMatchText(s) {
  return String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]|（[^）]*）|【[^】]*】/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function foldMatchText(s) {
  return normalizeMatchText(foldHan(s));
}

function cleanQueryArtist(artist) {
  return String(artist || '')
    .replace(/\b(?:official\s+youtube\s+channel|official\s+channel|official\s+artist\s+channel|vevo|official)\b/gi, '')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitArtistList(raw) {
  const cleaned = cleanQueryArtist(raw);
  if (!cleaned) return [];
  const parts = cleaned
    .split(/\s*(?:,|，|、|\/|&|\bfeat\.?\b|\bft\.?\b|\bwith\b)\s*/i)
    .map(s => s.trim())
    .filter(Boolean);
  return [...new Set(parts)];
}

function stripTerminalNoise(s) {
  return String(s || '')
    .replace(TERMINAL_LABEL_RE, '')
    .replace(/\s*[\(\[（【][^)】\]]*$/g, '')
    .replace(/\s*-\s*(?:rit\.?\s*ver\.?|tv\s*size|short\s*ver\.?|full\s*ver\.?|youtube|bilibili|spotify|网易云音乐|網易雲音樂|qq音乐|QQ音樂).*$/i, '')
    .replace(/\s*(?:official\s+)?(?:music\s*video|lyrics?\s*video).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMediaTrack(rawTitle, rawArtist = '') {
  const originalTitle = String(rawTitle || '').trim();
  const originalArtist = String(rawArtist || '').trim();
  const metaArtists = splitArtistList(originalArtist);
  // Strip terminal bracket tags (【Lyrics Video】, [HD], etc.) while preserving「...」/『...』/《...》intact
  const preCleaned = originalTitle.replace(TERMINAL_LABEL_RE, '').replace(/\s+/g, ' ').trim();
  const stripped = stripTerminalNoise(originalTitle);
  const hypotheses = [];

  const pushHyp = (title, artists, artistSource) => {
    const cleanT = stripTerminalNoise(title).replace(/^[\s\-–—·「『《]+|[\s\-–—·」』》]+$/g, '').trim();
    if (!cleanT) return;
    const cleanArtists = (Array.isArray(artists) ? artists : splitArtistList(artists)).filter(Boolean);
    const key = `${foldMatchText(cleanT)}||${cleanArtists.map(foldMatchText).join(',')}`;
    if (hypotheses.some(h => h._key === key)) return;
    hypotheses.push({
      _key: key,
      title: cleanT,
      foldedTitle: foldHan(cleanT),
      artists: cleanArtists,
      artistSource,
      rawTitle: originalTitle,
    });
  };

  // 1. Spaced dash "Artist - Title" (very common on Chinese YouTube/Bilibili lyrics videos)
  const dashMatch = /^([^「『《]+?)\s+[-–—]\s+(.+)$/.exec(preCleaned);
  if (dashMatch) {
    const left = dashMatch[1].trim();
    const rightRaw = dashMatch[2].trim();
    let rightTitle = rightRaw;
    // Check if right side has a real title before a lyric snippet quote『...』/「...」
    const quoteInRight = /^([^「『《]+)([「『][^」』]+[」』])/.exec(rightRaw);
    if (quoteInRight && quoteInRight[1].trim().length >= 1) {
      rightTitle = quoteInRight[1].trim();
    } else {
      const wrappedBook = /^[《「『]([^》」』]+)[》」』]/.exec(rightRaw);
      if (wrappedBook) rightTitle = wrappedBook[1].trim();
    }
    // Strip any remaining trailing quote snippet like 『...』
    rightTitle = rightTitle.replace(/\s*[「『][^」』]*[」』]\s*$/, '').trim();
    const leftArtists = splitArtistList(left);
    if (rightTitle && leftArtists.length) {
      pushHyp(rightTitle, leftArtists, 'title-parsed');
    }
    // If metadata artist actually matches the right side, also consider "Title - Artist"
    const rightFolded = foldMatchText(rightTitle);
    if (metaArtists.length && metaArtists.some(a => rightFolded.includes(foldMatchText(a)))) {
      pushHyp(left, metaArtists, 'metadata');
    }
  }

  // 2. Chinese book-title format: "Artist《Title》..." or "《Title》"
  const bookMatch = /^(.*?)《([^》]{1,60})》/.exec(preCleaned);
  if (bookMatch) {
    const prefix = bookMatch[1].replace(/[-–—·\s]+$/, '').trim();
    const inner = bookMatch[2].trim();
    if (inner) {
      pushHyp(inner, prefix ? splitArtistList(prefix) : metaArtists, prefix ? 'title-parsed' : 'metadata');
    }
  }

  // 3. Japanese / CJK MV format: "Artist「Title」..." (when NO dash split already extracted title before quote)
  const jpQuoteMatch = /^(.*?)[「『]([^」』]{1,80})[」』]/.exec(preCleaned);
  if (jpQuoteMatch && !dashMatch) {
    const prefix = jpQuoteMatch[1].replace(/[-–—·\s]+$/, '').trim();
    const inner = jpQuoteMatch[2].trim();
    const looksLikeLyricSnippet = inner.length > 22 && /\s/.test(inner);
    if (inner && !looksLikeLyricSnippet) {
      const arts = prefix ? splitArtistList(prefix) : metaArtists;
      pushHyp(inner, arts, prefix ? 'title-parsed' : 'metadata');
    } else if (prefix) {
      pushHyp(prefix, metaArtists, 'metadata');
    }
  }

  // 4. Ordinary "Title" + "Artist" (Spotify, NetEase, QQ Music desktop)
  if (!hypotheses.length) {
    pushHyp(stripped, metaArtists, 'metadata');
  } else if (!dashMatch && !bookMatch && !jpQuoteMatch) {
    pushHyp(stripped, metaArtists, 'metadata');
  }

  const primary = hypotheses[0] || {
    title: stripped || originalTitle,
    foldedTitle: foldHan(stripped || originalTitle),
    artists: metaArtists,
    artistSource: 'metadata',
    rawTitle: originalTitle,
  };
  return {
    displayTitle: originalTitle,
    displayArtist: originalArtist,
    primary,
    hypotheses: hypotheses.length ? hypotheses : [primary],
  };
}

function cleanQueryTitle(title) {
  return parseMediaTrack(title, '').primary.title;
}

function hanCharOverlapDice(a, b) {
  const sa = String(a || '').replace(/\s+/g, '');
  const sb = String(b || '').replace(/\s+/g, '');
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  const dice = (listA, listB) => {
    if (!listA.length || !listB.length) return 0;
    const counts = new Map();
    for (const x of listA) counts.set(x, (counts.get(x) || 0) + 1);
    let hits = 0;
    for (const x of listB) {
      const c = counts.get(x) || 0;
      if (c > 0) { hits++; counts.set(x, c - 1); }
    }
    return (2 * hits) / (listA.length + listB.length);
  };
  const uniA = [...sa];
  const uniB = [...sb];
  const biA = [];
  for (let i = 0; i < uniA.length - 1; i++) biA.push(uniA[i] + uniA[i + 1]);
  const biB = [];
  for (let i = 0; i < uniB.length - 1; i++) biB.push(uniB[i] + uniB[i + 1]);
  const uni = dice(uniA, uniB);
  const bi = biA.length && biB.length ? dice(biA, biB) : uni;
  return 0.75 * bi + 0.25 * uni;
}

function scoreCandidate(queryTitle, queryArtist, queryDurationMs, candTitle, candArtist, candDurationMs) {
  const parsed = typeof queryTitle === 'object' && queryTitle !== null
    ? queryTitle
    : parseMediaTrack(queryTitle, queryArtist).primary;

  const qtRaw = normalizeMatchText(parsed.title);
  const qtFold = foldMatchText(parsed.title);
  const ctRaw = normalizeMatchText(candTitle);
  const ctFold = foldMatchText(candTitle);
  if (!qtFold || !ctFold) return -100;

  let score = 0;
  const isShortCjk = HAN_RE.test(qtFold) && qtFold.replace(/\s+/g, '').length <= 2;

  if (ctRaw === qtRaw) {
    score += 66;
  } else if (ctFold === qtFold) {
    score += 62;
  } else if (!isShortCjk && (ctFold.includes(qtFold) || qtFold.includes(ctFold))) {
    score += 42;
  } else if (HAN_RE.test(qtFold) && HAN_RE.test(ctFold)) {
    if (isShortCjk) return -80;
    const sim = hanCharOverlapDice(qtFold, ctFold);
    if (sim < 0.55) return -80;
    score += Math.round(sim * 44);
  } else {
    const qWords = qtFold.split(' ').filter(Boolean);
    const cWords = new Set(ctFold.split(' ').filter(Boolean));
    const hits = qWords.filter(w => cWords.has(w) || ctFold.includes(w)).length;
    if (hits === 0) return -80;
    score += Math.round((hits / qWords.length) * 34);
  }

  // Artist identity verification: penalize unrelated singer heavily so wrong artists never win!
  const qArtists = (Array.isArray(parsed.artists) ? parsed.artists : splitArtistList(queryArtist))
    .map(foldMatchText)
    .filter(Boolean);
  const cArtists = splitArtistList(candArtist).map(foldMatchText).filter(Boolean);
  const cArtistAll = foldMatchText(candArtist);

  if (qArtists.length && cArtists.length) {
    let matchedCount = 0;
    for (const qa of qArtists) {
      if (cArtists.some(ca => ca === qa || ca.includes(qa) || qa.includes(ca)) || cArtistAll.includes(qa)) {
        matchedCount++;
      }
    }
    if (matchedCount === qArtists.length) {
      score += 42;
    } else if (matchedCount > 0) {
      score += 28;
    } else {
      // Zero overlap with known candidate singer -> reject wrong recording!
      score -= 58;
    }
  }

  // Penalize live/remix/cover variants unless explicitly present in query
  const rawQueryStr = parsed.rawTitle || (typeof queryTitle === 'string' ? queryTitle : parsed.title);
  if (VARIANT_RE.test(candTitle) && !VARIANT_RE.test(rawQueryStr)) {
    score -= 42;
  }

  if (queryDurationMs > 10_000 && candDurationMs > 10_000) {
    const diffSec = Math.abs(queryDurationMs - candDurationMs) / 1000;
    if (diffSec <= 4) score += 24;
    else if (diffSec <= 10) score += 10;
    else if (diffSec > 28) score -= 24;
  }

  return score;
}

function detectLyricsPrimaryLang(rows) {
  const sample = (rows || []).slice(0, 20).map(r => r.original).join(' ');
  const kana = (sample.match(/[\u3040-\u30ff]/g) || []).length;
  const hangul = (sample.match(/[\uac00-\ud7af]/g) || []).length;
  const cjk = (sample.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) || []).length;
  const latin = (sample.match(/[A-Za-z]/g) || []).length;
  if (kana >= 4) return 'ja';
  if (hangul >= 4) return 'ko';
  if (cjk >= 6 && cjk >= latin * 0.35) return 'zh-CN';
  return 'en';
}

function findActiveLineIndex(rows, positionMs) {
  if (!Array.isArray(rows) || !rows.length || !Number.isFinite(positionMs)) return -1;
  if (rows[0].timeMs < 0) return -1;
  let lo = 0;
  let hi = rows.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].timeMs <= positionMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const PUNCT_RE = /[，,。！？!?;；、…·~—\-]/;

function splitKaraokeUnits(text) {
  const str = String(text || '').replace(/\s+/g, ' ').trim();
  if (!str) return [];
  const raw = [];
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (CJK_CHAR_RE.test(ch)) {
      let unit = ch;
      i++;
      // Attach trailing closing punctuation or spaces to the preceding CJK grapheme
      while (i < str.length && (/[，,。！？!?;；、…·~》」』”’)\]]/.test(str[i]) || str[i] === ' ')) {
        unit += str[i];
        i++;
      }
      raw.push(unit);
    } else if (/\s/.test(ch)) {
      if (raw.length) raw[raw.length - 1] += ' ';
      i++;
    } else {
      let word = '';
      while (i < str.length && !/\s/.test(str[i]) && !CJK_CHAR_RE.test(str[i])) {
        word += str[i];
        i++;
      }
      if (i < str.length && str[i] === ' ') {
        word += ' ';
        i++;
      }
      // Split unusually long unbroken words so wrapped lines still sweep smoothly
      if (word.length > 14) {
        for (let k = 0; k < word.length; k += 7) {
          raw.push(word.slice(k, k + 7));
        }
      } else if (word) {
        raw.push(word);
      }
    }
  }
  return raw;
}

function buildTimedTokens(text, startMs, endMs) {
  const units = splitKaraokeUnits(text);
  if (!units.length) return [];
  const start = Math.max(0, Number(startMs) || 0);
  const totalDur = Math.max(450, (Number(endMs) || (start + 3200)) - start);
  const weights = units.map(u => {
    const trimmed = u.trim();
    if (!trimmed) return 0.3;
    let w = CJK_CHAR_RE.test(trimmed[0]) ? 1.15 : Math.max(0.75, Math.min(3.4, trimmed.length * 0.42));
    if (PUNCT_RE.test(trimmed)) w += 0.35;
    return w;
  });
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  let cursor = start;
  const tokens = [];
  for (let i = 0; i < units.length; i++) {
    const dur = i === units.length - 1
      ? Math.max(60, start + totalDur - cursor)
      : Math.max(60, Math.round((weights[i] / sum) * totalDur));
    const tEnd = i === units.length - 1 ? Math.max(cursor + 60, start + totalDur) : cursor + dur;
    tokens.push({ text: units[i], startMs: cursor, endMs: tEnd });
    cursor = tEnd;
  }
  return tokens;
}

function parseYrc(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const lines = raw.split(/\r?\n/);
  const rows = [];
  const lineRe = /^\[(\d+),(\d+)\](.*)$/;
  const tokRe = /\((\d+),(\d+),\d+\)([^(]*)/g;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('{')) continue;
    const lm = lineRe.exec(trimmed);
    if (!lm) continue;
    const lineStart = Number(lm[1]) || 0;
    const lineDur = Math.max(300, Number(lm[2]) || 0);
    const body = lm[3] || '';
    tokRe.lastIndex = 0;
    const tokens = [];
    let full = '';
    let tm;
    let prevEnd = lineStart;
    while ((tm = tokRe.exec(body)) !== null) {
      const tStart = Math.max(lineStart, Number(tm[1]) || prevEnd);
      const tDur = Math.max(40, Number(tm[2]) || 80);
      const text = tm[3] || '';
      if (!text) continue;
      const start = Math.max(prevEnd, tStart);
      const end = Math.max(start + 40, tStart + tDur);
      tokens.push({ text, startMs: start, endMs: end });
      full += text;
      prevEnd = end;
    }
    const clean = full.replace(/\s+/g, ' ').trim();
    if (!clean || !tokens.length) continue;
    rows.push({
      id: rows.length,
      timeMs: lineStart,
      endMs: Math.max(lineStart + lineDur, prevEnd),
      original: clean,
      tokens,
    });
  }
  return rows;
}

function enrichRowTimings(rows, durationMs = 0) {
  if (!Array.isArray(rows) || !rows.length) return [];
  return rows.map((row, idx) => {
    if (row.timeMs < 0) return row;
    if (Array.isArray(row.tokens) && row.tokens.length && Number.isFinite(row.endMs) && row.endMs > row.timeMs) {
      return row;
    }
    const nextRow = rows[idx + 1];
    const unitsCount = Math.max(1, splitKaraokeUnits(row.original).length);
    const estDur = Math.max(1500, Math.min(7200, Math.round(unitsCount * 360 + 950)));
    let endMs = row.timeMs + estDur;
    if (nextRow && nextRow.timeMs > row.timeMs) {
      const gapDur = Math.max(650, nextRow.timeMs - row.timeMs - 90);
      endMs = row.timeMs + Math.min(gapDur, Math.max(estDur, 2200));
    } else if (durationMs > row.timeMs + 600) {
      endMs = Math.min(durationMs, row.timeMs + estDur);
    }
    return {
      ...row,
      endMs,
      tokens: buildTimedTokens(row.original, row.timeMs, endMs),
    };
  });
}

function demoLyrics(lang = 'bilingual') {
  const rows = enrichRowTimings([
    { id: 0, timeMs: 0, original: 'Starlight falls across the glowing screen' },
    { id: 1, timeMs: 7000, original: 'Every keystroke dancing to the midnight beat' },
    { id: 2, timeMs: 13500, original: '星光落在耳畔，跟着节拍轻轻摇摆' },
    { id: 3, timeMs: 21000, original: 'Bugs all fade away while our code feels so sweet' },
    { id: 4, timeMs: 29000, original: 'Keep on coding under starlight dreams' },
  ], 196_000);
  const zhMap = {
    0: '星光洒落在微微发亮的屏幕上',
    1: '每一次敲击都踩着午夜的节拍起舞',
    2: 'Starlight softly sways to the rhythm by your ear',
    3: '所有 Bug 悄悄退散，代码也变得甜甜的',
    4: '在星光梦境里继续闪闪发光地写代码吧',
  };
  const enMap = {
    0: 'Starlight falls across the glowing screen',
    1: 'Every keystroke dancing to the midnight beat',
    2: 'Starlight softly sways to the rhythm by your ear',
    3: 'Bugs all fade away while our code feels so sweet',
    4: 'Keep on coding under starlight dreams',
  };
  const jaMap = {
    0: '星明かりが光る画面に降り注ぐ',
    1: 'キーボードの音が真夜中のビートに揺れる',
    2: 'パステルネオンの中で小さな猫耳がリズムに乗る',
    3: 'バグは消えてコードが甘く輝いていく',
    4: '星空の夢の下でコードを描き続けよう',
  };
  const koMap = {
    0: '별빛이 빛나는 화면 위로 내려앉아',
    1: '모든 키소리가 한밤의 비트에 맞춰 춤춰',
    2: '파스텔 네온 속에서 작은 고양이 귀가 흔들려',
    3: '버그는 사라지고 코드가 달콤하게 흘러가',
    4: '별빛 꿈 아래서 계속 코딩해 나가자',
  };
  const romajiMap = {
    0: 'Hoshiakari ga hikaru gamen ni furisosogu',
    1: 'Kiiboodo no oto ga mayonaka no biito ni yureru',
    2: 'Pasuteru neon no naka de chiisana nekomimi ga rizumu ni noru',
    3: 'Bagu wa kiete koodo ga amaku kagayaite iku',
    4: 'Hoshizora no yume no shita de koodo wo kakitsuzukeyou',
  };
  return {
    status: 'ready',
    trackKey: 'Starlight Coding Lo-Fi||Starcat Radio',
    title: 'Starlight Coding Lo-Fi',
    artist: 'Starcat Radio',
    synced: true,
    provider: 'demo',
    language: LYRICS_LANGUAGES.includes(lang) ? lang : 'bilingual',
    primaryLang: 'en',
    translating: false,
    hasNativeZh: true,
    hasRomaji: true,
    rows,
    translations: {
      'zh-CN': zhMap,
      en: enMap,
      ja: jaMap,
      ko: koMap,
      romaji: romajiMap,
    },
    error: '',
  };
}

class LyricsService {
  constructor({ fetchImpl = null, translateService = null, onUpdate = () => {} } = {}) {
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.translateService = translateService;
    this.onUpdate = onUpdate;
    this.cache = new Map();
    this.jobSeq = 0;
    this.current = {
      status: 'idle', // 'idle' | 'loading' | 'ready' | 'not-found' | 'error'
      trackKey: '',
      title: '',
      artist: '',
      synced: false,
      provider: '',
      language: 'bilingual',
      primaryLang: 'en',
      translating: false,
      hasNativeZh: false,
      hasRomaji: false,
      rows: [],
      translations: {},
      error: '',
    };
  }

  _fetch() {
    return this.fetchImpl || defaultFetchImpl();
  }

  snapshot() {
    return {
      ...this.current,
      rows: this.current.rows,
      translations: this.current.translations,
    };
  }

  _emit() {
    this.onUpdate(this.snapshot());
  }

  _getCache(key) {
    if (!this.cache.has(key)) return null;
    const val = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, val);
    return val;
  }

  _setCache(key, val) {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, val);
    if (this.cache.size > MAX_TRACK_CACHE) {
      const oldest = this.cache.keys().next().value;
      this.cache.delete(oldest);
    }
  }

  _buildSearchQueries(hyp) {
    const primaryArtist = hyp.artists[0] || '';
    const allArtists = hyp.artists.join(' ');
    const foldedTitle = hyp.foldedTitle || foldHan(hyp.title);
    const foldedArtist = foldHan(primaryArtist);
    const list = [];
    const add = (t, a) => {
      const q = [t, a].filter(Boolean).join(' ').trim();
      if (!q || list.some(x => x.q === q)) return;
      list.push({ title: t, artist: a, q });
    };
    if (allArtists) add(hyp.title, allArtists);
    if (foldedTitle !== hyp.title || foldedArtist !== allArtists) add(foldedTitle, foldedArtist);
    add(foldedTitle, '');
    return list.slice(0, 3);
  }

  async _fetchNetEase(hyp, durationMs) {
    const queries = this._buildSearchQueries(hyp);
    const ranked = [];
    const seenIds = new Set();
    let hadNetSuccess = false;

    for (const qItem of queries) {
      const searchUrl = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(qItem.q)}&type=1&limit=6`;
      let search;
      try {
        search = await fetchJson(this._fetch(), searchUrl, 4500, { Referer: 'https://music.163.com/' });
        hadNetSuccess = true;
      } catch {
        continue;
      }
      const songs = Array.isArray(search?.result?.songs) ? search.result.songs : [];
      for (const song of songs) {
        if (!song?.id || seenIds.has(song.id)) continue;
        seenIds.add(song.id);
        const candArtist = Array.isArray(song.ar) ? song.ar.map(a => a?.name).filter(Boolean).join(', ') : '';
        const score = scoreCandidate(hyp, '', durationMs, song.name || '', candArtist, Number(song.dt) || 0);
        if (score >= 35) ranked.push({ song, score });
      }
      if (ranked.some(r => r.score >= 85)) break;
    }

    if (!ranked.length) return hadNetSuccess ? null : { _networkError: true };
    ranked.sort((a, b) => b.score - a.score);

    for (const cand of ranked.slice(0, 2)) {
      const best = cand.song;
      let data;
      try {
        const lyricUrl = `https://music.163.com/api/song/lyric?id=${encodeURIComponent(best.id)}&lv=1&tv=1&rv=1&yv=1`;
        data = await fetchJson(this._fetch(), lyricUrl, 4500, { Referer: 'https://music.163.com/' });
      } catch {
        continue;
      }
      const yrcRows = parseYrc(data?.yrc?.lyric || '');
      const lrcRaw = data?.lrc?.lyric || '';
      const parsedRows = yrcRows.length ? yrcRows : parseLrc(lrcRaw);
      if (parsedRows.length) {
        const rows = enrichRowTimings(parsedRows, Number(best.dt) || durationMs);
        const zhRows = parseLrc(data?.tlyric?.lyric || '');
        const romaRows = parseLrc(data?.romalrc?.lyric || '');
        return {
          provider: yrcRows.length ? 'netease-yrc' : 'netease',
          score: cand.score,
          isWordTimed: yrcRows.length > 0,
          synced: true,
          rows,
          nativeZh: alignAuxTrack(rows, zhRows),
          romaji: alignAuxTrack(rows, romaRows),
        };
      }
      const plain = parsePlainLyrics(lrcRaw);
      if (plain.length) {
        return {
          provider: 'netease',
          score: cand.score,
          isWordTimed: false,
          synced: false,
          rows: plain,
          nativeZh: {},
          romaji: {},
        };
      }
    }
    return null;
  }

  async _fetchKuGou(hyp, durationMs) {
    const queries = this._buildSearchQueries(hyp);
    const ranked = [];
    const seenHashes = new Set();
    let hadNetSuccess = false;

    for (const qItem of queries) {
      const searchUrl = `https://mobileservice.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(qItem.q)}&page=1&pagesize=6`;
      let search;
      try {
        search = await fetchJson(this._fetch(), searchUrl, 4500);
        hadNetSuccess = true;
      } catch {
        continue;
      }
      const infos = Array.isArray(search?.data?.info) ? search.data.info : [];
      for (const item of infos) {
        const hash = item?.hash || '';
        if (!hash || seenHashes.has(hash)) continue;
        seenHashes.add(hash);
        const candTitle = item.songname || item.filename || '';
        const candArtist = item.singername || '';
        const candDurMs = (Number(item.duration) || 0) * 1000;
        const score = scoreCandidate(hyp, '', durationMs, candTitle, candArtist, candDurMs);
        if (score >= 35) ranked.push({ item, candTitle, candArtist, candDurMs, hash, score });
      }
      if (ranked.some(r => r.score >= 85)) break;
    }

    if (!ranked.length) return hadNetSuccess ? null : { _networkError: true };
    ranked.sort((a, b) => b.score - a.score);

    for (const cand of ranked.slice(0, 2)) {
      try {
        const kw = [cand.candArtist, cand.candTitle].filter(Boolean).join(' - ');
        const params = new URLSearchParams({
          ver: '1',
          man: 'yes',
          client: 'mobi',
          keyword: kw,
          duration: String(cand.candDurMs || durationMs || 0),
          hash: cand.hash,
        });
        const lrcSearch = await fetchJson(this._fetch(), `https://krcs.kugou.com/search?${params.toString()}`, 4500);
        const lrcCand = Array.isArray(lrcSearch?.candidates) ? lrcSearch.candidates[0] : null;
        if (!lrcCand?.id || !lrcCand?.accesskey) continue;

        const dlUrl = `https://krcs.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(lrcCand.id)}&accesskey=${encodeURIComponent(lrcCand.accesskey)}&fmt=lrc&charset=utf8`;
        const dl = await fetchJson(this._fetch(), dlUrl, 4500);
        if (!dl?.content) continue;
        const decoded = dl.fmt === 'lrc' || dl.content
          ? Buffer.from(String(dl.content), 'base64').toString('utf8')
          : '';
        const parsedRows = parseLrc(decoded);
        if (parsedRows.length) {
          const rows = enrichRowTimings(parsedRows, cand.candDurMs || durationMs);
          return {
            provider: 'kugou',
            score: cand.score,
            isWordTimed: false,
            synced: true,
            rows,
            nativeZh: {},
            romaji: {},
          };
        }
        const plain = parsePlainLyrics(decoded);
        if (plain.length) {
          return {
            provider: 'kugou',
            score: cand.score,
            isWordTimed: false,
            synced: false,
            rows: plain,
            nativeZh: {},
            romaji: {},
          };
        }
      } catch {}
    }
    return null;
  }

  async _fetchLrcLib(hyp, album, durationMs) {
    const cleanTitle = hyp.title;
    const cleanArtist = hyp.artists.join(' ');
    if (!cleanTitle) return null;
    // 1. Exact lookup first
    try {
      const params = new URLSearchParams({ track_name: cleanTitle });
      if (cleanArtist) params.set('artist_name', cleanArtist);
      if (album) params.set('album_name', album);
      if (durationMs > 10_000) params.set('duration', String(Math.round(durationMs / 1000)));
      const exact = await fetchJson(this._fetch(), `https://lrclib.net/api/get?${params.toString()}`, 4500);
      if (exact?.syncedLyrics) {
        const rows = enrichRowTimings(parseLrc(exact.syncedLyrics), durationMs);
        if (rows.length) return { provider: 'lrclib', score: 95, isWordTimed: false, synced: true, rows, nativeZh: {}, romaji: {} };
      }
      if (exact?.plainLyrics) {
        const rows = parsePlainLyrics(exact.plainLyrics);
        if (rows.length) return { provider: 'lrclib', score: 75, isWordTimed: false, synced: false, rows, nativeZh: {}, romaji: {} };
      }
    } catch {}

    // 2. Ranked search fallback
    const searchParams = new URLSearchParams({ track_name: hyp.foldedTitle || cleanTitle });
    if (hyp.artists[0]) searchParams.set('artist_name', foldHan(hyp.artists[0]));
    const list = await fetchJson(this._fetch(), `https://lrclib.net/api/search?${searchParams.toString()}`, 4500);
    if (!Array.isArray(list) || !list.length) return null;

    let best = null;
    let bestScore = 34;
    for (const item of list.slice(0, 8)) {
      const idScore = scoreCandidate(hyp, '', durationMs, item.trackName || item.name || '', item.artistName || '', (Number(item.duration) || 0) * 1000);
      if (idScore < 35) continue;
      const total = idScore + (item.syncedLyrics ? 12 : 0);
      if (total > bestScore) {
        bestScore = total;
        best = { item, idScore };
      }
    }
    if (!best) return null;
    if (best.item.syncedLyrics) {
      const rows = enrichRowTimings(parseLrc(best.item.syncedLyrics), durationMs);
      if (rows.length) return { provider: 'lrclib', score: best.idScore, isWordTimed: false, synced: true, rows, nativeZh: {}, romaji: {} };
    }
    if (best.item.plainLyrics) {
      const rows = parsePlainLyrics(best.item.plainLyrics);
      if (rows.length) return { provider: 'lrclib', score: best.idScore, isWordTimed: false, synced: false, rows, nativeZh: {}, romaji: {} };
    }
    return null;
  }

  _pickBestResult(results) {
    const valid = results.filter(r => r && !r._networkError && Array.isArray(r.rows) && r.rows.length > 0);
    if (!valid.length) return null;
    valid.sort((a, b) => {
      // 1. Synced always beats plain
      if (a.synced !== b.synced) return a.synced ? -1 : 1;
      // 2. Recording identity score difference > 14 wins directly
      const scoreDiff = (b.score || 0) - (a.score || 0);
      if (Math.abs(scoreDiff) > 14) return scoreDiff;
      // 3. Equivalent identity: prefer word-timed YRC, then native translations, then higher score
      if (a.isWordTimed !== b.isWordTimed) return a.isWordTimed ? -1 : 1;
      const aAux = Object.keys(a.nativeZh || {}).length + Object.keys(a.romaji || {}).length;
      const bAux = Object.keys(b.nativeZh || {}).length + Object.keys(b.romaji || {}).length;
      if (aAux !== bAux) return bAux - aAux;
      return scoreDiff;
    });
    return valid[0];
  }

  async _resolveTrack(title, artist, album, durationMs) {
    const parsed = parseMediaTrack(title, artist);
    const hyp = parsed.primary;
    const isHan = HAN_RE.test(hyp.title) || hyp.artists.some(a => HAN_RE.test(a));

    const safe = p => p.catch(() => ({ _networkError: true }));

    let batch1;
    if (isHan) {
      // Chinese tracks: run KuGou + NetEase in parallel!
      batch1 = await Promise.all([
        safe(this._fetchKuGou(hyp, durationMs)),
        safe(this._fetchNetEase(hyp, durationMs)),
      ]);
      const winner1 = this._pickBestResult(batch1);
      if (winner1?.synced) return winner1;

      const lr = await safe(this._fetchLrcLib(hyp, album, durationMs));
      const winner2 = this._pickBestResult([...batch1, lr]);
      if (winner2) return winner2;
      if (batch1.every(r => r?._networkError) && lr?._networkError) return { _networkError: true };
      return null;
    }

    // Non-Han tracks: run NetEase + LRCLIB in parallel, fallback to KuGou
    batch1 = await Promise.all([
      safe(this._fetchNetEase(hyp, durationMs)),
      safe(this._fetchLrcLib(hyp, album, durationMs)),
    ]);
    const winner1 = this._pickBestResult(batch1);
    if (winner1?.synced) return winner1;

    const kg = await safe(this._fetchKuGou(hyp, durationMs));
    const winner2 = this._pickBestResult([...batch1, kg]);
    if (winner2) return winner2;
    if (batch1.every(r => r?._networkError) && kg?._networkError) return { _networkError: true };
    return null;
  }

  _targetForLanguage(lang, primaryLang) {
    if (lang === 'bilingual') return primaryLang === 'zh-CN' ? 'en' : 'zh-CN';
    if (['zh-CN', 'en', 'ja', 'ko'].includes(lang)) return lang;
    return null;
  }

  async _ensureLanguageLoaded(jobId, lang) {
    if (jobId !== this.jobSeq) return;
    if (this.current.status !== 'ready' || !this.current.rows.length) return;
    const target = this._targetForLanguage(lang, this.current.primaryLang);
    if (!target) return;
    if (target === this.current.primaryLang && lang !== 'bilingual') return;
    if (this.current.translations[target] && Object.keys(this.current.translations[target]).length > 0) return;
    if (!this.translateService) return;

    this.current = { ...this.current, translating: true };
    this._emit();

    const texts = this.current.rows.map(r => r.original);
    try {
      const map = await this.translateService.translateLinesBatch(texts, {
        target,
        isCancelled: () => jobId !== this.jobSeq,
      });
      if (jobId !== this.jobSeq) return;
      const byId = Object.create(null);
      for (const row of this.current.rows) {
        const tr = map.get(row.original);
        if (tr) byId[row.id] = tr;
      }
      const nextTranslations = { ...this.current.translations, [target]: byId };
      this.current = { ...this.current, translations: nextTranslations, translating: false };
      const cached = this._getCache(this.current.trackKey);
      if (cached) cached.translations = nextTranslations;
      this._emit();
    } catch {
      if (jobId !== this.jobSeq) return;
      this.current = { ...this.current, translating: false };
      this._emit();
    }
  }

  async setLanguage(lang) {
    const normalized = LYRICS_LANGUAGES.includes(lang) ? lang : 'bilingual';
    if (this.current.language === normalized && !this.current.translating) {
      await this._ensureLanguageLoaded(this.jobSeq, normalized);
      return this.snapshot();
    }
    this.current = { ...this.current, language: normalized };
    this._emit();
    const jobId = ++this.jobSeq;
    await this._ensureLanguageLoaded(jobId, normalized);
    return this.snapshot();
  }

  async syncForMedia(media, lang = this.current.language) {
    const normalizedLang = LYRICS_LANGUAGES.includes(lang) ? lang : 'bilingual';
    const title = typeof media?.title === 'string' ? media.title.trim() : '';
    const artist = typeof media?.artist === 'string' ? media.artist.trim() : '';
    const album = typeof media?.album === 'string' ? media.album.trim() : '';
    const durationMs = Number(media?.durationMs) || 0;

    if (!media?.active || !title) {
      if (this.current.status !== 'idle' || this.current.trackKey !== '') {
        this.jobSeq++;
        this.current = {
          status: 'idle',
          trackKey: '',
          title: '',
          artist: '',
          synced: false,
          provider: '',
          language: normalizedLang,
          primaryLang: 'en',
          translating: false,
          hasNativeZh: false,
          hasRomaji: false,
          rows: [],
          translations: {},
          error: '',
        };
        this._emit();
      }
      return this.snapshot();
    }

    const trackKey = `${title}||${artist}`;
    if (trackKey === this.current.trackKey && ['loading', 'ready', 'not-found'].includes(this.current.status)) {
      if (normalizedLang !== this.current.language) {
        return this.setLanguage(normalizedLang);
      }
      return this.snapshot();
    }

    const jobId = ++this.jobSeq;
    const cached = this._getCache(trackKey);
    if (cached) {
      this.current = { ...cached, language: normalizedLang, translating: false };
      this._emit();
      await this._ensureLanguageLoaded(jobId, normalizedLang);
      return this.snapshot();
    }

    this.current = {
      status: 'loading',
      trackKey,
      title,
      artist,
      synced: false,
      provider: '',
      language: normalizedLang,
      primaryLang: 'en',
      translating: false,
      hasNativeZh: false,
      hasRomaji: false,
      rows: [],
      translations: {},
      error: '',
    };
    this._emit();

    const resolved = await this._resolveTrack(title, artist, album, durationMs);
    if (jobId !== this.jobSeq) return this.snapshot();

    if (!resolved || resolved._networkError || !resolved.rows?.length) {
      const isNetErr = Boolean(resolved?._networkError);
      const notFound = {
        status: isNetErr ? 'error' : 'not-found',
        trackKey,
        title,
        artist,
        synced: false,
        provider: '',
        language: normalizedLang,
        primaryLang: 'en',
        translating: false,
        hasNativeZh: false,
        hasRomaji: false,
        rows: [],
        translations: {},
        error: isNetErr ? '网络波动，稍后自动重试歌词' : '暂未找到该曲目的同步歌词',
      };
      this.current = notFound;
      if (!isNetErr) this._setCache(trackKey, notFound);
      this._emit();
      return this.snapshot();
    }

    const primaryLang = detectLyricsPrimaryLang(resolved.rows);
    const translations = {};
    const hasNativeZh = Object.keys(resolved.nativeZh || {}).length > 0;
    const hasRomaji = Object.keys(resolved.romaji || {}).length > 0;
    if (hasNativeZh) translations['zh-CN'] = resolved.nativeZh;
    if (hasRomaji) translations.romaji = resolved.romaji;

    const readyState = {
      status: 'ready',
      trackKey,
      title,
      artist,
      synced: resolved.synced,
      provider: resolved.provider,
      language: normalizedLang,
      primaryLang,
      translating: false,
      hasNativeZh,
      hasRomaji,
      rows: resolved.rows,
      translations,
      error: '',
    };
    this.current = readyState;
    this._setCache(trackKey, readyState);
    this._emit();
    await this._ensureLanguageLoaded(jobId, normalizedLang);
    return this.snapshot();
  }
}

module.exports = {
  LyricsService,
  LYRICS_LANGUAGES,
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
};
