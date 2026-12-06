'use strict';

const $ = id => document.getElementById(id);
const i18n = window.MaidI18n;
const t = (source, params = {}) => i18n ? i18n.t(source, params) : String(source ?? '').replace(/\{(\w+)\}/g, (m, k) => Object.hasOwn(params, k) ? params[k] : m);
const reducedMotionQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const PUNCT_RE = /[，,。！？!?;；、…·~—\-]/;

let current = null;
let lastCharacterUrl = '';
let lastLocale = '';
let lastOffsetMs = 0;
let lastOffsetRev = -1;
let lastLyricsRev = -1;

const spectrumState = {
  target: new Float32Array(12),
  display: new Float32Array(12),
  hasBands: false,
  lastPacketAt: 0,
  lastFrameAt: 0,
};

const clock = window.MaidLyricsClock.createLyricsClock();
const stageState = {
  lineContentSig: '',
  activeIdx: -99,
  plainListKey: '',
  tokens: [],
  rafId: null,
};

function splitUnits(text) {
  const str = String(text || '').replace(/\s+/g, ' ').trim();
  if (!str) return [];
  const out = [];
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (CJK_RE.test(ch)) {
      let unit = ch;
      i++;
      while (i < str.length && (/[，,。！？!?;；、…·~》」』”’)\]]/.test(str[i]) || str[i] === ' ')) {
        unit += str[i];
        i++;
      }
      out.push(unit);
    } else if (/\s/.test(ch)) {
      if (out.length) out[out.length - 1] += ' ';
      i++;
    } else {
      let word = '';
      while (i < str.length && !/\s/.test(str[i]) && !CJK_RE.test(str[i])) {
        word += str[i];
        i++;
      }
      if (i < str.length && str[i] === ' ') {
        word += ' ';
        i++;
      }
      if (word.length > 14) {
        for (let k = 0; k < word.length; k += 7) out.push(word.slice(k, k + 7));
      } else if (word) {
        out.push(word);
      }
    }
  }
  return out;
}

