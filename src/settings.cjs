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
  interactionSound: defaultInteractionSound,
  accountResetAlerts: true,
  autoStart: false,
  followAntigravity: true,
  stayInAntigravityWindow: false,
  peekAtCorners: false,
  showBubble: true,
  autoHideSeconds: 5,
  refreshSeconds: 60,
  peekSidePercent: 100,
  peekBottomPercent: 50,
  fiveHourTokenBudget: 10_000_000,
  weeklyTokenBudget: 50_000_000,
  quotaCalibration: null,
  bucketId: '',
  mode: 'quota',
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

const MODES = ['quota', 'conversation', 'accounts', 'today', 'week', 'lastTurn', 'phrase', 'resetForecast'];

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
  for (const key of ['alwaysOnTop', 'clickThrough', 'sound', 'accountResetAlerts', 'autoStart', 'followAntigravity', 'stayInAntigravityWindow', 'peekAtCorners', 'showBubble', 'mirror']) {
    if (typeof input[key] === 'boolean') s[key] = input[key];
  }
  s.scale = clamp(input.scale, 0.6, 1.6, DEFAULTS.scale);
  s.peekSidePercent = Math.round(clamp(input.peekSidePercent, 0, 200, DEFAULTS.peekSidePercent));
  s.peekBottomPercent = Math.round(clamp(input.peekBottomPercent, 0, 200, DEFAULTS.peekBottomPercent));
  s.opacity = clamp(input.opacity, 0.35, 1, DEFAULTS.opacity);
  s.refreshSeconds = clamp(input.refreshSeconds, 10, 600, DEFAULTS.refreshSeconds);
  s.autoHideSeconds = clamp(input.autoHideSeconds, 0, 300, DEFAULTS.autoHideSeconds);
  s.fiveHourTokenBudget = Math.round(clamp(input.fiveHourTokenBudget, 100_000, 1_000_000_000, DEFAULTS.fiveHourTokenBudget));
  s.weeklyTokenBudget = Math.round(clamp(input.weeklyTokenBudget, 500_000, 5_000_000_000, DEFAULTS.weeklyTokenBudget));
  if (input.quotaCalibration && typeof input.quotaCalibration === 'object' && !Array.isArray(input.quotaCalibration)) {
    const qc = input.quotaCalibration;
    const primary = typeof qc.primaryRemainingPercent === 'number' && Number.isFinite(qc.primaryRemainingPercent)
      ? Math.max(0, Math.min(100, Number(qc.primaryRemainingPercent.toFixed(1)))) : null;
    const secondary = typeof qc.secondaryRemainingPercent === 'number' && Number.isFinite(qc.secondaryRemainingPercent)
      ? Math.max(0, Math.min(100, Number(qc.secondaryRemainingPercent.toFixed(1)))) : null;
    const resetsAt = typeof qc.resetsAt === 'number' && Number.isFinite(qc.resetsAt) && qc.resetsAt > 0
      ? Math.floor(qc.resetsAt) : null;
    const calibratedAt = typeof qc.calibratedAt === 'number' && Number.isFinite(qc.calibratedAt) && qc.calibratedAt > 0
      ? Math.floor(qc.calibratedAt) : null;
    if (primary !== null && calibratedAt !== null) {
      s.quotaCalibration = { primaryRemainingPercent: primary, secondaryRemainingPercent: secondary, resetsAt, calibratedAt };
    }
  }
  if (typeof input.bucketId === 'string') s.bucketId = input.bucketId.slice(0, 100);
  if (MODES.includes(input.mode) || s.chatPageEnabled && input.mode === 'chat') s.mode = input.mode;
  s.bubblePageOrder = [...new Set((Array.isArray(input.bubblePageOrder) ? input.bubblePageOrder : []).filter(id => MODES.includes(id)))];
  s.bubblePageOrder.push(...MODES.filter(id => !s.bubblePageOrder.includes(id)));
  const hidden = new Set((Array.isArray(input.bubbleHiddenPages) ? input.bubbleHiddenPages : []).filter(id => MODES.includes(id)));
  if (hidden.size === MODES.length) hidden.delete(MODES.includes(input.defaultBubblePage) ? input.defaultBubblePage : s.mode);
  s.bubbleHiddenPages = s.bubblePageOrder.filter(id => hidden.has(id));
  s.defaultBubblePage = MODES.includes(input.defaultBubblePage) ? input.defaultBubblePage : s.mode;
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
};
