'use strict';

// Fast, zero-API-key bidirectional translation service (CN <-> EN + auto-detect).
// Uses Electron's net.fetch when available (honoring OS proxy settings) with automatic
// Google Translate (gtx) -> MyMemory failover and an in-memory LRU cache.

const MAX_INPUT_CHARS = 2000;
const MAX_CACHE_ENTRIES = 400;

function defaultFetchImpl() {
  try {
    const electron = require('electron');
    if (electron?.net && typeof electron.net.fetch === 'function') {
      return (url, opts) => electron.net.fetch(url, opts);
    }
  } catch {}
  return (url, opts) => globalThis.fetch(url, opts);
}

async function fetchJson(fetchFn, url, timeoutMs = 5500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchFn(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json, text/plain, */*',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function detectDirection(text, preference = 'auto') {
  const raw = String(text || '').trim();
  const kanaCount = (raw.match(/[\u3040-\u30ff]/g) || []).length;
  const hangulCount = (raw.match(/[\uac00-\ud7af]/g) || []).length;
  const cjkCount = (raw.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
  const latinCount = (raw.match(/[A-Za-z]/g) || []).length;
  const isJapanese = kanaCount >= 2;
  const isKorean = hangulCount >= 2;
  const isMostlyChinese = !isJapanese && !isKorean && cjkCount > 0 && (cjkCount >= latinCount * 0.35 || (cjkCount >= 3 && cjkCount / Math.max(1, raw.length) >= 0.15));
  const guessedSource = isJapanese ? 'ja' : isKorean ? 'ko' : isMostlyChinese ? 'zh-CN' : 'en';

  if (preference === 'zh' || preference === 'zh-CN') {
    return {
      sourceLang: isMostlyChinese ? 'zh-CN' : 'auto',
      myMemorySource: guessedSource,
      targetLang: 'zh-CN',
      directionLabel: '→ 中文',
    };
  }
  if (preference === 'en') {
    return {
      sourceLang: isMostlyChinese ? 'zh-CN' : 'auto',
      myMemorySource: guessedSource,
      targetLang: 'en',
      directionLabel: '→ EN',
    };
  }
  if (preference === 'ja') {
    return {
      sourceLang: 'auto',
      myMemorySource: guessedSource,
      targetLang: 'ja',
      directionLabel: '→ 日本語',
    };
  }
  if (preference === 'ko') {
    return {
      sourceLang: 'auto',
      myMemorySource: guessedSource,
      targetLang: 'ko',
      directionLabel: '→ 한국어',
    };
  }
  if (isMostlyChinese) {
    return {
      sourceLang: 'zh-CN',
      myMemorySource: 'zh-CN',
      targetLang: 'en',
      directionLabel: '中文 → EN',
    };
  }
  return {
    sourceLang: 'auto',
    myMemorySource: guessedSource,
    targetLang: 'zh-CN',
    directionLabel: `${guessedSource === 'ja' ? '日本語' : guessedSource === 'ko' ? '한국어' : 'EN'} → 中文`,
  };
}

function formatDirectionLabel(detectedSource, targetLang) {
  const src = String(detectedSource || '').toLowerCase();
  const tgt = String(targetLang || '').toLowerCase();
  const srcTag = src.startsWith('zh') ? '中文'
    : src === 'en' ? 'EN'
      : src === 'ja' ? '日本語'
        : src === 'ko' ? '한국어'
          : src && src !== 'auto' ? src.toUpperCase() : 'AUTO';
  const tgtTag = tgt.startsWith('zh') ? '中文'
    : tgt === 'en' ? 'EN'
      : tgt === 'ja' ? '日本語'
        : tgt === 'ko' ? '한국어'
          : tgt.toUpperCase();
  return `${srcTag} → ${tgtTag}`;
}

class TranslateService {
  constructor({ fetchImpl = null, timeoutMs = 5500 } = {}) {
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.timeoutMs = timeoutMs;
    this.cache = new Map();
  }

  _fetch() {
    return this.fetchImpl || defaultFetchImpl();
  }

  _getCache(key) {
    if (!this.cache.has(key)) return null;
    const val = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, val);
    return val;
  }

  _setCache(key, value) {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, value);
    if (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      this.cache.delete(oldest);
    }
  }

  async _translateGoogle(text, sourceLang, targetLang) {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;
    const data = await fetchJson(this._fetch(), url, this.timeoutMs);
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      throw new Error('unexpected-google-payload');
    }
    const translated = data[0]
      .filter(seg => Array.isArray(seg) && typeof seg[0] === 'string')
      .map(seg => seg[0])
      .join('')
      .trim();
    if (!translated) throw new Error('empty-google-translation');
    const detected = typeof data[2] === 'string' && data[2] ? data[2] : sourceLang;
    return { translatedText: translated, detectedSource: detected, provider: 'google' };
  }

  async _translateMyMemory(text, sourceLang, targetLang) {
    const sample = text.slice(0, 480);
    const pair = `${sourceLang}|${targetLang}`;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(sample)}&langpair=${encodeURIComponent(pair)}`;
    const data = await fetchJson(this._fetch(), url, this.timeoutMs);
    const translated = typeof data?.responseData?.translatedText === 'string'
      ? data.responseData.translatedText.trim()
      : '';
    if (!translated || Number(data?.responseStatus) >= 400) {
      throw new Error('empty-mymemory-translation');
    }
    return { translatedText: translated, detectedSource: sourceLang, provider: 'mymemory' };
  }

  async translate(rawText, { target = 'auto' } = {}) {
    const text = String(rawText || '').trim().slice(0, MAX_INPUT_CHARS);
    if (!text) {
      return { ok: false, error: '没有可翻译的文本', sourceText: '', translatedText: '' };
    }
    const dir = detectDirection(text, target);
    const cacheKey = `${dir.targetLang}::${text}`;
    const cached = this._getCache(cacheKey);
    if (cached) return { ...cached, cached: true, elapsedMs: 0 };

    const started = Date.now();
    let result = null;
    try {
      result = await this._translateGoogle(text, dir.sourceLang, dir.targetLang);
    } catch {
      try {
        result = await this._translateMyMemory(text, dir.myMemorySource, dir.targetLang);
      } catch {
        return {
          ok: false,
          error: '翻译服务暂不可用，请检查网络后重试',
          sourceText: text,
          translatedText: '',
        };
      }
    }

    const output = {
      ok: true,
      sourceText: text,
      translatedText: result.translatedText,
      sourceLang: result.detectedSource || dir.sourceLang,
      targetLang: dir.targetLang,
      directionLabel: formatDirectionLabel(result.detectedSource || dir.sourceLang, dir.targetLang),
      provider: result.provider,
      cached: false,
      elapsedMs: Date.now() - started,
    };
    this._setCache(cacheKey, output);
    return output;
  }

  // Batch-translate lyric lines cleanly while preserving 1-to-1 line alignment.
  // Deduplicates repeated choruses, chunks safely within URL query limits, caches each
  // line individually, and retries unmatched rows individually if a batch merges/splits.
  async translateLinesBatch(lines, { target = 'zh-CN', isCancelled = () => false } = {}) {
    const out = new Map();
    if (!Array.isArray(lines) || !lines.length) return out;
    const normalizedTarget = ['zh-CN', 'en', 'ja', 'ko'].includes(target) ? target : 'zh-CN';
    const unique = [];
    const seen = new Set();
    for (const raw of lines) {
      const s = String(raw || '').trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      const cached = this._getCache(`${normalizedTarget}::${s}`);
      if (cached?.translatedText) {
        out.set(s, cached.translatedText);
      } else {
        unique.push(s);
      }
    }
    if (!unique.length) return out;

    // Pack into chunks keeping encoded URL well below 1400 chars
    const chunks = [];
    let current = [];
    let currentLen = 0;
    for (const line of unique) {
      const est = encodeURIComponent(line).length + 6;
      if (current.length >= 14 || (current.length > 0 && currentLen + est > 950)) {
        chunks.push(current);
        current = [];
        currentLen = 0;
      }
      current.push(line);
      currentLen += est;
    }
    if (current.length) chunks.push(current);

    for (const chunk of chunks) {
      if (isCancelled()) return out;
      const joined = chunk.join('\n');
      let matched = false;
      try {
        const res = await this._translateGoogle(joined, 'auto', normalizedTarget);
        const split = res.translatedText.split(/\r?\n/).map(s => s.trim());
        if (split.length === chunk.length && split.every(Boolean)) {
          for (let i = 0; i < chunk.length; i++) {
            const orig = chunk[i];
            const tr = split[i];
            out.set(orig, tr);
            this._setCache(`${normalizedTarget}::${orig}`, {
              ok: true,
              sourceText: orig,
              translatedText: tr,
              sourceLang: res.detectedSource || 'auto',
              targetLang: normalizedTarget,
              directionLabel: formatDirectionLabel(res.detectedSource || 'auto', normalizedTarget),
              provider: 'google',
              cached: false,
              elapsedMs: 0,
            });
          }
          matched = true;
        }
      } catch {}

      if (!matched) {
        for (const orig of chunk) {
          if (isCancelled()) return out;
          const single = await this.translate(orig, { target: normalizedTarget });
          if (single.ok && single.translatedText) {
            out.set(orig, single.translatedText);
          }
        }
      }
    }
    return out;
  }
}

module.exports = {
  TranslateService,
  detectDirection,
  formatDirectionLabel,
};