function buildTokens(text, startMs, endMs) {
  const units = splitUnits(text);
  if (!units.length) return [];
  const start = Math.max(0, Number(startMs) || 0);
  const totalDur = Math.max(450, (Number(endMs) || (start + 3200)) - start);
  const weights = units.map(u => {
    const trimmed = u.trim();
    if (!trimmed) return 0.3;
    let w = CJK_RE.test(trimmed[0]) ? 1.15 : Math.max(0.75, Math.min(3.4, trimmed.length * 0.42));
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

function visualWeight(text) {
  let w = 0;
  for (const ch of String(text || '')) w += CJK_RE.test(ch) ? 2 : 1;
  return w;
}

function binarySearchLine(rows, posMs) {
  if (!Array.isArray(rows) || !rows.length || !Number.isFinite(posMs) || posMs < 0) return -1;
  const target = posMs + 140;
  let lo = 0, hi = rows.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const tMs = Number(rows[mid].timeMs);
    if (tMs >= 0 && tMs <= target) { ans = mid; lo = mid + 1; }
    else if (tMs < 0) { lo = mid + 1; }
    else { hi = mid - 1; }
  }
  return ans;
}

function lineDisplay(lyrics, row) {
  if (!row) return { main: '', sub: '' };
  const lang = lyrics?.language || 'bilingual';
  const primary = lyrics?.primaryLang || 'en';
  const tr = lyrics?.translations || {};
  const orig = row.original || '';
  if (lang === 'original') return { main: orig, sub: '' };
  if (lang === 'bilingual') {
    const secKey = primary === 'zh-CN' ? 'en' : 'zh-CN';
    const sub = tr[secKey]?.[row.id] || '';
    return { main: orig, sub: sub && sub !== orig ? sub : '' };
  }
  if (lang === 'romaji') {
    const roma = tr.romaji?.[row.id] || '';
    return roma ? { main: roma, sub: orig } : { main: orig, sub: '' };
  }
  const translated = tr[lang]?.[row.id] || '';
  if (translated) return { main: translated, sub: translated !== orig ? orig : '' };
  return { main: orig, sub: '' };
}

function lineTokens(row, nextRow, mainText) {
  if (!row || !mainText) return [];
  if (mainText === row.original && Array.isArray(row.tokens) && row.tokens.length) return row.tokens;
  const startMs = Math.max(0, Number(row.timeMs) || 0);
  let endMs = Number(row.endMs);
  if (!Number.isFinite(endMs) || endMs <= startMs) {
    const nextStart = nextRow && Number(nextRow.timeMs) > startMs ? Number(nextRow.timeMs) - 90 : startMs + 3600;
    endMs = Math.max(startMs + 900, Math.min(nextStart, startMs + 6500));
  }
  return buildTokens(mainText, startMs, endMs);
}

function syncAnchor(value) {
  const res = clock.sync(value?.media || {});
  if (res.trackChanged) {
    stageState.activeIdx = -99;
    stageState.lineContentSig = '';
    stageState.plainListKey = '';
  }
}

function projectPosMs(nowPerf = performance.now()) {
  return clock.positionMs(nowPerf, Number(current?.lyricsOffsetMs) || 0);
}

function formatOffsetBadge(ms) {
  const n = Math.round(Number(ms) || 0);
  if (n === 0) return '⏱';
  const sec = n / 1000;
  const str = Number.isInteger(sec) ? String(sec) : sec.toFixed(1);
  return `${sec > 0 ? '+' : ''}${str}s`;
}

function handleStageBeat(packet) {
  if (!packet || typeof packet !== 'object') return;
  const bands = Array.isArray(packet.bands) && packet.bands.length === 12 ? packet.bands : null;
  if (!bands || packet.silent === true) {
    for (let i = 0; i < 12; i++) spectrumState.target[i] = 0;
    if (!bands) spectrumState.hasBands = false;
  } else {
    spectrumState.hasBands = true;
    spectrumState.lastPacketAt = performance.now();
    for (let i = 0; i < 12; i++) {
      const v = Number(bands[i]);
      spectrumState.target[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    }
  }
  const specEl = $('stage-spectrum');
  if (specEl) {
    specEl.hidden = !spectrumState.hasBands || Boolean(reducedMotionQuery?.matches) || current?.media?.status !== 'playing';
  }
}

function paintStageSpectrum(nowPerf) {
  const specEl = $('stage-spectrum');
  if (!specEl || specEl.hidden || reducedMotionQuery?.matches) return;
  const dt = spectrumState.lastFrameAt ? Math.min(0.05, Math.max(0.004, (nowPerf - spectrumState.lastFrameAt) / 1000)) : 0.016;
  spectrumState.lastFrameAt = nowPerf;
  const stale = (nowPerf - spectrumState.lastPacketAt) > 1200;
  const bars = specEl.children;
  for (let i = 0; i < 12 && i < bars.length; i++) {
    const goal = stale ? 0 : spectrumState.target[i];
    const cur = spectrumState.display[i];
    const tau = goal > cur ? 0.045 : 0.14;
    const next = cur + (goal - cur) * (1 - Math.exp(-dt / tau));
    spectrumState.display[i] = next < 0.004 ? 0 : next;
    const scale = 0.08 + spectrumState.display[i] * 0.92;
    bars[i].style.transform = `scaleY(${scale.toFixed(3)})`;
  }
}

function buildDom(mainEl, tokens) {
  stageState.tokens = [];
  mainEl.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const tok of tokens) {
    const span = document.createElement('span');
    span.className = 'k-tok is-future';
    span.style.setProperty('--k-p', '0');
    const base = document.createElement('span');
    base.className = 'k-base';
    base.textContent = tok.text;
    const fill = document.createElement('span');
    fill.className = 'k-fill';
    fill.setAttribute('aria-hidden', 'true');
    fill.textContent = tok.text;
    span.append(base, fill);
    frag.append(span);
    stageState.tokens.push({ el: span, startMs: tok.startMs, endMs: tok.endMs, lastP: -1 });
  }
  mainEl.append(frag);
}

function paintProgress(posMs) {
  for (const tok of stageState.tokens) {
    let p = 0;
    if (posMs >= tok.endMs) p = 1;
    else if (posMs > tok.startMs) p = (posMs - tok.startMs) / Math.max(40, tok.endMs - tok.startMs);
    const q = p <= 0 ? 0 : p >= 1 ? 1 : Math.round(p * 1000) / 1000;
    if (q === tok.lastP) continue;
    tok.lastP = q;
    if (q <= 0) {
      tok.el.classList.add('is-future');
      tok.el.classList.remove('is-done');
      tok.el.style.setProperty('--k-p', '0');
    } else if (q >= 1) {
      tok.el.classList.remove('is-future');
      tok.el.classList.add('is-done');
      tok.el.style.setProperty('--k-p', '1');
    } else {
      tok.el.classList.remove('is-future', 'is-done');
      tok.el.style.setProperty('--k-p', String(q));
    }
  }
}

function renderPlainList(lyrics, rows, canManualSync) {
  const listEl = $('stage-plain-list');
  if (!listEl) return;
  const activePlainIdx = clock.getActivePlainIdx();
  const trKey = Object.keys(lyrics.translations || {}).map(k => `${k}:${Object.keys(lyrics.translations[k] || {}).length}`).join(',');
  const listKey = `${lyrics.trackKey}|${lyrics.lyricsRevision || 0}|${lyrics.language}|${canManualSync}|${rows.length}|${trKey}|${activePlainIdx}`;
  if (listKey === stageState.plainListKey) return;
  stageState.plainListKey = listKey;
  listEl.replaceChildren();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const disp = lineDisplay(lyrics, row);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stage-plain-row' + (activePlainIdx === i ? ' is-active' : '');
    btn.textContent = disp.sub ? `${disp.main} · ${disp.sub}` : disp.main;
    btn.title = canManualSync ? t('点击从这句开始同步演唱') : disp.main;
    btn.addEventListener('click', event => {
      event.stopPropagation();
      if (canManualSync && row.timeMs >= 0) {
        clock.setManualPosition(row.timeMs, i, Number(current?.lyricsOffsetMs) || 0);
        stageState.activeIdx = -99;
        stageState.lineContentSig = '';
        updateFrame(current, true);
      } else {
        clock.setActivePlainIdx(i);
        stageState.plainListKey = '';
        renderPlainList(lyrics, rows, canManualSync);
      }
    });
    listEl.append(btn);
  }
}

function updateFrame(value = current, force = false) {
  if (!value) return;
  const cardEl = $('stage-card');
  const emptyEl = $('stage-empty');
  const karaokeEl = $('stage-karaoke');
  const mainEl = $('stage-main');
  const subEl = $('stage-sub');
  const plainEl = $('stage-plain-list');

  const media = value.media || {};
  const lyrics = value.lyrics || {};
  const rows = Array.isArray(lyrics.rows) ? lyrics.rows : [];
  const playing = media.status === 'playing';
  const posMs = lyrics.synced ? projectPosMs() : -1;
  cardEl.classList.toggle('is-dock-pinned', !playing || !lyrics.synced || posMs < 0);

  const showEmpty = msg => {
    stageState.tokens = [];
    stageState.activeIdx = -99;
    stageState.lineContentSig = '';
    if (emptyEl.textContent !== msg) emptyEl.textContent = msg;
    emptyEl.hidden = false;
    karaokeEl.hidden = true;
    plainEl.hidden = true;
  };

  if (lyrics.status === 'loading') {
    showEmpty(t('🎵 正在获取「{title}」的同步歌词…', { title: media.title || '' }));
    return;
  }
  if (lyrics.status === 'not-found' || lyrics.status === 'error' || !rows.length) {
    showEmpty(media.title ? `♪ ${media.title} ♪` : t('暂未找到这首歌的同步歌词，但星喵依然跟着节拍晃动喵～ 🎵'));
    return;
  }
  if (!lyrics.synced || posMs < 0) {
    stageState.tokens = [];
    stageState.activeIdx = -99;
    stageState.lineContentSig = '';
    emptyEl.hidden = true;
    karaokeEl.hidden = true;
    plainEl.hidden = false;
    renderPlainList(lyrics, rows, lyrics.synced === true);
    return;
  }

  emptyEl.hidden = true;
  plainEl.hidden = true;
  karaokeEl.hidden = false;

  const idx = binarySearchLine(rows, posMs);
  let nextMainText = '';
  let nextSubText = '';
  let nextClassName = 'stage-main';
  let nextTokens = null;

  if (idx < 0) {
    const introText = media.title || '♪ … ♪';
    const firstDisp = lineDisplay(lyrics, rows[0]);
    nextMainText = `♪ ${introText} ♪`;
    nextSubText = firstDisp?.main || '';
    nextClassName = 'stage-main is-short';
    nextTokens = [{ text: nextMainText, startMs: 0, endMs: Math.max(1000, Number(rows[0]?.timeMs) || 3000) }];
  } else {
    const row = rows[idx];
    const nextRow = idx + 1 < rows.length ? rows[idx + 1] : null;
    const disp = lineDisplay(lyrics, row);
    const w = visualWeight(disp.main);
    nextMainText = disp.main;
    nextSubText = disp.sub || '';
    nextClassName = 'stage-main' + (w <= 24 ? ' is-short' : w > 42 ? ' is-long' : '');
    nextTokens = lineTokens(row, nextRow, disp.main);
  }

  const firstTok = nextTokens[0];
  const lastTok = nextTokens[nextTokens.length - 1];
  const lineContentSig = `${lyrics.trackKey}|${lyrics.lyricsRevision || 0}|${idx}|${nextMainText}|${nextTokens.length}|${firstTok?.startMs ?? 0}|${lastTok?.endMs ?? 0}`;

  // Preserve existing token DOM nodes across duplicate broadcasts so lyrics never flash or rebuild mid-line!
  if (force || idx !== stageState.activeIdx || lineContentSig !== stageState.lineContentSig) {
    const lineChanged = idx !== stageState.activeIdx;
    stageState.activeIdx = idx;
    stageState.lineContentSig = lineContentSig;
    mainEl.className = nextClassName;
    buildDom(mainEl, nextTokens);
    if (lineChanged && !reducedMotionQuery?.matches) {
      karaokeEl.classList.remove('is-entering');
      void karaokeEl.offsetWidth;
      karaokeEl.classList.add('is-entering');
    }
  }
  if (subEl.textContent !== nextSubText) subEl.textContent = nextSubText;
  subEl.hidden = !nextSubText;
  paintProgress(posMs);
}

function tick(nowPerf) {
  stageState.rafId = null;
  if (document.hidden || !current || current.media?.status !== 'playing') return;
  updateFrame(current, false);
  paintStageSpectrum(nowPerf);
  stageState.rafId = requestAnimationFrame(tick);
}

function syncLoop(playing) {
  if (playing && !document.hidden) {
    if (!stageState.rafId) {
      spectrumState.lastFrameAt = 0;
      stageState.rafId = requestAnimationFrame(tick);
    }
  } else if (stageState.rafId) {
    cancelAnimationFrame(stageState.rafId);
    stageState.rafId = null;
    spectrumState.lastFrameAt = 0;
  }
}

const themeCache = new Map();
let themeSeq = 0;

function writeThemePalette(root, palette, charId) {
  if (!root || !palette) return;
  for (const [k, v] of Object.entries(palette)) root.style.setProperty(k, v);
  root.dataset.themeCharacter = charId || '';
}

async function applyTheme(value) {
  const root = $('stage-root');
  const ct = window.CharacterTheme;
  if (!root || !ct) return;
  const charId = value.activeCharacterId || '';
  const url = value.characterUrl || '';
  if (url === lastCharacterUrl && root.dataset.themeCharacter === charId) return;
  lastCharacterUrl = url;
  const seq = ++themeSeq;
  const builtin = ct.builtinTheme?.(charId);
  if (builtin) {
    writeThemePalette(root, builtin, charId);
    return;
  }
  if (themeCache.has(url)) {
    writeThemePalette(root, themeCache.get(url), charId);
    return;
  }
  writeThemePalette(root, ct.builtinTheme?.('starcat-fragile'), charId);
  if (!url || !ct.themeFromImageData) return;
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    if (seq !== themeSeq) return;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 48;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 48, 48);
    const palette = ct.themeFromImageData(ctx.getImageData(0, 0, 48, 48).data);
    if (palette) {
      themeCache.set(url, palette);
      writeThemePalette(root, palette, charId);
    }
  } catch {}
}

