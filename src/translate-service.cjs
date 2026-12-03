'use strict';

// Fast, zero-API-key bidirectional translation service (CN <-> EN + auto-detect).
// Uses Electron's net.fetch when available (honoring OS proxy settings) with automatic
// Google Translate (gtx) -> MyMemory failover and an in-memory LRU cache.

const MAX_INPUT_CHARS = 2000;
const MAX_CACHE_ENTRIES = 40;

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
  const cjkCount = (raw.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
  const latinCount = (raw.match(/[A-Za-z]/g) || []).length;
  const isMostlyChinese = cjkCount > 0 && (cjkCount >= latinCount * 0.35 || (cjkCount >= 3 && cjkCount / Math.max(1, raw.length) >= 0.15));

  if (preference === 'zh' || preference === 'zh-CN') {
    return {
      sourceLang: isMostlyChinese ? 'zh-CN' : 'auto',
      myMemorySource: isMostlyChinese ? 'zh-CN' : 'en',
      targetLang: 'zh-CN',
      directionLabel: '→ 中文',
    };
  }
  if (preference === 'en') {
    return {
      sourceLang: isMostlyChinese ? 'zh-CN' : 'auto',
      myMemorySource: isMostlyChinese ? 'zh-CN' : 'auto',
      targetLang: 'en',
      directionLabel: '→ EN',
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
    myMemorySource: 'en',
    targetLang: 'zh-CN',
    directionLabel: 'EN → 中文',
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
  const tgtTag = tgt.startsWith('zh') ? '中文' : tgt === 'en' ? 'EN' : tgt.toUpperCase();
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
}

module.exports = {
  TranslateService,
  detectDirection,
  formatDirectionLabel,
};
