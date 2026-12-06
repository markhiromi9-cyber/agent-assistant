'use strict';

// Universal Synced Multi-Language Lyrics Engine for Agent Assistant.
// Resolves songs in any language across 4 synced providers:
//   1. NetEase Cloud Music (YRC word-timed + LRC + native Chinese translation + Romaji + song aliases/tns)
//   2. KuGou Music (native .krc word-timed karaoke + embedded translations/romaji + .lrc)
//   3. QQ Music (synced LRC + native Chinese translation)
//   4. LRCLIB (global multi-language synced LRC + Enhanced LRC word tags + fuzzy q= search)
// plus Lyrics.ovh last-resort plain lyrics fallback and persisted manual candidate overrides.

const zlib = require('node:zlib');
const { foldHan } = require('./t2s-map.cjs');
const { validateProviderTrackId } = require('./lyrics-override-store.cjs');

const MAX_TRACK_CACHE = 40;
const MAX_FETCH_JSON_BYTES = 512 * 1024;
const MAX_LRCLIB_SEARCH_BYTES = 2 * 1024 * 1024;
const MAX_QQ_LYRIC_BYTES = 262_144;
const MAX_KRC_B64_CHARS = 262_144;
const MAX_KRC_INFLATED_BYTES = 262_144;
const MAX_KRC_ROWS = 500;
const MAX_KRC_TOKENS_PER_ROW = 120;
const LOOKUP_DEADLINE_MS = 9500;
const OVERRIDE_FALLBACK_RETRY_MS = 20_000;
const KUGOU_KRC_XOR_KEY = Buffer.from([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105]);
const LYRICS_LANGUAGES = Object.freeze(['bilingual', 'original', 'zh-CN', 'en', 'ja', 'ko', 'romaji']);

const TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const ENHANCED_WORD_RE = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>([^<]*)/g;
const OFFSET_RE = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
const META_TAG_RE = /^\[(id|ti|ar|al|by|re|ve|length|tool|sign|qq|total|hash|kana):/i;
const VARIANT_RE = /\b(live|remix|cover|dj|instrumental|karaoke|acoustic|sped up|slowed|8d|nightcore)\b|现场|現場|翻唱|伴奏|纯音乐|純音樂|改编|改編/i;
const EXPLICIT_VARIANT_RE = /\b(live|remix|acoustic|instrumental|karaoke)\b|现场|現場|翻唱|伴奏/i;
const EDITION_DASH_RE = /\s+[-–—]\s+(?:(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?|radio\s+edit|single\s+ver(?:sion)?|album\s+ver(?:sion)?|original\s+(?:soundtrack|version|mix|motion\s+picture.*)|soundtrack(?:\s+ver(?:sion)?)?|ost|bonus\s+track|deluxe(?:\s+edition)?|mono|stereo|edit|extended(?:\s+(?:mix|ver(?:sion)?))?|from\s+["“'].*|tv\s+size|short\s+ver\.?|full\s+ver\.?|rit\.?\s*ver\.?)\s*$/i;
const TERMINAL_LABEL_RE = /\s*[\(\[（【][^)\]）】]*(?:official|mv|music\s*video|lyrics?\s*video|lyrics?|動態歌詞|动态歌词|歌词版|歌詞版|纯享版|純享版|完整版|高音質|高音质|無損|无损|audio|hd|4k|1080p|60fps|ver\.?|version|album|single|feat\.?|ft\.?|cc字幕|中字|中文字幕|日文字幕|法文字幕|中法双语|中日双语|中英双语|雙語字幕|双语字幕|remaster(?:ed)?|radio\s*edit|deluxe)[^)\]）】]*[\)\]）】]/gi;
const OST_PAREN_RE = /\s*[\(（][^\)）]*(?:电视剧|電視劇|电影|電影|网剧|網劇|动画|動畫|动漫|動漫|游戏|遊戲|综艺|綜藝|主题曲|主題曲|片尾曲|片头曲|片頭曲|插曲|推广曲|推廣曲|ost|soundtrack|theme\s+song|from\s+["“'])[^\)）]*[\)）]/gi;
const NOISE_INNER_RE = /^(?:official|mv|music\s*video|lyrics?\s*video|lyrics?|動態歌詞|动态歌词|歌词版|歌詞版|纯享版|純享版|完整版|高音質|高音质|無損|无损|audio|hd|4k|1080p|60fps|ver\.?|version|album|single|cc字幕|中字|中文字幕|日文字幕|法文字幕|中法双语|中日双语|中英双语|雙語字幕|双语字幕|官方.*|高清.*|完整.*|纯享.*|純享.*|动态.*|動態.*|无损.*|無損.*|歌词.*|歌詞.*|现场.*|現場.*|live.*|audio.*|lyric.*|remaster.*|feat\.?.*|ft\.?.*|prod\.?.*|cv\.?.*|法语|日语|英语|韩语|中文|双语|纯音乐)$/i;
const TRAILING_UNBRACKETED_NOISE_RE = /\s+(?:(?:中法|中日|中英|中韩|中俄|双语|雙語|中文|英文|日文|法文|韩文|歌词|歌詞|动态|動態|官方|高清|无损|無損|完整|纯享|純享|高音质|高音質)(?:双语|雙語|字幕|歌词|歌詞|版|音质|音質|MV)?|(?:official\s+)?(?:music\s*video|lyrics?\s*video|audio|mv|lyrics?)|hd|4k|1080p|60fps)+\s*$/i;
const ANIME_ROLE_PREFIX_RE = /^(?:(?:op|ed)\d*|ost|bgm|in|tm|mv|theme(?:\s+song)?)\s+/i;
const TRACK_NUM_PREFIX_RE = /^(?:track\s*)?\d{1,3}\s*(?:[\.\)\]]\s*|\s+[-–—]\s+)/i;
const FRANCHISE_HINT_RE = /[:：]|\b(?:ost|soundtrack|theme|opening|ending|op\d*|ed\d*|season\s*\d+|part\s*\d+|vol\.?\s*\d+|expedition|game|anime|movie|film|drama|original\s+motion\s+picture)\b|原声|原聲|主题曲|主題曲|片头曲|片頭曲|片尾曲|插曲|远征队|遠征隊|的孩子|物语|物語|剧场版|劇場版|动画|動畫|动漫|動漫|游戏|遊戲|电影|電影|电视剧|電視劇|法语|法語|日语|日語|韩语|韓語|中文/i;
const BROWSER_APP_RE = /msedge|edge|chrome|firefox|brave|arc|opera|safari|bilibili|youtube/i;
const UPLOADER_CHANNEL_RE = /\b(beats|music|channel|records|studio|tv|official|lyrics?|radio|vevo|youtube|bilibili|spotify|mv|hd|playlist|sound|ent|entertainment)\b|音乐|音樂|唱片|频道|頻道|精选|精選|官方|歌词|歌詞|字幕|网易云|網易雲|qq音乐|QQ音樂|酷狗|酷我|搬运|搬運|影视|影視|工作室|电台|電台|传媒|傳媒|UP主|up主/i;
const MV_QUERY_RE = /\b(?:mv|music\s*video|official\s*video)\b|官方.*mv|歌词版\s*mv|歌詞版\s*mv/i;
const HAN_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/;
const KANA_RE = /[\u3040-\u30ff]/;
const HANGUL_RE = /[\uac00-\ud7af]/;
const LATIN_RE = /[A-Za-z\u00c0-\u024f\u1e00-\u1eff]/;
const CYRILLIC_RE = /[\u0400-\u04ff]/;
const ARABIC_RE = /[\u0600-\u06ff]/;
const THAI_RE = /[\u0e00-\u0e7f]/;
const CREDIT_LINE_RE = /^(?:作词|作詞|作曲|编曲|編曲|制作人|製作人|混音|和声|和聲|吉他|贝斯|鼓|弦乐|弦樂|录音|錄音|母带|母帶|监制|監製|词|詞|曲|lyricist|lyrics?\s*by|composer|composed\s*by|arranger|arranged\s*by|produced\s*by|producer|written\s*by)\s*[:：]/i;
const NOT_FOUND_TTL_MS = 30_000;

function defaultFetchImpl() {
  try {
    const electron = require('electron');
    if (electron?.net && typeof electron.net.fetch === 'function') {
      return (url, opts) => electron.net.fetch(url, opts);
    }
  } catch {}
  return (url, opts) => globalThis.fetch(url, opts);
}

function makeFetchError(message, code, status = 0) {
  const err = new Error(message);
  err.code = code;
  if (status) err.status = status;
  return err;
}

