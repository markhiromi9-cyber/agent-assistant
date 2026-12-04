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

const anchor = {
  trackKey: '',
  trackGeneration: 0,
  status: 'stopped',
  positionMs: 0,
  anchorWallMs: 0,
  anchorPerfMs: 0,
  playbackRate: 1,
  hasTimeline: false,
  durationMs: 0,
};
const manualSync = {
  trackKey: '',
  basePosMs: 0,
  basePerfMs: 0,
  pausedPosMs: 0,
  activePlainIdx: -1,
};
const stageState = {
  renderedKey: '',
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
  const media = value?.media || {};
  const trackKey = media.active && media.title ? `${media.title}||${media.artist || ''}` : '';
  const gen = Number(media.trackGeneration) || 0;
  const changed = trackKey !== anchor.trackKey || gen !== anchor.trackGeneration;
  if (changed) {
    manualSync.trackKey = trackKey;
    manualSync.basePosMs = 0;
    manualSync.basePerfMs = 0;
    manualSync.pausedPosMs = 0;
    manualSync.activePlainIdx = -1;
  } else if (manualSync.basePerfMs > 0) {
    const wasPlaying = anchor.status === 'playing';
    const nowPlaying = media.status === 'playing';
    if (wasPlaying && !nowPlaying) {
      manualSync.pausedPosMs = manualSync.basePosMs + Math.max(0, performance.now() - manualSync.basePerfMs);
    } else if (!wasPlaying && nowPlaying) {
      manualSync.basePosMs = manualSync.pausedPosMs;
      manualSync.basePerfMs = performance.now();
    }
  }
  const nowWall = Date.now();
  const nowPerf = performance.now();
  const hasTimeline = media.hasTimeline === true;
  const lastUpdated = Number(media.lastUpdatedUtcMs) || 0;
  const wallAnchor = lastUpdated > 0 && Math.abs(nowWall - lastUpdated) < 60 * 60 * 1000 ? lastUpdated : nowWall;
  const ageMs = Math.max(0, nowWall - wallAnchor);
  const newPos = Math.max(0, Number(media.positionMs) || 0);
  const newRate = Number(media.playbackRate) > 0 ? Number(media.playbackRate) : 1;
  const same = !changed
    && anchor.status === (media.status || 'stopped')
    && anchor.hasTimeline === hasTimeline
    && anchor.positionMs === newPos
    && anchor.anchorWallMs === wallAnchor;
  if (!same) {
    anchor.trackKey = trackKey;
    anchor.trackGeneration = gen;
    anchor.status = media.status || 'stopped';
    anchor.positionMs = newPos;
    anchor.anchorWallMs = wallAnchor;
    anchor.anchorPerfMs = nowPerf - ageMs;
    anchor.playbackRate = newRate;
    anchor.hasTimeline = hasTimeline;
    anchor.durationMs = Math.max(0, Number(media.durationMs) || 0);
  }
}