let lastAnchorKey = '';
function applyStageAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object') return;
  const placement = anchor.placement === 'below' ? 'below' : 'above';
  const rawRatio = Number(anchor.pointerRatio);
  const ratio = Number.isFinite(rawRatio) ? Math.max(0.12, Math.min(0.88, rawRatio)) : 0.5;
  const tx = Math.round(ratio * 640);
  const key = `${placement}|${tx}`;
  if (key === lastAnchorKey) return;
  lastAnchorKey = key;
  $('stage-root')?.classList.toggle('is-below', placement === 'below');
  const shape = $('stage-shape');
  const inner = $('stage-inner-frame');
  if (placement === 'below') {
    shape?.setAttribute('d', `M32 20 H${tx - 30} C${tx - 18} 20 ${tx - 12} 9 ${tx} 5 C${tx + 12} 9 ${tx + 18} 20 ${tx + 30} 20 H608 C624 20 632 30 632 46 V154 C632 170 624 180 608 180 H32 C16 180 8 170 8 154 V46 C8 30 16 20 32 20 Z`);
    inner?.setAttribute('d', 'M35 27 H605 C618 27 625 35 625 48 V152 C625 165 618 173 605 173 H35 C22 173 15 165 15 152 V48 C15 35 22 27 35 27 Z');
  } else {
    shape?.setAttribute('d', `M32 8 H608 C624 8 632 18 632 34 V142 C632 158 624 168 608 168 H${tx + 30} C${tx + 18} 168 ${tx + 12} 179 ${tx} 183 C${tx - 12} 179 ${tx - 18} 168 ${tx - 30} 168 H32 C16 168 8 158 8 142 V34 C8 18 16 8 32 8 Z`);
    inner?.setAttribute('d', 'M35 15 H605 C618 15 625 23 625 36 V140 C625 153 618 161 605 161 H35 C22 161 15 153 15 140 V36 C15 23 22 15 35 15 Z');
  }
}

