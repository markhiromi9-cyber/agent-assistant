'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { normalizeLocale } = require('./i18n.js');
const { defaultId: defaultInteractionSound, presets: interactionSounds } = require('./interaction-sound-catalog.js');
const interactionSoundIds = new Set(interactionSounds.map(preset => preset.id));

const DEFAULTS = Object.freeze({
  language: 'zh-CN',
  chatPageEnabled: false,
  chatModel: 'gemini-4-neon-xhigh',
  chatReasoningEffort: 'medium',
  chatApiKey: '',
  sizeBaseline: 2,
  scale: 1,
  opacity: 1,
  alwaysOnTop: true,
  clickThrough: false,
  sound: true,
  petParticles: true,
  fileEater: true,
  idleSleep: true,
  fullscreenAutoHide: true,
  musicSync: true,
  lyricsLang: 'bilingual',
  autoLyricsBubble: true,
  lyricsStageSize: 'large',
  lyricsStageOffset: null,
  clipboardHistory: true,
  typingRhythm: true,
  ocrAutoTranslate: false,
  codexEnabled: true,
  codexHome: '',
  autoWander: false,
  wanderSpeed: 'cozy',
  hydrationMinutes: 45,
  interactionSound: defaultInteractionSound,
  autoStart: false,
  followAntigravity: true,
  stayInAntigravityWindow: false,
  peekAtCorners: false,
  showBubble: true,
  autoHideSeconds: 5,
  refreshSeconds: 60,
  peekSidePercent: 100,
  peekBottomPercent: 50,
  weatherCity: '',
  weatherUnit: 'C',
  mode: 'weather',
  characterPath: '',
  activeCharacterId: 'starcat-fragile',
  position: null,
  mirror: false,
  phrases: [
    '脆皮已上线，但写代码还是要全力以赴喵～',
    '星喵帮你盯着 Antigravity 呢，跑完就 duang 你！',
    '写累了记得喝水，本喵的创可贴可不分你哦。',
    '今日职业：Accept 按钮首席质检员。',
    '说好让 Agent 干活，怎么我成监工了喵……',
    '以前缺 token，现在缺觉，先去拉伸一下吧！',
    '上下文太长记得 /compact，别把猫脑塞满啦。',
    '下班啦。Antigravity 没跑完，明天再说！',
    '嘘，Gemini 写完这页代码的事，先别告诉老板。',
    '还不睡？睡前还得给 Antigravity 留作业是吧。',
  ],
});

const MODES = ['weather', 'desk', 'lyrics', 'tools', 'fun', 'pomodoro', 'conversation', 'today', 'week', 'lastTurn', 'phrase'];