function projectPosMs(nowPerf = performance.now()) {
  if (anchor.hasTimeline) {
    let pos = anchor.positionMs;
    if (anchor.status === 'playing' && anchor.anchorPerfMs > 0) {
      pos += Math.max(0, nowPerf - anchor.anchorPerfMs) * anchor.playbackRate;
    }
    if (anchor.durationMs > 0) pos = Math.min(anchor.durationMs, pos);
    return Math.max(0, pos);
  }
  if (manualSync.trackKey === anchor.trackKey && manualSync.basePerfMs > 0) {
    if (anchor.status === 'playing') {
      return Math.max(0, manualSync.basePosMs + Math.max(0, nowPerf - manualSync.basePerfMs));
    }
    return Math.max(0, manualSync.pausedPosMs);
  }
  return -1;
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
  const trKey = Object.keys(lyrics.translations || {}).map(k => `${k}:${Object.keys(lyrics.translations[k] || {}).length}`).join(',');
  const listKey = `${lyrics.trackKey}|${lyrics.language}|${canManualSync}|${rows.length}|${trKey}|${manualSync.activePlainIdx}`;
  if (listKey === stageState.plainListKey) return;
  stageState.plainListKey = listKey;
  listEl.replaceChildren();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const disp = lineDisplay(lyrics, row);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stage-plain-row' + (manualSync.activePlainIdx === i ? ' is-active' : '');
    btn.textContent = disp.sub ? `${disp.main} · ${disp.sub}` : disp.main;
    btn.title = canManualSync ? t('点击从这句开始同步演唱') : disp.main;
    btn.addEventListener('click', event => {
      event.stopPropagation();
      if (canManualSync && row.timeMs >= 0) {
        manualSync.trackKey = anchor.trackKey;
        manualSync.basePosMs = row.timeMs;
        manualSync.pausedPosMs = row.timeMs;
        manualSync.basePerfMs = performance.now();
        stageState.activeIdx = -99;
        updateFrame(current, true);
      } else {
        manualSync.activePlainIdx = i;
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
    emptyEl.textContent = msg;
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
  const trSig = Object.keys(lyrics.translations || {}).map(k => `${k}:${Object.keys(lyrics.translations[k] || {}).length}`).join(',');
  const renderKey = `${lyrics.trackKey}|${lyrics.language}|${lyrics.translating}|${trSig}`;

  if (force || idx !== stageState.activeIdx || renderKey !== stageState.renderedKey) {
    const lineChanged = idx !== stageState.activeIdx;
    stageState.activeIdx = idx;
    stageState.renderedKey = renderKey;
    if (idx < 0) {
      const introText = media.title || '♪ … ♪';
      const firstDisp = lineDisplay(lyrics, rows[0]);
      mainEl.className = 'stage-main is-short';
      buildDom(mainEl, [{ text: `♪ ${introText} ♪`, startMs: 0, endMs: Math.max(1000, Number(rows[0]?.timeMs) || 3000) }]);
      subEl.textContent = firstDisp?.main || '';
      subEl.hidden = !firstDisp?.main;
    } else {
      const row = rows[idx];
      const nextRow = idx + 1 < rows.length ? rows[idx + 1] : null;
      const disp = lineDisplay(lyrics, row);
      const w = visualWeight(disp.main);
      mainEl.className = 'stage-main' + (w <= 24 ? ' is-short' : w > 42 ? ' is-long' : '');
      buildDom(mainEl, lineTokens(row, nextRow, disp.main));
      subEl.textContent = disp.sub || '';
      subEl.hidden = !disp.sub;
    }
    if (lineChanged && !reducedMotionQuery?.matches) {
      karaokeEl.classList.remove('is-entering');
      void karaokeEl.offsetWidth;
      karaokeEl.classList.add('is-entering');
    }
  }
  paintProgress(posMs);
}

function tick() {
  stageState.rafId = null;
  if (document.hidden || !current || current.media?.status !== 'playing') return;
  updateFrame(current, false);
  stageState.rafId = requestAnimationFrame(tick);
}

function syncLoop(playing) {
  if (playing && !document.hidden) {
    if (!stageState.rafId) stageState.rafId = requestAnimationFrame(tick);
  } else if (stageState.rafId) {
    cancelAnimationFrame(stageState.rafId);
    stageState.rafId = null;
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

  syncAnchor(value);
  const media = value.media || {};
  const active = media.active === true;
  const playing = active && media.status === 'playing';
  $('stage-eq').classList.toggle('is-playing', playing);
  const label = active ? ([media.title, media.artist].filter(Boolean).join(' · ') || media.appName || '') : '';
  $('stage-track').textContent = label;
  $('stage-track').title = label;

  const desiredLang = value.settings?.lyricsLang || value.lyrics?.language || 'bilingual';
  const langSel = $('stage-lang');
  if (langSel && document.activeElement !== langSel && langSel.value !== desiredLang) langSel.value = desiredLang;

  $('stage-toggle').textContent = playing ? '⏸' : '▶';
  $('stage-toggle').disabled = !active || media.canToggle === false;
  $('stage-prev').disabled = !active || media.canPrevious === false;
  $('stage-next').disabled = !active || media.canNext === false;
  $('stage-size').textContent = value.settings?.lyricsStageSize === 'medium' ? 'A+' : 'A-';
  $('stage-reset-pos').hidden = !value.hasStageOffset;

  updateFrame(value, true);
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
$('stage-size')?.addEventListener('click', async e => { e.stopPropagation(); await window.lyricsStage.toggleSize(); });
$('stage-reset-pos')?.addEventListener('click', async e => { e.stopPropagation(); await window.lyricsStage.resetPosition(); });
$('stage-back')?.addEventListener('click', async e => { e.stopPropagation(); await window.lyricsStage.dismiss(); });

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

document.addEventListener('pointermove', e => {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  window.lyricsStage.pointerRegion(Boolean(el?.closest('.interactive')));
});
document.addEventListener('pointerleave', () => window.lyricsStage.pointerRegion(false));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) syncLoop(false);
  else syncLoop(current?.media?.status === 'playing');
});

window.lyricsStage.onState(render);
window.lyricsStage.getState().then(render);