async function fetchJson(fetchFn, url, timeoutOrOpts = 5500, headers = {}, maxBytes = MAX_FETCH_JSON_BYTES) {
  let opts;
  if (timeoutOrOpts && typeof timeoutOrOpts === 'object') {
    opts = {
      timeoutMs: timeoutOrOpts.timeoutMs ?? 5500,
      headers: timeoutOrOpts.headers || {},
      maxBytes: timeoutOrOpts.maxBytes ?? MAX_FETCH_JSON_BYTES,
      method: timeoutOrOpts.method || 'GET',
      body: timeoutOrOpts.body,
      signal: timeoutOrOpts.signal || null,
    };
  } else {
    opts = {
      timeoutMs: Number(timeoutOrOpts) || 5500,
      headers: headers || {},
      maxBytes: Number(maxBytes) || MAX_FETCH_JSON_BYTES,
      method: 'GET',
      body: undefined,
      signal: null,
    };
  }

  if (opts.signal?.aborted) {
    throw makeFetchError('Aborted', 'ABORTED');
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  opts.signal?.addEventListener?.('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(250, opts.timeoutMs));
  timer.unref?.();

  try {
    const fetchOpts = {
      method: opts.method,
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json, text/plain, */*',
        ...opts.headers,
      },
    };
    if (opts.body !== undefined) fetchOpts.body = opts.body;
    const res = await fetchFn(url, fetchOpts);
    if (!res.ok) {
      const code = res.status === 429 ? 'HTTP_429' : res.status === 404 ? 'HTTP_404' : 'HTTP_ERROR';
      throw makeFetchError(`HTTP ${res.status}`, code, res.status);
    }
    const contentLen = Number(res.headers?.get?.('content-length') || 0);
    if (contentLen > opts.maxBytes) {
      try { await res.body?.cancel?.(); } catch {}
      throw makeFetchError('Response too large', 'TOO_LARGE');
    }
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > opts.maxBytes) {
          try { await reader.cancel(); } catch {}
          throw makeFetchError('Response exceeded byte limit', 'TOO_LARGE');
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      try {
        return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
      } catch {
        throw makeFetchError('Invalid JSON payload', 'PARSE_ERROR');
      }
    }
    if (typeof res.text === 'function') {
      const text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > opts.maxBytes) {
        throw makeFetchError('Response exceeded byte limit', 'TOO_LARGE');
      }
      try {
        return JSON.parse(text);
      } catch {
        throw makeFetchError('Invalid JSON payload', 'PARSE_ERROR');
      }
    }
    return await res.json();
  } catch (err) {
    if (err?.code) throw err;
    if (opts.signal?.aborted) throw makeFetchError('Aborted', 'ABORTED');
    if (timedOut || err?.name === 'AbortError') throw makeFetchError('Timeout', 'TIMEOUT');
    throw makeFetchError(err?.message || 'Network error', 'NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener?.('abort', onExternalAbort);
  }
}

function parseTimestampMs(minsStr, secsStr, fracStr = '0', offsetMs = 0) {
  const mins = Number(minsStr) || 0;
  const secs = Number(secsStr) || 0;
  const f = fracStr || '0';
  const fracMs = f.length === 1 ? Number(f) * 100
    : f.length === 2 ? Number(f) * 10
      : Number(f.slice(0, 3));
  return Math.max(0, Math.round((mins * 60 + secs) * 1000 + fracMs - offsetMs));
}

function parseEnhancedLineTokens(rawText, lineStartMs, offsetMs = 0) {
  ENHANCED_WORD_RE.lastIndex = 0;
  const found = [];
  let firstMatchIdx = -1;
  let m;
  while ((m = ENHANCED_WORD_RE.exec(rawText)) !== null) {
    if (firstMatchIdx === -1) firstMatchIdx = m.index;
    const startMs = Math.max(lineStartMs, parseTimestampMs(m[1], m[2], m[3], offsetMs));
    const text = m[4] || '';
    found.push({ startMs, text });
  }
  if (found.length < 2) return null;
  const tokens = [];
  // Preserve any opening word/text appearing before the first inline <mm:ss.xx> tag!
  if (firstMatchIdx > 0) {
    const prefix = rawText.slice(0, firstMatchIdx).replace(/^\s+/, '');
    if (prefix.trim()) {
      const firstEnd = Math.max(lineStartMs + 60, found[0].startMs);
      tokens.push({ text: prefix, startMs: lineStartMs, endMs: firstEnd });
    }
  }
  for (let i = 0; i < found.length; i++) {
    const cur = found[i];
    if (!cur.text) continue;
    const nextStart = i + 1 < found.length ? found[i + 1].startMs : cur.startMs + Math.max(240, cur.text.trim().length * 140);
    const startMs = Math.max(lineStartMs, cur.startMs);
    const endMs = Math.max(startMs + 60, nextStart);
    tokens.push({ text: cur.text, startMs, endMs });
  }
  const clean = rawText.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').replace(/\s+/g, ' ').trim();
  if (!clean || tokens.length < 2) return null;
  return {
    text: clean,
    tokens,
    endMs: tokens[tokens.length - 1].endMs,
  };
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
      times.push(parseTimestampMs(match[1], match[2], match[3], offsetMs));
    }
    if (!times.length) continue;
    const body = trimmed.replace(TIMESTAMP_RE, '');
    const enhanced = times.length === 1 && body.includes('<')
      ? parseEnhancedLineTokens(body, times[0], offsetMs)
      : null;
    if (enhanced) {
      entries.push({
        timeMs: times[0],
        endMs: enhanced.endMs,
        text: enhanced.text,
        tokens: enhanced.tokens,
        wordTimed: true,
      });
      continue;
    }
    const text = body.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    for (const timeMs of times) {
      entries.push({ timeMs, text });
    }
  }
  entries.sort((a, b) => a.timeMs - b.timeMs);
  const deduped = [];
  for (const item of entries) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.timeMs === item.timeMs && prev.original === item.text) continue;
    const row = { id: deduped.length, timeMs: item.timeMs, original: item.text };
    if (item.wordTimed && Array.isArray(item.tokens) && item.tokens.length) {
      row.endMs = item.endMs;
      row.tokens = item.tokens;
      row._wordTimed = true;
    }
    deduped.push(row);
  }
  return deduped;
}

function hasRealWordTiming(rows) {
  if (!Array.isArray(rows) || !rows.length) return false;
  let count = 0;
  for (const r of rows) {
    if (r?._wordTimed) count++;
  }
  return count >= Math.max(2, Math.floor(rows.length * 0.4));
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
    if (cand.original === '//' || cand.original === row.original) continue;
    map[row.id] = cand.original;
  }
  return map;
}

// --- Universal Multilingual Text Normalization & Script Folding ---

function normalizeApostrophesAndDashes(s) {
  return String(s || '')
    .replace(/[’‘`´ʼʹ＇]/g, "'")
    .replace(/[–—―‐‑]/g, '-');
}

function foldLatinLigaturesAndAccents(s) {
  // Apply ligature expansion and NFKD diacritic stripping ONLY to Latin characters
  // so Thai vowels, Japanese dakuten, and Korean Jamo are never corrupted.
  const lig = String(s || '')
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .replace(/ß/g, 'ss')
    .replace(/ø/gi, 'o')
    .replace(/ł/gi, 'l')
    .replace(/đ/gi, 'd')
    .replace(/ı/g, 'i')
    .replace(/þ/gi, 'th');
  return lig.replace(/[\u00c0-\u024f\u1e00-\u1eff]/g, ch => ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''));
}

function foldArabicScript(s) {
  if (!ARABIC_RE.test(s)) return s;
  return s
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

function foldKatakanaToHiragana(s) {
  if (!KANA_RE.test(s)) return s;
  return s.replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

function normalizeMatchText(s) {
  return normalizeApostrophesAndDashes(String(s || ''))
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]|（[^）]*）|【[^】]*】/g, ' ')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
}

function foldMatchText(s) {
  let out = normalizeMatchText(foldArabicScript(foldHan(s)));
  if (!out) return '';
  out = foldLatinLigaturesAndAccents(out);
  if (CYRILLIC_RE.test(out)) out = out.replace(/ё/g, 'е');
  out = foldKatakanaToHiragana(out);
  return out.replace(/\s+/g, ' ').trim();
}

function compactApostropheText(s) {
  // Handles French/Italian/English elisions: "t'aimer" <-> "t aimer" <-> "taimer"
  return foldMatchText(s).replace(/\b([a-z])\s+(?=[a-z]{2,})/g, '$1');
}

function detectPrimaryScripts(s) {
  const str = String(s || '');
  const set = new Set();
  if (HAN_RE.test(str)) set.add('han');
  if (KANA_RE.test(str)) set.add('kana');
  if (HANGUL_RE.test(str)) set.add('hangul');
  if (LATIN_RE.test(str)) set.add('latin');
  if (CYRILLIC_RE.test(str)) set.add('cyrillic');
  if (ARABIC_RE.test(str)) set.add('arabic');
  if (THAI_RE.test(str)) set.add('thai');
  if (/[\u0370-\u03ff]/.test(str)) set.add('greek');
  if (/[\u0590-\u05ff]/.test(str)) set.add('hebrew');
  if (/[\u0900-\u097f]/.test(str)) set.add('devanagari');
  return set;
}

function scriptsOverlap(aSet, bSet) {
  if (!aSet.size || !bSet.size) return true;
  for (const s of aSet) {
    if (bSet.has(s)) return true;
  }
  // Treat Japanese han+kana as related scripts
  if ((aSet.has('han') && bSet.has('kana')) || (aSet.has('kana') && bSet.has('han'))) return true;
  return false;
}

function cleanQueryArtist(artist) {
  return normalizeApostrophesAndDashes(String(artist || ''))
    .replace(/\b(?:official\s+youtube\s+channel|official\s+channel|official\s+artist\s+channel|vevo|official)\b/gi, '')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isYouTubeTopicArtist(rawArtist) {
  const s = normalizeApostrophesAndDashes(String(rawArtist || '')).trim();
  if (!/\s*-\s*topic$/i.test(s)) return false;
  const cleaned = cleanQueryArtist(s);
  return Boolean(cleaned) && !UPLOADER_CHANNEL_RE.test(cleaned);
}

function isWeakMetadataArtist(rawArtist, rawAppId = '') {
  const artist = String(rawArtist || '').trim();
  const appId = String(rawAppId || '').trim();
  if (!artist) return true;
  // YouTube auto-generated "- Topic" channels carry the exact official artist name!
  if (isYouTubeTopicArtist(artist)) return false;
  if (BROWSER_APP_RE.test(appId)) return true;
  if (UPLOADER_CHANNEL_RE.test(artist)) return true;
  return false;
}

function splitArtistAliases(part) {
  const cleaned = cleanQueryArtist(part);
  if (!cleaned) return [];
  // Extract parenthetical alias inside artist string, e.g. "방탄소년단 (BTS)" -> ["방탄소년단", "BTS"]
  const parenAlias = /^(.+?)\s*[\(（]([^\)）]{1,40})[\)）]\s*$/.exec(cleaned);
  if (parenAlias) {
    const outer = parenAlias[1].trim();
    const inner = parenAlias[2].trim();
    if (outer && inner && !NOISE_INNER_RE.test(inner)) {
      return [outer, inner];
    }
  }
  // Handle bilingual singer names like "薛之謙 Joker Xue", "周杰倫 Jay Chou", "鄧紫棋 G.E.M."
  const hanThenLatin = /^([\u3400-\u4dbf\u4e00-\u9fff·]{2,10})\s+([A-Za-z][A-Za-z0-9.'\-\s]{1,28})$/.exec(cleaned);
  if (hanThenLatin) {
    return [hanThenLatin[1].trim(), hanThenLatin[2].trim()];
  }
  const latinThenHan = /^([A-Za-z][A-Za-z0-9.'\-\s]{1,28})\s+([\u3400-\u4dbf\u4e00-\u9fff·]{2,10})$/.exec(cleaned);
  if (latinThenHan) {
    return [latinThenHan[2].trim(), latinThenHan[1].trim()];
  }
  return [cleaned];
}

function stripAlbumFromArtist(rawArtist, rawAlbum = '') {
  const norm = normalizeApostrophesAndDashes(String(rawArtist || '')).trim();
  if (!norm || /\s*-\s*topic$/i.test(norm)) return { artist: norm, albumHint: '' };
  const m = /^(.+?)\s+-\s+(.+)$/.exec(norm);
  if (!m) return { artist: norm, albumHint: '' };
  const left = m[1].trim();
  const right = m[2].trim();
  const albumFold = foldMatchText(rawAlbum);
  const rightFold = foldMatchText(right);
  if ((albumFold && rightFold && (albumFold.includes(rightFold) || rightFold.includes(albumFold))) || FRANCHISE_HINT_RE.test(right)) {
    return { artist: left, albumHint: right };
  }
  return { artist: norm, albumHint: '' };
}

function splitArtistGroups(raw, rawAlbum = '') {
  const { artist: withoutAlbum } = stripAlbumFromArtist(raw, rawAlbum);
  const cleaned = cleanQueryArtist(withoutAlbum);
  if (!cleaned) return [];
  const parts = cleaned
    .split(/\s*(?:,|，|、|\/|&|×|;|；|\+|\bfeat\.?\b|\bft\.?\b|\bwith\b|\band\b|\bvs\.?\b)\s*/i)
    .map(s => s.trim())
    .filter(Boolean);
  const groups = [];
  const seen = new Set();
  for (const part of parts) {
    const aliases = splitArtistAliases(part);
    const key = aliases.map(foldMatchText).join('|');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    groups.push(aliases);
  }
  return groups;
}

function splitArtistList(raw) {
  return splitArtistGroups(raw).map(g => g[0]).filter(Boolean);
}

function stripTerminalNoise(s) {
  return normalizeApostrophesAndDashes(String(s || ''))
    .replace(OST_PAREN_RE, '')
    .replace(TERMINAL_LABEL_RE, '')
    .replace(EDITION_DASH_RE, '')
    .replace(/\s*[\(\[（【][^)】\]]*$/g, '')
    .replace(/\s*-\s*(?:rit\.?\s*ver\.?|tv\s*size|short\s*ver\.?|full\s*ver\.?|youtube|bilibili|spotify|网易云音乐|網易雲音樂|qq音乐|QQ音樂).*$/i, '')
    .replace(TRAILING_UNBRACKETED_NOISE_RE, '')
    .replace(/\s*(?:hd|4k|1080p)?\s*(?:高清)?\s*(?:官方)?\s*(?:完整版|歌词版|歌詞版|动态歌词版|動態歌詞版|纯享版|純享版)?\s*(?:official\s+)?(?:music\s*video|lyrics?\s*video|mv)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripBilingualTitleTail(title) {
  const m = /^([\u3400-\u4dbf\u4e00-\u9fff][\u3400-\u4dbf\u4e00-\u9fff0-9·\s]{0,20}?)\s+([A-Za-z][A-Za-z0-9'\s\-]{2,36})$/.exec(String(title || '').trim());
  return m ? m[1].trim() : '';
}

function extractParenAltTitle(title) {
  const m = /^(.+?)\s*[\(（]([^\)）]{2,80})[\)）]\s*$/.exec(String(title || '').trim());
  if (!m) return null;
  const outer = m[1].trim();
  const inner = m[2].trim();
  if (!outer || !inner) return null;
  if (NOISE_INNER_RE.test(inner) || OST_PAREN_RE.test(`(${inner})`) || VARIANT_RE.test(inner)) return null;
  return { outer, inner };
}

function parseMediaTrack(rawTitle, rawArtist = '', rawAppId = '', rawAlbum = '') {
  const originalTitle = String(rawTitle || '').trim();
  const originalArtist = String(rawArtist || '').trim();
  const appId = String(rawAppId || '').trim();
  const { albumHint: artistAlbumHint } = stripAlbumFromArtist(originalArtist, rawAlbum);
  const metaGroups = splitArtistGroups(originalArtist, rawAlbum);
  const metaArtists = metaGroups.map(g => g[0]);
  const weakMeta = isWeakMetadataArtist(originalArtist, appId);
  const metaConfidence = !metaArtists.length ? 'none' : weakMeta ? 'weak' : 'strong';
  const baseAlbumHint = String(rawAlbum || artistAlbumHint || '').trim();

  // Strip parenthetical OST/drama credits, terminal tag brackets, and Spotify edition suffixes
  const normTitle = normalizeApostrophesAndDashes(originalTitle);
  const trackNumStripped = normTitle.replace(TRACK_NUM_PREFIX_RE, '').trim();
  const creditStripped = trackNumStripped.replace(OST_PAREN_RE, '').replace(/\s+/g, ' ').trim();
  const editionStripped = creditStripped.replace(EDITION_DASH_RE, '').replace(/\s+/g, ' ').trim();
  const preCleaned = editionStripped
    .replace(TERMINAL_LABEL_RE, '')
    .replace(TRAILING_UNBRACKETED_NOISE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  const stripped = stripTerminalNoise(trackNumStripped);
  const hypotheses = [];

  const pushHyp = (title, artistsOrGroups, artistSource, artistConfidence = 'strong', albumHint = baseAlbumHint) => {
    const cleanT = stripTerminalNoise(title)
      .replace(/^[\s\-–—·「『《【|｜]+|[\s\-–—·」』》】|｜]+$/g, '')
      .trim();
    if (!cleanT) return;
    let groups = [];
    if (Array.isArray(artistsOrGroups) && artistsOrGroups.length && Array.isArray(artistsOrGroups[0])) {
      groups = artistsOrGroups.filter(g => g.length);
    } else if (Array.isArray(artistsOrGroups)) {
      groups = artistsOrGroups.map(a => splitArtistAliases(a)).filter(g => g.length);
    } else if (typeof artistsOrGroups === 'string' && artistsOrGroups.trim()) {
      groups = splitArtistGroups(artistsOrGroups);
    }
    const cleanArtists = groups.map(g => g[0]).filter(Boolean);
    const effConf = cleanArtists.length ? artistConfidence : 'none';
    const key = `${foldMatchText(cleanT)}||${cleanArtists.map(foldMatchText).join(',')}||${effConf}`;
    if (hypotheses.some(h => h._key === key)) return;
    hypotheses.push({
      _key: key,
      title: cleanT,
      foldedTitle: foldHan(cleanT),
      artists: cleanArtists,
      artistAliases: groups,
      artistSource,
      artistConfidence: effConf,
      albumHint: String(albumHint || '').trim(),
      rawTitle: originalTitle,
    });
  };

  // Helper to expand slash-separated titles ("Une vie à t'aimer / 用一生去爱" or "OP アイドル / YOASOBI")
  const expandSubTitle = (fragment, fallbackGroups, fallbackConf, albumHint) => {
    const cleanFrag = stripTerminalNoise(fragment);
    if (!cleanFrag) return false;
    const roleStripped = cleanFrag.replace(ANIME_ROLE_PREFIX_RE, '').trim();
    const candidates = roleStripped && roleStripped !== cleanFrag ? [roleStripped, cleanFrag] : [cleanFrag];
    let emitted = false;

    for (const frag of candidates) {
      // Pipe separator inside fragment
      const pipeParts = frag.split(/\s*[|｜]\s*/).map(s => s.trim()).filter(Boolean);
      if (pipeParts.length >= 2) {
        emitted = true;
        const p0Franchise = FRANCHISE_HINT_RE.test(pipeParts[0]);
        const p1Franchise = FRANCHISE_HINT_RE.test(pipeParts[1]);
        if (p0Franchise && !p1Franchise) {
          pushHyp(pipeParts[1], fallbackGroups, 'pipe-franchise', fallbackConf, pipeParts[0]);
          pushHyp(pipeParts[0], fallbackGroups, 'pipe-alt', fallbackConf, albumHint);
        } else {
          pushHyp(pipeParts[0], fallbackGroups, 'pipe-primary', fallbackConf, p1Franchise ? pipeParts[1] : albumHint);
          pushHyp(pipeParts[1], fallbackGroups, 'pipe-alt', fallbackConf, pipeParts[0]);
        }
        continue;
      }
      // Slash bilingual or "Title / Artist"
      const slashParts = frag.split(/\s+\/\s+/).map(s => s.trim()).filter(Boolean);
      if (slashParts.length === 2) {
        emitted = true;
        const left = slashParts[0];
        const right = slashParts[1];
        // Prefer non-Han / original-script title with metadata artist, AND Title / Artist interpretation
        if (fallbackGroups.length && fallbackConf === 'strong') {
          pushHyp(left, fallbackGroups, 'slash-left', 'strong', albumHint);
          pushHyp(right, fallbackGroups, 'slash-right', 'strong', albumHint);
        }
        pushHyp(left, splitArtistGroups(right), 'slash-title-artist', 'strong', albumHint);
        pushHyp(left, fallbackGroups.length ? fallbackGroups : [], 'slash-left-free', fallbackConf, albumHint);
        pushHyp(right, fallbackGroups.length ? fallbackGroups : [], 'slash-right-free', fallbackConf, albumHint);
        continue;
      }
      if (frag !== cleanFrag) {
        emitted = true;
        pushHyp(frag, fallbackGroups, 'role-stripped', fallbackConf, albumHint);
      }
    }
    return emitted;
  };

  let structuredMatched = false;

  // 1. Spaced pipe "Title | Franchise" or "Franchise | Title" (very common on YouTube / Bilibili)
  const pipeMatch = /^([^|｜]+?)\s*[|｜]\s*(.+)$/.exec(preCleaned);
  if (pipeMatch) {
    structuredMatched = true;
    const left = pipeMatch[1].trim();
    const right = pipeMatch[2].trim();
    const leftIsFranchise = FRANCHISE_HINT_RE.test(left);
    const rightIsFranchise = FRANCHISE_HINT_RE.test(right);
    if (leftIsFranchise && !rightIsFranchise) {
      if (metaConfidence === 'strong') pushHyp(right, metaGroups, 'metadata', 'strong', left);
      pushHyp(right, metaGroups, 'pipe-franchise', metaConfidence, left);
      pushHyp(left, metaGroups, 'pipe-alt', metaConfidence, baseAlbumHint);
    } else if (rightIsFranchise && !leftIsFranchise) {
      if (metaConfidence === 'strong') pushHyp(left, metaGroups, 'metadata', 'strong', right);
      pushHyp(left, metaGroups, 'pipe-franchise', metaConfidence, right);
      pushHyp(right, metaGroups, 'pipe-alt', metaConfidence, baseAlbumHint);
    } else {
      if (metaConfidence === 'strong') {
        pushHyp(left, metaGroups, 'metadata', 'strong', right);
        pushHyp(right, metaGroups, 'metadata', 'strong', left);
      }
      pushHyp(left, splitArtistGroups(right), 'pipe-parsed', 'strong', baseAlbumHint);
      pushHyp(right, splitArtistGroups(left), 'pipe-parsed-swapped', 'strong', baseAlbumHint);
      pushHyp(left, metaGroups, 'pipe-free', metaConfidence, right);
    }
  }

  // 2. Spaced dash "Artist - Title" / "Franchise - Title" / "Title - Franchise"
  const dashMatch = !pipeMatch ? /^([^「『《]+?)\s+-\s+(.+)$/.exec(preCleaned) : null;
  if (dashMatch) {
    structuredMatched = true;
    const left = dashMatch[1].trim();
    const rightRaw = dashMatch[2].trim();
    let rightTitle = rightRaw;
    let hadLyricSnippet = false;
    const quoteInRight = /^([^「『《]+)([「『][^」』]+[」』])/.exec(rightRaw);
    if (quoteInRight && quoteInRight[1].trim().length >= 1) {
      rightTitle = quoteInRight[1].trim();
      hadLyricSnippet = true;
    } else {
      const wrappedBook = /^[《「『【]([^》」』】]+)[》」』】]/.exec(rightRaw);
      if (wrappedBook && !NOISE_INNER_RE.test(wrappedBook[1].trim())) rightTitle = wrappedBook[1].trim();
    }
    rightTitle = rightTitle.replace(/\s*[「『][^」』]*[」』]\s*$/, '').trim();
    const leftGroups = splitArtistGroups(left);
    const rightGroups = splitArtistGroups(rightTitle);
    const leftFolded = foldMatchText(left);
    const rightFolded = foldMatchText(rightTitle);
    const leftIsFranchise = FRANCHISE_HINT_RE.test(left);
    const rightIsFranchise = FRANCHISE_HINT_RE.test(rightTitle);
    const metaMatchesRight = !weakMeta && metaArtists.length > 0 && metaArtists.some(a => {
      const fa = foldMatchText(a);
      return fa && (rightFolded === fa || rightFolded.includes(fa));
    });
    const metaMatchesLeft = !weakMeta && metaArtists.length > 0 && metaArtists.some(a => {
      const fa = foldMatchText(a);
      return fa && (leftFolded === fa || leftFolded.includes(fa));
    });

    if (metaMatchesRight && !metaMatchesLeft) {
      pushHyp(left, metaGroups, 'metadata', 'strong');
      if (rightTitle && leftGroups.length) pushHyp(rightTitle, leftGroups, 'title-parsed', 'strong');
    } else if (leftIsFranchise && !metaMatchesLeft) {
      // e.g. "Clair Obscur: Expedition 33 - Une vie à t'aimer" with artist "Lorien Testard - Topic"
      pushHyp(rightTitle, metaGroups, 'dash-franchise', metaConfidence, left);
      if (rightTitle && leftGroups.length) pushHyp(rightTitle, leftGroups, 'title-parsed', 'weak', left);
      if (!hadLyricSnippet && left && rightGroups.length) pushHyp(left, rightGroups, 'title-parsed-swapped', 'weak');
    } else if (rightIsFranchise && !metaMatchesRight) {
      // e.g. "Une vie à t'aimer - Clair Obscur: Expedition 33 OST"
      pushHyp(left, metaGroups, 'dash-franchise-right', metaConfidence, rightTitle);
      if (left && rightGroups.length) pushHyp(left, rightGroups, 'title-parsed-swapped', 'weak', rightTitle);
      if (rightTitle && leftGroups.length) pushHyp(rightTitle, leftGroups, 'title-parsed', 'weak');
    } else {
      // If strong metadata artist doesn't match either side (e.g. YouTube "- Topic" with album/game prefix),
      // keep metadata artist hypotheses alongside standard Artist - Title!
      if (metaConfidence === 'strong' && !metaMatchesLeft && !metaMatchesRight) {
        pushHyp(rightTitle, metaGroups, 'metadata-right', 'strong', left);
        pushHyp(left, metaGroups, 'metadata-left', 'strong', rightTitle);
      }
      if (rightTitle && leftGroups.length) pushHyp(rightTitle, leftGroups, 'title-parsed', 'strong');
      if (!hadLyricSnippet && left && rightGroups.length && !metaMatchesLeft) {
        pushHyp(left, rightGroups, 'title-parsed-swapped', 'strong');
      }
    }
  }

  // 3. Bilibili / YouTube leading bracket "【Artist/Franchise】Title"
  const squareLeadMatch = /^【([^】]{1,56})】\s*(.+)$/.exec(preCleaned);
  if (squareLeadMatch && !dashMatch && !pipeMatch) {
    const inner = squareLeadMatch[1].trim();
    const rest = stripTerminalNoise(squareLeadMatch[2].trim());
    if (inner && rest) {
      structuredMatched = true;
      const innerIsNoise = NOISE_INNER_RE.test(inner);
      const innerIsFranchise = innerIsNoise || FRANCHISE_HINT_RE.test(inner);
      if (innerIsFranchise) {
        expandSubTitle(rest, metaGroups, metaConfidence, inner);
        pushHyp(rest, metaGroups, 'bracket-franchise', metaConfidence, inner);
        if (!innerIsNoise) pushHyp(rest, splitArtistGroups(inner), 'title-parsed', 'weak', inner);
      } else {
        // e.g. "【薛之谦】动物世界" -> keep artist=薛之谦 primary, PLUS franchise/no-artist fallback!
        pushHyp(rest, splitArtistGroups(inner), 'title-parsed', 'strong');
        expandSubTitle(rest, metaGroups, metaConfidence, inner);
        pushHyp(rest, metaGroups, 'bracket-fallback', metaConfidence, inner);
        pushHyp(inner, splitArtistGroups(rest), 'title-parsed-swapped', 'strong');
      }
    }
  }

  // 4. YouTube Chinese Official MV format: "Artist【Title】HD Official MV"
  const squareTitleMatch = /^([^【】]{1,64})【([^】]{1,72})】/.exec(preCleaned);
  if (squareTitleMatch && !dashMatch && !pipeMatch) {
    const prefix = squareTitleMatch[1].replace(/[-–—·\s]+$/, '').trim();
    const inner = squareTitleMatch[2].trim();
    if (prefix && inner && !NOISE_INNER_RE.test(inner)) {
      structuredMatched = true;
      const prefixGroups = splitArtistGroups(prefix);
      const hanCore = stripBilingualTitleTail(inner);
      if (hanCore) pushHyp(hanCore, prefixGroups, 'title-parsed', 'strong');
      pushHyp(inner, prefixGroups, 'title-parsed', 'strong');
    }
  }

  // 5. Chinese book-title format: "Artist《Title》..." or "《Title》" (after OST parens stripped!)
  const bookMatch = /^(.*?)《([^》]{1,60})》/.exec(preCleaned);
  if (bookMatch) {
    structuredMatched = true;
    const prefix = bookMatch[1].replace(/[-–—·\s]+$/, '').trim();
    const inner = bookMatch[2].trim();
    if (inner) {
      if (prefix && FRANCHISE_HINT_RE.test(prefix)) {
        pushHyp(inner, metaGroups, 'book-franchise', metaConfidence, prefix);
      } else {
        pushHyp(inner, prefix ? splitArtistGroups(prefix) : metaGroups, prefix ? 'title-parsed' : 'metadata', prefix ? 'strong' : metaConfidence);
      }
    }
  }

  // 6. Japanese / CJK MV format: "Artist「Title」..." (when NO dash split already extracted title before quote)
  const jpQuoteMatch = /^(.*?)[「『]([^」』]{1,80})[」』]/.exec(preCleaned);
  if (jpQuoteMatch && !dashMatch && !pipeMatch) {
    structuredMatched = true;
    const prefix = jpQuoteMatch[1].replace(/[-–—·\s]+$/, '').trim();
    const inner = jpQuoteMatch[2].trim();
    const looksLikeLyricSnippet = inner.length > 22 && /\s/.test(inner);
    if (inner && !looksLikeLyricSnippet) {
      const arts = prefix && !FRANCHISE_HINT_RE.test(prefix) ? splitArtistGroups(prefix) : metaGroups;
      pushHyp(inner, arts, prefix && !FRANCHISE_HINT_RE.test(prefix) ? 'title-parsed' : 'metadata', prefix && !FRANCHISE_HINT_RE.test(prefix) ? 'strong' : metaConfidence);
    } else if (prefix) {
      pushHyp(prefix, metaGroups, 'metadata', metaConfidence);
    }
  }

  // 7. Slash-separated bilingual / "Title / Artist" when no outer dash/pipe/bracket matched
  if (!structuredMatched && /\s+\/\s+/.test(preCleaned)) {
    if (expandSubTitle(preCleaned, metaGroups, metaConfidence, baseAlbumHint)) {
      structuredMatched = true;
    }
  }

  // 8. Parenthetical alternate/original title: "用一生去爱 (Une vie à t'aimer)", "봄날 (Spring Day)", "夜に駆ける (Into The Night)"
  const parenAlt = extractParenAltTitle(preCleaned);
  if (parenAlt) {
    const outerIsChineseOnly = HAN_RE.test(parenAlt.outer) && !KANA_RE.test(parenAlt.outer) && !HANGUL_RE.test(parenAlt.outer);
    const innerIsHan = HAN_RE.test(parenAlt.inner);
    // When outer is a Chinese translation and inner is the original foreign title (e.g. "用一生去爱 (Une vie à t'aimer)"),
    // prefer the original foreign title alongside the outer title; keep Japanese Kana/Kanji ("夜に駆ける") first!
    if (outerIsChineseOnly && !innerIsHan) {
      pushHyp(parenAlt.inner, metaGroups, 'paren-original', metaConfidence, baseAlbumHint);
      pushHyp(parenAlt.outer, metaGroups, 'paren-outer', metaConfidence, baseAlbumHint);
    } else {
      pushHyp(parenAlt.outer, metaGroups, 'paren-outer', metaConfidence, baseAlbumHint);
      pushHyp(parenAlt.inner, metaGroups, 'paren-alt', metaConfidence, baseAlbumHint);
    }
  }

  // 9. Ordinary "Title" + "Artist" (Spotify, NetEase, QQ Music desktop, or unformatted browser tab)
  if (!hypotheses.length || !structuredMatched) {
    pushHyp(stripped, metaGroups, 'metadata', metaConfidence);
  }

  // 10. Space-separated CJK fallback ("薛之谦 动物世界" in YouTube/Bilibili title without dash)
  if (!structuredMatched && HAN_RE.test(stripped)) {
    const spaceParts = stripped.split(/\s+/).filter(Boolean);
    if (spaceParts.length === 2 && spaceParts[0].length <= 16 && spaceParts[1].length <= 24) {
      pushHyp(spaceParts[1], splitArtistGroups(spaceParts[0]), 'title-space-split', 'strong');
      pushHyp(spaceParts[0], splitArtistGroups(spaceParts[1]), 'title-space-split-swapped', 'strong');
    }
  }

  const primary = hypotheses[0] || {
    title: stripped || originalTitle,
    foldedTitle: foldHan(stripped || originalTitle),
    artists: metaArtists,
    artistAliases: metaGroups,
    artistSource: 'metadata',
    artistConfidence: metaConfidence,
    albumHint: baseAlbumHint,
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

function isShortGenericTitle(qtFold) {
  const compact = String(qtFold || '').replace(/\s+/g, '');
  if (!compact) return true;
  if (HAN_RE.test(compact) || KANA_RE.test(compact) || HANGUL_RE.test(compact)) {
    return compact.length <= 2;
  }
  const words = String(qtFold || '').split(' ').filter(Boolean);
  return words.length === 1 && compact.length <= 6;
}

function scoreTitlePair(qtRaw, qtFold, qtCompact, candTitleStr) {
  const ctRaw = normalizeMatchText(candTitleStr);
  const ctFold = foldMatchText(candTitleStr);
  const ctCompact = compactApostropheText(candTitleStr);
  if (!qtFold || !ctFold) return -100;

  const isShortCjk = HAN_RE.test(qtFold) && qtFold.replace(/\s+/g, '').length <= 2;

  if (ctRaw === qtRaw) return 66;
  if (ctFold === qtFold) return 62;
  if (qtCompact && ctCompact && qtCompact === ctCompact) return 60;
  if (!isShortCjk && (ctFold.includes(qtFold) || qtFold.includes(ctFold))) {
    const ratio = Math.min(ctFold.length, qtFold.length) / Math.max(1, Math.max(ctFold.length, qtFold.length));
    return ratio >= 0.6 ? 48 : 42;
  }
  if (HAN_RE.test(qtFold) && HAN_RE.test(ctFold)) {
    if (isShortCjk) return -80;
    const sim = hanCharOverlapDice(qtFold, ctFold);
    if (sim < 0.55) return -80;
    return Math.round(sim * 44);
  }
  const qWords = qtFold.split(' ').filter(Boolean);
  const cWords = ctFold.split(' ').filter(Boolean);
  const cSet = new Set(cWords);
  let hits = 0;
  for (const w of qWords) {
    if (cSet.has(w) || (w.length >= 4 && ctFold.includes(w))) hits++;
  }
  if (hits === 0) return -80;
  const recall = hits / qWords.length;
  const precision = hits / Math.max(1, cWords.length);
  if (qWords.length >= 2 && recall < 0.5) return -80;
  return Math.round(((0.7 * recall + 0.3 * precision)) * 38);
}

function artistNamesMatch(qaFold, caFold) {
  if (!qaFold || !caFold) return false;
  if (qaFold === caFold) return true;
  // Require word-boundary / length guard so short names like "iu" never match "iu cover band"!
  const shorter = qaFold.length <= caFold.length ? qaFold : caFold;
  const longer = qaFold.length <= caFold.length ? caFold : qaFold;
  if (shorter.length < 4) return false;
  if (HAN_RE.test(shorter) || KANA_RE.test(shorter) || HANGUL_RE.test(shorter)) {
    return longer.includes(shorter);
  }
  // Word-boundary containment for Latin / Cyrillic / Arabic
  const tokensL = longer.split(' ').filter(Boolean);
  const tokensS = shorter.split(' ').filter(Boolean);
  if (!tokensS.length) return false;
  // Reject "Artist Cover Band" / "Artist Tribute" when extra words contain cover/tribute
  if (/\b(cover|tribute|karaoke|piano|orchestra|remix)\b/i.test(longer) && !/\b(cover|tribute|karaoke|piano|orchestra|remix)\b/i.test(shorter)) {
    return false;
  }
  return tokensS.every(t => tokensL.includes(t));
}

function evaluateCandidate(queryTitle, queryArtist, queryDurationMs, candTitle, candArtist, candDurationMs, candMeta = {}) {
  const parsed = typeof queryTitle === 'object' && queryTitle !== null
    ? queryTitle
    : parseMediaTrack(queryTitle, queryArtist).primary;

  const qtRaw = normalizeMatchText(parsed.title);
  const qtFold = foldMatchText(parsed.title);
  const qtCompact = compactApostropheText(parsed.title);
  if (!qtFold) {
    return { score: -100, titleScore: -100, artistStatus: 'none', durationMismatch: false, isShortTitle: true };
  }

  // Evaluate candidate title AND provider aliases (NetEase tns/alia, QQ subtitle) — count best once!
  const titlePool = [candTitle];
  if (Array.isArray(candMeta?.titleAliases)) {
    for (const alias of candMeta.titleAliases) {
      if (typeof alias === 'string' && alias.trim()) titlePool.push(alias.trim());
    }
  }
  let bestTitleScore = -100;
  for (const tStr of titlePool) {
    const s = scoreTitlePair(qtRaw, qtFold, qtCompact, tStr);
    if (s > bestTitleScore) bestTitleScore = s;
  }
  if (bestTitleScore <= -60) {
    return { score: bestTitleScore, titleScore: bestTitleScore, artistStatus: 'none', durationMismatch: false, isShortTitle: isShortGenericTitle(qtFold) };
  }

  let score = bestTitleScore;
  const shortTitle = isShortGenericTitle(qtFold);

  // Artist identity verification: confirmed / unresolved (cross-script) / conflicting / none
  const artistGroups = Array.isArray(parsed.artistAliases) && parsed.artistAliases.length
    ? parsed.artistAliases.map(g => g.map(foldMatchText).filter(Boolean)).filter(g => g.length)
    : (Array.isArray(parsed.artists) ? parsed.artists : splitArtistList(queryArtist))
      .map(a => splitArtistAliases(a).map(foldMatchText).filter(Boolean))
      .filter(g => g.length);
  const rawQueryArtists = Array.isArray(parsed.artists) && parsed.artists.length
    ? parsed.artists
    : splitArtistList(queryArtist);
  const artistConfidence = parsed.artistConfidence || (artistGroups.length ? 'strong' : 'none');

  // Retain every alias from candidate artist groups (e.g. "방탄소년단 (BTS)" -> ["방탄소년단", "BTS"])
  const candArtistParts = splitArtistGroups(candArtist).flat();
  if (Array.isArray(candMeta?.artistAliases)) {
    for (const a of candMeta.artistAliases) {
      if (typeof a === 'string' && a.trim()) {
        for (const p of splitArtistGroups(a).flat()) candArtistParts.push(p);
      }
    }
  }
  const cArtists = [...new Set(candArtistParts.map(foldMatchText).filter(Boolean))];
  let artistStatus = 'none';
  let strongArtistMatched = false;

  if (artistGroups.length && cArtists.length) {
    let matchedCount = 0;
    for (const group of artistGroups) {
      const hit = group.some(qa => cArtists.some(ca => artistNamesMatch(qa, ca)));
      if (hit) matchedCount++;
    }
    if (artistConfidence === 'weak') {
      if (matchedCount > 0) {
        score += 16;
        artistStatus = 'confirmed';
      } else {
        artistStatus = 'unresolved';
      }
    } else if (matchedCount === artistGroups.length) {
      score += 42;
      strongArtistMatched = true;
      artistStatus = 'confirmed';
    } else if (matchedCount > 0) {
      score += 28;
      strongArtistMatched = true;
      artistStatus = 'confirmed';
    } else {
      // Distinguish cross-script localized artist (e.g. "李知恩" vs "IU", "عمرو دياب" vs "Amr Diab")
      // from same-script conflicting artist ("周杰伦" vs "林俊杰" / "Queen" vs "Cover Band").
      const qScripts = detectPrimaryScripts(rawQueryArtists.join(' '));
      const cScripts = detectPrimaryScripts(candArtistParts.join(' '));
      if (!scriptsOverlap(qScripts, cScripts)) {
        artistStatus = 'unresolved';
        const durClose = queryDurationMs > 10_000 && candDurationMs > 10_000 && Math.abs(queryDurationMs - candDurationMs) <= 10_000;
        score -= durClose ? 8 : 16;
      } else {
        artistStatus = 'conflicting';
        score -= 58;
      }
    }
  }

  // Independent album/OST franchise confirmation bonus
  if (parsed.albumHint && candMeta?.album) {
    const ah = foldMatchText(parsed.albumHint);
    const ca = foldMatchText(candMeta.album);
    if (ah.length >= 4 && ca.length >= 4 && (ca.includes(ah) || ah.includes(ca))) {
      score += 12;
    }
  }

  // Bidirectional live/remix/cover/instrumental variant check
  const rawQueryStr = parsed.rawTitle || (typeof queryTitle === 'string' ? queryTitle : parsed.title);
  if (VARIANT_RE.test(candTitle) && !VARIANT_RE.test(rawQueryStr)) {
    score -= 42;
  } else if (EXPLICIT_VARIANT_RE.test(rawQueryStr) && !EXPLICIT_VARIANT_RE.test(candTitle)) {
    score -= 22;
  }

  // Independent duration edition curve
  let durationMismatch = false;
  if (queryDurationMs > 10_000 && candDurationMs > 10_000) {
    const d = Math.abs(queryDurationMs - candDurationMs) / 1000;
    const T = Math.min(queryDurationMs, candDurationMs) / 1000;
    const ratio = Math.max(queryDurationMs, candDurationMs) / Math.max(1, Math.min(queryDurationMs, candDurationMs));
    const near = Math.max(10, 0.03 * T);
    const maxSynced = Math.max(30, 0.12 * T);
    const isMvQuery = MV_QUERY_RE.test(rawQueryStr);

    if (d <= 4) {
      score += 24;
    } else if (d <= near) {
      const t = (d - 4) / Math.max(1, near - 4);
      score += Math.round(24 - t * 18); // smooth taper +24 -> +6
    } else if (d <= maxSynced) {
      const t = (d - near) / Math.max(1, maxSynced - near);
      score -= Math.round(t * 18); // smooth penalty 0 -> -18
    } else if (isMvQuery && strongArtistMatched && queryDurationMs > candDurationMs && ratio <= 1.65) {
      // Official MV with story intro/outro longer than studio audio
      score -= 10;
    } else if (ratio >= 1.8 || d >= 90) {
      // Distinct cut/edition (e.g. 169s cut vs 660s full soundtrack): exclude from auto synced selection!
      durationMismatch = true;
      score -= 68;
    } else {
      score -= 26;
    }
  }

  // Safety guard: short generic titles with unresolved cross-script artist cannot clear auto-accept
  if (shortTitle && artistStatus === 'unresolved' && artistConfidence === 'strong') {
    score = Math.min(score, 30);
  }

  return { score, titleScore: bestTitleScore, artistStatus, durationMismatch, isShortTitle: shortTitle };
}

function scoreCandidate(queryTitle, queryArtist, queryDurationMs, candTitle, candArtist, candDurationMs, candMeta = {}) {
  return evaluateCandidate(queryTitle, queryArtist, queryDurationMs, candTitle, candArtist, candDurationMs, candMeta).score;
}

// --- Universal Primary Language Detection (for accurate bilingual & target translation) ---

function detectLyricsPrimaryLang(rows) {
  const uniqueLines = [];
  const seen = new Set();
  for (const r of (rows || [])) {
    const text = String(r?.original || '').trim();
    if (!text || CREDIT_LINE_RE.test(text) || seen.has(text)) continue;
    seen.add(text);
    uniqueLines.push(text);
    if (uniqueLines.length >= 28) break;
  }
  const sample = (uniqueLines.length ? uniqueLines : (rows || []).slice(0, 20).map(r => r.original)).join(' ');
  const kana = (sample.match(/[\u3040-\u30ff]/g) || []).length;
  const hangul = (sample.match(/[\uac00-\ud7af]/g) || []).length;
  const cjk = (sample.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) || []).length;
  const cyrillic = (sample.match(/[\u0400-\u04ff]/g) || []).length;
  const arabic = (sample.match(/[\u0600-\u06ff]/g) || []).length;
  const thai = (sample.match(/[\u0e00-\u0e7f]/g) || []).length;
  const greek = (sample.match(/[\u0370-\u03ff]/g) || []).length;
  const hebrew = (sample.match(/[\u0590-\u05ff]/g) || []).length;
  const devanagari = (sample.match(/[\u0900-\u097f]/g) || []).length;
  const latin = (sample.match(/[A-Za-z\u00c0-\u024f\u1e00-\u1eff]/g) || []).length;

  if (kana >= 4) return 'ja';
  if (hangul >= 4) return 'ko';
  if (cyrillic >= 6 && cyrillic >= latin * 0.4) return 'ru';
  if (arabic >= 6 && arabic >= latin * 0.4) return 'ar';
  if (thai >= 6 && thai >= latin * 0.4) return 'th';
  if (greek >= 6 && greek >= latin * 0.4) return 'el';
  if (hebrew >= 6 && hebrew >= latin * 0.4) return 'he';
  if (devanagari >= 6 && devanagari >= latin * 0.4) return 'hi';
  if (cjk >= 6 && cjk >= latin * 0.35) return 'zh-CN';

  // Vietnamese distinctive glyphs
  if (/[ăâđêôơưĂÂĐÊÔƠƯ]/.test(sample) && /[đơưăạặệọợụự]/i.test(sample)) return 'vi';

  const lower = sample.toLowerCase();
  const frHints = (lower.match(/(?:[àâæçéèêëîïôœùûüÿ]|\b(?:je|tu|il|elle|nous|vous|les|des|une|dans|pour|avec|toujours|jamais|tout|rien|cette|mon|ton|son|mes|tes|ses|mais|pas|qui|sur|sous|aimer|coeur|cœur|toile|pinceau|vie)\b|(?:^|[\s])[ldjmtscn]['’])/g) || []).length;
  const deHints = (lower.match(/(?:[äöüß]|\b(?:ich|du|wir|ihr|und|nicht|ein|eine|der|die|das|den|dem|mit|für|von|auf|immer|noch|auch|nur|herz|liebe|welt)\b)/g) || []).length;
  const esHints = (lower.match(/(?:[ñ¿¡áíóú]|\b(?:los|las|una|por|para|con|como|pero|más|todo|siempre|nunca|mi|tu|su|sin|cuando|donde|corazón|amor|vida|noche)\b)/g) || []).length;
  const ptHints = (lower.match(/(?:[ãõç]|\b(?:não|você|uma|para|com|como|mais|tudo|sempre|nunca|meu|minha|seu|sua|quando|onde|coração|saudade|coisa|linda|graça|menina|vem|passa|são|tão|olhar|ela|ele|eu)\b)/g) || []).length;
  const itHints = (lower.match(/\b(?:che|non|per|con|una|sono|sei|tutto|sempre|mai|mio|mia|tuo|tua|quando|dove|cuore|amore|senza|ancora|questa|questo|vita)\b/g) || []).length;
  const enHints = (lower.match(/\b(?:the|and|you|your|you're|i'm|don't|can't|won't|that|this|with|from|have|will|what|when|where|love|heart|night|time|feel|know|just|like|never|always|tonight|away|fall|falls|light|starlight|world|dream|dreams|eyes|back|down|through|still|there|here|every|everything|nothing|something|forever|before|after|because|around|again|could|would|should|into|only|over|under)\b/g) || []).length;

  const euroScores = [
    ['fr', frHints],
    ['de', deHints],
    ['es', esHints],
    ['pt', ptHints],
    ['it', itHints],
  ].sort((a, b) => b[1] - a[1]);

  if (euroScores[0][1] >= 3 && euroScores[0][1] >= enHints * 1.15 && euroScores[0][1] > euroScores[1][1]) {
    return euroScores[0][0];
  }
  const enWords = (sample.match(/[A-Za-z]+/g) || []).length;
  if (enHints >= 2 || (enHints >= 1 && enWords <= 5 && euroScores[0][1] === 0)) return 'en';
  return 'und';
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

function decryptKrc(input) {
  let buf;
  if (Buffer.isBuffer(input)) {
    buf = input;
  } else if (typeof input === 'string') {
    if (!input || input.length > MAX_KRC_B64_CHARS) return '';
    buf = Buffer.from(input, 'base64');
  } else {
    return '';
  }
  if (buf.length <= 4 || buf.length > 196_608) return '';
  if (buf[0] !== 0x6b || buf[1] !== 0x72 || buf[2] !== 0x63 || buf[3] !== 0x31) return ''; // 'krc1'
  const bodyLen = buf.length - 4;
  const dec = Buffer.allocUnsafe(bodyLen);
  for (let i = 0; i < bodyLen; i++) {
    dec[i] = buf[i + 4] ^ KUGOU_KRC_XOR_KEY[i & 15];
  }
  try {
    return zlib.inflateSync(dec, { maxOutputLength: MAX_KRC_INFLATED_BYTES }).toString('utf8');
  } catch {
    return '';
  }
}

function parseKrcLanguageBlock(b64) {
  if (typeof b64 !== 'string' || !b64 || b64.length > 131_072) return { trLines: [], romaLines: [] };
  try {
    const raw = Buffer.from(b64, 'base64').toString('utf8');
    if (raw.length > 131_072) return { trLines: [], romaLines: [] };
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed?.content) ? parsed.content : [];
    let trLines = [];
    let romaLines = [];
    for (const item of items) {
      const lc = Array.isArray(item?.lyricContent) ? item.lyricContent : null;
      if (!lc) continue;
      if (item.type === 1 && !trLines.length) {
        trLines = lc.map(arr => (Array.isArray(arr) ? arr.join('').trim() : ''));
      } else if (item.type === 0 && !romaLines.length) {
        romaLines = lc.map(arr => (Array.isArray(arr) ? arr.join(' ').replace(/\s+/g, ' ').trim() : ''));
      }
    }
    return { trLines, romaLines };
  } catch {
    return { trLines: [], romaLines: [] };
  }
}

function parseKrc(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_KRC_INFLATED_BYTES) {
    return { rows: [], nativeZh: {}, romaji: {} };
  }
  const lines = raw.split(/\r?\n/);
  let offsetMs = 0;
  let langData = { trLines: [], romaLines: [] };
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const om = OFFSET_RE.exec(trimmed);
    if (om) {
      offsetMs = Number(om[1]) || 0;
      continue;
    }
    if (trimmed.startsWith('[language:') && trimmed.endsWith(']')) {
      langData = parseKrcLanguageBlock(trimmed.slice(10, -1).trim());
    }
  }

  const lineRe = /^\[(\d+),(\d+)\](.*)$/;
  const tokRe = /<(\d+),(\d+),\d+>([^<]*)/g;
  const parsedEntries = [];
  let rawTimedCount = 0;

  for (const rawLine of lines) {
    if (parsedEntries.length >= MAX_KRC_ROWS) break;
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const lm = lineRe.exec(trimmed);
    if (!lm) continue;
    const myRawIdx = rawTimedCount++;
    const lineStart = Math.max(0, (Number(lm[1]) || 0) - offsetMs);
    const lineDur = Math.max(200, Number(lm[2]) || 0);
    const body = lm[3] || '';
    tokRe.lastIndex = 0;
    const tokens = [];
    let full = '';
    let prevEnd = lineStart;
    let tm;
    while ((tm = tokRe.exec(body)) !== null) {
      if (tokens.length >= MAX_KRC_TOKENS_PER_ROW) break;
      const relStart = Number(tm[1]) || 0;
      const dur = Math.max(40, Number(tm[2]) || 80);
      const text = tm[3] || '';
      if (!text) continue;
      const absStart = Math.max(prevEnd, lineStart + relStart);
      const absEnd = Math.max(absStart + 40, lineStart + relStart + dur);
      tokens.push({ text, startMs: absStart, endMs: absEnd });
      full += text;
      prevEnd = absEnd;
    }

    let clean = full.replace(/\s+/g, ' ').trim();
    let finalTokens = tokens;
    let finalEnd = Math.max(lineStart + lineDur, prevEnd);
    if (!clean && !tokens.length) {
      const plain = body.replace(/<\d+,\d+,\d+>/g, '').replace(/\s+/g, ' ').trim();
      if (plain) {
        clean = plain;
        finalEnd = lineStart + lineDur;
        finalTokens = buildTimedTokens(plain, lineStart, finalEnd);
      }
    }
    if (!clean) continue;

    const retainedIdx = parsedEntries.length;
    parsedEntries.push({
      rawIdx: myRawIdx,
      retainedIdx,
      row: {
        id: retainedIdx,
        timeMs: lineStart,
        endMs: finalEnd,
        original: clean,
        tokens: finalTokens,
      },
    });
  }

  const rows = parsedEntries.map(e => e.row);
  const nativeZh = Object.create(null);
  const romaji = Object.create(null);
  const retainedCount = parsedEntries.length;

  const mapAuxStream = (stream, target) => {
    if (!Array.isArray(stream) || !stream.length || !retainedCount) return;
    const useCompact = stream.length === retainedCount && retainedCount !== rawTimedCount
      ? true
      : stream.length === rawTimedCount
        ? false
        : !stream.some(s => !s);
    for (const entry of parsedEntries) {
      const auxText = stream[useCompact ? entry.retainedIdx : entry.rawIdx];
      if (auxText && auxText !== entry.row.original) {
        target[entry.row.id] = auxText;
      }
    }
  };
  mapAuxStream(langData.trLines, nativeZh);
  mapAuxStream(langData.romaLines, romaji);

  return { rows, nativeZh, romaji };
}

function enrichRowTimings(rows, durationMs = 0) {
  if (!Array.isArray(rows) || !rows.length) return [];
  return rows.map((row, idx) => {
    const cleanRow = row._wordTimed ? { id: row.id, timeMs: row.timeMs, endMs: row.endMs, original: row.original, tokens: row.tokens } : row;
    if (cleanRow.timeMs < 0) return cleanRow;
    if (Array.isArray(cleanRow.tokens) && cleanRow.tokens.length && Number.isFinite(cleanRow.endMs) && cleanRow.endMs > cleanRow.timeMs) {
      return cleanRow;
    }
    const nextRow = rows[idx + 1];
    const unitsCount = Math.max(1, splitKaraokeUnits(cleanRow.original).length);
    const estDur = Math.max(1500, Math.min(7200, Math.round(unitsCount * 360 + 950)));
    let endMs = cleanRow.timeMs + estDur;
    if (nextRow && nextRow.timeMs > cleanRow.timeMs) {
      const gapDur = Math.max(650, nextRow.timeMs - cleanRow.timeMs - 90);
      endMs = cleanRow.timeMs + Math.min(gapDur, Math.max(estDur, 2200));
    } else if (durationMs > cleanRow.timeMs + 600) {
      endMs = Math.min(durationMs, cleanRow.timeMs + estDur);
    }
    return {
      ...cleanRow,
      endMs,
      tokens: buildTimedTokens(cleanRow.original, cleanRow.timeMs, endMs),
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
    isWordTimed: true,
    provider: 'demo',
    manualOverride: false,
    hasOverride: false,
    lyricsRevision: 1,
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
  constructor({ fetchImpl = null, translateService = null, overrideStore = null, onUpdate = () => {} } = {}) {
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.translateService = translateService;
    this.overrideStore = overrideStore;
    this.onUpdate = onUpdate;
    this.cache = new Map();
    // Separate lookup and translation generations so switching language mid-lookup NEVER stalls loading!
    this.lookupSeq = 0;
    this.translateSeq = 0;
    this.lyricsRevision = 0;
    this.activeLookupAbort = null;
    this.current = {
      status: 'idle',
      trackKey: '',
      title: '',
      artist: '',
      synced: false,
      isWordTimed: false,
      provider: '',
      manualOverride: false,
      hasOverride: false,
      lyricsRevision: 0,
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

  _abortActiveLookup() {
    if (this.activeLookupAbort) {
      try { this.activeLookupAbort.abort(); } catch {}
      this.activeLookupAbort = null;
    }
  }

  _remainingMs(deadline, capMs = 4200) {
    if (!deadline) return capMs;
    const left = deadline - Date.now();
    if (left <= 150) return 0;
    return Math.min(capMs, left);
  }

  _buildSearchQueries(hyp) {
    const useArtist = hyp.artistConfidence !== 'weak' && hyp.artists.length > 0;
    const primaryArtist = useArtist ? (hyp.artists[0] || '') : '';
    const allArtists = useArtist ? hyp.artists.slice(0, 2).join(' ') : '';
    const foldedTitle = hyp.foldedTitle || foldHan(hyp.title);
    const foldedArtist = foldHan(primaryArtist);
    const asciiTitle = foldLatinLigaturesAndAccents(foldedTitle);
    const list = [];
    const add = (t, a) => {
      const q = [t, a].filter(Boolean).join(' ').trim();
      if (!q || list.some(x => x.q === q)) return;
      list.push({ title: t, artist: a, q });
    };
    if (HAN_RE.test(foldedTitle) || HAN_RE.test(foldedArtist)) {
      if (foldedArtist) add(foldedTitle, foldedArtist);
      if (allArtists && (hyp.title !== foldedTitle || allArtists !== foldedArtist)) add(hyp.title, allArtists);
      add(foldedTitle, '');
    } else {
      if (allArtists) add(hyp.title, allArtists);
      if (primaryArtist && primaryArtist !== allArtists) add(hyp.title, primaryArtist);
      add(hyp.title, '');
      if (asciiTitle && asciiTitle !== hyp.title) add(asciiTitle, primaryArtist || '');
    }
    return list.slice(0, 3);
  }

  // --- Provider 1: NetEase Cloud Music ---

  async _downloadNetEaseLyric(songId, durationMs, score = 90, signal = null, deadline = 0) {
    const validId = validateProviderTrackId('netease', String(songId));
    if (!validId) return null;
    const timeoutMs = this._remainingMs(deadline, 4200);
    if (!timeoutMs) return null;
    const lyricUrl = `https://music.163.com/api/song/lyric?id=${encodeURIComponent(validId)}&lv=1&tv=1&rv=1&yv=1`;
    const data = await fetchJson(this._fetch(), lyricUrl, {
      timeoutMs,
      headers: { Referer: 'https://music.163.com/' },
      signal,
    });
    const yrcRows = parseYrc(data?.yrc?.lyric || '');
    const lrcRaw = data?.lrc?.lyric || '';
    const lrcParsed = yrcRows.length ? [] : parseLrc(lrcRaw);
    const parsedRows = yrcRows.length ? yrcRows : lrcParsed;
    if (parsedRows.length) {
      const wordTimed = yrcRows.length > 0 || hasRealWordTiming(parsedRows);
      const rows = enrichRowTimings(parsedRows, durationMs);
      const zhRows = parseLrc(data?.tlyric?.lyric || '');
      const romaRows = parseLrc(data?.romalrc?.lyric || '');
      return {
        provider: yrcRows.length ? 'netease-yrc' : 'netease',
        providerKey: 'netease',
        providerTrackId: validId,
        score,
        isWordTimed: wordTimed,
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
        providerKey: 'netease',
        providerTrackId: validId,
        score,
        isWordTimed: false,
        synced: false,
        rows: plain,
        nativeZh: {},
        romaji: {},
      };
    }
    return null;
  }

  async _fetchNetEase(hyp, durationMs, ctx = {}) {
    const queries = this._buildSearchQueries(hyp);
    const ranked = [];
    const seenIds = new Set();
    let hadNetSuccess = false;
    let hadDownloadFailure = false;

    for (const qItem of queries) {
      const timeoutMs = this._remainingMs(ctx.deadline, 4000);
      if (!timeoutMs || ctx.signal?.aborted) break;
      const searchUrl = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(qItem.q)}&type=1&limit=8`;
      let search;
      try {
        search = await fetchJson(this._fetch(), searchUrl, {
          timeoutMs,
          headers: { Referer: 'https://music.163.com/' },
          signal: ctx.signal,
        });
        hadNetSuccess = true;
      } catch (err) {
        if (err?.code === 'ABORTED') return null;
        continue;
      }
      const songs = Array.isArray(search?.result?.songs) ? search.result.songs : [];
      for (const song of songs) {
        if (!song?.id || seenIds.has(song.id)) continue;
        seenIds.add(song.id);
        const candArtist = Array.isArray(song.ar) ? song.ar.map(a => a?.name).filter(Boolean).join(', ') : '';
        const titleAliases = [
          ...(Array.isArray(song.alia) ? song.alia : []),
          ...(Array.isArray(song.tns) ? song.tns : []),
        ];
        const artistAliases = [];
        if (Array.isArray(song.ar)) {
          for (const a of song.ar) {
            if (Array.isArray(a?.alias)) artistAliases.push(...a.alias);
            if (Array.isArray(a?.tns)) artistAliases.push(...a.tns);
          }
        }
        const ev = evaluateCandidate(hyp, '', durationMs, song.name || '', candArtist, Number(song.dt) || 0, {
          titleAliases,
          artistAliases,
          album: song.al?.name || '',
        });
        if (ev.score >= 35 && !ev.durationMismatch) {
          ranked.push({ song, score: ev.score, ev });
        }
      }
      if (ranked.some(r => r.score >= 95)) break;
    }

    if (!ranked.length) return hadNetSuccess ? null : { _networkError: true };
    ranked.sort((a, b) => b.score - a.score);

    for (const cand of ranked.slice(0, 4)) {
      if (ctx.signal?.aborted || !this._remainingMs(ctx.deadline, 300)) break;
      try {
        const res = await this._downloadNetEaseLyric(cand.song.id, Number(cand.song.dt) || durationMs, cand.score, ctx.signal, ctx.deadline);
        if (res) return res;
      } catch (err) {
        if (err?.code === 'ABORTED') return null;
        hadDownloadFailure = true;
      }
    }
    return hadDownloadFailure ? { _networkError: true } : null;
  }

  // --- Provider 2: KuGou Music (.krc word-timed + .lrc) ---

  _isDurationEditionMismatch(queryDurationMs, candDurationMs) {
    if (!(queryDurationMs > 10_000 && candDurationMs > 10_000)) return false;
    const d = Math.abs(queryDurationMs - candDurationMs) / 1000;
    const ratio = Math.max(queryDurationMs, candDurationMs) / Math.max(1, Math.min(queryDurationMs, candDurationMs));
    return ratio >= 1.8 || d >= 90;
  }

  async _downloadKuGouByHash(hash, durationMs, keyword = '', preferredLyricId = '', score = 90, signal = null, deadline = 0, { enforceDurationGate = true, queryDurationMs = 0 } = {}) {
    const validHash = validateProviderTrackId('kugou', hash);
    if (!validHash) return null;
    const timeoutMs = this._remainingMs(deadline, 4000);
    if (!timeoutMs) return null;
    const params = new URLSearchParams({
      ver: '1',
      man: 'yes',
      client: 'mobi',
      keyword: keyword || '',
      duration: String(Math.round(durationMs || 0)),
      hash: validHash,
    });
    const lrcSearch = await fetchJson(this._fetch(), `https://krcs.kugou.com/search?${params.toString()}`, { timeoutMs, signal });
    const rawCands = Array.isArray(lrcSearch?.candidates) ? lrcSearch.candidates : [];
    if (!rawCands.length) return null;

    const targetDurMs = queryDurationMs > 10_000 ? queryDurationMs : durationMs;

    // Rank KuGou lyric candidates: explicit preferredLyricId first, then duration closeness & KuGou score
    const ordered = [...rawCands].sort((a, b) => {
      if (preferredLyricId) {
        if (String(a.id) === String(preferredLyricId)) return -1;
        if (String(b.id) === String(preferredLyricId)) return 1;
      }
      const aDurDiff = targetDurMs > 10_000 && Number(a.duration) > 10_000 ? Math.abs(Number(a.duration) - targetDurMs) : 0;
      const bDurDiff = targetDurMs > 10_000 && Number(b.duration) > 10_000 ? Math.abs(Number(b.duration) - targetDurMs) : 0;
      if (Math.abs(aDurDiff - bDurDiff) > 5000) return aDurDiff - bDurDiff;
      return (Number(b.score) || 0) - (Number(a.score) || 0);
    });

    for (const lrcCand of ordered.slice(0, 3)) {
      if (!lrcCand?.id || !lrcCand?.accesskey || signal?.aborted) continue;
      // Reject mismatched KuGou lyric editions (e.g. 660s lyric attached to 169s track) during automatic playback!
      const lrcCandDurMs = Number(lrcCand.duration) || 0;
      if (enforceDurationGate && this._isDurationEditionMismatch(targetDurMs, lrcCandDurMs)) {
        continue;
      }
      // 1. Prefer native KuGou word-by-word .krc karaoke
      const krcTimeout = this._remainingMs(deadline, 3600);
      if (krcTimeout) {
        const krcUrl = `https://krcs.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(lrcCand.id)}&accesskey=${encodeURIComponent(lrcCand.accesskey)}&fmt=krc&charset=utf8`;
        try {
          const dlKrc = await fetchJson(this._fetch(), krcUrl, { timeoutMs: krcTimeout, signal });
          if (dlKrc?.content) {
            const krcText = decryptKrc(String(dlKrc.content));
            const krcParsed = parseKrc(krcText);
            if (krcParsed.rows.length >= 2) {
              const rows = enrichRowTimings(krcParsed.rows, Number(lrcCand.duration) || durationMs);
              return {
                provider: 'kugou-krc',
                providerKey: 'kugou',
                providerTrackId: validHash,
                providerLyricId: String(lrcCand.id),
                score,
                isWordTimed: true,
                synced: true,
                rows,
                nativeZh: krcParsed.nativeZh,
                romaji: krcParsed.romaji,
              };
            }
          }
        } catch (err) {
          if (err?.code === 'ABORTED') return null;
        }
      }

      // 2. Fallback to plain synced .lrc for the same candidate
      const lrcTimeout = this._remainingMs(deadline, 3600);
      if (!lrcTimeout) break;
      try {
        const dlUrl = `https://krcs.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(lrcCand.id)}&accesskey=${encodeURIComponent(lrcCand.accesskey)}&fmt=lrc&charset=utf8`;
        const dl = await fetchJson(this._fetch(), dlUrl, { timeoutMs: lrcTimeout, signal });
        if (!dl?.content) continue;
        const decoded = Buffer.from(String(dl.content), 'base64').toString('utf8');
        const parsedRows = parseLrc(decoded);
        if (parsedRows.length) {
          const rows = enrichRowTimings(parsedRows, Number(lrcCand.duration) || durationMs);
          return {
            provider: 'kugou',
            providerKey: 'kugou',
            providerTrackId: validHash,
            providerLyricId: String(lrcCand.id),
            score,
            isWordTimed: hasRealWordTiming(parsedRows),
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
            providerKey: 'kugou',
            providerTrackId: validHash,
            providerLyricId: String(lrcCand.id),
            score,
            isWordTimed: false,
            synced: false,
            rows: plain,
            nativeZh: {},
            romaji: {},
          };
        }
      } catch (err) {
        if (err?.code === 'ABORTED') return null;
      }
    }
    return null;
  }

  async _fetchKuGou(hyp, durationMs, ctx = {}) {
    const queries = this._buildSearchQueries(hyp);
    const ranked = [];
    const seenHashes = new Set();
    let hadNetSuccess = false;
    let hadDownloadFailure = false;

    for (const qItem of queries) {
      const timeoutMs = this._remainingMs(ctx.deadline, 4000);
      if (!timeoutMs || ctx.signal?.aborted) break;
      const searchUrl = `https://mobileservice.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(qItem.q)}&page=1&pagesize=8`;
      let search;
      try {
        search = await fetchJson(this._fetch(), searchUrl, { timeoutMs, signal: ctx.signal });
        hadNetSuccess = true;
      } catch (err) {
        if (err?.code === 'ABORTED') return null;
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
        const ev = evaluateCandidate(hyp, '', durationMs, candTitle, candArtist, candDurMs, {
          album: item.album_name || '',
        });
        if (ev.score >= 35 && !ev.durationMismatch) {
          ranked.push({ item, candTitle, candArtist, candDurMs, hash, score: ev.score });
        }
      }
      if (ranked.some(r => r.score >= 95)) break;
    }

    if (!ranked.length) return hadNetSuccess ? null : { _networkError: true };
    ranked.sort((a, b) => b.score - a.score);

    for (const cand of ranked.slice(0, 4)) {
      if (ctx.signal?.aborted || !this._remainingMs(ctx.deadline, 300)) break;
      try {
        const kw = [cand.candArtist, cand.candTitle].filter(Boolean).join(' - ');
        const res = await this._downloadKuGouByHash(cand.hash, cand.candDurMs || durationMs, kw, '', cand.score, ctx.signal, ctx.deadline, {
          enforceDurationGate: true,
          queryDurationMs: durationMs,
        });
        if (res) return res;
      } catch (err) {
        if (err?.code === 'ABORTED') return null;
        hadDownloadFailure = true;
      }
    }
    return hadDownloadFailure ? { _networkError: true } : null;
  }

  // --- Provider 3: QQ Music (Synced LRC + Native Chinese Translation) ---

  async _downloadQQMusicLyric(songmid, durationMs, score = 90, signal = null, deadline = 0) {
    const validMid = validateProviderTrackId('qq', songmid);
    if (!validMid) return null;
    const timeoutMs = this._remainingMs(deadline, 4000);
    if (!timeoutMs) return null;
    const url = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(validMid)}&format=json&nobase64=0`;
    const data = await fetchJson(this._fetch(), url, {
      timeoutMs,
      headers: { Referer: 'https://y.qq.com/' },
      signal,
    });
    if (!data || Number(data.code) !== 0 || (data.retcode !== undefined && Number(data.retcode) !== 0)) {
      return null;
    }
    const rawB64 = typeof data.lyric === 'string' ? data.lyric : '';
    if (!rawB64 || rawB64.length > MAX_QQ_LYRIC_BYTES * 2) return null;
    const decodedLrc = Buffer.from(rawB64, 'base64').toString('utf8');
    if (decodedLrc.length > MAX_QQ_LYRIC_BYTES) return null;

    const parsedRows = parseLrc(decodedLrc);
    if (parsedRows.length) {
      const wordTimed = hasRealWordTiming(parsedRows);
      const rows = enrichRowTimings(parsedRows, durationMs);
      let nativeZh = {};
      if (typeof data.trans === 'string' && data.trans.length > 0 && data.trans.length <= MAX_QQ_LYRIC_BYTES * 2) {
        const transStr = Buffer.from(data.trans, 'base64').toString('utf8');
        if (transStr.length <= MAX_QQ_LYRIC_BYTES) {
          nativeZh = alignAuxTrack(rows, parseLrc(transStr));
        }
      }
      return {
        provider: 'qq',
        providerKey: 'qq',
        providerTrackId: validMid,
        score,
        isWordTimed: wordTimed,
        synced: true,
        rows,
        nativeZh,
        romaji: {},
      };
    }
    const plain = parsePlainLyrics(decodedLrc);
    if (plain.length) {
      return {
        provider: 'qq',
        providerKey: 'qq',
        providerTrackId: validMid,
        score,
        isWordTimed: false,
        synced: false,
        rows: plain,
        nativeZh: {},
        romaji: {},
      };
    }
    return null;
  }

  async _searchQQMusicRaw(query, numPerPage = 8, signal = null, deadline = 0) {
    const timeoutMs = this._remainingMs(deadline, 4000);
    if (!timeoutMs || signal?.aborted) return null;
    const body = JSON.stringify({
      comm: { ct: '19', cv: '1859', uin: '0' },
      req: {
        method: 'DoSearchForQQMusicDesktop',
        module: 'music.search.SearchCgiService',
        param: { grp: 1, num_per_page: numPerPage, page_num: 1, query, search_type: 0 },
      },
    });
    const data = await fetchJson(this._fetch(), 'https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      timeoutMs,
      headers: { 'Content-Type': 'application/json', Referer: 'https://y.qq.com/' },
      body,
      signal,
    });
    if (!data || Number(data.code) !== 0 || Number(data?.req?.code) !== 0) return [];
    const list = data?.req?.data?.body?.song?.list;
    return Array.isArray(list) ? list : [];
  }

  async _fetchQQMusic(hyp, durationMs, ctx = {}) {
    const queries = this._buildSearchQueries(hyp);
    const ranked = [];
    const seenMids = new Set();
    let hadNetSuccess = false;
    let hadDownloadFailure = false;

    for (const qItem of queries) {
      if (ctx.signal?.aborted || !this._remainingMs(ctx.deadline, 300)) break;
      let list;
      try {
        list = await this._searchQQMusicRaw(qItem.q, 8, ctx.signal, ctx.deadline);
        if (list !== null) hadNetSuccess = true;
      } catch (err) {
        if (err?.code === 'ABORTED') return null;
        continue;
      }
      for (const item of (list || [])) {
        const mid = item?.mid || '';
        if (!mid || seenMids.has(mid)) continue;
        seenMids.add(mid);
        const candTitle = item.name || item.title || '';
        const candArtist = Array.isArray(item.singer) ? item.singer.map(s => s?.name || s?.title).filter(Boolean).join(', ') : '';
        const candDurMs = (Number(item.interval) || 0) * 1000;
        const titleAliases = [item.subtitle, item.title_hilight].filter(s => typeof s === 'string' && s && !s.includes('<'));
        const ev = evaluateCandidate(hyp, '', durationMs, candTitle, candArtist, candDurMs, {
          titleAliases,
          album: item.album?.name || item.album?.title || '',
        });
        if (ev.score >= 35 && !ev.durationMismatch) {
          ranked.push({ item, mid, candDurMs, score: ev.score });
        }
      }
      if (ranked.some(r => r.score >= 95)) break;
    }

    if (!ranked.length) return hadNetSuccess ? null : { _networkError: true };
    ranked.sort((a, b) => b.score - a.score);

    for (const cand of ranked.slice(0, 4)) {
      if (ctx.signal?.aborted || !this._remainingMs(ctx.deadline, 300)) break;
      try {
        const res = await this._downloadQQMusicLyric(cand.mid, cand.candDurMs || durationMs, cand.score, ctx.signal, ctx.deadline);
        if (res) return res;
      } catch (err) {
        if (err?.code === 'ABORTED') return null;
        hadDownloadFailure = true;
      }
    }
    return hadDownloadFailure ? { _networkError: true } : null;
  }

  // --- Provider 4: LRCLIB (Global Multilingual Synced LRC + Fuzzy q= Search) ---

  _parseLrcLibItem(item, fallbackDurationMs, score, { allowSynced = true } = {}) {
    if (!item || typeof item !== 'object') return null;
    const itemDurMs = (Number(item.duration) || 0) * 1000 || fallbackDurationMs;
    const trackId = item.id ? String(item.id) : '';
    if (allowSynced && typeof item.syncedLyrics === 'string' && item.syncedLyrics.trim()) {
      const parsed = parseLrc(item.syncedLyrics);
      if (parsed.length) {
        const wordTimed = hasRealWordTiming(parsed);
        const rows = enrichRowTimings(parsed, itemDurMs);
        return {
          provider: 'lrclib',
          providerKey: 'lrclib',
          providerTrackId: trackId,
          score,
          isWordTimed: wordTimed,
          synced: true,
          rows,
          nativeZh: {},
          romaji: {},
        };
      }
    }
    if (typeof item.plainLyrics === 'string' && item.plainLyrics.trim()) {
      const rows = parsePlainLyrics(item.plainLyrics);
      if (rows.length) {
        return {
          provider: 'lrclib',
          providerKey: 'lrclib',
          providerTrackId: trackId,
          score,
          isWordTimed: false,
          synced: false,
          rows,
          nativeZh: {},
          romaji: {},
        };
      }
    }
    return null;
  }

  async _downloadLrcLibById(id, durationMs, score = 95, signal = null, deadline = 0) {
    const validId = validateProviderTrackId('lrclib', String(id));
    if (!validId) return null;
    const timeoutMs = this._remainingMs(deadline, 4200);
    if (!timeoutMs) return null;
    const item = await fetchJson(this._fetch(), `https://lrclib.net/api/get/${encodeURIComponent(validId)}`, {
      timeoutMs,
      maxBytes: MAX_LRCLIB_SEARCH_BYTES,
      signal,
    });
    return this._parseLrcLibItem(item, durationMs, score);
  }

  async _fetchLrcLib(hyp, album, durationMs, ctx = {}) {
    const cleanTitle = hyp.title;
    const useStrongArtist = hyp.artistConfidence === 'strong' && hyp.artists.length > 0;
    const cleanArtist = useStrongArtist ? hyp.artists.join(' ') : '';
    const primaryArtist = useStrongArtist ? hyp.artists[0] : '';
    if (!cleanTitle) return null;

    let hadNetSuccess = false;
    let bestPlainFallback = null;

    // 1. Exact lookup first (only when artist is strong or absent; NEVER suppress synced search on plain-only /get hit!)
    if (useStrongArtist || !hyp.artists.length) {
      const timeoutMs = this._remainingMs(ctx.deadline, 3600);
      if (timeoutMs && !ctx.signal?.aborted) {
        try {
          const params = new URLSearchParams({ track_name: cleanTitle });
          if (cleanArtist) params.set('artist_name', cleanArtist);
          if (album) params.set('album_name', album);
          if (durationMs > 10_000) params.set('duration', String(Math.round(durationMs / 1000)));
          const exact = await fetchJson(this._fetch(), `https://lrclib.net/api/get?${params.toString()}`, {
            timeoutMs,
            maxBytes: MAX_LRCLIB_SEARCH_BYTES,
            signal: ctx.signal,
          });
          hadNetSuccess = true;
          if (exact && !exact.instrumental) {
            const ev = exact.trackName
              ? evaluateCandidate(hyp, '', durationMs, exact.trackName, exact.artistName || cleanArtist, (Number(exact.duration) || 0) * 1000, { album: exact.albumName || '' })
              : { score: 95, durationMismatch: false };
            const effectiveScore = exact.trackName ? Math.max(ev.score, 95) : 95;
            if (!ev.durationMismatch && ev.score >= 35) {
              const parsed = this._parseLrcLibItem(exact, durationMs, effectiveScore);
              if (parsed?.synced) return parsed;
              if (parsed && !bestPlainFallback) bestPlainFallback = parsed;
            }
          }
        } catch (err) {
          if (err?.code === 'ABORTED') return null;
          if (err?.code === 'HTTP_404') hadNetSuccess = true;
        }
      }
    }

    // 2. Cascading search: structured (if credible artist) -> fuzzy ?q= -> title-only ?track_name=
    const searchUrls = [];
    const pushSearchUrl = paramsObj => {
      const qs = new URLSearchParams(paramsObj).toString();
      const url = `https://lrclib.net/api/search?${qs}`;
      if (!searchUrls.includes(url)) searchUrls.push(url);
    };

    if (useStrongArtist && primaryArtist) {
      pushSearchUrl({ track_name: hyp.foldedTitle || cleanTitle, artist_name: foldHan(primaryArtist) });
      pushSearchUrl({ q: `${cleanTitle} ${primaryArtist}` });
    }
    pushSearchUrl({ q: cleanTitle });
    const asciiTitle = foldLatinLigaturesAndAccents(cleanTitle);
    if (asciiTitle && asciiTitle !== cleanTitle) {
      pushSearchUrl({ q: asciiTitle });
    }
    pushSearchUrl({ track_name: hyp.foldedTitle || cleanTitle });

    const seenIds = new Set();
    const candidates = [];

    for (const url of searchUrls.slice(0, 3)) {
      const timeoutMs = this._remainingMs(ctx.deadline, 4200);
      if (!timeoutMs || ctx.signal?.aborted) break;
      let list;
      try {
        list = await fetchJson(this._fetch(), url, {
          timeoutMs,
          maxBytes: MAX_LRCLIB_SEARCH_BYTES,
          signal: ctx.signal,
        });
        hadNetSuccess = true;
      } catch (err) {
        if (err?.code === 'ABORTED') return null;
        continue;
      }
      if (!Array.isArray(list) || !list.length) continue;
      for (const item of list.slice(0, 20)) {
        if (!item || item.instrumental) continue;
        const idKey = item.id ? String(item.id) : `${item.trackName}|${item.artistName}|${item.duration}`;
        if (seenIds.has(idKey)) continue;
        seenIds.add(idKey);
        const ev = evaluateCandidate(hyp, '', durationMs, item.trackName || item.name || '', item.artistName || '', (Number(item.duration) || 0) * 1000, {
          album: item.albumName || '',
        });
        if (ev.score < 35) continue;
        if (item.syncedLyrics && !ev.durationMismatch) {
          candidates.push({ item, score: ev.score, synced: true });
        } else if (item.plainLyrics) {
          candidates.push({ item, score: ev.score, synced: false });
        }
      }
      if (candidates.some(c => c.synced && c.score >= 82)) break;
    }

    candidates.sort((a, b) => {
      if (a.synced !== b.synced) return a.synced ? -1 : 1;
      return b.score - a.score;
    });

    for (const c of candidates) {
      const parsed = this._parseLrcLibItem(c.item, durationMs, c.score, { allowSynced: c.synced === true });
      if (parsed?.synced) return parsed;
      if (parsed && !bestPlainFallback) bestPlainFallback = parsed;
    }

    if (bestPlainFallback) return bestPlainFallback;
    return hadNetSuccess ? null : { _networkError: true };
  }

  // --- Provider 5: Lyrics.ovh (Last-resort plain-text fallback for obscure global tracks) ---

  async _fetchLyricsOvh(hyp, ctx = {}) {
    if (!hyp?.title || !hyp.artists?.length || hyp.artistConfidence === 'weak') return null;
    const timeoutMs = this._remainingMs(ctx.deadline, 2500);
    if (!timeoutMs || ctx.signal?.aborted) return null;
    const artist = hyp.artists[0];
    const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(hyp.title)}`;
    try {
      const data = await fetchJson(this._fetch(), url, { timeoutMs, signal: ctx.signal });
      const rows = parsePlainLyrics(data?.lyrics || '');
      if (!rows.length) return null;
      return {
        provider: 'lyrics-ovh',
        providerKey: 'lyrics-ovh',
        providerTrackId: '',
        score: 58,
        isWordTimed: false,
        synced: false,
        rows,
        nativeZh: {},
        romaji: {},
      };
    } catch {
      return null;
    }
  }

  // --- Deterministic Ranking & Multi-Provider Orchestration ---

  _pickBestResult(results) {
    const valid = results.filter(r => r && !r._networkError && Array.isArray(r.rows) && r.rows.length > 0);
    if (!valid.length) return null;
    // Total-order deterministic sort key: recording confidence tier FIRST so a synced live/cover
    // never outranks an exact studio recording, then synced > word-timed > native aux > exact score!
    const rankTuple = r => {
      const score = Number(r.score) || 0;
      const identityTier = Math.floor(score / 24);
      const synced = r.synced ? 1 : 0;
      const wordTimed = r.isWordTimed ? 1 : 0;
      const auxCount = Object.keys(r.nativeZh || {}).length + Object.keys(r.romaji || {}).length;
      const hasAux = auxCount > 0 ? 1 : 0;
      return [identityTier, synced, wordTimed, hasAux, score, auxCount];
    };
    valid.sort((a, b) => {
      const ta = rankTuple(a);
      const tb = rankTuple(b);
      for (let i = 0; i < ta.length; i++) {
        if (ta[i] !== tb[i]) return tb[i] - ta[i];
      }
      return 0;
    });
    return valid[0];
  }

  async _resolveHypothesis(hyp, album, durationMs, ctx = {}) {
    const isHan = HAN_RE.test(hyp.title) || hyp.artists.some(a => HAN_RE.test(a));
    const safe = p => p.catch(() => ({ _networkError: true }));

    // Reserve budget for Wave 2 (QQ + KuGou/LRCLIB) and plain fallback so a slow Wave 1 never starves them!
    const now = Date.now();
    const totalLeft = ctx.deadline ? Math.max(0, ctx.deadline - now) : LOOKUP_DEADLINE_MS;
    const wave1Deadline = ctx.deadline
      ? Math.min(ctx.deadline, now + Math.min(3400, Math.max(1000, Math.floor(totalLeft * 0.45))))
      : 0;
    const wave1Ctx = { signal: ctx.signal, deadline: wave1Deadline };

    const firstPair = isHan
      ? [safe(this._fetchKuGou(hyp, durationMs, wave1Ctx)), safe(this._fetchNetEase(hyp, durationMs, wave1Ctx))]
      : [safe(this._fetchNetEase(hyp, durationMs, wave1Ctx)), safe(this._fetchLrcLib(hyp, album, durationMs, wave1Ctx))];

    const batch1 = await Promise.all(firstPair);
    if (ctx.signal?.aborted) return null;
    const winner1 = this._pickBestResult(batch1);
    if (winner1?.synced && (winner1.score || 0) >= 88) return winner1;

    // Reserve final 1200ms of overall lookup deadline for Lyrics.ovh plain fallback
    const wave2Cap = ctx.deadline ? Math.max(Date.now() + 300, ctx.deadline - 1200) : 0;
    const wave2Deadline = ctx.deadline ? Math.min(wave2Cap, Date.now() + 3400) : 0;
    const wave2Ctx = { signal: ctx.signal, deadline: wave2Deadline };
    const secondPair = isHan
      ? [safe(this._fetchQQMusic(hyp, durationMs, wave2Ctx)), safe(this._fetchLrcLib(hyp, album, durationMs, wave2Ctx))]
      : [safe(this._fetchQQMusic(hyp, durationMs, wave2Ctx)), safe(this._fetchKuGou(hyp, durationMs, wave2Ctx))];

    let skippedWave2 = false;
    let batch2 = [];
    if (this._remainingMs(wave2Deadline, 350) > 0) {
      batch2 = await Promise.all(secondPair);
    } else {
      skippedWave2 = true;
    }
    if (ctx.signal?.aborted) return null;

    const all = [...batch1, ...batch2];
    const winner2 = this._pickBestResult(all);
    if (winner2) return winner2;
    const anyNetErr = all.some(r => r?._networkError);
    if (skippedWave2 || (all.length && all.every(r => r?._networkError)) || (anyNetErr && ctx.deadline && Date.now() >= wave2Cap)) {
      return { _networkError: true };
    }
    return null;
  }

  async _resolveTrack(title, artist, album, durationMs, appId = '', signal = null) {
    const parsed = parseMediaTrack(title, artist, appId, album);
    const deadline = Date.now() + LOOKUP_DEADLINE_MS;
    const ctx = { signal, deadline };
    const candidates = [];
    let allNetworkErrors = true;
    let hadIncomplete = false;

    const hyps = parsed.hypotheses.slice(0, 5);
    for (let i = 0; i < hyps.length; i++) {
      const hyp = hyps[i];
      if (signal?.aborted) return null;
      if (i > 0 && !this._remainingMs(deadline - 1200, 400)) {
        hadIncomplete = true;
        break;
      }
      const res = await this._resolveHypothesis(hyp, album, durationMs, ctx);
      if (signal?.aborted) return null;
      if (res?._networkError) {
        hadIncomplete = true;
      } else {
        allNetworkErrors = false;
      }
      if (res && !res._networkError) {
        candidates.push(res);
        if (res.synced && (res.score || 0) >= 86) return res;
      }
    }

    const winner = this._pickBestResult(candidates);
    if (winner) return winner;

    // Last-resort plain lyrics fallback (Lyrics.ovh) if all 4 synced providers missed
    if (!signal?.aborted) {
      if (this._remainingMs(deadline, 400) > 0) {
        for (const hyp of hyps.slice(0, 2)) {
          const plain = await this._fetchLyricsOvh(hyp, ctx);
          if (plain) return plain;
        }
      } else {
        hadIncomplete = true;
      }
    }

    return (allNetworkErrors || hadIncomplete) && parsed.hypotheses.length ? { _networkError: true } : null;
  }

  // --- Persisted Override & Manual Search / Selection API ("🔍 换词") ---

  async _resolveOverrideEntry(entry, fallbackDurationMs, signal = null) {
    if (!entry || !entry.provider || !entry.providerTrackId) return null;
    const deadline = Date.now() + 5500;
    try {
      if (entry.provider === 'netease') {
        return await this._downloadNetEaseLyric(entry.providerTrackId, entry.durationMs || fallbackDurationMs, 150, signal, deadline);
      }
      if (entry.provider === 'kugou') {
        const kw = entry.keyword || [entry.artist, entry.title].filter(Boolean).join(' - ');
        return await this._downloadKuGouByHash(entry.providerTrackId, entry.durationMs || fallbackDurationMs, kw, entry.providerLyricId || '', 150, signal, deadline, {
          enforceDurationGate: false,
        });
      }
      if (entry.provider === 'qq') {
        return await this._downloadQQMusicLyric(entry.providerTrackId, entry.durationMs || fallbackDurationMs, 150, signal, deadline);
      }
      if (entry.provider === 'lrclib') {
        return await this._downloadLrcLibById(entry.providerTrackId, entry.durationMs || fallbackDurationMs, 150, signal, deadline);
      }
    } catch {}
    return null;
  }

  async searchCandidates(rawQuery, { durationMs = 0, artistHint = '', signal = null } = {}) {
    const query = String(rawQuery || '').trim().slice(0, 140);
    if (!query) return [];
    const deadline = Date.now() + 5000;
    const fetchFn = this._fetch();
    const results = [];

    const tasks = [
      // 1. NetEase
      (async () => {
        try {
          const url = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(query)}&type=1&limit=6`;
          const data = await fetchJson(fetchFn, url, { timeoutMs: 4200, headers: { Referer: 'https://music.163.com/' }, signal });
          for (const s of (data?.result?.songs || []).slice(0, 6)) {
            if (!s?.id) continue;
            const artist = Array.isArray(s.ar) ? s.ar.map(a => a?.name).filter(Boolean).join(', ') : '';
            results.push({
              provider: 'netease',
              providerTrackId: String(s.id),
              providerLyricId: '',
              title: String(s.name || '').slice(0, 140),
              artist: artist.slice(0, 120),
              album: String(s.al?.name || '').slice(0, 100),
              durationMs: Number(s.dt) || 0,
              synced: true,
              badge: '网易云',
              keyword: `${artist} - ${s.name || ''}`.trim(),
            });
          }
        } catch {}
      })(),
      // 2. KuGou
      (async () => {
        try {
          const url = `https://mobileservice.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(query)}&page=1&pagesize=6`;
          const data = await fetchJson(fetchFn, url, { timeoutMs: 4200, signal });
          for (const item of (data?.data?.info || []).slice(0, 6)) {
            if (!item?.hash) continue;
            const title = String(item.songname || item.filename || '').slice(0, 140);
            const artist = String(item.singername || '').slice(0, 120);
            results.push({
              provider: 'kugou',
              providerTrackId: String(item.hash).toLowerCase(),
              providerLyricId: '',
              title,
              artist,
              album: String(item.album_name || '').slice(0, 100),
              durationMs: (Number(item.duration) || 0) * 1000,
              synced: true,
              badge: '酷狗 KRC',
              keyword: `${artist} - ${title}`.trim(),
            });
          }
        } catch {}
      })(),
      // 3. QQ Music
      (async () => {
        try {
          const list = await this._searchQQMusicRaw(query, 6, signal, deadline);
          for (const item of (list || []).slice(0, 6)) {
            if (!item?.mid) continue;
            const title = String(item.name || item.title || '').slice(0, 140);
            const artist = Array.isArray(item.singer) ? item.singer.map(s => s?.name || s?.title).filter(Boolean).join(', ').slice(0, 120) : '';
            results.push({
              provider: 'qq',
              providerTrackId: String(item.mid),
              providerLyricId: '',
              title,
              artist,
              album: String(item.album?.name || item.album?.title || '').slice(0, 100),
              durationMs: (Number(item.interval) || 0) * 1000,
              synced: true,
              badge: 'QQ 音乐',
              keyword: `${artist} - ${title}`.trim(),
            });
          }
        } catch {}
      })(),
      // 4. LRCLIB
      (async () => {
        try {
          const url = `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`;
          const list = await fetchJson(fetchFn, url, { timeoutMs: 4500, maxBytes: MAX_LRCLIB_SEARCH_BYTES, signal });
          for (const item of (Array.isArray(list) ? list : []).slice(0, 12)) {
            if (!item?.id || item.instrumental || (!item.syncedLyrics && !item.plainLyrics)) continue;
            results.push({
              provider: 'lrclib',
              providerTrackId: String(item.id),
              providerLyricId: '',
              title: String(item.trackName || item.name || '').slice(0, 140),
              artist: String(item.artistName || '').slice(0, 120),
              album: String(item.albumName || '').slice(0, 100),
              durationMs: Math.round((Number(item.duration) || 0) * 1000),
              synced: Boolean(item.syncedLyrics),
              badge: item.syncedLyrics ? 'LRCLIB' : 'LRCLIB 纯词',
              keyword: `${item.artistName || ''} - ${item.trackName || ''}`.trim(),
            });
          }
        } catch {}
      })(),
    ];

    await Promise.all(tasks);
    if (signal?.aborted) return [];

    // Deduplicate by provider + providerTrackId and rank by relevance + duration match
    const seen = new Set();
    const deduped = [];
    for (const c of results) {
      const k = `${c.provider}:${c.providerTrackId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const qScore = scoreCandidate(query, artistHint, durationMs, c.title, c.artist, c.durationMs, { album: c.album });
      const durDiffSec = durationMs > 10_000 && c.durationMs > 10_000 ? Math.abs(durationMs - c.durationMs) / 1000 : 999;
      deduped.push({
        ...c,
        _rank: qScore + (c.synced ? 20 : 0) + (durDiffSec <= 5 ? 25 : durDiffSec <= 15 ? 10 : 0),
        durationMatch: durDiffSec <= 10,
      });
    }
    deduped.sort((a, b) => b._rank - a._rank);
    return deduped.slice(0, 16).map(({ _rank, ...rest }) => rest);
  }

  async applyCandidateSelection(candidate, {
    recordingKey,
    title = '',
    artist = '',
    durationMs = 0,
    lang = null,
    persist = true,
    isStillCurrent = () => true,
  } = {}) {
    if (!candidate || !recordingKey) return { ok: false, error: 'invalid-selection' };
    const controller = new AbortController();
    const resolved = await this._resolveOverrideEntry(candidate, durationMs, controller.signal);
    if (!isStillCurrent()) return { ok: false, stale: true };
    if (!resolved || !resolved.rows?.length) {
      return { ok: false, error: 'lyric-unavailable' };
    }

    // Re-check caller validity immediately before persisting & publishing!
    if (!isStillCurrent()) return { ok: false, stale: true };

    // Persist override FIRST and fail closed if persistence throws or rejects!
    let persisted = false;
    if (persist && this.overrideStore) {
      try {
        const saved = this.overrideStore.set(recordingKey, {
          provider: candidate.provider,
          providerTrackId: candidate.providerTrackId,
          providerLyricId: resolved.providerLyricId || candidate.providerLyricId || '',
          keyword: candidate.keyword || `${candidate.artist || ''} - ${candidate.title || ''}`.trim(),
          title: candidate.title || title,
          artist: candidate.artist || artist,
          durationMs: candidate.durationMs || durationMs,
        });
        if (!saved) return { ok: false, error: 'save-failed' };
        persisted = true;
      } catch {
        return { ok: false, error: 'save-failed' };
      }
    }

    // Re-read the CURRENT selected language at commit time so a language switch made during download is preserved!
    const committedLang = LYRICS_LANGUAGES.includes(this.current.language)
      ? this.current.language
      : (LYRICS_LANGUAGES.includes(lang) ? lang : 'bilingual');

    this._abortActiveLookup();
    this.lookupSeq += 1;
    const translateJobId = ++this.translateSeq;

    const readyState = this._buildReadyState(resolved, {
      trackKey: recordingKey,
      title: title || candidate.title || '',
      artist: artist || candidate.artist || '',
      language: committedLang,
      manualOverride: persist === true && (!this.overrideStore || persisted),
      hasOverride: Boolean(this.overrideStore?.has?.(recordingKey) || (persist === true && !this.overrideStore)),
    });
    this.current = readyState;
    this._setCache(recordingKey, readyState);
    this._emit();
    const committedSnapshot = this.snapshot();
    // Translate in-place; if playback switches tracks while translating, still acknowledge the committed recording/revision!
    await this._ensureLanguageLoaded(translateJobId, committedLang);
    const sameCommitted = this.current.trackKey === recordingKey && this.current.lyricsRevision === readyState.lyricsRevision;
    return {
      ok: true,
      recordingKey,
      lyricsRevision: readyState.lyricsRevision,
      lyrics: sameCommitted ? this.snapshot() : committedSnapshot,
    };
  }

  // --- Translation Orchestration ---

  _targetForLanguage(lang, primaryLang) {
    if (lang === 'bilingual') return primaryLang === 'zh-CN' ? 'en' : 'zh-CN';
    if (['zh-CN', 'en', 'ja', 'ko'].includes(lang)) return lang;
    return null;
  }

  _buildReadyState(resolved, { trackKey, title, artist, language, manualOverride = false, hasOverride = manualOverride }) {
    const primaryLang = detectLyricsPrimaryLang(resolved.rows);
    const translations = {};
    const hasNativeZh = Object.keys(resolved.nativeZh || {}).length > 0;
    const hasRomaji = Object.keys(resolved.romaji || {}).length > 0;
    if (hasNativeZh) translations['zh-CN'] = resolved.nativeZh;
    if (hasRomaji) translations.romaji = resolved.romaji;
    this.lyricsRevision += 1;
    return {
      status: 'ready',
      trackKey,
      title,
      artist,
      synced: resolved.synced === true,
      isWordTimed: resolved.isWordTimed === true,
      provider: resolved.provider || '',
      manualOverride,
      hasOverride: Boolean(hasOverride || manualOverride),
      lyricsRevision: this.lyricsRevision,
      language,
      primaryLang,
      translating: false,
      hasNativeZh,
      hasRomaji,
      rows: resolved.rows,
      translations,
      error: '',
    };
  }

  async _ensureLanguageLoaded(tSeq, lang) {
    if (tSeq !== this.translateSeq) return;
    if (this.current.status !== 'ready' || !this.current.rows.length) return;
    const target = this._targetForLanguage(lang, this.current.primaryLang);
    if (!target) return;
    // Skip only when primaryLang is confidently the same language as target (never skip fr/es/de/id/und -> en!)
    if (target === this.current.primaryLang && this.current.primaryLang !== 'und' && lang !== 'bilingual') return;

    const existingMap = this.current.translations[target] || {};
    const translatableRows = this.current.rows.filter(r => r.original && !CREDIT_LINE_RE.test(r.original));
    const missingRows = translatableRows.filter(r => !existingMap[r.id]);
    // Translate EVERY missing non-credit row while preserving every existing native translation by row ID!
    if (!missingRows.length) return;
    if (!this.translateService) return;

    const expectedTrackKey = this.current.trackKey;
    const expectedRevision = this.current.lyricsRevision;
    this.current = { ...this.current, translating: true };
    this._emit();

    const texts = missingRows.map(r => r.original);
    try {
      const map = await this.translateService.translateLinesBatch(texts, {
        target,
        sourceHint: this.current.primaryLang === 'und' ? '' : this.current.primaryLang,
        isCancelled: () => tSeq !== this.translateSeq || this.current.trackKey !== expectedTrackKey || this.current.lyricsRevision !== expectedRevision,
      });
      if (tSeq !== this.translateSeq || this.current.trackKey !== expectedTrackKey || this.current.lyricsRevision !== expectedRevision) return;
      const byId = { ...existingMap };
      for (const row of missingRows) {
        const tr = map.get(row.original);
        if (tr) byId[row.id] = tr;
      }
      const nextTranslations = { ...this.current.translations, [target]: byId };
      this.current = { ...this.current, translations: nextTranslations, translating: false };
      const cached = this._getCache(this.current.trackKey);
      if (cached && cached.lyricsRevision === expectedRevision) cached.translations = nextTranslations;
      this._emit();
    } catch {
      if (tSeq !== this.translateSeq || this.current.trackKey !== expectedTrackKey) return;
      this.current = { ...this.current, translating: false };
      this._emit();
    }
  }

  async setLanguage(lang) {
    const normalized = LYRICS_LANGUAGES.includes(lang) ? lang : 'bilingual';
    if (this.current.language === normalized && !this.current.translating) {
      await this._ensureLanguageLoaded(this.translateSeq, normalized);
      return this.snapshot();
    }
    // IMPORTANT: Do NOT touch lookupSeq here — changing language while a track is loading
    // must let the in-flight lookup finish and then translate into the newly selected language!
    this.current = { ...this.current, language: normalized };
    this._emit();
    const tSeq = ++this.translateSeq;
    await this._ensureLanguageLoaded(tSeq, normalized);
    return this.snapshot();
  }

  async syncForMedia(media, lang = this.current.language) {
    const normalizedLang = LYRICS_LANGUAGES.includes(lang) ? lang : 'bilingual';
    const title = typeof media?.title === 'string' ? media.title.trim() : '';
    const artist = typeof media?.artist === 'string' ? media.artist.trim() : '';
    const album = typeof media?.album === 'string' ? media.album.trim() : '';
    const appId = typeof media?.appId === 'string' ? media.appId.trim() : (typeof media?.appName === 'string' ? media.appName.trim() : '');
    const durationMs = Number(media?.durationMs) || 0;

    if (!media?.active || !title) {
      if (this.current.status !== 'idle' || this.current.trackKey !== '') {
        this._abortActiveLookup();
        this.lookupSeq += 1;
        this.translateSeq += 1;
        this.lyricsRevision += 1;
        this.current = {
          status: 'idle',
          trackKey: '',
          title: '',
          artist: '',
          synced: false,
          isWordTimed: false,
          provider: '',
          manualOverride: false,
          hasOverride: false,
          lyricsRevision: this.lyricsRevision,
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

    const trackKey = typeof media?.recordingKey === 'string' && media.recordingKey
      ? media.recordingKey
      : `${title}||${artist}`;
    const now = Date.now();
    const metadataUpgraded = this.current.status === 'not-found' && (
      (durationMs > 10_000 && !(this.current._resolvedDurationMs > 10_000)) ||
      (album && !this.current._resolvedAlbum)
    );
    const notFoundExpired = this.current.status === 'not-found' && this.current._expiresAt && now >= this.current._expiresAt;
    if (trackKey === this.current.trackKey && (
      this.current.status === 'loading' ||
      this.current.status === 'ready' ||
      (this.current.status === 'not-found' && !metadataUpgraded && !notFoundExpired)
    )) {
      if (normalizedLang !== this.current.language) {
        return this.setLanguage(normalizedLang);
      }
      return this.snapshot();
    }

    this._abortActiveLookup();
    const myLookupSeq = ++this.lookupSeq;
    const myTranslateSeq = ++this.translateSeq;

    const cached = this._getCache(trackKey);
    const hasStoredOverride = Boolean(this.overrideStore?.has?.(trackKey));
    const overrideFallbackExpired = Boolean(cached?._overridePendingRetry && cached?._expiresAt && now >= cached._expiresAt);
    const cacheValid = cached && !overrideFallbackExpired && (
      (cached.status === 'ready' && (!hasStoredOverride || cached.manualOverride === true || cached._overridePendingRetry)) ||
      ((!cached._expiresAt || now < cached._expiresAt) && !(durationMs > 10_000 && !(cached._resolvedDurationMs > 10_000)) && !(album && !cached._resolvedAlbum))
    );
    if (cacheValid) {
      this.current = { ...cached, hasOverride: hasStoredOverride || cached.manualOverride === true, language: normalizedLang, translating: false };
      this._emit();
      await this._ensureLanguageLoaded(myTranslateSeq, this.current.language);
      return this.snapshot();
    }

    const controller = new AbortController();
    this.activeLookupAbort = controller;

    this.current = {
      status: 'loading',
      trackKey,
      title,
      artist,
      synced: false,
      isWordTimed: false,
      provider: '',
      manualOverride: false,
      hasOverride: hasStoredOverride,
      lyricsRevision: this.lyricsRevision,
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

    let resolved = null;
    let manualOverride = false;
    let overrideFailedFallback = false;

    // 1. Check persisted per-recording manual override first
    const overrideEntry = this.overrideStore?.get?.(trackKey) || null;
    if (overrideEntry) {
      resolved = await this._resolveOverrideEntry(overrideEntry, durationMs, controller.signal);
      if (resolved?.rows?.length) manualOverride = true;
      else overrideFailedFallback = true;
    }

    // 2. Otherwise run automatic universal multilingual resolution
    if (!resolved && !controller.signal.aborted && myLookupSeq === this.lookupSeq) {
      resolved = await this._resolveTrack(title, artist, album, durationMs, appId, controller.signal);
    }

    if (this.activeLookupAbort === controller) this.activeLookupAbort = null;
    if (myLookupSeq !== this.lookupSeq) return this.snapshot();

    // Respect any language change the user made while lookup was in-flight!
    const effectiveLang = LYRICS_LANGUAGES.includes(this.current.language) ? this.current.language : normalizedLang;

    if (!resolved || resolved._networkError || !resolved.rows?.length) {
      const isNetErr = Boolean(resolved?._networkError);
      this.lyricsRevision += 1;
      const notFound = {
        status: isNetErr ? 'error' : 'not-found',
        trackKey,
        title,
        artist,
        synced: false,
        isWordTimed: false,
        provider: '',
        manualOverride: false,
        hasOverride: Boolean(overrideEntry || this.overrideStore?.has?.(trackKey)),
        lyricsRevision: this.lyricsRevision,
        language: effectiveLang,
        primaryLang: 'en',
        translating: false,
        hasNativeZh: false,
        hasRomaji: false,
        rows: [],
        translations: {},
        error: isNetErr ? '网络波动，稍后自动重试歌词' : '暂未找到该曲目的同步歌词',
        _expiresAt: isNetErr ? 0 : Date.now() + NOT_FOUND_TTL_MS,
        _resolvedDurationMs: durationMs,
        _resolvedAlbum: album,
      };
      this.current = notFound;
      if (!isNetErr) this._setCache(trackKey, notFound);
      this._emit();
      return this.snapshot();
    }

    const readyState = this._buildReadyState(resolved, {
      trackKey,
      title,
      artist,
      language: effectiveLang,
      manualOverride,
      hasOverride: Boolean(overrideEntry || manualOverride || this.overrideStore?.has?.(trackKey)),
    });
    if (overrideFailedFallback) {
      readyState._overridePendingRetry = true;
      readyState._expiresAt = Date.now() + OVERRIDE_FALLBACK_RETRY_MS;
    }
    this.current = readyState;
    this._setCache(trackKey, readyState);
    this._emit();
    await this._ensureLanguageLoaded(this.translateSeq, effectiveLang);
    return this.snapshot();
  }
}

module.exports = {
  LyricsService,
  LYRICS_LANGUAGES,
  parseLrc,
  parseYrc,
  decryptKrc,
  parseKrc,
  KRC_XOR_KEY: KUGOU_KRC_XOR_KEY,
  buildTimedTokens,
  enrichRowTimings,
  parsePlainLyrics,
  alignAuxTrack,
  parseMediaTrack,
  foldHan,
  normalizeMatchText,
  foldMatchText,
  cleanQueryTitle,
  cleanQueryArtist,
  evaluateCandidate,
  scoreCandidate,
  detectLyricsPrimaryLang,
  findActiveLineIndex,
  demoLyrics,
};