function clamp(value, min, max, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function sanitize(input = {}) {
  const s = { ...DEFAULTS };
  s.language = normalizeLocale(input.language);
  s.chatPageEnabled = input.chatPageEnabled === true;
  if (typeof input.chatModel === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(input.chatModel)) s.chatModel = input.chatModel;
  if (['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(input.chatReasoningEffort)) s.chatReasoningEffort = input.chatReasoningEffort;
  if (typeof input.chatApiKey === 'string') s.chatApiKey = input.chatApiKey.trim().slice(0, 256);
  for (const key of ['alwaysOnTop', 'clickThrough', 'sound', 'petParticles', 'fileEater', 'idleSleep', 'fullscreenAutoHide', 'musicSync', 'autoLyricsBubble', 'clipboardHistory', 'typingRhythm', 'ocrAutoTranslate', 'codexEnabled', 'autoWander', 'autoStart', 'followAntigravity', 'stayInAntigravityWindow', 'peekAtCorners', 'showBubble', 'mirror']) {
    if (typeof input[key] === 'boolean') s[key] = input[key];
  }
  if (['bilingual', 'original', 'zh-CN', 'en', 'ja', 'ko', 'romaji'].includes(input.lyricsLang)) s.lyricsLang = input.lyricsLang;
  if (['large', 'medium'].includes(input.lyricsStageSize)) s.lyricsStageSize = input.lyricsStageSize;
  if (input.lyricsStageOffset && Number.isFinite(input.lyricsStageOffset.x) && Number.isFinite(input.lyricsStageOffset.y)) {
    s.lyricsStageOffset = {
      x: Math.round(clamp(input.lyricsStageOffset.x, -1600, 1600, 0)),
      y: Math.round(clamp(input.lyricsStageOffset.y, -1200, 1200, 0)),
    };
  }
  if (typeof input.codexHome === 'string') {
    const cleanedHome = input.codexHome.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 260);
    s.codexHome = cleanedHome;
  }
  if (['slow', 'cozy', 'lively'].includes(input.wanderSpeed)) s.wanderSpeed = input.wanderSpeed;
  if ([0, 30, 45, 60, 90].includes(Number(input.hydrationMinutes))) s.hydrationMinutes = Number(input.hydrationMinutes);
  s.scale = clamp(input.scale, 0.6, 1.6, DEFAULTS.scale);
  s.peekSidePercent = Math.round(clamp(input.peekSidePercent, 0, 200, DEFAULTS.peekSidePercent));
  s.peekBottomPercent = Math.round(clamp(input.peekBottomPercent, 0, 200, DEFAULTS.peekBottomPercent));
  s.opacity = clamp(input.opacity, 0.35, 1, DEFAULTS.opacity);
  s.refreshSeconds = clamp(input.refreshSeconds, 10, 600, DEFAULTS.refreshSeconds);
  s.autoHideSeconds = clamp(input.autoHideSeconds, 0, 300, DEFAULTS.autoHideSeconds);
  if (typeof input.weatherCity === 'string') s.weatherCity = input.weatherCity.trim().slice(0, 80);
  if (input.weatherUnit === 'C' || input.weatherUnit === 'F') s.weatherUnit = input.weatherUnit;
  const migratedMode = input.mode === 'quota' ? 'weather' : input.mode;
  if (MODES.includes(migratedMode) || s.chatPageEnabled && migratedMode === 'chat') s.mode = migratedMode;
  const rawOrder = (Array.isArray(input.bubblePageOrder) ? input.bubblePageOrder : [])
    .map(id => id === 'quota' ? 'weather' : id)
    .filter(id => MODES.includes(id));
  s.bubblePageOrder = [...new Set(rawOrder)];
  s.bubblePageOrder.push(...MODES.filter(id => !s.bubblePageOrder.includes(id)));
  const rawHidden = (Array.isArray(input.bubbleHiddenPages) ? input.bubbleHiddenPages : [])
    .map(id => id === 'quota' ? 'weather' : id)
    .filter(id => MODES.includes(id));
  const hidden = new Set(rawHidden);
  const migratedDefault = input.defaultBubblePage === 'quota' ? 'weather' : input.defaultBubblePage;
  if (hidden.size === MODES.length) hidden.delete(MODES.includes(migratedDefault) ? migratedDefault : s.mode);
  s.bubbleHiddenPages = s.bubblePageOrder.filter(id => hidden.has(id));
  s.defaultBubblePage = MODES.includes(migratedDefault) ? migratedDefault : s.mode;
  if (hidden.has(s.defaultBubblePage)) s.defaultBubblePage = s.bubblePageOrder.find(id => !hidden.has(id));
  if (interactionSoundIds.has(input.interactionSound)) s.interactionSound = input.interactionSound;
  if (typeof input.characterPath === 'string') s.characterPath = input.characterPath;
  if (typeof input.activeCharacterId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(input.activeCharacterId)) s.activeCharacterId = input.activeCharacterId;
  if (Array.isArray(input.phrases)) {
    const phrases = input.phrases.filter(x => typeof x === 'string').map(x => x.trim().slice(0, 160)).filter(Boolean).slice(0, 50);
    if (phrases.length) s.phrases = phrases;
  }
  if (input.position && Number.isFinite(input.position.x) && Number.isFinite(input.position.y)) {
    s.position = { x: Math.round(input.position.x), y: Math.round(input.position.y) };
  }
  return s;
}

function readSettings(file) {
  let contents;
  try { contents = fs.readFileSync(file, 'utf8'); }
  catch (error) {
    if (error?.code === 'ENOENT') return sanitize();
    throw Object.assign(new Error('无法读取设置，原文件已保留。请检查文件权限后重试。'), { code: error?.code });
  }
  try {
    const input = JSON.parse(contents);
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return sanitize();
    return sanitize(input);
  } catch { return sanitize(); }
}

function widgetDimensions(scale = DEFAULTS.scale) {
  const value = clamp(scale, 0.6, 1.6, DEFAULTS.scale);
  return { width: Math.round(228 * value), height: Math.round(288 * value) };
}

function writeSettings(file, settings) {
  let original;
  try { original = fs.readFileSync(file); }
  catch (error) {
    if (error?.code !== 'ENOENT') throw Object.assign(new Error('无法读取设置，原文件已保留。请检查文件权限后重试。'), { code: error?.code });
  }
  if (original !== undefined) {
    let valid = false;
    try {
      const input = JSON.parse(original.toString('utf8'));
      valid = input !== null && typeof input === 'object' && !Array.isArray(input);
    } catch {}
    if (!valid) {
      const backup = path.join(path.dirname(file), 'settings-recovery-' + require('node:crypto').randomUUID() + '.json');
      try { fs.writeFileSync(backup, original, { flag: 'wx', mode: 0o600 }); }
      catch (error) { throw Object.assign(new Error('无法备份损坏的设置，原文件尚未替换。请检查目录权限和磁盘空间后重试。'), { code: error?.code }); }
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(sanitize(settings), null, 2));
  fs.renameSync(file + '.tmp', file);
}

function constrainPosition(bounds, area) {
  return {
    x: Math.round(Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width))),
    y: Math.round(Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height))),
  };
}