function render(value) {
  if (!value) return;
  current = value;
  const loc = i18n?.normalizeLocale?.(value.settings?.language) || 'zh-CN';
  if (loc !== lastLocale) {
    lastLocale = loc;
    i18n?.setLocale(loc);
    i18n?.translateDocument(document);
  }
  void applyTheme(value);
  $('stage-root').classList.toggle('is-compact', value.settings?.lyricsStageSize === 'medium');
  if (value.stageAnchor) applyStageAnchor(value.stageAnchor);

  syncAnchor(value);
  const media = value.media || {};
  const active = media.active === true;
  const playing = active && media.status === 'playing';
  $('stage-eq').classList.toggle('is-playing', playing);
  const label = active ? ([media.title, media.artist].filter(Boolean).join(' · ') || media.appName || '') : '';
  $('stage-track').textContent = label;
  $('stage-track').title = label;
  if ($('stage-krc-badge')) $('stage-krc-badge').hidden = !(value.lyrics?.isWordTimed === true && active);

  const offsetMs = Number(value.lyricsOffsetMs) || 0;
  const offsetRev = Number(value.lyricsOffsetRev) || 0;
  const lyricsRev = Number(value.lyrics?.lyricsRevision) || 0;
  const offsetChanged = offsetMs !== lastOffsetMs || offsetRev !== lastOffsetRev || lyricsRev !== lastLyricsRev;
  lastOffsetMs = offsetMs;
  lastOffsetRev = offsetRev;
  lastLyricsRev = lyricsRev;
  const resetPill = $('stage-offset-reset');
  if (resetPill) {
    resetPill.textContent = formatOffsetBadge(offsetMs);
    resetPill.classList.toggle('is-nonzero', offsetMs !== 0);
    resetPill.disabled = !active || offsetMs === 0;
  }
  if ($('stage-offset-minus')) $('stage-offset-minus').disabled = !active;
  if ($('stage-offset-plus')) $('stage-offset-plus').disabled = !active;

  const specEl = $('stage-spectrum');
  if (specEl) {
    specEl.hidden = !playing || !spectrumState.hasBands || Boolean(reducedMotionQuery?.matches);
  }

  const desiredLang = value.settings?.lyricsLang || value.lyrics?.language || 'bilingual';
  const langSel = $('stage-lang');
  if (langSel && document.activeElement !== langSel && langSel.value !== desiredLang) langSel.value = desiredLang;

  $('stage-toggle').textContent = playing ? '⏸' : '▶';
  $('stage-toggle').disabled = !active || media.canToggle === false;
  $('stage-prev').disabled = !active || media.canPrevious === false;
  $('stage-next').disabled = !active || media.canNext === false;
  if ($('stage-search')) $('stage-search').disabled = !active;
  $('stage-size').textContent = value.settings?.lyricsStageSize === 'medium' ? 'A+' : 'A-';
  $('stage-reset-pos').hidden = !value.hasStageOffset;

  updateFrame(value, offsetChanged);
  syncLoop(playing);
}

