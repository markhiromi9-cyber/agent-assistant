'use strict';

// Fast, zero-API-key universal multilingual translation service (auto-detect -> CN/EN/JA/KO).
// Uses Electron's net.fetch when available (honoring OS proxy settings) with automatic
// Google Translate (gtx, 130+ languages) -> MyMemory failover and an in-memory LRU cache.

const MAX_INPUT_CHARS = 2000;
const MAX_CACHE_ENTRIES = 500;
const MYMEMORY_CHUNK_BYTES = 450;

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

function detectSourceLanguage(text) {
  const raw = String(text || '').trim();
  if (!raw) return 'en';
  const kana = (raw.match(/[\u3040-\u30ff]/g) || []).length;
  const hangul = (raw.match(/[\uac00-\ud7af]/g) || []).length;
  const cjk = (raw.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
  const cyrillic = (raw.match(/[\u0400-\u04ff]/g) || []).length;
  const arabic = (raw.match(/[\u0600-\u06ff]/g) || []).length;
  const thai = (raw.match(/[\u0e00-\u0e7f]/g) || []).length;
  const greek = (raw.match(/[\u0370-\u03ff]/g) || []).length;
  const hebrew = (raw.match(/[\u0590-\u05ff]/g) || []).length;
  const devanagari = (raw.match(/[\u0900-\u097f]/g) || []).length;
  const latin = (raw.match(/[A-Za-z\u00c0-\u024f\u1e00-\u1eff]/g) || []).length;

  if (kana >= 2) return 'ja';
  if (hangul >= 2) return 'ko';
  if (cyrillic >= 3 && cyrillic >= latin * 0.4) return 'ru';
  if (arabic >= 3 && arabic >= latin * 0.4) return 'ar';
  if (thai >= 3 && thai >= latin * 0.4) return 'th';
  if (greek >= 3 && greek >= latin * 0.4) return 'el';
  if (hebrew >= 3 && hebrew >= latin * 0.4) return 'he';
  if (devanagari >= 3 && devanagari >= latin * 0.4) return 'hi';
  if (cjk > 0 && (cjk >= latin * 0.35 || (cjk >= 3 && cjk / Math.max(1, raw.length) >= 0.15))) return 'zh-CN';

  // Distinguish common Latin-script languages so MyMemory fallback uses an accurate source code
  if (/[ăâđêôơưĂÂĐÊÔƠƯ]|[àáạảãầấậẩẫằắặẳẵèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/i.test(raw) && /[đơưăạặệọợụự]/i.test(raw)) return 'vi';
  const lower = raw.toLowerCase();
  const frHints = (lower.match(/(?:[àâæçéèêëîïôœùûüÿ]|\b(?:je|tu|il|elle|nous|vous|les|des|une|dans|pour|avec|toujours|jamais|tout|rien|cette|mon|ton|son|mes|tes|ses|mais|pas|qui|que|sur|sous)\b|(?:^|[\s])[ldjmtscn]['’])/g) || []).length;
  const deHints = (lower.match(/(?:[äöüß]|\b(?:ich|du|wir|ihr|und|nicht|ein|eine|der|die|das|den|dem|mit|für|von|auf|immer|noch|auch|nur)\b)/g) || []).length;
  const esHints = (lower.match(/(?:[ñ¿¡áíóú]|\b(?:que|los|las|una|por|para|con|como|pero|más|todo|siempre|nunca|mi|tu|su|sin|cuando|donde|corazón|amor)\b)/g) || []).length;
  const ptHints = (lower.match(/(?:[ãõç]|\b(?:não|você|para|com|como|mais|tudo|sempre|nunca|meu|minha|seu|sua|quando|onde|coração)\b)/g) || []).length;
  const itHints = (lower.match(/\b(?:che|non|per|con|una|sono|sei|tutto|sempre|mai|mio|mia|tuo|tua|quando|dove|cuore|amore|senza|ancora|questa|questo)\b/g) || []).length;

  const scores = [
    ['fr', frHints],
    ['de', deHints],
    ['es', esHints],
    ['pt', ptHints],
    ['it', itHints],
  ].sort((a, b) => b[1] - a[1]);
  if (scores[0][1] >= 2 && scores[0][1] > scores[1][1]) return scores[0][0];
  return 'en';
}

function detectDirection(text, preference = 'auto', sourceHint = '') {
  const raw = String(text || '').trim();
  const validHint = typeof sourceHint === 'string' && /^[a-z]{2}(?:-[A-Z]{2})?$/.test(sourceHint.trim()) && sourceHint !== 'und'
    ? sourceHint.trim()
    : '';
  const guessedSource = validHint || detectSourceLanguage(raw);
  const isMostlyChinese = guessedSource === 'zh-CN';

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
    directionLabel: `${formatLangTag(guessedSource)} → 中文`,
  };
}

function formatLangTag(code) {
  const s = String(code || '').toLowerCase();
  if (s.startsWith('zh')) return '中文';
  if (s === 'en') return 'EN';
  if (s === 'ja') return '日本語';
  if (s === 'ko') return '한국어';
  if (s && s !== 'auto' && s !== 'und') return s.toUpperCase();
  return 'AUTO';
}

function formatDirectionLabel(detectedSource, targetLang) {
  return `${formatLangTag(detectedSource)} → ${formatLangTag(targetLang)}`;
}

// Split text safely on Unicode code points within a UTF-8 byte budget for MyMemory.
function splitUtf8Chunks(text, maxBytes = MYMEMORY_CHUNK_BYTES) {
  const chunks = [];
  let cur = '';
  let curBytes = 0;
  for (const cp of String(text || '')) {
    const b = Buffer.byteLength(cp, 'utf8');
    if (cur && curBytes + b > maxBytes) {
      chunks.push(cur);
      cur = cp;
      curBytes = b;
    } else {
      cur += cp;
      curBytes += b;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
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

  async _translateMyMemorySingle(text, sourceLang, targetLang) {
    const pair = `${sourceLang}|${targetLang}`;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(pair)}`;
    const data = await fetchJson(this._fetch(), url, this.timeoutMs);
    const translated = typeof data?.responseData?.translatedText === 'string'
      ? data.responseData.translatedText.trim()
      : '';
    if (!translated || Number(data?.responseStatus) >= 400) {
      throw new Error('empty-mymemory-translation');
    }
    return translated;
  }

  async _translateMyMemory(text, sourceLang, targetLang, isCancelled = () => false) {
    const effectiveSource = sourceLang === targetLang ? (targetLang === 'en' ? 'fr' : 'en') : sourceLang;
    const parts = splitUtf8Chunks(text, MYMEMORY_CHUNK_BYTES);
    const out = [];
    for (const part of parts) {
      if (isCancelled()) throw new Error('cancelled');
      out.push(await this._translateMyMemorySingle(part, effectiveSource, targetLang));
    }
    return { translatedText: out.join(' '), detectedSource: effectiveSource, provider: 'mymemory' };
  }

  async translate(rawText, { target = 'auto', sourceHint = '', isCancelled = () => false } = {}) {
    const text = String(rawText || '').trim().slice(0, MAX_INPUT_CHARS);
    if (!text) {
      return { ok: false, error: '没有可翻译的文本', sourceText: '', translatedText: '' };
    }
    const dir = detectDirection(text, target, sourceHint);
    const srcScope = sourceHint || 'auto';
    const cacheKey = `${dir.targetLang}::${srcScope}::${text}`;
    const cached = this._getCache(cacheKey);
    if (cached) return { ...cached, cached: true, elapsedMs: 0 };

    const started = Date.now();
    let result = null;
    try {
      if (isCancelled()) return { ok: false, cancelled: true, sourceText: text, translatedText: '' };
      result = await this._translateGoogle(text, dir.sourceLang, dir.targetLang);
    } catch {
      if (isCancelled()) return { ok: false, cancelled: true, sourceText: text, translatedText: '' };
      try {
        result = await this._translateMyMemory(text, dir.myMemorySource, dir.targetLang, isCancelled);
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
  async translateLinesBatch(lines, { target = 'zh-CN', sourceHint = '', isCancelled = () => false } = {}) {
    const out = new Map();
    if (!Array.isArray(lines) || !lines.length) return out;
    const normalizedTarget = ['zh-CN', 'en', 'ja', 'ko'].includes(target) ? target : 'zh-CN';
    const srcScope = typeof sourceHint === 'string' && sourceHint && sourceHint !== 'und' ? sourceHint : 'auto';
    const unique = [];
    const seen = new Set();
    for (const raw of lines) {
      const s = String(raw || '').trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      const cached = this._getCache(`${normalizedTarget}::${srcScope}::${s}`);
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
            this._setCache(`${normalizedTarget}::${srcScope}::${orig}`, {
              ok: true,
              sourceText: orig,
              translatedText: tr,
              sourceLang: res.detectedSource || srcScope,
              targetLang: normalizedTarget,
              directionLabel: formatDirectionLabel(res.detectedSource || srcScope, normalizedTarget),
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
          const single = await this.translate(orig, { target: normalizedTarget, sourceHint: srcScope === 'auto' ? '' : srcScope, isCancelled });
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
  detectSourceLanguage,
  detectDirection,
  formatDirectionLabel,
};
