'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { OcrService, cleanOcrLine, cleanOcrText, demoOcr } = require('../src/ocr-service.cjs');
const { TranslateService, detectDirection, formatDirectionLabel } = require('../src/translate-service.cjs');
const { sanitize } = require('../src/settings.cjs');

test('cleanOcrText collapses redundant Windows OCR CJK spacing while preserving English words', () => {
  assert.equal(cleanOcrLine('今 日 敲 码 3,840 次 · 峰 值 216 KPM'), '今日敲码 3,840 次·峰值 216 KPM');
  assert.equal(cleanOcrLine('你 好 ， 世 界 ！'), '你好，世界！');
  assert.equal(cleanOcrLine('npm run test && npm run smoke'), 'npm run test && npm run smoke');
  assert.equal(
    cleanOcrText(['截 图 取 字', '  ', 'Hello world!']),
    '截图取字\nHello world!',
  );
  assert.equal(demoOcr().available, true);
});

test('detectDirection and formatDirectionLabel choose smart CN <-> EN pairs', () => {
  const enDir = detectDirection('Hello desktop companion!');
  assert.equal(enDir.targetLang, 'zh-CN');
  assert.equal(enDir.directionLabel, 'EN → 中文');

  const zhDir = detectDirection('剪贴板历史管家与敲码节奏统计');
  assert.equal(zhDir.sourceLang, 'zh-CN');
  assert.equal(zhDir.targetLang, 'en');
  assert.equal(zhDir.directionLabel, '中文 → EN');

  assert.equal(detectDirection('Hello', 'en').targetLang, 'en');
  assert.equal(detectDirection('你好', 'zh-CN').targetLang, 'zh-CN');
  assert.equal(formatDirectionLabel('ja', 'zh-CN'), '日本語 → 中文');
  assert.equal(formatDirectionLabel('en', 'zh-CN'), 'EN → 中文');
});

test('TranslateService uses Google primary, fails over to MyMemory, caches results, and handles offline errors', async () => {
  let calls = 0;
  const okSvc = new TranslateService({
    fetchImpl: async url => {
      calls++;
      assert.ok(url.includes('translate.googleapis.com'));
      return {
        ok: true,
        status: 200,
        json: async () => [[['你好，世界！', 'Hello, world!']], null, 'en'],
      };
    },
  });

  const first = await okSvc.translate('Hello, world!');
  assert.equal(first.ok, true);
  assert.equal(first.translatedText, '你好，世界！');
  assert.equal(first.provider, 'google');
  assert.equal(first.directionLabel, 'EN → 中文');
  assert.equal(first.cached, false);

  // Second call hits LRU cache without extra network call
  const second = await okSvc.translate('Hello, world!');
  assert.equal(second.ok, true);
  assert.equal(second.cached, true);
  assert.equal(calls, 1);

  // Failover to MyMemory when Google fails
  const fallbackSvc = new TranslateService({
    fetchImpl: async url => {
      if (url.includes('translate.googleapis.com')) throw new Error('blocked');
      assert.ok(url.includes('api.mymemory.translated.net'));
      return {
        ok: true,
        status: 200,
        json: async () => ({ responseStatus: 200, responseData: { translatedText: 'Desktop companion' } }),
      };
    },
  });
  const fb = await fallbackSvc.translate('桌面伴侣');
  assert.equal(fb.ok, true);
  assert.equal(fb.provider, 'mymemory');
  assert.equal(fb.translatedText, 'Desktop companion');
  assert.equal(fb.directionLabel, '中文 → EN');

  // Offline handling
  const offlineSvc = new TranslateService({
    fetchImpl: async () => { throw new Error('offline'); },
  });
  const failed = await offlineSvc.translate('test');
  assert.equal(failed.ok, false);
  assert.ok(failed.error.length > 0);
});

test('OcrService recognizes text via Windows native OCR and rejects missing files cleanly', async () => {
  const nonWin = new OcrService({ platform: 'linux' });
  const infoNonWin = await nonWin.getInfo();
  assert.equal(infoNonWin.available, false);
  nonWin.close();

  const ocr = new OcrService();
  try {
    const missing = await ocr.recognizeFile(path.resolve('nonexistent-file-12345.png'));
    assert.equal(missing.ok, false);
    assert.equal(missing.error, 'file-missing');

    if (process.platform === 'win32') {
      const info = await ocr.getInfo();
      assert.equal(info.ok, true);
      assert.equal(info.available, true);
      assert.ok(info.languages.length >= 1, `Expected at least 1 OCR language, got ${JSON.stringify(info)}`);

      const sample = path.resolve(__dirname, '..', 'docs', 'screenshots', 'widget-clipboard.png');
      const res = await ocr.recognizeFile(sample, { rect: { rx: 0.14, ry: 0.22, rw: 0.72, rh: 0.20 } });
      assert.equal(res.ok, true);
      assert.ok(res.text.toLowerCase().includes('npm') || res.text.toLowerCase().includes('github'), `Unexpected OCR output: ${res.text}`);
    }
  } finally {
    ocr.close();
  }
});

test('settings persist ocrAutoTranslate toggle with false default', () => {
  assert.equal(sanitize({}).ocrAutoTranslate, false);
  assert.equal(sanitize({ ocrAutoTranslate: true }).ocrAutoTranslate, true);
  assert.equal(sanitize({ ocrAutoTranslate: 'yes' }).ocrAutoTranslate, false);
});