for (const [id, cmd] of [['stage-prev', 'previous'], ['stage-toggle', 'toggle'], ['stage-next', 'next']]) {
  $(id)?.addEventListener('click', async event => {
    event.stopPropagation();
    await window.lyricsStage.funAction({ mode: 'media', command: cmd });
  });
}
$('stage-lang')?.addEventListener('click', e => e.stopPropagation());
$('stage-lang')?.addEventListener('change', async event => {
  event.stopPropagation();
  await window.lyricsStage.funAction({ mode: 'lyrics-lang', language: event.target.value });
});
$('stage-search')?.addEventListener('click', async e => {
  e.stopPropagation();
  await window.lyricsStage.funAction({ mode: 'lyrics-open-picker' });
});
$('stage-size')?.addEventListener('click', async e => { e.stopPropagation(); await window.lyricsStage.toggleSize(); });
$('stage-reset-pos')?.addEventListener('click', async e => { e.stopPropagation(); await window.lyricsStage.resetPosition(); });
$('stage-back')?.addEventListener('click', async e => { e.stopPropagation(); await window.lyricsStage.dismiss(); });
$('stage-offset-minus')?.addEventListener('click', async e => {
  e.stopPropagation();
  await window.lyricsStage.funAction({
    mode: 'lyrics-offset-nudge',
    deltaMs: e.shiftKey ? -2000 : -500,
    trackGeneration: current?.media?.trackGeneration,
    recordingKey: current?.media?.recordingKey || '',
  });
});
$('stage-offset-plus')?.addEventListener('click', async e => {
  e.stopPropagation();
  await window.lyricsStage.funAction({
    mode: 'lyrics-offset-nudge',
    deltaMs: e.shiftKey ? 2000 : 500,
    trackGeneration: current?.media?.trackGeneration,
    recordingKey: current?.media?.recordingKey || '',
  });
});
$('stage-offset-reset')?.addEventListener('click', async e => {
  e.stopPropagation();
  await window.lyricsStage.funAction({
    mode: 'lyrics-offset-reset',
    trackGeneration: current?.media?.trackGeneration,
    recordingKey: current?.media?.recordingKey || '',
  });
});