function snapBounds(bounds, area, threshold = 32) {
  const p = constrainPosition(bounds, area);
  const left = p.x - area.x, right = area.x + area.width - (p.x + bounds.width);
  if (area.y + area.height - (p.y + bounds.height) < threshold && Math.min(left, right) < threshold) {
    p.x = left < right ? area.x : area.x + area.width - bounds.width;
    p.y = area.y + area.height - bounds.height;
  }
  return { ...p, mirror: mirrorForBounds({ ...bounds, ...p }, area) };
}

function bottomCorner(bounds, area, tolerance = 2) {
  if (Math.abs(area.y + area.height - bounds.y - bounds.height) > tolerance) return null;
  const left = Math.abs(bounds.x - area.x), right = Math.abs(area.x + area.width - bounds.x - bounds.width);
  return left <= tolerance && left < right ? 'left' : right <= tolerance ? 'right' : null;
}

function cornerPeekOffset(corner, size, settings = {}) {
  if (corner !== 'left' && corner !== 'right') return { x: 0, y: 0 };
  const scale = size.width / 380;
  const side = Math.round(clamp(settings?.peekSidePercent, 0, 200, DEFAULTS.peekSidePercent)) / 100;
  const bottom = Math.round(clamp(settings?.peekBottomPercent, 0, 200, DEFAULTS.peekBottomPercent)) / 100;
  return { x: side === 0 ? 0 : (corner === 'left' ? -48 : 48) * scale * side, y: 56 * scale * bottom };
}

function projectVisualBounds(visualBounds, area) {
  const bounds = { ...constrainPosition(visualBounds, area), width: visualBounds.width, height: visualBounds.height };
  return { bounds, offset: { x: visualBounds.x - bounds.x, y: visualBounds.y - bounds.y } };
}

function mirrorForBounds(bounds, area) {
  return bounds.x + bounds.width / 2 < area.x + area.width / 2;
}

function computeLyricsStageAnchor({ widgetBounds, mirror = false, poseOffset = null, area, size, offset = null }) {
  const w = Math.max(200, Math.round(Number(size?.width) || 640));
  const h = Math.max(100, Math.round(Number(size?.height) || 188));
  const safeArea = area || { x: 0, y: 0, width: 1920, height: 1040 };
  const minX = safeArea.x + 8;
  const maxX = Math.max(minX, safeArea.x + safeArea.width - w - 8);
  const minY = safeArea.y + 8;
  const maxY = Math.max(minY, safeArea.y + safeArea.height - h - 8);

  if (!widgetBounds) {
    return {
      x: Math.max(minX, Math.min(maxX, Math.round(safeArea.x + (safeArea.width - w) / 2))),
      y: Math.max(minY, Math.min(maxY, Math.round(safeArea.y + safeArea.height - h - 160))),
      width: w,
      height: h,
      pointerRatio: 0.5,
      placement: 'above',
    };
  }

  const sx = (Number(widgetBounds.width) || 228) / 380;
  const sy = (Number(widgetBounds.height) || 288) / 480;
  const px = Number(poseOffset?.x) || 0;
  const py = Number(poseOffset?.y) || 0;
  // Exact sprite geometry inside 380x480 widget space: head centerX = 220 (160 mirrored), ear/ahoge top = 185, feet = 478
  const headX = widgetBounds.x + (mirror ? 160 : 220) * sx + px;
  const headY = widgetBounds.y + 185 * sy + py;
  const footY = widgetBounds.y + 478 * sy + py;

  const ox = Number(offset?.x) || 0;
  const oy = Number(offset?.y) || 0;
  const hasCustomOffset = Math.hypot(ox, oy) > 0;

  let placement = 'above';
  let rawY = Math.round(headY - 4 - h + oy);
  // Flip cleanly below the character with an upward pointer if too close to the top screen edge
  if (!hasCustomOffset && rawY < minY) {
    const yBelow = Math.round(footY + 6);
    if (yBelow <= maxY) {
      placement = 'below';
      rawY = yBelow;
    }
  }
  const x = Math.max(minX, Math.min(maxX, Math.round(headX - w / 2 + ox)));
  const y = Math.max(minY, Math.min(maxY, rawY));
  const pointerRatio = Math.max(0.12, Math.min(0.88, (headX - x) / w));
  return { x, y, width: w, height: h, pointerRatio, placement };
}

module.exports = {
  DEFAULTS,
  MODES,
  sanitize,
  readSettings,
  writeSettings,
  widgetDimensions,
  constrainPosition,
  snapBounds,
  mirrorForBounds,
  bottomCorner,
  cornerPeekOffset,
  projectVisualBounds,
  computeLyricsStageAnchor,
};