// Smooth dragging on the floating lyrics stage
const card = $('stage-card');
if (card) {
  let dragStart = null;
  card.addEventListener('pointerdown', e => {
    if (e.button !== 0 || dragStart || e.target.closest('button,select,option')) return;
    dragStart = { x: e.screenX, y: e.screenY, pointerId: e.pointerId, moved: false };
    card.setPointerCapture(e.pointerId);
    window.lyricsStage.drag('start');
  });
  card.addEventListener('pointermove', e => {
    if (!dragStart || dragStart.pointerId !== e.pointerId) return;
    if (e.buttons === 0) { cancel(e); return; }
    if (Math.hypot(e.screenX - dragStart.x, e.screenY - dragStart.y) > 3) dragStart.moved = true;
    if (dragStart.moved) window.lyricsStage.drag('move');
  });
  const finish = e => {
    if (!dragStart || dragStart.pointerId !== e.pointerId) return;
    window.lyricsStage.drag('end');
    if (card.hasPointerCapture(e.pointerId)) card.releasePointerCapture(e.pointerId);
    dragStart = null;
  };
  const cancel = e => {
    if (!dragStart || dragStart.pointerId !== e.pointerId) return;
    window.lyricsStage.drag('end');
    if (card.hasPointerCapture(e.pointerId)) card.releasePointerCapture(e.pointerId);
    dragStart = null;
  };
  card.addEventListener('pointerup', finish);
  card.addEventListener('pointercancel', cancel);
  card.addEventListener('lostpointercapture', cancel);
  window.addEventListener('blur', () => { if (dragStart) cancel({ pointerId: dragStart.pointerId }); });
}

let lastPointerInside = null;
function emitPointerInside(inside) {
  const next = Boolean(inside);
  if (next === lastPointerInside) return;
  lastPointerInside = next;
  window.lyricsStage.pointerRegion(next);
}
document.addEventListener('pointermove', e => {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  emitPointerInside(Boolean(el?.closest('.interactive')));
});
document.addEventListener('pointerleave', () => emitPointerInside(false));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) syncLoop(false);
  else syncLoop(current?.media?.status === 'playing');
});

window.lyricsStage.onState(render);
window.lyricsStage.onAnchor?.(applyStageAnchor);
window.lyricsStage.onBeat?.(handleStageBeat);
window.lyricsStage.getState().then(render);
