'use strict';
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, globalShortcut, dialog, shell, powerMonitor, clipboard, desktopCapturer } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const i18n = require('./i18n.js');
const { t } = i18n;
const { readSettings, writeSettings, sanitize, widgetDimensions, constrainPosition, snapBounds, mirrorForBounds, bottomCorner, cornerPeekOffset, projectVisualBounds, computeLyricsStageAnchor } = require('./settings.cjs');
const { CharacterLibrary } = require('./character-library.cjs');
const { AntigravityDataSource } = require('./antigravity-data.cjs');
const { AntigravityDesktopMonitor, buildLaunchArgs } = require('./antigravity-desktop.cjs');
const { watchStateChanges } = require('./auth-change-watch.cjs');
const { launchThroughExplorer } = require('./windows-launch.cjs');
const { prepareDataHome } = require('./data-home.cjs');
const { readDesktopObservation } = require('./desktop-observation.cjs');
const { WeatherService, demoWeather } = require('./weather-service.cjs');
const { FunEngine } = require('./fun-engine.cjs');
const { SystemVitalsMonitor, demoVitals } = require('./system-vitals.cjs');
const { WanderEngine } = require('./wander-engine.cjs');
const { LaserChaseEngine } = require('./laser-chase.cjs');
const { MediaService, demoMedia } = require('./media-service.cjs');
const { codexMcpStatus, installCodexMcp } = require('./codex-data.cjs');
const { ClipboardHistoryManager, demoClipboard } = require('./clipboard-history.cjs');
const { TypingRhythmService, demoTyping } = require('./typing-rhythm.cjs');
const { OcrService, demoOcr } = require('./ocr-service.cjs');
const { TranslateService } = require('./translate-service.cjs');
const { BeatDetectorService, demoBeat } = require('./beat-service.cjs');
const { LyricsService, LYRICS_LANGUAGES, demoLyrics, cleanQueryTitle } = require('./lyrics-service.cjs');
const { LyricsOffsetStore } = require('./lyrics-offset-store.cjs');
const { LyricsOverrideStore } = require('./lyrics-override-store.cjs');
const { FullscreenMonitor, rectsIntersect } = require('./fullscreen-monitor.cjs');
const { ColorPickerHistory, demoColors } = require('./color-picker-history.cjs');

app.setName('agent-assistant');
const demoMode = process.argv.includes('--demo');
const root = path.join(__dirname, '..');
const windowIcon = process.platform === 'win32' ? path.join(root, 'assets', 'app-icon.ico') : path.join(root, 'assets', 'icons', 'app-256.png');
const dataDir = prepareDataHome({ legacyDir: app.getPath('userData') });
process.env.ANTIGRAVITY_MAID_HOME = dataDir;
fs.mkdirSync(dataDir, { recursive: true });
app.setPath('userData', dataDir);
const settingsFile = path.join(dataDir, 'settings.json');
let settings = readSettings(settingsFile);
i18n.setLocale(settings.language);
let settingsRevision = 0;

let widget, settingsWindow, chatWindow, laserWindow, snipWindow, colorPickerWindow, chatService, tray, source, weatherService, funEngine, vitalsMonitor, mediaService, beatService, lyricsService, lyricsOffsetStore, lyricsOverrideStore, fullscreenMonitor, colorPickerHistory, clipboardManager, typingService, ocrService, translateService, wanderEngine, laserEngine, timer, codexPollTimer, hydrationTimer, agentActivityTimer, demoBeatTimer, controlServer, library, desktopMonitor, stopStateWatch, stateRefreshTimer;
let lyricsSearchTokens = new Map();
let lyricsSearchRevBySender = new Map();
let lyricsSearchRev = 0;
let lyricsSelectRev = 0;
let lyricsSearchAbort = null;
let lastMediaTrackGen = -1;
function invalidateLyricsSearchTokens(webContentsId = null) {
  if (webContentsId == null) {
    lyricsSearchTokens.clear();
    lyricsSearchRevBySender.clear();
    return;
  }
  for (const [tok, meta] of lyricsSearchTokens.entries()) {
    if (meta.webContentsId === webContentsId) lyricsSearchTokens.delete(tok);
  }
  lyricsSearchRevBySender.delete(webContentsId);
}
let demoMediaState = demoMedia();
let demoLyricsState = demoLyrics('bilingual');
let demoLyricsOffsets = new Map();
let demoLyricsOffsetRev = 0;
let demoColorItems = demoColors();
let wasMusicPlaying = false;
let demoClipboardItems = demoClipboard();
let demoTypingState = demoTyping();
let demoOcrState = demoOcr();
let snipSession = null;
let colorPickerSession = null;
let activeCaptureKind = null;
let activeCaptureToken = null;
let clipboardWriteEpoch = 0;
let fullscreenSuppressed = false;
let fullscreenState = { fullscreen: false, monitorRect: null };
let colorShortcutRegistered = true;
let ocrState = {
  available: process.platform === 'win32',
  busy: false,
  phase: 'idle',
  sourceText: '',
  translatedText: '',
  sourceLang: '',
  targetLang: '',
  directionLabel: '',
  ocrLanguage: '',
  provider: '',
  error: '',
  updatedAt: 0,
};
let lastObservedCodexTurnAt = null;
let codexWorkingActive = false;
let agentActivity = { status: 'idle', tool: '', updatedAt: 0 };
let lastHighLoadNoticeAt = 0;
let pointerHovered = false;
let followRegistered = null, followLaunchGeneration = 0, refreshGeneration = 0;
const followSupported = process.platform === 'win32' && app.isPackaged && !demoMode;
let followError = '';
let snapshot = { status: 'connecting', buckets: [], today: null, lastTurn: null };
let quitting = false, drag = null, refreshing = null, ownsControl = false;
let chatQuitPreparing = false, chatQuitPrepared = false;
let widgetInputSequence = 0;
let windowMode = null;
let widgetManuallyHidden = false;
let lyricsStageWindow = null;
let lyricsStageReady = false;
let lyricsStagePresented = false;
let lyricsSurface = 'normal';
let lyricsPlayingSessionId = 0;
let lyricsWasPlaying = false;
let lyricsLastTrackGen = -1;
let lyricsManualSessionId = -1;
let lyricsDismissedSessionId = -1;
let lyricsStageDrag = null;
let lyricsStagePointerInside = false;
let lastWidgetBounds = null;
let lyricsStageNative = {
  bounds: null,
  opacity: null,
  alwaysOnTop: null,
  ignoreMouse: null,
  payloadSig: '',
  anchorKey: '',
};
let lastCorner = null;
let visualMotion = null, poseTimer = null, poseResume = null, poseEpoch = 0;
let cornerPeekPreview = null, appearancePreview = null, appearancePreviewOrigin = null;

function save() { writeSettings(settingsFile, settings); }
function currentWeather() {
  if (demoMode) return demoWeather(settings.weatherUnit);
  return weatherService ? weatherService.snapshot() : { status: 'loading', unit: settings.weatherUnit };
}
function currentFun() {
  return funEngine ? funEngine.snapshot() : null;
}
function currentVitals() {
  if (demoMode) return demoVitals();
  return vitalsMonitor ? vitalsMonitor.snapshot() : null;
}
function isSleeping() {
  if (demoMode || settings.idleSleep === false) return false;
  if (agentActivity.status !== 'idle') return false;
  return (currentVitals()?.idleSeconds || 0) >= 300;
}
function setAgentActivity(status, tool = '', autoClearMs = 0) {
  clearTimeout(agentActivityTimer);
  agentActivityTimer = null;
  agentActivity = { status, tool: String(tool || '').slice(0, 48), updatedAt: Date.now() };
  if (autoClearMs > 0) {
    agentActivityTimer = setTimeout(() => {
      if (!quitting) {
        agentActivity = { status: 'idle', tool: '', updatedAt: Date.now() };
        broadcastWidgetState();
      }
    }, autoClearMs);
    agentActivityTimer.unref?.();
  }
  broadcastWidgetState();
}
function sendFunEvent(payload) {
  if (payload?.switchPage && payload.switchPage !== 'lyrics' && lyricsSurface !== 'normal') {
    dismissLyricsStageSession({ notify: false });
    if (widget && !widget.isDestroyed()) widget.webContents.send('state', state());
  }
  if (widget && !widget.isDestroyed()) widget.webContents.send('fun-event', payload);
}
function currentWandering() {
  return wanderEngine ? wanderEngine.state() : { enabled: settings.autoWander === true, active: false, phase: 'paused', direction: 0 };
}
function currentLaser() {
  return laserEngine ? laserEngine.state() : { active: false, phase: 'idle', direction: 0 };
}
function currentMedia() {
  if (demoMode) return { ...demoMediaState };
  if (settings.musicSync === false) return { available: process.platform === 'win32', active: false, status: 'stopped', title: '', artist: '', album: '', appId: '', appName: '', canToggle: false, canNext: false, canPrevious: false };
  return mediaService ? mediaService.snapshot() : { available: false, active: false, status: 'stopped', title: '', artist: '', album: '', appId: '', appName: '', canToggle: false, canNext: false, canPrevious: false };
}
function currentClipboard() {
  if (demoMode) return demoClipboardItems.map(it => ({ id: it.id, preview: it.preview, pinned: it.pinned, copiedAt: it.copiedAt, chars: it.chars }));
  if (settings.clipboardHistory === false) return [];
  return clipboardManager ? clipboardManager.snapshot() : [];
}
function currentTyping() {
  if (demoMode) return { ...demoTypingState };
  return typingService ? typingService.snapshot() : { enabled: settings.typingRhythm !== false, available: process.platform === 'win32', kpm: 0, todayKeys: 0, totalKeys: 0, peakKpm: 0, level: 'idle', labelZh: '☕ 休息待机', labelEn: '☕ Idle', bars: new Array(12).fill(0) };
}
function currentOcr() {
  if (demoMode) return { ...demoOcrState };
  return { ...ocrState };
}
function currentLyrics() {
  if (demoMode) return { ...demoLyricsState, language: settings.lyricsLang || 'bilingual' };
  return lyricsService ? lyricsService.snapshot() : {
    status: 'idle', trackKey: '', title: '', artist: '', synced: false, provider: '',
    language: settings.lyricsLang || 'bilingual', primaryLang: 'en', translating: false,
    hasNativeZh: false, hasRomaji: false, rows: [], translations: {}, error: '',
  };
}
function currentColors() {
  if (demoMode) return demoColorItems.map(it => ({ ...it }));
  return colorPickerHistory ? colorPickerHistory.snapshot() : [];
}
function currentRecordingKey(media = currentMedia()) {
  if (!media?.active) return '';
  if (typeof media.recordingKey === 'string' && media.recordingKey) return media.recordingKey;
  return media.title ? `${media.appId || ''}||${media.title}||${media.artist || ''}` : '';
}
function currentLyricsOffsetMs(media = currentMedia()) {
  const key = currentRecordingKey(media);
  if (!key) return 0;
  if (demoMode) return demoLyricsOffsets.get(key) || 0;
  return lyricsOffsetStore ? lyricsOffsetStore.get(key) : 0;
}
function currentLyricsOffsetRev() {
  return demoMode ? demoLyricsOffsetRev : (lyricsOffsetStore?.revision || 0);
}
function computeFullscreenSuppressed() {
  if (demoMode || quitting || settings.fullscreenAutoHide === false) return false;
  if (!fullscreenState?.fullscreen) return false;
  if (activeCaptureKind) return false;
  if (!fullscreenState.monitorRect) return true;
  const wb = currentWidgetAnchorBounds();
  if (!wb) return false;
  const display = screen.getDisplayMatching(wb) || screen.getPrimaryDisplay();
  const sf = display.scaleFactor || 1;
  const dispPhys = typeof screen.dipToScreenRect === 'function'
    ? screen.dipToScreenRect(null, display.bounds)
    : {
      x: Math.round(display.bounds.x * sf),
      y: Math.round(display.bounds.y * sf),
      width: Math.round(display.bounds.width * sf),
      height: Math.round(display.bounds.height * sf),
    };
  return rectsIntersect(dispPhys, fullscreenState.monitorRect);
}
function syncEffectiveVisibility() {
  const prevSuppressed = fullscreenSuppressed;
  fullscreenSuppressed = computeFullscreenSuppressed();
  if (fullscreenSuppressed && laserEngine?.active) {
    setLaserMode(false, { silent: true });
  }
  if (windowMode) {
    windowMode.setExternalHidden(fullscreenSuppressed);
  } else if (widget && !widget.isDestroyed() && !widgetManuallyHidden) {
    if (fullscreenSuppressed && widget.isVisible()) widget.hide();
    else if (!fullscreenSuppressed && !widget.isVisible()) widget.showInactive();
  }
  syncLyricsStageWindow({ reposition: !fullscreenSuppressed, pushState: !fullscreenSuppressed });
  if (prevSuppressed !== fullscreenSuppressed && !quitting && widget && !widget.isDestroyed() && !fullscreenSuppressed) {
    widget.webContents.send('state', state());
  }
}
function currentCodexMcp() {
  try { return codexMcpStatus({ codexHome: settings.codexHome || '' }); }
  catch { return { homeExists: false, installed: false, configPath: '', codexHome: '', cliAvailable: false }; }
}
function materializeMcpBridge() {
  const mcpDir = path.join(dataDir, 'mcp');
  fs.mkdirSync(mcpDir, { recursive: true });
  const srcDir = path.join(root, 'plugins', 'antigravity-maid-widget');
  const targetMcp = path.join(mcpDir, 'mcp.cjs');
  const targetPkg = path.join(mcpDir, 'plugin.json');
  fs.writeFileSync(targetMcp, fs.readFileSync(path.join(srcDir, 'mcp.cjs')));
  fs.writeFileSync(targetPkg, fs.readFileSync(path.join(srcDir, 'plugin.json')));
  return targetMcp;
}
function state() {
  const characters = library.list();
  const active = characters.find(item => item.id === settings.activeCharacterId && item.available) || characters.find(item => item.id === library.defaultId);
  const dock = cornerDockState();
  const media = currentMedia();
  return {
    settings, settingsRevision, snapshot,
    weather: currentWeather(),
    fun: currentFun(),
    vitals: currentVitals(),
    media,
    lyrics: currentLyrics(),
    lyricsOffsetMs: currentLyricsOffsetMs(media),
    lyricsOffsetRev: currentLyricsOffsetRev(),
    clipboard: currentClipboard(),
    typing: currentTyping(),
    ocr: currentOcr(),
    colors: currentColors(),
    colorShortcutRegistered,
    fullscreenSuppressed,
    codexMcp: currentCodexMcp(),
    agentActivity,
    sleeping: isSleeping(),
    wandering: currentWandering(),
    laser: currentLaser(),
    demo: demoMode, version: app.getVersion(), characters, followSupported, followError: t(followError),
    windowContainment: windowModeState(), cornerDock: dock, visualPose: visualPoseState(dock),
    lyricsSurface,
    externalLyricsStage: lyricsSurface === 'floating',
    activeCharacterId: active.id, characterUrl: active.url, walkUrls: active.walkUrls || [], pounceUrl: active.pounceUrl || null, musicUrl: active.musicUrl || null, characterName: i18n.characterName(active),
  };
}
function lyricsStageDimensions(sizeKey = settings.lyricsStageSize) {
  return sizeKey === 'medium' ? { width: 540, height: 174 } : { width: 640, height: 188 };
}
function lyricsStagePayload() {
  const characters = library.list();
  const active = characters.find(item => item.id === settings.activeCharacterId && item.available) || characters.find(item => item.id === library.defaultId);
  const anchor = computeLyricsStageBounds();
  const media = currentMedia();
  return {
    settings,
    media,
    lyrics: currentLyrics(),
    lyricsOffsetMs: currentLyricsOffsetMs(media),
    lyricsOffsetRev: currentLyricsOffsetRev(),
    activeCharacterId: active.id,
    characterUrl: active.url,
    hasStageOffset: Boolean(settings.lyricsStageOffset && (settings.lyricsStageOffset.x || settings.lyricsStageOffset.y)),
    stageAnchor: { pointerRatio: anchor.pointerRatio, placement: anchor.placement },
  };
}
function lyricsStagePayloadSig(p) {
  const m = p.media || {};
  const l = p.lyrics || {};
  const trSig = Object.keys(l.translations || {}).map(k => `${k}:${Object.keys(l.translations[k] || {}).length}`).join(',');
  return JSON.stringify([
    p.settings?.language, p.settings?.lyricsStageSize, p.settings?.lyricsLang, p.hasStageOffset,
    p.activeCharacterId, p.characterUrl, p.lyricsOffsetMs || 0, p.lyricsOffsetRev || 0,
    m.active, m.status, m.title, m.artist, m.durationMs, m.positionMs, m.lastUpdatedUtcMs, m.playbackRate, m.hasTimeline, m.trackGeneration, m.canToggle, m.canNext, m.canPrevious,
    l.status, l.trackKey, l.synced, l.isWordTimed === true, l.manualOverride === true, l.hasOverride === true, l.lyricsRevision || 0, l.provider, l.language, l.translating, Array.isArray(l.rows) ? l.rows.length : 0, trSig,
  ]);
}
function resetLyricsStageNativeCache() {
  lyricsStageNative = { bounds: null, opacity: null, alwaysOnTop: null, ignoreMouse: null, payloadSig: '', anchorKey: '' };
}
function syncLyricsStageMouseEvents() {
  if (!lyricsStageWindow || lyricsStageWindow.isDestroyed()) return;
  const nextIgnore = settings.clickThrough === true ? true : (!lyricsStageDrag && !lyricsStagePointerInside);
  if (lyricsStageNative.ignoreMouse === nextIgnore) return;
  lyricsStageNative.ignoreMouse = nextIgnore;
  lyricsStageWindow.setIgnoreMouseEvents(nextIgnore, { forward: true });
}
function reconcileLyricsPlaybackSession(media) {
  const active = media?.active === true;
  const playing = active && media?.status === 'playing';
  const gen = Number(media?.trackGeneration) || 0;
  if (playing) {
    if (!lyricsWasPlaying || gen !== lyricsLastTrackGen) {
      lyricsPlayingSessionId += 1;
      lyricsLastTrackGen = gen;
      lyricsDismissedSessionId = -1;
      lyricsManualSessionId = -1;
    }
    lyricsWasPlaying = true;
  } else {
    if (lyricsWasPlaying) {
      lyricsWasPlaying = false;
      lyricsManualSessionId = -1;
      lyricsDismissedSessionId = -1;
    }
    if (!active) {
      lyricsManualSessionId = -1;
      lyricsDismissedSessionId = -1;
    }
  }
  return { active, playing };
}
function desiredLyricsSurface() {
  if (quitting || !widget || widget.isDestroyed() || widgetManuallyHidden || fullscreenSuppressed || !widget.isVisible()) return 'normal';
  if (settings.showBubble === false || settings.musicSync === false) return 'normal';
  if (Array.isArray(settings.bubbleHiddenPages) && settings.bubbleHiddenPages.includes('lyrics')) return 'normal';
  const media = currentMedia();
  const { active, playing } = reconcileLyricsPlaybackSession(media);
  if (!active) return 'normal';
  const target = windowMode?.enabled === true ? 'inline' : 'floating';
  if (!playing) {
    return lyricsManualSessionId === lyricsPlayingSessionId && lyricsManualSessionId >= 0 ? target : 'normal';
  }
  if (lyricsManualSessionId === lyricsPlayingSessionId) return target;
  if (settings.autoLyricsBubble === false) return 'normal';
  if (lyricsDismissedSessionId === lyricsPlayingSessionId) return 'normal';
  return target;
}
function dismissLyricsStageSession({ notify = true } = {}) {
  const media = currentMedia();
  reconcileLyricsPlaybackSession(media);
  lyricsManualSessionId = -1;
  lyricsDismissedSessionId = lyricsPlayingSessionId;
  syncLyricsStageWindow({ reposition: false, pushState: false });
  if (notify && widget && !widget.isDestroyed()) widget.webContents.send('state', state());
}
function openLyricsStageSession({ notify = true } = {}) {
  const media = currentMedia();
  reconcileLyricsPlaybackSession(media);
  lyricsManualSessionId = lyricsPlayingSessionId;
  lyricsDismissedSessionId = -1;
  syncLyricsStageWindow({ reposition: true, pushState: true });
  if (notify && widget && !widget.isDestroyed()) widget.webContents.send('state', state());
}
function currentWidgetAnchorBounds(overrideBounds = null) {
  const size = dimensions();
  if (overrideBounds && Number.isFinite(overrideBounds.x) && Number.isFinite(overrideBounds.y)) {
    return { x: Math.round(overrideBounds.x), y: Math.round(overrideBounds.y), width: size.width, height: size.height };
  }
  if (windowMode?.enabled) {
    const wb = windowMode.getBounds();
    return { x: wb.x, y: wb.y, width: size.width, height: size.height };
  }
  if (lastWidgetBounds) {
    return { x: lastWidgetBounds.x, y: lastWidgetBounds.y, width: size.width, height: size.height };
  }
  if (!widget || widget.isDestroyed()) return null;
  const wb = widget.getBounds();
  return { x: wb.x, y: wb.y, width: size.width, height: size.height };
}
function computeLyricsStageBounds(overrideWidgetBounds = null) {
  const size = lyricsStageDimensions();
  const wb = currentWidgetAnchorBounds(overrideWidgetBounds);
  if (!wb) {
    return computeLyricsStageAnchor({
      widgetBounds: null,
      area: screen.getPrimaryDisplay().workArea,
      size,
      offset: settings.lyricsStageOffset,
    });
  }
  const pose = visualPoseState().offset || { x: 0, y: 0 };
  const sx = wb.width / 380;
  const sy = wb.height / 480;
  const refPoint = {
    x: Math.round(wb.x + (settings.mirror ? 160 : 220) * sx + pose.x),
    y: Math.round(wb.y + 185 * sy + pose.y),
  };
  const area = screen.getDisplayNearestPoint(refPoint).workArea;
  return computeLyricsStageAnchor({
    widgetBounds: wb,
    mirror: settings.mirror === true,
    poseOffset: pose,
    area,
    size,
    offset: settings.lyricsStageOffset,
  });
}
function applyLyricsStageBounds(win, target, { lockSize = false } = {}) {
  const rect = {
    x: Math.round(target.x),
    y: Math.round(target.y),
    width: Math.round(target.width),
    height: Math.round(target.height),
  };
  // Always lock min/max size and use setBounds() (NEVER setPosition()!): on Windows 125%/150% DPI,
  // BrowserWindow.setPosition() accumulates +1 DIP width per move call, inflating the bubble during drags!
  if (lockSize) {
    try {
      win.setMinimumSize(rect.width, rect.height);
      win.setMaximumSize(rect.width, rect.height);
    } catch {}
  }
  win.setBounds(rect);
  lyricsStageNative.bounds = rect;
}
function sendLyricsStageAnchor(win, target) {
  if (!win || win.isDestroyed() || !lyricsStageReady || !target) return;
  const ratio = Math.round((Number(target.pointerRatio) || 0.5) * 1000) / 1000;
  const placement = target.placement === 'below' ? 'below' : 'above';
  const key = `${placement}|${ratio}`;
  if (key === lyricsStageNative.anchorKey) return;
  lyricsStageNative.anchorKey = key;
  win.webContents.send('lyrics-stage-anchor', { pointerRatio: ratio, placement });
}
function ensureLyricsStageWindow() {
  if (lyricsStageWindow && !lyricsStageWindow.isDestroyed()) return lyricsStageWindow;
  const bounds = computeLyricsStageBounds();
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: bounds.width,
    minHeight: bounds.height,
    maxWidth: bounds.width,
    maxHeight: bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    icon: windowIcon,
    hasShadow: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'lyrics-stage-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  lyricsStageWindow = win;
  lyricsStageReady = false;
  lyricsStagePresented = false;
  lyricsStagePointerInside = false;
  resetLyricsStageNativeCache();
  lyricsStageNative.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  secureWindow(win);
  win.on('close', event => {
    if (!quitting) {
      event.preventDefault();
      dismissLyricsStageSession({ notify: true });
    }
  });
  win.once('closed', () => {
    if (lyricsStageWindow === win) {
      lyricsStageWindow = null;
      lyricsStageReady = false;
      lyricsStagePresented = false;
      lyricsStageDrag = null;
      lyricsStagePointerInside = false;
      resetLyricsStageNativeCache();
      if (lyricsSurface === 'floating') lyricsSurface = 'normal';
    }
  });
  win.once('ready-to-show', () => {
    if (lyricsStageWindow !== win || win.isDestroyed()) return;
    lyricsStageReady = true;
    lyricsStageNative.payloadSig = '';
    lyricsStageNative.anchorKey = '';
    const changed = syncLyricsStageWindow({ reposition: true, pushState: true, forceBounds: true });
    if (changed && widget && !widget.isDestroyed()) {
      widget.webContents.send('state', state());
    }
  });
  void win.loadFile(path.join(__dirname, 'lyrics-stage.html')).catch(() => {});
  return win;
}
function closeLyricsStageWindow() {
  if (lyricsStageWindow && !lyricsStageWindow.isDestroyed()) {
    try { lyricsStageWindow.destroy(); } catch {}
  }
  lyricsStageWindow = null;
  lyricsStageReady = false;
  lyricsStagePresented = false;
  lyricsStageDrag = null;
  lyricsStagePointerInside = false;
  resetLyricsStageNativeCache();
  if (lyricsSurface === 'floating') lyricsSurface = 'normal';
}
function syncLyricsStageWindow({ reposition = true, pushState = true, forceBounds = false, widgetBounds = null } = {}) {
  const prevSurface = lyricsSurface;
  const desired = desiredLyricsSurface();
  if (desired !== 'floating') {
    lyricsStagePresented = false;
    lyricsSurface = desired;
    if (lyricsStageWindow && !lyricsStageWindow.isDestroyed() && lyricsStageWindow.isVisible()) {
      lyricsStageWindow.hide();
    }
    return prevSurface !== lyricsSurface;
  }
  const win = ensureLyricsStageWindow();
  if (!win || win.isDestroyed()) return false;

  const opacity = effectiveAppearanceSettings().opacity;
  if (lyricsStageNative.opacity !== opacity) {
    lyricsStageNative.opacity = opacity;
    win.setOpacity(opacity);
  }
  const aot = settings.alwaysOnTop === true;
  if (lyricsStageNative.alwaysOnTop !== aot) {
    lyricsStageNative.alwaysOnTop = aot;
    try { win.setAlwaysOnTop(aot, aot ? 'screen-saver' : 'normal'); } catch {}
  }
  syncLyricsStageMouseEvents();

  // Compare against last *requested* DIP bounds (never win.getBounds()!) and always apply
  // via setBounds() with locked min/max size so Windows 125%/150% DPI NEVER flickers or inflates!
  let target = null;
  if (reposition && !lyricsStageDrag) {
    target = computeLyricsStageBounds(widgetBounds);
    const prev = forceBounds ? null : lyricsStageNative.bounds;
    const resized = !prev || prev.width !== target.width || prev.height !== target.height;
    const moved = !prev || prev.x !== target.x || prev.y !== target.y;
    if (resized || moved) {
      applyLyricsStageBounds(win, target, { lockSize: resized });
    }
    sendLyricsStageAnchor(win, target);
  }
  if (pushState && lyricsStageReady) {
    const payload = lyricsStagePayload();
    const sig = lyricsStagePayloadSig(payload);
    if (sig !== lyricsStageNative.payloadSig) {
      lyricsStageNative.payloadSig = sig;
      win.webContents.send('lyrics-stage-state', payload);
    }
    if (target) sendLyricsStageAnchor(win, target);
  }
  if (lyricsStageReady) {
    if (!win.isVisible()) {
      win.showInactive();
    }
    lyricsStagePresented = true;
    lyricsSurface = 'floating';
  } else {
    // Keep normal bubble visible until floating stage finishes loading and presents cleanly
    lyricsStagePresented = false;
    lyricsSurface = 'normal';
  }
  return prevSurface !== lyricsSurface;
}
function broadcast() {
  syncLyricsStageWindow({ reposition: true, pushState: true });
  const payload = state();
  for (const win of [widget, settingsWindow, chatWindow]) if (win && !win.isDestroyed()) win.webContents.send('state', payload);
}
function broadcastWidgetState() {
  syncLyricsStageWindow({ reposition: true, pushState: true });
  if (widget && !widget.isDestroyed()) widget.webContents.send('state', state());
}
function effectivePeekSettings() {
  return settings.peekAtCorners && cornerPeekPreview ? { ...settings, ...cornerPeekPreview } : settings;
}
function effectiveAppearanceSettings() {
  return appearancePreview ? { ...settings, ...appearancePreview } : settings;
}
function appearanceBounds(origin, size = dimensions()) {
  const area = screen.getDisplayMatching(origin.bounds).workArea;
  const position = origin.corner ? {
    x: origin.corner === 'left' ? area.x : area.x + area.width - size.width,
    y: area.y + area.height - size.height,
  } : origin.bounds;
  return { ...constrainPosition({ ...position, ...size }, area), ...size };
}
function captureAppearanceOrigin() {
  const contained = windowMode?.enabled === true;
  const bounds = { ...(contained ? windowMode.getBounds() : widget.getBounds()), ...dimensions() };
  const area = contained ? windowMode.getArea() : screen.getDisplayMatching(bounds).workArea;
  return { bounds, contained, corner: area ? bottomCorner(bounds, area) : null };
}
function applyAppearanceGeometry(origin, resize = true) {
  if (!widget || widget.isDestroyed()) return;
  widget.setOpacity(effectiveAppearanceSettings().opacity);
  if (!resize) return;
  if (visualMotion?.visual) {
    const area = poseArea(visualMotion.visual);
    if (area) {
      const projected = projectVisualBounds({ ...visualMotion.visual, ...dimensions() }, area);
      visualMotion.offset = projected.offset;
      lastWidgetBounds = { ...projected.bounds };
      if (!windowMode?.moveTo(projected.bounds.x, projected.bounds.y)) widget.setBounds(projected.bounds);
    }
  } else if (windowMode?.enabled) {
    windowMode.refreshSize();
  } else {
    const bounds = appearanceBounds(origin), current = widget.getBounds();
    lastWidgetBounds = { ...bounds };
    if (['x', 'y', 'width', 'height'].some(key => current[key] !== bounds[key])) widget.setBounds(bounds);
  }
  if (lyricsStagePresented) syncLyricsStageWindow({ reposition: true, pushState: false, widgetBounds: lastWidgetBounds });
}
function clearPreviews(notify = true, restore = true) {
  const origin = appearancePreviewOrigin, changed = !!cornerPeekPreview || !!appearancePreview;
  cornerPeekPreview = null; appearancePreview = null; appearancePreviewOrigin = null;
  if (origin && restore) applyAppearanceGeometry(origin);
  if (notify && changed) broadcastWidgetState();
  return origin;
}
function previewAppearance(patch) {
  if (patch === null) { clearPreviews(); return state(); }
  const limits = { scale: [0.6, 1.6], opacity: [0.35, 1] };
  const keys = patch && typeof patch === 'object' && !Array.isArray(patch) ? Reflect.ownKeys(patch) : [];
  if (!keys.length || keys.some(key => !Object.hasOwn(limits, key) || typeof patch[key] !== 'number' ||
    !Number.isFinite(patch[key]) || patch[key] < limits[key][0] || patch[key] > limits[key][1])) {
    throw new TypeError(t('无效的外观预览参数'));
  }
  const before = dimensions();
  if (!appearancePreviewOrigin) appearancePreviewOrigin = captureAppearanceOrigin();
  appearancePreview = { ...appearancePreview, ...patch };
  const after = dimensions(), resized = before.width !== after.width || before.height !== after.height;
  applyAppearanceGeometry(appearancePreviewOrigin, resized);
  broadcastWidgetState(); return state();
}
function previewCornerPeek(patch) {
  if (patch === null) { clearPreviews(); return state(); }
  if (patch !== null) {
    const keys = patch && typeof patch === 'object' && !Array.isArray(patch) ? Reflect.ownKeys(patch) : [];
    if (!keys.length || keys.some(key => !['peekSidePercent', 'peekBottomPercent'].includes(key) ||
      typeof patch[key] !== 'number' || !Number.isFinite(patch[key]) || !Number.isInteger(patch[key]) || patch[key] < 0 || patch[key] > 200)) {
      throw new TypeError(t('无效的底角预览参数'));
    }
  }
  cornerPeekPreview = settings.peekAtCorners && patch !== null ? { ...cornerPeekPreview, ...patch } : null;
  broadcastWidgetState();
  return state();
}
function saveDraggedPosition(position, area) {
  let saved = position;
  if (appearancePreview) {
    const size = widgetDimensions(settings.scale), corner = bottomCorner({ ...position, ...dimensions() }, area);
    const target = corner ? {
      x: corner === 'left' ? area.x : area.x + area.width - size.width,
      y: area.y + area.height - size.height,
    } : position;
    saved = snapBounds({ ...target, ...size }, area);
    if (appearancePreviewOrigin && !windowMode?.enabled) {
      appearancePreviewOrigin.bounds = { x: saved.x, y: saved.y, ...size };
      appearancePreviewOrigin.corner = bottomCorner(appearancePreviewOrigin.bounds, area);
    }
  }
  if (!windowMode?.enabled) settings.position = { x: saved.x, y: saved.y };
  settings.mirror = saved.mirror; save();
}
function dimensions() { return widgetDimensions(effectiveAppearanceSettings().scale); }
function cornerDockState() {
  if (!widget || widget.isDestroyed()) return { corner: null, peeking: false };
  const contained = windowMode?.enabled;
  const bounds = { ...(contained ? windowMode.getBounds() : widget.getBounds()), ...dimensions() };
  const area = contained ? windowMode.getArea() : screen.getDisplayMatching(bounds).workArea;
  const corner = area ? bottomCorner(bounds, area) : contained ? lastCorner : null;
  lastCorner = corner;
  return { corner, peeking: !!corner && settings.peekAtCorners && !drag?.moved && !visualMotion };
}
function visualPoseState(dock = cornerDockState()) {
  return { offset: visualMotion ? { ...visualMotion.offset } : cornerPeekOffset(dock.peeking ? dock.corner : null, dimensions(), effectivePeekSettings()), moving: !!visualMotion };
}
function cancelPose(clear = false) {
  poseEpoch++; clearTimeout(poseTimer); poseTimer = null; poseResume = null;
  if (clear) visualMotion = null;
}
function poseArea(visual) {
  return windowMode?.enabled ? windowMode.getArea() : screen.getDisplayMatching({ ...visual, ...dimensions() }).workArea;
}
function applyVisualPose(visual, phase, area = poseArea(visual)) {
  if (!area) return false;
  const projected = projectVisualBounds({ ...visual, ...dimensions() }, area);
  visualMotion = { visual: { ...visual }, offset: projected.offset, phase };
  setWidgetPosition(projected.bounds.x, projected.bounds.y);
  broadcast();
  return true;
}
function rebasePoseDrag() {
  if (!drag?.poseMode || !windowMode?.enabled) return;
  const area = windowMode.getArea();
  if (!area || drag.area && ['x', 'y', 'width', 'height'].every(key => area[key] === drag.area[key])) return;
  const bounds = windowMode.getBounds(), offset = visualPoseState().offset;
  const visual = { x: bounds.x + offset.x, y: bounds.y + offset.y };
  drag.visualOrigin = { x: visual.x - (drag.lastCursor.x - drag.cursor.x), y: visual.y - (drag.lastCursor.y - drag.cursor.y) };
  drag.visual = visual; drag.area = { ...area };
  if (visualMotion) visualMotion.visual = { ...visual };
}
function settleVisualPose(from, canonical, area) {
  cancelPose();
  const epoch = poseEpoch, size = dimensions(), started = Date.now();
  const anchor = {
    x: area.width > size.width ? (canonical.x - area.x) / (area.width - size.width) : 1,
    y: area.height > size.height ? (canonical.y - area.y) / (area.height - size.height) : 1,
  };
  const offset = cornerPeekOffset(settings.peekAtCorners ? bottomCorner({ ...canonical, ...size }, area) : null, size, effectivePeekSettings());
  const target = { x: canonical.x + offset.x, y: canonical.y + offset.y };
  if (Math.hypot(target.x - from.x, target.y - from.y) < 0.01) {
    visualMotion = null; setWidgetPosition(canonical.x, canonical.y); broadcast(); return;
  }
  const frame = () => {
    if (epoch !== poseEpoch || quitting || !widget || widget.isDestroyed()) return;
    const liveArea = poseArea(target);
    if (!liveArea) { poseTimer = null; poseResume = frame; return; }
    const size = dimensions();
    const position = {
      x: Math.round(liveArea.x + anchor.x * (liveArea.width - size.width)),
      y: Math.round(liveArea.y + anchor.y * (liveArea.height - size.height)),
    };
    const inset = cornerPeekOffset(settings.peekAtCorners ? bottomCorner({ ...position, ...size }, liveArea) : null, size, effectivePeekSettings());
    const goal = { x: position.x + inset.x, y: position.y + inset.y };
    const start = { x: from.x + liveArea.x - area.x, y: from.y + liveArea.y - area.y };
    const progress = Math.min(1, Math.max(0, (Date.now() - started) / 180)), eased = 1 - (1 - progress) ** 3;
    applyVisualPose({ x: start.x + (goal.x - start.x) * eased, y: start.y + (goal.y - start.y) * eased }, 'settle', liveArea);
    if (progress < 1) poseTimer = setTimeout(frame, 16);
    else { poseTimer = null; visualMotion = null; setWidgetPosition(position.x, position.y); broadcast(); }
  };
  frame();
}
function windowModeChanged() {
  rebasePoseDrag();
  if (poseResume && windowMode?.getArea()) {
    const resume = poseResume; poseResume = null; poseTimer = setTimeout(resume, 0);
  }
  syncMirror(); broadcast();
}
function syncMirror() {
  if (appearancePreview || !widget || widget.isDestroyed()) return false;
  const contained = windowMode?.enabled;
  const bounds = { ...(contained ? windowMode.getBounds() : (lastWidgetBounds || widget.getBounds())), ...dimensions() };
  const area = contained ? windowMode.getArea() : screen.getDisplayMatching(bounds).workArea;
  if (!area) return false;
  const mirror = mirrorForBounds(bounds, area);
  if (settings.mirror === mirror) return false;
  settings.mirror = mirror;
  return true;
}
function windowModeState() {
  return windowMode?.getState() || {
    supported: ['win32', 'darwin'].includes(process.platform),
    enabled: settings.stayInAntigravityWindow,
    visible: false,
    reason: settings.stayInAntigravityWindow ? 'unknown' : 'disabled',
  };
}
function syncWindowMode() {
  if (!windowMode) {
    const { AntigravityWindowMode } = require('./window-mode.cjs');
    windowMode = new AntigravityWindowMode({
      widget, screen, getSize: dimensions, onStatus: windowModeChanged, onRecreate: rebuildWidget,
      allowNativeChild: false,
    });
    if (widgetManuallyHidden) windowMode.hide();
    if (fullscreenSuppressed) windowMode.setExternalHidden(true);
  }
  windowMode?.configure(settings.stayInAntigravityWindow, { position: settings.position, alwaysOnTop: settings.alwaysOnTop });
}
function setWidgetPosition(x, y) {
  const size = dimensions();
  const nextBounds = { x: Math.round(x), y: Math.round(y), ...size };
  lastWidgetBounds = nextBounds;
  if (!windowMode?.moveTo(nextBounds.x, nextBounds.y)) widget.setBounds(nextBounds);
  const mirrored = syncMirror();
  if (lyricsStagePresented) syncLyricsStageWindow({ reposition: true, pushState: false, widgetBounds: nextBounds });
  if (mirrored) broadcast();
}
function applyWindowSettings() {
  widget.setOpacity(effectiveAppearanceSettings().opacity);
  widget.setIgnoreMouseEvents(settings.clickThrough, { forward: true });
  syncWindowMode();
  if (windowMode?.enabled) windowMode.refreshSize();
  else {
    const old = lastWidgetBounds || widget.getBounds();
    const size = dimensions();
    const area = screen.getDisplayMatching(old).workArea;
    const p = constrainPosition({ ...old, ...size }, area);
    lastWidgetBounds = { ...p, ...size };
    widget.setBounds(lastWidgetBounds);
  }
  syncMirror();
  if (lyricsStagePresented) syncLyricsStageWindow({ reposition: true, pushState: false, widgetBounds: lastWidgetBounds });
  syncDesktopFollow();
  updateTray();
}
function readyWatcherRecord() {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(dataDir, 'watcher.json'), 'utf8'));
    if (!Number.isInteger(record.pid) || record.pid <= 0 || record.version !== app.getVersion() ||
        typeof record.executable !== 'string' || path.resolve(record.executable).toLowerCase() !== path.resolve(process.execPath).toLowerCase() ||
        typeof record.loginStartupEnabled !== 'boolean') return null;
    process.kill(record.pid, 0);
    return record;
  } catch { return null; }
}
function dispatchDesktopWatcher(extraArgs = []) {
  return launchThroughExplorer({
    executable: process.execPath,
    args: [...buildLaunchArgs({ packaged: app.isPackaged, appRoot: root, flag: '--watch-antigravity' }), '--maid-home=' + dataDir, ...extraArgs],
    cwd: path.dirname(process.execPath),
  });
}
async function ensureDesktopWatcher(generation) {
  await dispatchDesktopWatcher();
  const deadline = Date.now() + 6000;
  while (!quitting && settings.followAntigravity && generation === followLaunchGeneration) {
    const record = readyWatcherRecord();
    if (record) return record;
    if (Date.now() >= deadline) throw new Error('watcher-not-ready');
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}
async function disableDesktopWatcher(generation) {
  const requestId = crypto.randomUUID();
  await dispatchDesktopWatcher(['--follow-request=' + requestId]);
  const deadline = Date.now() + 6000;
  while (!quitting && !settings.followAntigravity && generation === followLaunchGeneration) {
    let record;
    try { record = JSON.parse(fs.readFileSync(path.join(dataDir, 'follow-startup.json'), 'utf8')); } catch {}
    if (record?.requestId === requestId && record.version === app.getVersion() &&
        typeof record.executable === 'string' && path.resolve(record.executable).toLowerCase() === path.resolve(process.execPath).toLowerCase()) {
      if (record.loginStartupEnabled !== false || record.loginStartupError) throw new Error('startup-removal-failed');
      return;
    }
    if (Date.now() >= deadline) throw new Error('startup-removal-not-confirmed');
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}
function syncDesktopFollow() {
  if (!followSupported || followRegistered === settings.followAntigravity) return;
  const generation = ++followLaunchGeneration;
  try {
    followError = ''; followRegistered = settings.followAntigravity;
    if (settings.followAntigravity) {
      void ensureDesktopWatcher(generation).then(record => {
        if (!record || quitting || !settings.followAntigravity || generation !== followLaunchGeneration) return;
        followError = record.loginStartupEnabled ? '' : 'Windows 登录启动项未启用，请在系统启动应用中开启 AntigravityMaidFollow。';
        broadcast();
      }).catch(() => {
        if (quitting || !settings.followAntigravity || generation !== followLaunchGeneration) return;
        followError = '后台启动助手未能就绪，请重新开启跟随开关；需保持 Windows 资源管理器运行。';
        followRegistered = null; broadcast();
      });
      desktopMonitor?.stop();
      desktopMonitor = new AntigravityDesktopMonitor({
        query: () => readDesktopObservation({ dataDir, executable: process.execPath, version: app.getVersion() }),
        onMissing: () => { if (settings.followAntigravity && !quitting) app.quit(); },
      });
      desktopMonitor.start();
    } else {
      desktopMonitor?.stop(); desktopMonitor = null;
      void disableDesktopWatcher(generation).catch(() => {
        if (quitting || settings.followAntigravity || generation !== followLaunchGeneration) return;
        followError = '未能移除 Windows 登录启动项，请重新开启再关闭跟随开关。';
        followRegistered = null; broadcast();
      });
    }
  } catch {
    followRegistered = null;
    followError = '未能保存自动跟随设置，请检查 Windows 启动项权限后重试。';
  }
}
function updateSettings(patch) {
  const appearanceOrigin = clearPreviews(false, false);
  cancelPose(true);
  if (drag?.poseMode) drag = null;
  const { characterPath, activeCharacterId, position, ...safe } = patch || {};
  const previous = settings, previousRevision = settingsRevision;
  settings = sanitize({ ...settings, ...safe });
  if (appearanceOrigin && !appearanceOrigin.contained && !settings.stayInAntigravityWindow && Object.hasOwn(safe, 'scale')) {
    const bounds = appearanceBounds(appearanceOrigin, widgetDimensions(settings.scale));
    settings.position = { x: bounds.x, y: bounds.y };
    settings.mirror = mirrorForBounds(bounds, screen.getDisplayMatching(bounds).workArea);
  }
  settingsRevision++;
  try { save(); }
  catch (error) {
    settings = previous; settingsRevision = previousRevision;
    if (appearanceOrigin) applyAppearanceGeometry(appearanceOrigin);
    broadcast(); throw error;
  }
  i18n.setLocale(settings.language);
  if (appearanceOrigin) applyAppearanceGeometry(appearanceOrigin);
  if (Object.hasOwn(safe, 'lyricsStageSize') || Object.hasOwn(safe, 'lyricsStageOffset')) {
    lyricsStageNative.bounds = null;
  }
  applyWindowSettings(); schedule(); scheduleHydration(); wanderEngine?.setEnabled(settings.autoWander === true); broadcast();
  if ((Object.hasOwn(safe, 'weatherCity') || Object.hasOwn(safe, 'language')) && !demoMode && weatherService) {
    void weatherService.refresh({ force: true });
  }
  if ((Object.hasOwn(safe, 'codexEnabled') || Object.hasOwn(safe, 'codexHome')) && !demoMode) {
    conversationServices?.status?.invalidate?.();
    void refresh({ manual: false });
  }
  if (Object.hasOwn(safe, 'musicSync') && !demoMode && mediaService) {
    if (safe.musicSync === false) beatService?.setActive(false);
    void mediaService.poll();
  }
  if (Object.hasOwn(safe, 'lyricsLang')) {
    if (demoMode) {
      demoLyricsState = demoLyrics(settings.lyricsLang);
      broadcastWidgetState();
    } else if (lyricsService) {
      void lyricsService.setLanguage(settings.lyricsLang);
    }
  }
  if (Object.hasOwn(safe, 'typingRhythm') && !demoMode && typingService) {
    typingService.syncEnabled();
  }
  if (Object.hasOwn(safe, 'clipboardHistory') && safe.clipboardHistory === false && clipboardManager) {
    clipboardManager.clear({ includePinned: true });
  }
  if (Object.hasOwn(safe, 'fullscreenAutoHide') && !demoMode) {
    fullscreenMonitor?.syncEnabled();
    syncEffectiveVisibility();
  }
  if (['chatApiKey','codexEnabled','codexHome'].some(key => Object.hasOwn(safe, key)) && chatService) {
    void chatService.listModels().catch(() => {});
  }
  return state();
}
function updateTray() {
  i18n.register?.({ '桌宠聊天': 'Companion chat' });
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.setTitle(t('Agent 助手 · 设置'));
  if (!tray) return;
  tray.setToolTip(t('Agent 助手 · 时间天气与陪伴'));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('显示 Agent 助手 · Ctrl+Alt+M'), click: show },
    { label: t('刷新天气与状态'), click: () => refresh({ manual: true }) },
    {
      label: t('趣味娱乐盒'),
      submenu: [
        { label: t('投喂小鱼干 🐟'), click: () => handleFunCommand({ mode: 'feed', snack: 'fish' }) },
        { label: t('今日码农运势 🎋'), click: () => handleFunCommand({ mode: 'fortune', reroll: false, switchPage: 'fun' }) },
        { label: t('今天吃什么 🍜'), click: () => handleFunCommand({ mode: 'lunch', switchPage: 'fun' }) },
        { label: t('开始 25 分钟专注 🍅'), click: () => handleFunCommand({ mode: 'pomodoro', minutes: 25, switchPage: 'pomodoro' }) },
        { label: t('开启雨声白噪音 🌧️'), click: () => handleFunCommand({ mode: 'ambient', preset: 'rain', switchPage: 'desk' }) },
        { label: t('🎵 播放 / 暂停音乐'), click: () => void handleFunCommand({ mode: 'media', command: 'toggle' }) },
        { label: t('⏭ 下一首音乐'), click: () => void handleFunCommand({ mode: 'media', command: 'next' }) },
        { label: t('📸 区域截图取字 · Ctrl+Alt+O'), click: () => void startScreenOcr({ autoTranslate: false }) },
        { label: t('🌐 区域截图翻译 · Ctrl+Alt+T'), click: () => void startScreenOcr({ autoTranslate: true }) },
        { label: colorShortcutRegistered ? t('🎨 屏幕取色 · Ctrl+Alt+C') : t('🎨 屏幕取色'), click: () => void startColorPicker() },
        { label: t('🐾 桌面自主漫步'), type: 'checkbox', checked: settings.autoWander, enabled: !settings.stayInAntigravityWindow, click: i => updateSettings({ autoWander: i.checked }) },
        { label: t('🔴 逗猫激光笔 · Ctrl+Alt+L'), type: 'checkbox', checked: currentLaser().active, click: i => setLaserMode(i.checked) },
        { label: t('庆祝撒花 ✨'), click: () => handleFunCommand({ mode: 'celebrate' }) },
      ],
    },
    { label: t('📸 区域截图取字 · Ctrl+Alt+O'), click: () => void startScreenOcr({ autoTranslate: false }) },
    { label: t('🌐 区域截图翻译 · Ctrl+Alt+T'), click: () => void startScreenOcr({ autoTranslate: true }) },
    { label: colorShortcutRegistered ? t('🎨 屏幕取色 · Ctrl+Alt+C') : t('🎨 屏幕取色'), click: () => void startColorPicker() },
    { label: t('桌宠聊天'), click: openChatManager },
    { label: t('切换形象'), submenu: characterMenuItems() },
    { label: t('设置'), click: openSettings },
    { type: 'separator' },
    { label: t('鼠标穿透 · Ctrl+Alt+Shift+M'), type: 'checkbox', checked: settings.clickThrough, click: i => updateSettings({ clickThrough: i.checked }) },
    { label: t('🐾 桌面自主漫步'), type: 'checkbox', checked: settings.autoWander, enabled: !settings.stayInAntigravityWindow, click: i => updateSettings({ autoWander: i.checked }) },
    { label: t('🔴 逗猫激光笔 · Ctrl+Alt+L'), type: 'checkbox', checked: currentLaser().active, click: i => setLaserMode(i.checked) },
    { label: t('始终置顶'), type: 'checkbox', checked: settings.alwaysOnTop, click: i => updateSettings({ alwaysOnTop: i.checked }) },
    { label: t('仅在 Antigravity 窗口内显示'), type: 'checkbox', checked: settings.stayInAntigravityWindow, click: i => updateSettings({ stayInAntigravityWindow: i.checked }) },
    { label: t('重置位置'), click: resetPosition },
    { label: t('隐藏挂件'), click: hide },
    { type: 'separator' },
    { label: t('退出'), click: () => app.quit() },
  ]));
}
function characterMenuItems() {
  const activeId = state().activeCharacterId;
  return [
    ...library.list().map(item => ({ label: i18n.characterName(item).replace(/&/g, '&&'), type: 'radio', checked: item.id === activeId, enabled: item.available, click: () => selectCharacter(item.id) })),
    { type: 'separator' },
    { label: t('管理形象…'), click: openSettings },
  ];
}
function selectCharacter(id) {
  const item = library.get(id);
  if (!item || !item.available) throw new Error(t('该形象不存在或图片已损坏，请重新导入。'));
  settings.activeCharacterId = item.id;
  settings.characterPath = '';
  save(); updateTray(); broadcast();
  return state();
}
async function validateBrowserImage(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error(t('请选择本地图片。'));
  const info = fs.statSync(file);
  if (!info.isFile() || info.size > 15 * 1024 * 1024) throw new Error(t('请选择小于 15 MB 的图片。'));
  if (!/\.(gif|webp)$/i.test(file)) return;
  const url = require('node:url').pathToFileURL(file).href;
  const decoded = await widget.webContents.executeJavaScript(`new Promise(resolve => {
    const img = new Image(); let finished = false;
    const done = value => { if(finished)return;finished=true;clearTimeout(timer);img.onload=null;img.onerror=null;img.src='';resolve(value); };
    const timer = setTimeout(()=>done(null),5000);
    img.onload = () => done({width:img.naturalWidth,height:img.naturalHeight});
    img.onerror = () => done(null);
    img.src = ${JSON.stringify(url)};
  })`);
  if (!decoded?.width || !decoded?.height) throw new Error(t('无法读取这张图片，请重新导出后导入。'));
  if (decoded.width > 16384 || decoded.height > 16384 || decoded.width * decoded.height > 64000000) throw new Error(t('图片尺寸过大，请先缩小图片后导入。'));
}
async function importCharacterFiles(paths) {
  const result = { imported: [], existing: [], errors: [] };
  for (const file of paths) {
    try {
      await validateBrowserImage(file);
      const next = library.importFiles([file]);
      for (const key of Object.keys(result)) result[key].push(...next[key]);
    } catch (error) {
      result.errors.push({ name: typeof file === 'string' ? path.basename(file) : t('图片'), message: error.code === 'ENOENT' ? t('图片不存在或已移动。') : error.message });
    }
  }
  return result;
}
function show() {
  widgetManuallyHidden = false;
  fullscreenSuppressed = computeFullscreenSuppressed();
  if (windowMode) {
    windowMode.setExternalHidden(fullscreenSuppressed);
    windowMode.show();
  } else if (widget && !widget.isDestroyed() && !fullscreenSuppressed) {
    widget.show();
    widget.moveTop();
  }
  broadcast();
}
function hide() {
  if (laserEngine?.active) setLaserMode(false, { silent: true });
  widgetManuallyHidden = true;
  if (windowMode) windowMode.hide();
  else if (widget && !widget.isDestroyed()) widget.hide();
  broadcast();
}
function resetPosition({ showWidget = true } = {}) {
  cancelPose(true); drag = null;
  if (windowMode?.enabled) {
    const area = windowMode.getArea(), size = dimensions();
    if (area) windowMode.moveTo(area.x + area.width - size.width, area.y + area.height - size.height);
    settings.mirror = false; save();
    if (showWidget) show();
    else { syncEffectiveVisibility(); broadcast(); }
    return;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const size = dimensions();
  settings.position = { x: area.x + area.width - size.width, y: area.y + area.height - size.height };
  settings.mirror = false;
  lastWidgetBounds = { ...settings.position, ...size };
  widget.setBounds(lastWidgetBounds);
  save();
  if (showWidget) show();
  else { syncEffectiveVisibility(); broadcast(); }
}
async function refresh({ manual = false } = {}) {
  if (manual && !demoMode && weatherService) {
    void weatherService.refresh({ force: true });
  }
  if (refreshing) return refreshing;
  const generation = refreshGeneration;
  const task = (async () => {
    broadcast();
    try {
      const next = demoMode ? require('./demo.cjs')() : await source.read();
      if (generation !== refreshGeneration || next.invalidated || quitting) return snapshot;
      snapshot = next.error && !next.clearPrevious && !next.accountChanged && snapshot.today
        ? { ...next, today: snapshot.today, weekly: snapshot.weekly, lastTurn: snapshot.lastTurn, updatedAt: snapshot.updatedAt, stale: true }
        : next;
      // Mirror live Codex working/completion events alongside Antigravity hooks!
      if (!demoMode && settings.codexEnabled !== false && snapshot.agents?.codex) {
        const cx = snapshot.agents.codex;
        if (cx.working && !codexWorkingActive) {
          codexWorkingActive = true;
          if (agentActivity.status !== 'working') setAgentActivity('working', 'Codex', 120_000);
        } else if (!cx.working && codexWorkingActive) {
          codexWorkingActive = false;
          if (agentActivity.status === 'working' && agentActivity.tool === 'Codex') setAgentActivity('idle', '', 0);
        }
        if (cx.lastTurnAt) {
          if (lastObservedCodexTurnAt === null) {
            lastObservedCodexTurnAt = cx.lastTurnAt;
          } else if (cx.lastTurnAt > lastObservedCodexTurnAt) {
            lastObservedCodexTurnAt = cx.lastTurnAt;
            setAgentActivity('celebrating', 'Codex', 4200);
            sendFunEvent({ kind: 'agent-done', particles: 'stars', bounce: true, notice: t('✨ Codex 完成一轮任务啦！') });
          }
        }
      }
      chatService?.notifyQuotaChange?.();
    } catch {
      if (generation !== refreshGeneration || quitting) return snapshot;
      snapshot = { ...snapshot, status: 'offline', account: null, buckets: [], stale: false, error: '暂时无法读取 Antigravity，请稍后刷新。' };
    }
    broadcast();
    return snapshot;
  })().finally(() => { if (refreshing === task) refreshing = null; });
  refreshing = task;
  return task;
}
function stateFileChanged() {
  clearTimeout(stateRefreshTimer);
  stateRefreshTimer = setTimeout(() => { if (!quitting) void refresh(); }, 250);
}
function schedule() { clearInterval(timer); timer = setInterval(() => refresh(), settings.refreshSeconds * 1000); }
function scheduleHydration() {
  clearInterval(hydrationTimer);
  hydrationTimer = null;
  const mins = Number(settings.hydrationMinutes) || 0;
  if (demoMode || mins <= 0) return;
  hydrationTimer = setInterval(() => {
    if (quitting || isSleeping() || !widget || widget.isDestroyed() || !widget.isVisible()) return;
    sendFunEvent({
      kind: 'hydration',
      particles: 'sparkle',
      bounce: true,
      notice: t('💧 喝水护眼时间到！远眺 20 秒喝口水吧喵～'),
    });
  }, mins * 60 * 1000);
  hydrationTimer.unref?.();
}
function isSafeTrashTarget(filePath) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return false;
  const resolved = path.resolve(filePath);
  if (path.parse(resolved).root === resolved) return false;
  const lower = resolved.toLowerCase();
  const home = path.resolve(os.homedir()).toLowerCase();
  const appData = path.resolve(dataDir).toLowerCase();
  if (lower === home || lower === appData || lower.startsWith(appData + path.sep)) return false;
  if (/^[a-z]:\\(windows|program files|program files \(x86\)|programdata|users)$/i.test(resolved)) return false;
  return fs.existsSync(resolved);
}
async function eatFiles(paths) {
  if (settings.fileEater === false) {
    return { ok: false, trashed: [], message: t('拖放文件投喂已在设置中关闭。') };
  }
  const unique = [...new Set((Array.isArray(paths) ? paths : []).filter(isSafeTrashTarget))].slice(0, 10);
  if (!unique.length) {
    return { ok: false, trashed: [], message: t('这个位置受保护，星喵不敢吃喵～') };
  }
  const trashed = [];
  for (const file of unique) {
    try {
      await shell.trashItem(file);
      trashed.push(path.basename(file));
    } catch {}
  }
  if (!trashed.length) {
    return { ok: false, trashed: [], message: t('文件未能移入回收站，可能正被占用。') };
  }
  const res = funEngine ? funEngine.recordFileEat(trashed.length) : { xpGain: trashed.length * 5 };
  const label = trashed.length === 1 ? `「${trashed[0]}」` : t('{n} 个文件', { n: trashed.length });
  const msg = t('咔嚓！已把{label}吃进回收站啦 🐟 (+{xp} XP)', { label, xp: res.xpGain });
  sendFunEvent({ kind: 'file-eat', particles: 'hearts', bounce: true, notice: msg });
  return { ok: true, trashed, xpGain: res.xpGain, message: msg };
}
function openLaserDotWindow() {
  if (laserWindow && !laserWindow.isDestroyed()) {
    laserWindow.showInactive();
    return laserWindow;
  }
  const cursor = screen.getCursorScreenPoint();
  const win = new BrowserWindow({
    x: Math.round(cursor.x - 22),
    y: Math.round(cursor.y - 22),
    width: 44,
    height: 44,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  laserWindow = win;
  win.setIgnoreMouseEvents(true);
  try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}
  win.once('closed', () => { if (laserWindow === win) laserWindow = null; });
  win.once('ready-to-show', () => {
    if (!win.isDestroyed() && laserEngine?.active) win.showInactive();
  });
  void win.loadFile(path.join(__dirname, 'laser-dot.html')).catch(() => {});
  return win;
}
function closeLaserDotWindow() {
  if (laserWindow && !laserWindow.isDestroyed()) {
    try { laserWindow.destroy(); } catch {}
  }
  laserWindow = null;
}
function setLaserMode(enabled, { silent = false } = {}) {
  const next = enabled === true;
  if (!laserEngine) return currentLaser();
  if (next) {
    if (!widget || widget.isDestroyed()) return currentLaser();
    show();
    laserEngine.start();
    openLaserDotWindow();
    updateTray();
    broadcastWidgetState();
    if (!silent) {
      sendFunEvent({
        kind: 'laser-on',
        particles: 'stars',
        bounce: true,
        notice: t('🔴 逗猫激光笔已开启！晃动鼠标逗星喵吧（Ctrl+Alt+L 关闭）'),
      });
    }
  } else {
    const wasActive = laserEngine.active;
    laserEngine.stop('manual');
    closeLaserDotWindow();
    if (wasActive && widget && !widget.isDestroyed() && !windowMode?.enabled) {
      const b = widget.getBounds();
      settings.position = { x: b.x, y: b.y };
      try { save(); } catch {}
    }
    updateTray();
    broadcastWidgetState();
    if (!silent && wasActive) {
      sendFunEvent({ kind: 'laser-off', notice: t('🔴 逗猫激光笔已收起，星喵喘口气喵～') });
    }
  }
  return currentLaser();
}

function cleanupSnipFile(filePath) {
  if (!filePath) return;
  try { fs.unlinkSync(filePath); } catch {}
}

function closeSnipWindow(expectedToken = null) {
  if (expectedToken && snipSession?.token !== expectedToken) return;
  if (snipWindow && !snipWindow.isDestroyed()) {
    try { snipWindow.destroy(); } catch {}
  }
  snipWindow = null;
  if (snipSession?.tmpPath) {
    cleanupSnipFile(snipSession.tmpPath);
    snipSession.tmpPath = null;
  }
  const releasedToken = snipSession?.token || expectedToken;
  snipSession = null;
  if (activeCaptureKind === 'ocr' && (!releasedToken || activeCaptureToken === releasedToken)) {
    activeCaptureKind = null;
    activeCaptureToken = null;
  }
}

function closeColorPickerWindow(expectedToken = null) {
  if (expectedToken && colorPickerSession?.token !== expectedToken) return;
  if (colorPickerWindow && !colorPickerWindow.isDestroyed()) {
    try { colorPickerWindow.destroy(); } catch {}
  }
  colorPickerWindow = null;
  if (colorPickerSession?.tmpPath) {
    cleanupSnipFile(colorPickerSession.tmpPath);
    colorPickerSession.tmpPath = null;
  }
  const releasedToken = colorPickerSession?.token || expectedToken;
  colorPickerSession = null;
  if (activeCaptureKind === 'color-picker' && (!releasedToken || activeCaptureToken === releasedToken)) {
    activeCaptureKind = null;
    activeCaptureToken = null;
  }
}

function computeDisplayPhysicalRect(display) {
  const sf = display.scaleFactor || 1;
  return typeof screen.dipToScreenRect === 'function'
    ? screen.dipToScreenRect(null, display.bounds)
    : {
      x: Math.round(display.bounds.x * sf),
      y: Math.round(display.bounds.y * sf),
      width: Math.round(display.bounds.width * sf),
      height: Math.round(display.bounds.height * sf),
    };
}

async function captureDisplayFrozenImage(display, prefix, { requireNativeSize = false } = {}) {
  const targetDisplayId = String(display.id);
  const physRect = computeDisplayPhysicalRect(display);
  let frozenImage = null;
  let tmpPath = null;
  let imageUrl = '';

  // 1. Try Electron desktopCapturer ONLY after revalidating the target display still exists,
  //    rejecting conflicting display_ids, and requiring exact physical dimensions for color picking.
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.max(1, physRect.width), height: Math.max(1, physRect.height) },
    });
    const allDisplays = screen.getAllDisplays();
    const stillPresent = allDisplays.some(d => String(d.id) === targetDisplayId);
    if (!stillPresent) {
      return { physRect, frozenImage: null, tmpPath: null, imageUrl: '', displayLost: true };
    }
    const match = sources.find(s => String(s.display_id) === targetDisplayId)
      || (sources.length === 1 && allDisplays.length === 1 && (!sources[0].display_id || String(sources[0].display_id) === targetDisplayId)
        ? sources[0]
        : null);
    if (match && match.thumbnail && !match.thumbnail.isEmpty()) {
      const sz = match.thumbnail.getSize();
      const sizeMatches = sz.width === physRect.width && sz.height === physRect.height;
      if (sz.width >= 32 && sz.height >= 32 && (!requireNativeSize || sizeMatches)) {
        frozenImage = match.thumbnail;
        tmpPath = path.join(os.tmpdir(), `${prefix}-${crypto.randomUUID()}.png`);
        fs.writeFileSync(tmpPath, frozenImage.toPNG());
        imageUrl = pathToFileURL(tmpPath).href;
      }
    }
  } catch {}

  // 2. Fallback to Per-Monitor-DPI-Aware Win32 CopyFromScreen in OCR worker (only if display still exists)
  if (!imageUrl && process.platform === 'win32') {
    const stillPresent = screen.getAllDisplays().some(d => String(d.id) === targetDisplayId);
    if (!stillPresent) {
      return { physRect, frozenImage: null, tmpPath: null, imageUrl: '', displayLost: true };
    }
    if (!ocrService) ocrService = new OcrService();
    const candidate = path.join(os.tmpdir(), `${prefix}-${crypto.randomUUID()}.png`);
    try {
      const cap = await ocrService.captureScreen({
        x: physRect.x, y: physRect.y, width: physRect.width, height: physRect.height, outPath: candidate,
      });
      if (cap?.ok && fs.existsSync(candidate)) {
        tmpPath = candidate;
        imageUrl = pathToFileURL(candidate).href;
      } else {
        cleanupSnipFile(candidate);
      }
    } catch {
      cleanupSnipFile(candidate);
    }
  }

  return { physRect, frozenImage, tmpPath, imageUrl, displayLost: false };
}

function setOcrState(patch) {
  ocrState = { ...ocrState, ...patch, updatedAt: Date.now() };
  broadcastWidgetState();
}

async function runTranslate(rawText, { target = 'auto', switchBubble = true, autoNotice = true } = {}) {
  const text = String(rawText || '').trim();
  if (!text) {
    sendFunEvent({ kind: 'ocr', notice: t('没有可翻译的文本喵～') });
    return { ok: false, error: 'empty' };
  }
  if (demoMode) {
    demoOcrState = { ...demoOcr(), sourceText: text };
    broadcastWidgetState();
    sendFunEvent({
      kind: 'ocr-done',
      switchPage: switchBubble ? 'tools' : undefined,
      toolsTab: switchBubble ? 'ocr' : undefined,
      particles: 'stars',
      notice: t('🌐 翻译完成（{dir}）', { dir: demoOcrState.directionLabel }),
    });
    return { ok: true, ocr: currentOcr() };
  }
  if (!translateService) translateService = new TranslateService();
  setOcrState({
    busy: true,
    phase: 'translating',
    sourceText: text,
    error: '',
  });
  if (switchBubble) {
    show();
    sendFunEvent({ kind: 'ocr-progress', switchPage: 'tools', toolsTab: 'ocr' });
  }
  const res = await translateService.translate(text, { target });
  if (!res.ok) {
    setOcrState({ busy: false, phase: 'error', error: res.error || t('翻译失败，请稍后重试') });
    if (autoNotice) sendFunEvent({ kind: 'ocr-error', notice: res.error || t('翻译服务暂不可用，请检查网络后重试') });
    return res;
  }
  setOcrState({
    busy: false,
    phase: 'ready',
    sourceText: res.sourceText,
    translatedText: res.translatedText,
    sourceLang: res.sourceLang,
    targetLang: res.targetLang,
    directionLabel: res.directionLabel,
    provider: res.provider,
    error: '',
  });
  if (autoNotice) {
    sendFunEvent({
      kind: 'ocr-done',
      switchPage: switchBubble ? 'tools' : undefined,
      toolsTab: switchBubble ? 'ocr' : undefined,
      particles: 'stars',
      notice: t('🌐 翻译完成（{dir}）', { dir: res.directionLabel }),
    });
  }
  return res;
}

async function recognizeClipboardImageAndMaybeTranslate({ translate = true } = {}) {
  if (!ocrService || process.platform !== 'win32') return null;
  let img = null;
  try { img = clipboard.readImage(); } catch {}
  if (!img || img.isEmpty()) return null;
  const clipEpoch = ++clipboardWriteEpoch;
  const tmpPath = path.join(os.tmpdir(), `ag-clip-ocr-${crypto.randomUUID()}.png`);
  try {
    fs.writeFileSync(tmpPath, img.toPNG());
    setOcrState({ busy: true, phase: 'recognizing', translatedText: '', error: '' });
    show();
    sendFunEvent({ kind: 'ocr-progress', switchPage: 'tools', toolsTab: 'ocr' });
    const res = await ocrService.recognizeFile(tmpPath);
    if (!res.ok || !res.text) {
      const errMsg = res.error === 'no-ocr-language'
        ? t('未检测到 Windows OCR 语言包，请在系统设置添加中文或英文语言包')
        : t('未在剪贴板图片中识别到文字');
      setOcrState({ busy: false, phase: 'error', error: errMsg });
      sendFunEvent({ kind: 'ocr-error', notice: errMsg });
      return { ok: false, error: errMsg };
    }
    const clipboardWritten = clipEpoch === clipboardWriteEpoch;
    if (clipboardWritten) {
      try { clipboard.writeText(res.text); } catch {}
      if (settings.clipboardHistory !== false) clipboardManager?.capture(res.text);
    }
    funEngine?.pet({ count: 2 });
    setOcrState({
      busy: translate,
      phase: translate ? 'translating' : 'ready',
      sourceText: res.text,
      translatedText: '',
      ocrLanguage: res.language || '',
      error: '',
    });
    if (translate) return await runTranslate(res.text, { switchBubble: true, autoNotice: true });
    sendFunEvent({
      kind: 'ocr-done',
      switchPage: 'tools',
      toolsTab: 'ocr',
      particles: 'stars',
      bounce: true,
      notice: clipboardWritten
        ? t('📸 已从剪贴板图片识别 {n} 字并复制！', { n: res.text.length })
        : t('📸 已从剪贴板图片识别 {n} 字（剪贴板已保留最新复制内容）', { n: res.text.length }),
    });
    return { ok: true, text: res.text };
  } finally {
    cleanupSnipFile(tmpPath);
  }
}

async function startScreenOcr({ autoTranslate = false } = {}) {
  if (demoMode) {
    demoOcrState = demoOcr();
    broadcastWidgetState();
    show();
    sendFunEvent({
      kind: 'ocr-done',
      switchPage: 'tools',
      toolsTab: 'ocr',
      particles: 'stars',
      bounce: true,
      notice: autoTranslate ? t('🌐 截屏识别并翻译完成！（演示）') : t('📸 截屏识别完成并已复制到剪贴板！（演示）'),
    });
    return { ok: true, demo: true, ocr: currentOcr() };
  }
  if (process.platform !== 'win32') {
    const msg = t('截图取字目前仅支持 Windows 10/11 原生 OCR');
    sendFunEvent({ kind: 'ocr-error', notice: msg });
    return { ok: false, error: msg };
  }
  if (activeCaptureKind) {
    if ((activeCaptureKind === 'ocr' && !snipWindow) || (activeCaptureKind === 'color-picker' && !colorPickerWindow)) {
      return { ok: false, busy: true };
    }
    closeSnipWindow();
    closeColorPickerWindow();
  }
  const token = crypto.randomUUID();
  activeCaptureKind = 'ocr';
  activeCaptureToken = token;
  if (laserEngine?.active) setLaserMode(false, { silent: true });
  wanderEngine?.pauseFor(8000);
  if (!ocrService) ocrService = new OcrService();

  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor) || screen.getPrimaryDisplay();
  const sf = display.scaleFactor || 1;
  let captured = null;
  let localWin = null;
  try {
    captured = await captureDisplayFrozenImage(display, 'ag-snip', { requireNativeSize: false });
    if (activeCaptureToken !== token || quitting || captured.displayLost) {
      cleanupSnipFile(captured?.tmpPath);
      if (activeCaptureToken === token) { activeCaptureKind = null; activeCaptureToken = null; }
      return { ok: false, canceled: true };
    }
    const { physRect, frozenImage, tmpPath, imageUrl } = captured;

    const session = {
      id: crypto.randomUUID(),
      token,
      displayBounds: { ...display.bounds },
      physRect,
      scaleFactor: sf,
      frozenImage,
      tmpPath,
      autoTranslate: autoTranslate === true || settings.ocrAutoTranslate === true,
    };
    snipSession = session;

    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: !imageUrl,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      backgroundColor: imageUrl ? '#100c1e' : '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'snip-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    localWin = win;
    snipWindow = win;
    secureWindow(win);
    try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}
    win.once('closed', () => {
      if (snipWindow === win) snipWindow = null;
      if (snipSession === session) {
        cleanupSnipFile(session.tmpPath);
        snipSession = null;
      }
      if (activeCaptureToken === token) {
        activeCaptureKind = null;
        activeCaptureToken = null;
      }
    });
    win.once('ready-to-show', () => {
      if (win.isDestroyed() || snipSession !== session || activeCaptureToken !== token) return;
      win.webContents.send('snip-init', {
        imageUrl,
        autoTranslate: session.autoTranslate,
        locale: settings.language,
        scaleFactor: session.scaleFactor,
      });
      win.setBounds(display.bounds);
      win.show();
      win.focus();
    });
    await win.loadFile(path.join(__dirname, 'snip-overlay.html'));
    return { ok: true, capturing: true };
  } catch (err) {
    cleanupSnipFile(captured?.tmpPath);
    if (localWin && !localWin.isDestroyed()) {
      try { localWin.destroy(); } catch {}
    }
    if (snipWindow === localWin) snipWindow = null;
    if (snipSession?.token === token) snipSession = null;
    if (activeCaptureToken === token) {
      activeCaptureKind = null;
      activeCaptureToken = null;
    }
    throw err;
  }
}

async function startColorPicker() {
  if (demoMode) {
    const picked = demoColorItems[0] || { copyText: '#7D68D6', hex: '#7D68D6' };
    sendFunEvent({
      kind: 'color-pick',
      switchPage: 'tools',
      toolsTab: 'ocr',
      particles: 'sparkle',
      notice: t('🎨 已取色并复制：{code}（演示）', { code: picked.copyText }),
    });
    return { ok: true, demo: true, color: picked };
  }
  if (activeCaptureKind) {
    if ((activeCaptureKind === 'ocr' && !snipWindow) || (activeCaptureKind === 'color-picker' && !colorPickerWindow)) {
      return { ok: false, busy: true };
    }
    closeSnipWindow();
    closeColorPickerWindow();
  }
  const token = crypto.randomUUID();
  activeCaptureKind = 'color-picker';
  activeCaptureToken = token;
  if (laserEngine?.active) setLaserMode(false, { silent: true });
  wanderEngine?.pauseFor(8000);

  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor) || screen.getPrimaryDisplay();
  let captured = null;
  let localWin = null;
  try {
    captured = await captureDisplayFrozenImage(display, 'ag-color', { requireNativeSize: true });
    if (activeCaptureToken !== token || quitting) {
      cleanupSnipFile(captured?.tmpPath);
      if (activeCaptureToken === token) { activeCaptureKind = null; activeCaptureToken = null; }
      return { ok: false, canceled: true };
    }
    if (!captured.imageUrl || captured.displayLost) {
      cleanupSnipFile(captured.tmpPath);
      if (activeCaptureToken === token) { activeCaptureKind = null; activeCaptureToken = null; }
      const msg = t('无法截取当前屏幕画面，请重试');
      sendFunEvent({ kind: 'color-pick-error', notice: msg });
      return { ok: false, error: msg };
    }

    const session = {
      id: crypto.randomUUID(),
      token,
      displayBounds: { ...display.bounds },
      tmpPath: captured.tmpPath,
    };
    colorPickerSession = session;

    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#100c1e',
      webPreferences: {
        preload: path.join(__dirname, 'color-picker-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    localWin = win;
    colorPickerWindow = win;
    secureWindow(win);
    try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}
    win.once('closed', () => {
      if (colorPickerWindow === win) colorPickerWindow = null;
      if (colorPickerSession === session) {
        cleanupSnipFile(session.tmpPath);
        colorPickerSession = null;
      }
      if (activeCaptureToken === token) {
        activeCaptureKind = null;
        activeCaptureToken = null;
      }
    });
    win.once('ready-to-show', () => {
      if (win.isDestroyed() || colorPickerSession !== session || activeCaptureToken !== token) return;
      const latestCursor = screen.getCursorScreenPoint();
      win.webContents.send('color-picker-init', {
        imageUrl: captured.imageUrl,
        lang: settings.language,
        initialClientX: latestCursor.x - display.bounds.x,
        initialClientY: latestCursor.y - display.bounds.y,
      });
      win.setBounds(display.bounds);
      win.show();
      win.focus();
    });
    await win.loadFile(path.join(__dirname, 'color-picker-overlay.html'));
    return { ok: true, capturing: true };
  } catch (err) {
    cleanupSnipFile(captured?.tmpPath);
    if (localWin && !localWin.isDestroyed()) {
      try { localWin.destroy(); } catch {}
    }
    if (colorPickerWindow === localWin) colorPickerWindow = null;
    if (colorPickerSession?.token === token) colorPickerSession = null;
    if (activeCaptureToken === token) {
      activeCaptureKind = null;
      activeCaptureToken = null;
    }
    throw err;
  }
}

function finishColorPick(session, payload) {
  if (!session || colorPickerSession !== session) return;
  const tmpPath = session.tmpPath;
  const token = session.token;
  colorPickerSession = null;
  if (colorPickerWindow && !colorPickerWindow.isDestroyed()) {
    try { colorPickerWindow.destroy(); } catch {}
  }
  colorPickerWindow = null;
  if (activeCaptureToken === token) {
    activeCaptureKind = null;
    activeCaptureToken = null;
  }
  cleanupSnipFile(tmpPath);

  if (!colorPickerHistory) {
    colorPickerHistory = new ColorPickerHistory({
      onUpdate: () => { if (!quitting && widget && !widget.isDestroyed()) broadcastWidgetState(); },
    });
  }
  const rec = colorPickerHistory.record({
    r: payload?.r,
    g: payload?.g,
    b: payload?.b,
    format: payload?.format,
  });
  clipboardWriteEpoch += 1;
  try { clipboard.writeText(rec.copyText); } catch {}
  if (settings.clipboardHistory !== false) {
    clipboardManager?.capture(rec.copyText);
  }
  funEngine?.pet({ count: 1 });
  syncEffectiveVisibility();
  sendFunEvent({
    kind: 'color-pick',
    particles: 'sparkle',
    notice: t('🎨 已取色并复制：{code}', { code: rec.copyText }),
  });
}

async function finishSnipSelection(session, rect) {
  const { frozenImage, tmpPath, physRect, token } = session;
  const clipEpoch = ++clipboardWriteEpoch;
  // Release session ownership before destroying snipWindow so its closed handler doesn't unlink early
  snipSession = null;
  if (snipWindow && !snipWindow.isDestroyed()) {
    try { snipWindow.destroy(); } catch {}
  }
  snipWindow = null;
  if (activeCaptureToken === token) {
    activeCaptureKind = null;
    activeCaptureToken = null;
  }

  const rx = Math.max(0, Math.min(0.999, Number(rect?.rx) || 0));
  const ry = Math.max(0, Math.min(0.999, Number(rect?.ry) || 0));
  const rw = Math.max(0.002, Math.min(1 - rx, Number(rect?.rw) || 0));
  const rh = Math.max(0.002, Math.min(1 - ry, Number(rect?.rh) || 0));
  const shouldTranslate = rect?.translate === true;

  setOcrState({ busy: true, phase: 'recognizing', translatedText: '', error: '' });
  show();
  sendFunEvent({ kind: 'ocr-progress', switchPage: 'tools', toolsTab: 'ocr' });

  let cropPath = null;
  try {
    let ocrRes = null;
    if (frozenImage && !frozenImage.isEmpty()) {
      const sz = frozenImage.getSize();
      const cx = Math.max(0, Math.min(sz.width - 4, Math.floor(rx * sz.width)));
      const cy = Math.max(0, Math.min(sz.height - 4, Math.floor(ry * sz.height)));
      const cw = Math.max(4, Math.min(sz.width - cx, Math.ceil(rw * sz.width)));
      const ch = Math.max(4, Math.min(sz.height - cy, Math.ceil(rh * sz.height)));
      cropPath = path.join(os.tmpdir(), `ag-snip-crop-${crypto.randomUUID()}.png`);
      fs.writeFileSync(cropPath, frozenImage.crop({ x: cx, y: cy, width: cw, height: ch }).toPNG());
      ocrRes = await ocrService.recognizeFile(cropPath);
    } else if (tmpPath && fs.existsSync(tmpPath)) {
      ocrRes = await ocrService.recognizeFile(tmpPath, { rect: { rx, ry, rw, rh } });
    } else {
      await new Promise(resolve => setTimeout(resolve, 90));
      cropPath = path.join(os.tmpdir(), `ag-snip-live-${crypto.randomUUID()}.png`);
      const cap = await ocrService.captureScreen({
        x: Math.round(physRect.x + rx * physRect.width),
        y: Math.round(physRect.y + ry * physRect.height),
        width: Math.max(8, Math.round(rw * physRect.width)),
        height: Math.max(8, Math.round(rh * physRect.height)),
        outPath: cropPath,
      });
      if (!cap?.ok) throw new Error(t('截屏失败，请重试'));
      ocrRes = await ocrService.recognizeFile(cropPath);
    }

    if (!ocrRes?.ok) {
      const errMsg = ocrRes?.error === 'no-ocr-language'
        ? t('未检测到 Windows OCR 语言包，请在系统设置添加中文或英文语言包')
        : t('识别文字失败，请重试');
      setOcrState({ busy: false, phase: 'error', error: errMsg });
      sendFunEvent({ kind: 'ocr-error', notice: errMsg });
      return;
    }

    if (!ocrRes.text) {
      const emptyMsg = t('未在所选区域识别到文字喵～');
      setOcrState({ busy: false, phase: 'ready', sourceText: '', translatedText: '', error: emptyMsg });
      sendFunEvent({ kind: 'ocr-empty', notice: emptyMsg });
      return;
    }

    const clipboardWritten = clipEpoch === clipboardWriteEpoch;
    if (clipboardWritten) {
      try { clipboard.writeText(ocrRes.text); } catch {}
      if (settings.clipboardHistory !== false) clipboardManager?.capture(ocrRes.text);
    }
    funEngine?.pet({ count: 2 });
    setOcrState({
      busy: shouldTranslate,
      phase: shouldTranslate ? 'translating' : 'ready',
      sourceText: ocrRes.text,
      translatedText: '',
      ocrLanguage: ocrRes.language || '',
      directionLabel: '',
      provider: '',
      error: '',
    });

    if (shouldTranslate) {
      await runTranslate(ocrRes.text, { switchBubble: true, autoNotice: true });
    } else {
      sendFunEvent({
        kind: 'ocr-done',
        switchPage: 'tools',
        toolsTab: 'ocr',
        particles: 'stars',
        bounce: true,
        notice: clipboardWritten
          ? t('📸 已识别 {n} 字并复制到剪贴板！(+2 XP)', { n: ocrRes.text.length })
          : t('📸 已识别 {n} 字（剪贴板已保留最新复制内容）(+2 XP)', { n: ocrRes.text.length }),
      });
    }
  } catch (err) {
    const msg = err?.message || t('截屏取字未完成，请重试');
    setOcrState({ busy: false, phase: 'error', error: msg });
    sendFunEvent({ kind: 'ocr-error', notice: msg });
  } finally {
    cleanupSnipFile(tmpPath);
    cleanupSnipFile(cropPath);
  }
}

function openSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) { settingsWindow.show(); settingsWindow.focus(); return; }
  const created = new BrowserWindow({
    width: 550, height: 760, minWidth: 470, minHeight: 520,
    icon: windowIcon,
    title: t('Agent 助手 · 设置'), backgroundColor: '#f7f4ff', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  settingsWindow = created;
  secureWindow(created);
  const release = () => {
    if (settingsWindow !== created) return;
    settingsWindow = null;
    clearPreviews();
  };
  created.once('closed', release);
  created.webContents.once('destroyed', release);
  created.loadFile(path.join(__dirname, 'settings.html'));
}
function companionChat() {
  i18n.register(require('./i18n-chat.js'));
  if (!chatService) {
    chatService = new (require('./chat-service.cjs').ChatService)({
      dataDir, autoConnect: true,
      getSettings: () => settings,
      getObservedModels: () => snapshot?.observedModels || [],
      updateSettings: patch => updateSettings(patch),
    });
    chatService.on('state', value => {
      for (const win of [widget, chatWindow]) if (win && !win.isDestroyed()) win.webContents.send('chat-state', value);
    });
  }
  return chatService;
}
function openChatManager() {
  i18n.register(require('./i18n-chat.js'));
  if (chatWindow && !chatWindow.isDestroyed()) { chatWindow.show(); chatWindow.focus(); return; }
  const created = new BrowserWindow({
    width: 1040, height: 860, minWidth: 640, minHeight: 520, icon: windowIcon,
    title: t('聊天管理'), backgroundColor: '#f7f4ff', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  chatWindow = created; secureWindow(created);
  created.on('close', event => { if (!quitting) { event.preventDefault(); created.hide(); } });
  created.once('closed', () => { if (chatWindow === created) chatWindow = null; });
  created.loadFile(path.join(__dirname, 'chat-page.html'));
}
function rebuildWidget() {
  if (quitting) return;
  cancelPose(true); drag = null;
  if (widget && !widget.isDestroyed()) widget.destroy();
}
async function createWidget() {
  const created = new BrowserWindow({
    ...dimensions(), frame: false, transparent: true, resizable: false,
    icon: windowIcon, hasShadow: false, skipTaskbar: true, show: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  widget = created;
  secureWindow(created);
  created.on('close', event => { if (!quitting) { event.preventDefault(); hide(); } });
  created.on('closed', () => {
    if (quitting || widget !== created) return;
    cancelPose(true);
    windowMode?.close(); windowMode = null; drag = null;
    void createWidget().catch(() => { if (!quitting) app.quit(); });
  });
  const area = screen.getPrimaryDisplay().workArea;
  const position = settings.position || { x: area.x + area.width - dimensions().width, y: area.y + area.height - dimensions().height };
  setWidgetPosition(position.x, position.y); applyWindowSettings(); save();
  try { await created.loadFile(path.join(__dirname, 'index.html')); }
  catch (error) { if (!created.isDestroyed() || quitting) throw error; }
  if (widget === created && !created.isDestroyed()) {
    if (widgetManuallyHidden) hide(); else show();
    broadcast();
  }
  return created;
}
function secureWindow(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
}
async function handleFunCommand(input = {}, ctx = {}) {
  if (!funEngine) throw new Error(t('娱乐引擎尚未就绪'));
  const mode = String(input.mode || input.type || '');
  switch (mode) {
    case 'pet': {
      const snap = funEngine.pet({ count: input.count });
      return { ok: true, fun: snap };
    }
    case 'feed': {
      const res = funEngine.feed({ snack: input.snack });
      sendFunEvent({
        kind: 'feed',
        particles: input.snack === 'catnip' ? 'sparkle' : 'hearts',
        bounce: true,
        notice: settings.language === 'en' ? res.messageEn : res.messageZh,
      });
      return { ok: true, ...res };
    }
    case 'fortune': {
      const res = funEngine.fortune({ reroll: input.reroll === true });
      const f = res.fortune;
      const msg = settings.language === 'en'
        ? `Today’s fortune: ${f.tierEn} · Do: ${f.doEn}`
        : `今日运势【${f.tierZh}】· 宜：${f.doZh}`;
      sendFunEvent({
        kind: 'fortune',
        particles: 'stars',
        bounce: true,
        switchPage: input.switchPage === 'fun' ? 'fun' : undefined,
        funTab: input.switchPage === 'fun' ? 'fortune' : undefined,
        notice: msg,
      });
      return { ok: true, ...res };
    }
    case 'dice':
    case 'coin':
    case 'lunch':
    case 'roll': {
      const rollKind = mode === 'roll' ? (input.kind || 'dice') : mode;
      const res = funEngine.roll({ kind: rollKind, sides: input.sides });
      const msg = settings.language === 'en' ? res.roll.labelEn : res.roll.labelZh;
      sendFunEvent({
        kind: 'roll',
        particles: 'stars',
        bounce: true,
        switchPage: input.switchPage === 'fun' ? 'fun' : undefined,
        funTab: input.switchPage === 'fun' ? 'fortune' : undefined,
        notice: msg,
      });
      return { ok: true, ...res };
    }
    case 'rps': {
      const res = funEngine.playRps(input.choice);
      const msg = settings.language === 'en' ? res.round.reactionEn : res.round.reactionZh;
      sendFunEvent({
        kind: 'rps',
        particles: res.round.outcome === 'win' ? 'celebrate' : 'hearts',
        bounce: true,
        switchPage: input.switchPage === 'fun' ? 'fun' : undefined,
        funTab: input.switchPage === 'fun' ? 'rps' : undefined,
        notice: msg,
      });
      return { ok: true, ...res };
    }
    case 'celebrate': {
      const msg = settings.language === 'en' ? 'Yay! Starcat sends you sparkling luck! ✨' : '星喵为你撒花庆祝，Bug 退散喵！✨';
      sendFunEvent({ kind: 'celebrate', particles: 'celebrate', bounce: true, notice: msg });
      return { ok: true, message: msg, fun: funEngine.snapshot() };
    }
    case 'pomodoro': {
      const mins = Number(input.minutes);
      if (Number.isFinite(mins) && mins <= 0) {
        const snap = funEngine.resetPomodoro();
        sendFunEvent({ kind: 'pomodoro', notice: t('番茄钟已重置') });
        return { ok: true, pomodoro: snap.pomodoro, fun: snap };
      }
      const snap = funEngine.startPomodoro({ minutes: Number.isFinite(mins) ? mins : 25, kind: input.kind });
      const labelMins = Math.round(snap.pomodoro.durationSec / 60);
      sendFunEvent({
        kind: 'pomodoro',
        particles: 'stars',
        bounce: true,
        switchPage: input.switchPage === 'pomodoro' ? 'pomodoro' : undefined,
        notice: t('专注计时已开始：{m} 分钟 🍅', { m: labelMins }),
      });
      return { ok: true, pomodoro: snap.pomodoro, fun: snap };
    }
    case 'pomodoro-preset': {
      const snap = funEngine.setPomodoroPreset(input.minutes, input.kind);
      return { ok: true, pomodoro: snap.pomodoro, fun: snap };
    }
    case 'pomodoro-start': {
      const snap = funEngine.startPomodoro({ minutes: input.minutes, kind: input.kind });
      return { ok: true, pomodoro: snap.pomodoro, fun: snap };
    }
    case 'pomodoro-pause': {
      const snap = funEngine.pausePomodoro();
      return { ok: true, pomodoro: snap.pomodoro, fun: snap };
    }
    case 'pomodoro-reset': {
      const snap = funEngine.resetPomodoro();
      return { ok: true, pomodoro: snap.pomodoro, fun: snap };
    }
    case 'todo-add': {
      const res = funEngine.addTodo(input.text);
      if (input.switchPage === 'desk') {
        sendFunEvent({ kind: 'todo', particles: 'stars', switchPage: 'desk', deskTab: 'todo', notice: t('已记下待办：{text}', { text: res.item.text }) });
      }
      return { ok: true, ...res };
    }
    case 'todo-toggle': {
      const res = funEngine.toggleTodo(input.id);
      if (res.completed) {
        sendFunEvent({ kind: 'todo-done', particles: 'celebrate', bounce: true, notice: t('太棒啦！完成一项待办 ✨ (+4 XP)') });
      }
      return { ok: true, ...res };
    }
    case 'todo-remove': {
      const res = funEngine.removeTodo(input.id);
      return { ok: true, ...res };
    }
    case 'todo-clear': {
      const res = funEngine.clearDoneTodos();
      return { ok: true, ...res };
    }
    case 'ambient': {
      const preset = ['rain', 'ocean', 'fire', 'cafe', 'off'].includes(input.preset) ? input.preset : 'rain';
      const msg = preset === 'off' ? t('已关闭专注白噪音 🔇') : t('专注白噪音已切换：{p} 🎧', { p: preset });
      sendFunEvent({
        kind: 'ambient',
        preset,
        volume: Number.isFinite(Number(input.volume)) ? Number(input.volume) : undefined,
        switchPage: input.switchPage === 'desk' ? 'desk' : undefined,
        deskTab: input.switchPage === 'desk' ? 'ambient' : undefined,
        particles: preset === 'off' ? undefined : 'sparkle',
        notice: msg,
      });
      return { ok: true, preset, message: msg };
    }
    case 'wander': {
      const nextEnabled = typeof input.enabled === 'boolean' ? input.enabled : !settings.autoWander;
      const patch = { autoWander: nextEnabled };
      if (['slow', 'cozy', 'lively'].includes(input.speed)) patch.wanderSpeed = input.speed;
      updateSettings(patch);
      const msg = nextEnabled
        ? (settings.stayInAntigravityWindow ? t('已开启漫步，关闭「固定在窗口内」后立即出发 🐾') : t('🐾 星喵开始在桌面上悠闲溜达啦～'))
        : t('🐾 星喵停下脚步休息啦～');
      sendFunEvent({ kind: 'wander', particles: nextEnabled ? 'stars' : undefined, bounce: nextEnabled, notice: msg });
      return { ok: true, enabled: nextEnabled, speed: settings.wanderSpeed, wandering: currentWandering(), message: msg };
    }
    case 'laser': {
      const nextEnabled = typeof input.enabled === 'boolean' ? input.enabled : !currentLaser().active;
      const laserState = setLaserMode(nextEnabled);
      return { ok: true, active: laserState.active, laser: laserState };
    }
    case 'media': {
      const cmd = ['toggle', 'play', 'pause', 'next', 'previous', 'play-pause'].includes(input.command) ? input.command : 'toggle';
      if (demoMode) {
        if (cmd === 'toggle' || cmd === 'play-pause') demoMediaState.status = demoMediaState.status === 'playing' ? 'paused' : 'playing';
        else if (cmd === 'play') demoMediaState.status = 'playing';
        else if (cmd === 'pause') demoMediaState.status = 'paused';
        else if (cmd === 'next') demoMediaState.title = demoMediaState.title === 'Starlight Coding Lo-Fi' ? 'Midnight Dragon Beats' : 'Starlight Coding Lo-Fi';
        else if (cmd === 'previous') demoMediaState.title = 'Starlight Coding Lo-Fi';
        broadcastWidgetState();
        return { ok: true, command: cmd, media: currentMedia() };
      }
      if (!mediaService) return { ok: false, command: cmd, media: currentMedia() };
      return mediaService.control(cmd).then(res => {
        if (res.ok && (cmd === 'next' || cmd === 'previous')) {
          sendFunEvent({ kind: 'media', particles: 'notes' });
        }
        broadcastWidgetState();
        return { ok: res.ok, command: cmd, media: res.media };
      });
    }
    case 'clip-copy': {
      if (demoMode) {
        const hit = demoClipboardItems.find(it => it.id === input.id);
        if (!hit) return { ok: false };
        sendFunEvent({ kind: 'clipboard', notice: t('📋 已复制回剪贴板！') });
        return { ok: true, preview: hit.preview };
      }
      if (!clipboardManager) return { ok: false };
      clipboardWriteEpoch += 1;
      const res = clipboardManager.copy(input.id);
      if (res.ok) sendFunEvent({ kind: 'clipboard', notice: t('📋 已复制回剪贴板！') });
      return res;
    }
    case 'clip-pin': {
      if (demoMode) {
        const hit = demoClipboardItems.find(it => it.id === input.id);
        if (!hit) return { ok: false };
        hit.pinned = !hit.pinned;
        broadcastWidgetState();
        return { ok: true, pinned: hit.pinned };
      }
      return clipboardManager ? clipboardManager.togglePin(input.id) : { ok: false };
    }
    case 'clip-remove': {
      if (demoMode) {
        demoClipboardItems = demoClipboardItems.filter(it => it.id !== input.id);
        broadcastWidgetState();
        return { ok: true };
      }
      return clipboardManager ? clipboardManager.remove(input.id) : { ok: false };
    }
    case 'clip-clear': {
      const includePinned = input.all === true;
      if (demoMode) {
        demoClipboardItems = includePinned ? [] : demoClipboardItems.filter(it => it.pinned);
        broadcastWidgetState();
        return { ok: true, remaining: demoClipboardItems.length };
      }
      return clipboardManager ? clipboardManager.clear({ includePinned }) : { ok: false };
    }
    case 'typing-reset': {
      if (demoMode) {
        demoTypingState = { ...demoTypingState, todayKeys: 0, kpm: 0, level: 'idle', labelZh: '☕ 休息待机', labelEn: '☕ Idle', bars: new Array(12).fill(0) };
        broadcastWidgetState();
        return { ok: true, typing: currentTyping() };
      }
      const typing = typingService ? typingService.resetToday() : currentTyping();
      return { ok: true, typing };
    }
    case 'ocr-snip': {
      return startScreenOcr({ autoTranslate: input.translate === true });
    }
    case 'ocr-translate': {
      if (input.fromClipboard === true && !demoMode) {
        const imgTry = await recognizeClipboardImageAndMaybeTranslate({ translate: true });
        if (imgTry) return imgTry;
        let clipText = '';
        try { clipText = clipboard.readText(); } catch {}
        return runTranslate(clipText, { target: input.target || 'auto', switchBubble: true, autoNotice: true });
      }
      const clipHit = input.clipId
        ? (demoMode ? demoClipboardItems.find(it => it.id === input.clipId)?.text : clipboardManager?.items?.find(it => it.id === input.clipId)?.text)
        : null;
      const targetText = typeof input.text === 'string' && input.text.trim()
        ? input.text.trim()
        : (clipHit || currentOcr().sourceText || '');
      return runTranslate(targetText, { target: input.target || 'auto', switchBubble: true, autoNotice: true });
    }
    case 'ocr-copy': {
      const cur = currentOcr();
      const text = input.which === 'translated' ? cur.translatedText : cur.sourceText;
      if (!text) return { ok: false };
      if (!demoMode) {
        clipboardWriteEpoch += 1;
        try { clipboard.writeText(text); } catch { return { ok: false }; }
        if (settings.clipboardHistory !== false) clipboardManager?.capture(text);
      }
      sendFunEvent({
        kind: 'clipboard',
        notice: t(input.which === 'translated' ? '📋 已复制译文到剪贴板！' : '📋 已复制原文到剪贴板！'),
      });
      return { ok: true };
    }
    case 'ocr-clear': {
      if (demoMode) {
        demoOcrState = { ...demoOcrState, phase: 'idle', sourceText: '', translatedText: '', directionLabel: '', error: '' };
        broadcastWidgetState();
        return { ok: true };
      }
      setOcrState({ busy: false, phase: 'idle', sourceText: '', translatedText: '', sourceLang: '', targetLang: '', directionLabel: '', error: '' });
      return { ok: true };
    }
    case 'lyrics-lang': {
      const rawLang = input.language || input.lang;
      const nextLang = LYRICS_LANGUAGES.includes(rawLang) ? rawLang : 'bilingual';
      updateSettings({ lyricsLang: nextLang });
      return { ok: true, language: nextLang, lyrics: currentLyrics() };
    }
    case 'lyrics-refresh': {
      if (demoMode) {
        demoLyricsState = demoLyrics(settings.lyricsLang);
        broadcastWidgetState();
        return { ok: true, lyrics: currentLyrics() };
      }
      if (!lyricsService) return { ok: false };
      const m = currentMedia();
      if (m.active && m.title) {
        if (m.recordingKey) lyricsService.cache.delete(m.recordingKey);
        lyricsService.cache.delete(`${m.title}||${m.artist || ''}`);
        lyricsService.current.trackKey = '';
        await lyricsService.syncForMedia(m, settings.lyricsLang);
      }
      return { ok: true, lyrics: currentLyrics() };
    }
    case 'lyrics-open-picker': {
      const m = currentMedia();
      if (!m?.active) return { ok: false };
      dismissLyricsStageSession({ notify: true });
      sendFunEvent({
        kind: 'open-lyrics-picker',
        switchPage: 'lyrics',
        suggestedQuery: cleanQueryTitle(m.title || '') || m.title || '',
      });
      return { ok: true };
    }
    case 'lyrics-search': {
      if (!ctx.senderWebContentsId) return { ok: false, error: 'untrusted' };
      const m = currentMedia();
      if (!m?.active) return { ok: false, items: [] };
      const key = currentRecordingKey(m);
      if (!key) return { ok: false, items: [] };
      const genMatches = input.trackGeneration === undefined || Number(input.trackGeneration) === Number(m.trackGeneration);
      const keyMatches = !input.recordingKey || input.recordingKey === key;
      if (!genMatches || !keyMatches) return { ok: false, stale: true, items: [] };

      const query = String(input.query ?? '').trim().slice(0, 140) || cleanQueryTitle(m.title || '') || m.title || '';
      if (!query) return { ok: false, items: [] };

      const now = Date.now();
      for (const [tok, meta] of lyricsSearchTokens.entries()) {
        if (now > meta.expiresAt) lyricsSearchTokens.delete(tok);
      }
      // Invalidate any prior picker tokens issued to this sender so superseded choices cannot replay!
      invalidateLyricsSearchTokens(ctx.senderWebContentsId);
      if (lyricsSearchAbort) {
        try { lyricsSearchAbort.abort(); } catch {}
      }
      const abortCtrl = new AbortController();
      lyricsSearchAbort = abortCtrl;
      const mySearchRev = ++lyricsSearchRev;
      lyricsSearchRevBySender.set(ctx.senderWebContentsId, mySearchRev);

      let rawItems = [];
      if (demoMode) {
        rawItems = [
          {
            provider: 'kugou',
            providerTrackId: 'demo-krc-1',
            providerLyricId: '',
            title: query,
            artist: m.artist || 'Starcat Radio',
            album: m.album || 'Midnight Commits',
            durationMs: m.durationMs || 196_000,
            synced: true,
            badge: '酷狗 KRC',
            durationMatch: true,
            keyword: `${m.artist || ''} - ${query}`,
          },
          {
            provider: 'lrclib',
            providerTrackId: '999001',
            providerLyricId: '',
            title: `${query} (Short Cut)`,
            artist: m.artist || 'Starcat Radio',
            album: 'Single',
            durationMs: 169_000,
            synced: true,
            badge: 'LRCLIB',
            durationMatch: false,
            keyword: `${m.artist || ''} - ${query}`,
          },
        ];
      } else if (lyricsService) {
        rawItems = await lyricsService.searchCandidates(query, {
          durationMs: Number(m.durationMs) || 0,
          artistHint: m.artist || '',
          signal: abortCtrl.signal,
        });
      }

      if (lyricsSearchAbort === abortCtrl) lyricsSearchAbort = null;
      if (mySearchRev !== lyricsSearchRev || lyricsSearchRevBySender.get(ctx.senderWebContentsId) !== mySearchRev || currentRecordingKey(currentMedia()) !== key || Number(currentMedia().trackGeneration) !== Number(m.trackGeneration)) {
        return { ok: false, stale: true, items: [] };
      }

      const items = [];
      const expiresAt = Date.now() + 10 * 60 * 1000;
      for (const cand of rawItems.slice(0, 16)) {
        const token = crypto.randomBytes(12).toString('hex');
        lyricsSearchTokens.set(token, {
          webContentsId: ctx.senderWebContentsId,
          recordingKey: key,
          trackGeneration: Number(m.trackGeneration) || 0,
          searchRev: mySearchRev,
          candidate: cand,
          expiresAt,
        });
        while (lyricsSearchTokens.size > 96) {
          const oldest = lyricsSearchTokens.keys().next().value;
          lyricsSearchTokens.delete(oldest);
        }
        items.push({
          token,
          title: cand.title,
          artist: cand.artist,
          album: cand.album,
          durationMs: cand.durationMs,
          provider: cand.provider,
          badge: cand.badge,
          synced: cand.synced,
          durationMatch: cand.durationMatch === true,
        });
      }
      return { ok: true, query, recordingKey: key, trackGeneration: m.trackGeneration, items };
    }
    case 'lyrics-select': {
      if (!ctx.senderWebContentsId) return { ok: false, error: 'untrusted' };
      const token = typeof input.token === 'string' ? input.token.trim() : '';
      const entry = token ? lyricsSearchTokens.get(token) : null;
      const latestSenderRev = lyricsSearchRevBySender.get(ctx.senderWebContentsId);
      if (!entry || Date.now() > entry.expiresAt || entry.webContentsId !== ctx.senderWebContentsId || entry.searchRev !== latestSenderRev) {
        return { ok: false, error: 'expired-token' };
      }
      const m = currentMedia();
      const key = currentRecordingKey(m);
      if (!m?.active || !key || entry.recordingKey !== key || Number(entry.trackGeneration) !== Number(m.trackGeneration)) {
        return { ok: false, stale: true };
      }
      // Consume redeemed token immediately so duplicate/delayed clicks cannot replay!
      lyricsSearchTokens.delete(token);
      const mySelectRev = ++lyricsSelectRev;
      if (demoMode) {
        invalidateLyricsSearchTokens(ctx.senderWebContentsId);
        const base = demoLyrics(settings.lyricsLang);
        demoLyricsState = {
          ...base,
          provider: entry.candidate.provider === 'kugou' ? 'kugou-krc' : entry.candidate.provider,
          manualOverride: true,
          hasOverride: true,
          lyricsRevision: (demoLyricsState.lyricsRevision || 1) + 1,
          title: entry.candidate.title || base.title,
        };
        broadcastWidgetState();
        sendFunEvent({ kind: 'lyrics-select', notice: t('🎵 已切换歌词：{title}', { title: entry.candidate.title || m.title }) });
        return { ok: true, recordingKey: key, lyricsRevision: demoLyricsState.lyricsRevision, lyrics: currentLyrics() };
      }
      if (!lyricsService) return { ok: false };
      const res = await lyricsService.applyCandidateSelection(entry.candidate, {
        recordingKey: key,
        title: m.title,
        artist: m.artist,
        durationMs: Number(m.durationMs) || 0,
        persist: true,
        isStillCurrent: () => mySelectRev === lyricsSelectRev &&
          currentRecordingKey(currentMedia()) === key &&
          Number(currentMedia().trackGeneration) === Number(entry.trackGeneration),
      });
      if (!res?.ok) return res || { ok: false, error: 'lyric-unavailable' };
      invalidateLyricsSearchTokens(ctx.senderWebContentsId);
      broadcastWidgetState();
      if (currentRecordingKey(currentMedia()) === key) {
        sendFunEvent({ kind: 'lyrics-select', notice: t('🎵 已切换歌词：{title}', { title: entry.candidate.title || m.title }) });
      }
      return { ok: true, recordingKey: res.recordingKey, lyricsRevision: res.lyricsRevision, lyrics: res.lyrics };
    }
    case 'lyrics-override-clear': {
      const m = currentMedia();
      if (!m?.active) return { ok: false };
      const key = currentRecordingKey(m);
      if (!key) return { ok: false };
      const genMatches = input.trackGeneration === undefined || Number(input.trackGeneration) === Number(m.trackGeneration);
      const keyMatches = !input.recordingKey || input.recordingKey === key;
      if (!genMatches || !keyMatches) return { ok: false, stale: true };
      if (ctx.senderWebContentsId) invalidateLyricsSearchTokens(ctx.senderWebContentsId);
      else invalidateLyricsSearchTokens(null);
      lyricsSelectRev += 1;
      if (demoMode) {
        demoLyricsState = { ...demoLyrics(settings.lyricsLang), manualOverride: false, hasOverride: false, lyricsRevision: (demoLyricsState.lyricsRevision || 1) + 1 };
        broadcastWidgetState();
        return { ok: true, lyrics: currentLyrics() };
      }
      if (lyricsOverrideStore) {
        try {
          lyricsOverrideStore.delete(key);
        } catch {
          return { ok: false, error: 'save-failed' };
        }
      }
      if (lyricsService) {
        lyricsService.cache.delete(key);
        lyricsService.cache.delete(`${m.title}||${m.artist || ''}`);
        lyricsService.current.trackKey = '';
        await lyricsService.syncForMedia(m, settings.lyricsLang);
      }
      broadcastWidgetState();
      sendFunEvent({ kind: 'lyrics-select', notice: t('✨ 已恢复自动匹配歌词') });
      return { ok: true, lyrics: currentLyrics() };
    }
    case 'lyrics-offset-nudge': {
      const m = currentMedia();
      if (!m?.active) return { ok: false, lyricsOffsetMs: 0 };
      const key = currentRecordingKey(m);
      if (!key) return { ok: false, lyricsOffsetMs: 0 };
      const genMatches = input.trackGeneration !== undefined && Number(input.trackGeneration) === Number(m.trackGeneration);
      const keyMatches = typeof input.recordingKey === 'string' && input.recordingKey === key;
      if (!genMatches || !keyMatches) {
        return { ok: false, stale: true, lyricsOffsetMs: currentLyricsOffsetMs(m) };
      }
      const rawDelta = Number(input.deltaMs) || 0;
      const deltaMs = Math.max(-10_000, Math.min(10_000, rawDelta));
      let nextOffset = 0;
      try {
        if (demoMode) {
          const cur = demoLyricsOffsets.get(key) || 0;
          const clamped = Math.max(-60_000, Math.min(60_000, Math.round((cur + deltaMs) / 100) * 100));
          if (clamped === 0) demoLyricsOffsets.delete(key);
          else demoLyricsOffsets.set(key, clamped);
          demoLyricsOffsetRev += 1;
          nextOffset = clamped;
        } else if (lyricsOffsetStore) {
          nextOffset = lyricsOffsetStore.nudge(key, deltaMs);
        }
      } catch {
        return { ok: false, error: 'save-failed', lyricsOffsetMs: currentLyricsOffsetMs(m) };
      }
      broadcastWidgetState();
      return { ok: true, recordingKey: key, lyricsOffsetMs: nextOffset, trackGeneration: m.trackGeneration };
    }
    case 'lyrics-offset-reset': {
      const m = currentMedia();
      if (!m?.active) return { ok: false, lyricsOffsetMs: 0 };
      const key = currentRecordingKey(m);
      if (!key) return { ok: false, lyricsOffsetMs: 0 };
      const genMatches = input.trackGeneration !== undefined && Number(input.trackGeneration) === Number(m.trackGeneration);
      const keyMatches = typeof input.recordingKey === 'string' && input.recordingKey === key;
      if (!genMatches || !keyMatches) {
        return { ok: false, stale: true, lyricsOffsetMs: currentLyricsOffsetMs(m) };
      }
      try {
        if (demoMode) {
          demoLyricsOffsets.delete(key);
          demoLyricsOffsetRev += 1;
        } else if (lyricsOffsetStore) {
          lyricsOffsetStore.reset(key);
        }
      } catch {
        return { ok: false, error: 'save-failed', lyricsOffsetMs: currentLyricsOffsetMs(m) };
      }
      broadcastWidgetState();
      return { ok: true, recordingKey: key, lyricsOffsetMs: 0, trackGeneration: m.trackGeneration };
    }
    case 'color-pick': {
      return startColorPicker();
    }
    case 'color-copy': {
      const raw = String(input.code || input.hex || '').trim();
      const hit = currentColors().find(c => c.hex === raw || c.copyText === raw);
      const code = hit ? (input.format === 'rgb' ? hit.rgb : input.format === 'hsl' ? hit.hsl : hit.hex) : (/^#[0-9A-F]{6}$/i.test(raw) ? raw.toUpperCase() : '');
      if (!code) return { ok: false };
      if (!demoMode) {
        clipboardWriteEpoch += 1;
        try { clipboard.writeText(code); } catch { return { ok: false }; }
        if (settings.clipboardHistory !== false) clipboardManager?.capture(code);
      }
      sendFunEvent({ kind: 'color-pick', particles: 'sparkle', notice: t('🎨 已复制色值：{code}', { code }) });
      return { ok: true, code };
    }
    case 'color-clear': {
      if (demoMode) {
        demoColorItems = [];
        broadcastWidgetState();
      } else {
        colorPickerHistory?.clear();
      }
      return { ok: true };
    }
    default:
      throw new Error(t('未知娱乐操作'));
  }
}

function action(name) {
  switch (name) {
    case 'show': show(); break;
    case 'hide': hide(); break;
    case 'refresh': return refresh({ manual: true });
    case 'bounce': if (widget && !widget.isDestroyed()) widget.webContents.send('bounce'); break;
    case 'celebrate': return handleFunCommand({ mode: 'celebrate' });
    case 'feed': return handleFunCommand({ mode: 'feed', snack: 'fish' });
    case 'wander': return handleFunCommand({ mode: 'wander' });
    case 'laser': return handleFunCommand({ mode: 'laser' });
    case 'ocr': return startScreenOcr({ autoTranslate: false });
    case 'ocr-translate': return startScreenOcr({ autoTranslate: true });
    case 'color-pick': return startColorPicker();
    case 'settings': openSettings(); break;
    default: throw new Error(t('未知操作'));
  }
}

let conversationServices;
function passiveConversationServices() {
  if (!conversationServices) {
    const { ConversationReader } = require('./conversation-reader.cjs');
    const { ConversationStatus } = require('./conversation-status.cjs');
    const { ActiveConversationDetector } = require('./active-conversation.cjs');
    const { ConversationTarget } = require('./conversation-target.cjs');
    const { ProjectLabels } = require('./project-labels.cjs');
    const reader = new ConversationReader({
      dataDir,
      getSettings: () => settings,
      selectionFile: path.join(dataDir, 'conversation-selection.json'),
    });
    const detector = new ActiveConversationDetector({ dataDir, getSettings: () => settings });
    const target = new ConversationTarget({ reader, detector, modeFile: path.join(dataDir, 'conversation-mode.json') });
    const projectLabels = new ProjectLabels();
    conversationServices = {
      reader, target,
      status: new ConversationStatus({
        resolveSelected: () => target.resolve(),
        readContext: selection => reader.readContext(selection),
        readCompactions: selection => reader.readCompactions(selection),
        readProject: (cwd, threadId) => projectLabels.read(cwd, threadId),
      }),
    };
  }
  return conversationServices;
}

function setupIpc() {
  const trusted = event => event.sender === widget?.webContents || event.sender === settingsWindow?.webContents || event.sender === chatWindow?.webContents || event.sender === lyricsStageWindow?.webContents;
  const handle = (name, callback) => ipcMain.handle(name, (event, ...args) => {
    if (!trusted(event)) throw new Error(t('无效窗口'));
    const localizedError = error => {
      if (error && typeof error.message === 'string') error.message = t(error.message);
      throw error;
    };
    try {
      const result = callback(event, ...args);
      return result && typeof result.then === 'function' ? result.catch(localizedError) : result;
    } catch (error) { return localizedError(error); }
  });
  handle('state', () => state());
  handle('widget-input-active', async (event, active, src) => {
    if (event.sender !== widget?.webContents || event.senderFrame !== event.sender.mainFrame ||
        typeof active !== 'boolean' || !['pointer', 'focus', 'blur'].includes(src)) throw new Error(t('无效窗口'));
    const win = widget, mode = windowMode, sequence = ++widgetInputSequence;
    const needsActivation = active && (mode?.nativeChild || mode?.inputDetached);
    const ready = await mode?.setInputActive(active);
    if (!active || !needsActivation) return ready !== false;
    if (!ready || sequence !== widgetInputSequence || quitting || widget !== win || win.isDestroyed()) return false;
    const foregroundAllowed = await mode.canActivateInput();
    if (sequence !== widgetInputSequence || quitting || widget !== win || win.isDestroyed()) return false;
    const point = screen.getCursorScreenPoint(), bounds = win.getBounds();
    const pointerInside = point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height;
    const anotherWindowFocused = [settingsWindow, chatWindow].some(other => other && !other.isDestroyed() && other.isFocused?.());
    if (!foregroundAllowed || anotherWindowFocused || (!win.isFocused?.() && !pointerInside)) {
      await mode.setInputActive(false); return false;
    }
    if (mode?.nativeChild) return true;
    win.focus(); win.webContents.focus(); return true;
  });
  const chatHandle = (name, callback) => handle(name, (event, ...args) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error(t('无效窗口'));
    return callback(event, ...args);
  });
  chatHandle('chat-state', () => companionChat().getState());
  chatHandle('chat-open-manager', () => openChatManager());
  chatHandle('chat-choose-directory', async (_event, input = {}) => {
    const { inputObject, selectProjectDirectory } = require('./chat-service.cjs'); inputObject(input, ['mode']);
    return selectProjectDirectory({
      dialog: { showOpenDialog: (win, options) => dialog.showOpenDialog(win, { ...options, title: t(options.title) }) },
      window: chatWindow || settingsWindow || widget, mode: input.mode, getService: companionChat,
      defaultParent: () => require('./chat-project.cjs').defaultChatParent(),
    });
  });
  chatHandle('chat-initialize', (_event, input) => companionChat().initialize(input));
  chatHandle('chat-memory', (_event, input) => companionChat().getMemory(input));
  chatHandle('chat-memory-save', (_event, input) => companionChat().saveMemory(input));
  chatHandle('chat-draft', (_event, input) => companionChat().setDraft(input));
  chatHandle('chat-send', (_event, input) => companionChat().send(input));
  chatHandle('chat-models', () => companionChat().listModels());
  chatHandle('chat-configure', (_event, input) => companionChat().configure(input));
  chatHandle('chat-choose-images', () => require('./chat-native-input.cjs').chooseImages({ dialog, window: chatWindow || widget, stageImages: input => companionChat().stageImages(input) }));
  chatHandle('chat-paste-image', () => require('./chat-native-input.cjs').pasteImage({ clipboard: require('electron').clipboard, stageImages: input => companionChat().stageImages(input) }));
  chatHandle('chat-drop-images', (_event, input) => companionChat().dropImages(input));
  chatHandle('chat-steer', (_event, input) => companionChat().steer(input));
  chatHandle('chat-messages', (_event, input) => companionChat().messages(input));
  chatHandle('chat-usage', (_event, input) => companionChat().listUsage(input));
  chatHandle('chat-history-update', (_event, input) => companionChat().updateHistoryMetadata(input));
  chatHandle('chat-history-overview', (_event, input) => companionChat().historyOverview(input));
  chatHandle('chat-history-list', (_event, input) => companionChat().listHistory(input));
  chatHandle('chat-history-read', (_event, input) => companionChat().readHistory(input));
  chatHandle('chat-reference', (_event, input) => companionChat().resolveReference(input));
  chatHandle('chat-memory-history', (_event, input) => companionChat().memoryHistory(input));
  chatHandle('chat-memory-revision', (_event, input) => companionChat().memoryRevision(input));
  chatHandle('chat-memory-restore', (_event, input) => companionChat().restoreMemory(input));
  chatHandle('chat-persona-defaults', (_event, input) => companionChat().restorePersonaDefaults(input));
  chatHandle('chat-maintenance', (_event, input) => companionChat().maintenance(input));
  chatHandle('chat-relocate', (_event, input) => companionChat().relocateProject(input));
  chatHandle('chat-dream-command', (_event, input) => companionChat().dream(input));
  chatHandle('chat-interrupt', () => companionChat().interrupt());
  chatHandle('chat-reconcile', () => companionChat().reconcile());
  chatHandle('chat-dream', () => companionChat().activeDream());
  handle('refresh', () => refresh({ manual: true }));
  handle('refresh-weather', async () => {
    if (demoMode) return demoWeather(settings.weatherUnit);
    return weatherService ? await weatherService.refresh({ force: true }) : currentWeather();
  });
  handle('fun-action', (event, payload) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error(t('无效窗口'));
    return handleFunCommand(payload || {}, { senderWebContentsId: event.sender.id });
  });
  handle('lyrics-stage-state', () => lyricsStagePayload());
  handle('lyrics-stage-open', () => {
    openLyricsStageSession({ notify: true });
    return { ok: true, surface: lyricsSurface, visible: lyricsStagePresented };
  });
  handle('lyrics-stage-dismiss', () => {
    dismissLyricsStageSession({ notify: true });
    return { ok: true, surface: lyricsSurface, visible: lyricsStagePresented };
  });
  handle('lyrics-stage-size', () => {
    const nextSize = settings.lyricsStageSize === 'medium' ? 'large' : 'medium';
    updateSettings({ lyricsStageSize: nextSize });
    return { ok: true, size: settings.lyricsStageSize };
  });
  handle('lyrics-stage-reset-pos', () => {
    settings.lyricsStageOffset = null;
    lyricsStageNative.bounds = null;
    save();
    broadcastWidgetState();
    return { ok: true };
  });
  handle('eat-files', (_event, paths) => eatFiles(paths));
  handle('codex-mcp-toggle', (_event, input = {}) => {
    const remove = input?.remove === true;
    const mcpScriptPath = remove ? null : materializeMcpBridge();
    const status = installCodexMcp({ codexHome: settings.codexHome || '', mcpScriptPath, remove });
    broadcast();
    return { ok: true, codexMcp: status };
  });
  handle('list-conversations', () => passiveConversationServices().target.list());
  handle('select-conversation', async (_event, id) => {
    const services = passiveConversationServices();
    services.status.invalidate();
    const result = await services.target.select(id);
    services.status.invalidate();
    return result;
  });
  handle('inspect-conversation', () => passiveConversationServices().status.read());
  handle('settings', (event, patch) => {
    if (event.sender !== settingsWindow?.webContents && event.sender !== widget.webContents) throw new Error(t('无效窗口'));
    return updateSettings(patch);
  });
  handle('preview-appearance', (event, patch) => {
    if (!settingsWindow || settingsWindow.isDestroyed() || event.sender !== settingsWindow.webContents ||
      (!event.senderFrame || event.senderFrame !== settingsWindow.webContents.mainFrame)) throw new Error(t('无效窗口'));
    return previewAppearance(patch);
  });
  handle('preview-corner-peek', (event, patch) => {
    if (!settingsWindow || settingsWindow.isDestroyed() || event.sender !== settingsWindow.webContents ||
      (!event.senderFrame || event.senderFrame !== settingsWindow.webContents.mainFrame)) throw new Error(t('无效窗口'));
    return previewCornerPeek(patch);
  });
  handle('action', (_event, name) => action(name));
  handle('import-characters', async () => {
    const result = await dialog.showOpenDialog(settingsWindow || widget, {
      title: t('导入形象（可多选，推荐透明 PNG）'), properties: ['openFile', 'multiSelections'],
      filters: [{ name: t('图片'), extensions: ['png', 'webp', 'jpg', 'jpeg', 'gif'] }],
    });
    if (result.canceled) return { state: state(), importedCount: 0, existingCount: 0, errors: [] };
    const imported = await importCharacterFiles(result.filePaths);
    updateTray(); broadcast();
    return { state: state(), importedCount: imported.imported.length, existingCount: imported.existing.length, errors: imported.errors.map(error => ({ ...error, message: t(error.message) })) };
  });
  handle('select-character', (_event, id) => selectCharacter(id));
  handle('rename-character', (_event, id, name) => { library.rename(id, name); updateTray(); broadcast(); return state(); });
  handle('remove-character', (_event, id) => {
    library.remove(id);
    if (settings.activeCharacterId === id) { settings.activeCharacterId = library.defaultId; save(); }
    updateTray(); broadcast(); return state();
  });
  ipcMain.on('drag-start', event => {
    if (event.sender !== widget.webContents || settings.clickThrough) return;
    if (settings.stayInAntigravityWindow && !windowMode?.getArea()) return;
    wanderEngine?.pauseFor(6000);
    const bounds = windowMode?.enabled ? windowMode.getBounds() : (lastWidgetBounds || widget.getBounds());
    cancelPose();
    const offset = visualPoseState().offset;
    const visual = { x: bounds.x + offset.x, y: bounds.y + offset.y };
    if (visualMotion) visualMotion.phase = 'hold';
    const cursor = screen.getCursorScreenPoint();
    drag = {
      cursor, lastCursor: { ...cursor }, area: poseArea(visual), origin: [bounds.x, bounds.y], visualOrigin: visual, visual,
      poseMode: settings.peekAtCorners || !!visualMotion, moved: false,
    };
    widget.setIgnoreMouseEvents(false);
  });
  ipcMain.on('drag-move', event => {
    if (event.sender !== widget.webContents || !drag) return;
    const firstMove = !drag.moved; drag.moved = true;
    const cursor = screen.getCursorScreenPoint();
    if (drag.poseMode) {
      rebasePoseDrag();
      drag.visual = { x: drag.visualOrigin.x + cursor.x - drag.cursor.x, y: drag.visualOrigin.y + cursor.y - drag.cursor.y };
      applyVisualPose(drag.visual, 'drag');
      drag.lastCursor = { ...cursor };
      return;
    }
    setWidgetPosition(drag.origin[0] + cursor.x - drag.cursor.x, drag.origin[1] + cursor.y - drag.cursor.y);
    if (firstMove) broadcast();
  });
  ipcMain.on('drag-end', event => {
    if (event.sender !== widget.webContents || !drag) return;
    rebasePoseDrag();
    const ended = drag;
    drag = null;
    if (ended.poseMode) {
      const area = poseArea(ended.visual);
      if (!area) { cancelPose(true); broadcast(); return; }
      const p = snapBounds({ ...ended.visual, ...dimensions() }, area);
      saveDraggedPosition(p, area);
      settleVisualPose(ended.visual, p, area);
      return;
    }
    const bounds = { ...(windowMode?.enabled ? windowMode.getBounds() : (lastWidgetBounds || widget.getBounds())), ...dimensions() };
    const area = windowMode?.enabled ? windowMode.getArea() : screen.getDisplayMatching(bounds).workArea;
    if (!area) return;
    const p = snapBounds(bounds, area);
    saveDraggedPosition(p, area);
    wanderEngine?.pauseFor(6000);
    setWidgetPosition(p.x, p.y);
    syncEffectiveVisibility();
    broadcast();
  });
  ipcMain.on('pointer-region', (event, inside) => {
    if (event.sender !== widget.webContents) return;
    pointerHovered = !!inside;
    if (pointerHovered) wanderEngine?.pauseFor(1200);
    if (!settings.clickThrough && !drag) widget.setIgnoreMouseEvents(!inside, { forward: true });
  });
  ipcMain.on('lyrics-stage-pointer', (event, inside) => {
    if (!lyricsStageWindow || lyricsStageWindow.isDestroyed() || event.sender !== lyricsStageWindow.webContents) return;
    lyricsStagePointerInside = Boolean(inside);
    syncLyricsStageMouseEvents();
  });
  ipcMain.on('lyrics-stage-drag', (event, phase) => {
    if (!lyricsStageWindow || lyricsStageWindow.isDestroyed() || event.sender !== lyricsStageWindow.webContents || settings.clickThrough) return;
    const cursor = screen.getCursorScreenPoint();
    if (phase === 'start') {
      const cur = lyricsStageNative.bounds || lyricsStageWindow.getBounds();
      lyricsStageDrag = { cursor, origin: { x: cur.x, y: cur.y } };
      syncLyricsStageMouseEvents();
    } else if (phase === 'move' && lyricsStageDrag) {
      const size = lyricsStageDimensions();
      const rawX = Math.round(lyricsStageDrag.origin.x + cursor.x - lyricsStageDrag.cursor.x);
      const rawY = Math.round(lyricsStageDrag.origin.y + cursor.y - lyricsStageDrag.cursor.y);
      const area = screen.getDisplayNearestPoint(cursor).workArea;
      const x = Math.max(area.x + 8, Math.min(area.x + area.width - size.width - 8, rawX));
      const y = Math.max(area.y + 8, Math.min(area.y + area.height - size.height - 8, rawY));
      applyLyricsStageBounds(lyricsStageWindow, { x, y, width: size.width, height: size.height });
      const wb = currentWidgetAnchorBounds();
      if (wb) {
        const sx = wb.width / 380;
        const headX = wb.x + (settings.mirror ? 160 : 220) * sx;
        sendLyricsStageAnchor(lyricsStageWindow, { pointerRatio: Math.max(0.12, Math.min(0.88, (headX - x) / size.width)), placement: 'above' });
      }
    } else if (phase === 'end' && lyricsStageDrag) {
      const size = lyricsStageDimensions();
      const finalBounds = lyricsStageNative.bounds || { ...lyricsStageWindow.getBounds(), ...size };
      lyricsStageDrag = null;
      syncLyricsStageMouseEvents();
      const prevOffset = settings.lyricsStageOffset;
      settings.lyricsStageOffset = null;
      const base = computeLyricsStageBounds();
      const ox = finalBounds.x - base.x;
      const oy = finalBounds.y - base.y;
      settings.lyricsStageOffset = Math.hypot(ox, oy) > 10 ? { x: ox, y: oy } : null;
      if (JSON.stringify(prevOffset) !== JSON.stringify(settings.lyricsStageOffset)) save();
      lyricsStageNative.bounds = null;
      syncLyricsStageWindow({ reposition: true, pushState: true, forceBounds: true });
    }
  });
  ipcMain.on('snip-cancel', event => {
    if (!snipWindow || snipWindow.isDestroyed() || event.sender !== snipWindow.webContents) return;
    closeSnipWindow();
    syncEffectiveVisibility();
  });
  ipcMain.on('snip-submit', (event, rect) => {
    if (!snipWindow || snipWindow.isDestroyed() || event.sender !== snipWindow.webContents || !snipSession) return;
    void finishSnipSelection(snipSession, rect);
  });
  ipcMain.on('color-picker-cancel', event => {
    if (!colorPickerWindow || colorPickerWindow.isDestroyed() || event.sender !== colorPickerWindow.webContents) return;
    closeColorPickerWindow();
    syncEffectiveVisibility();
  });
  ipcMain.on('color-picker-commit', (event, payload) => {
    if (!colorPickerWindow || colorPickerWindow.isDestroyed() || event.sender !== colorPickerWindow.webContents || !colorPickerSession) return;
    finishColorPick(colorPickerSession, payload);
  });
}

async function startControl() {
  const token = crypto.randomBytes(32).toString('hex');
  controlServer = http.createServer(async (req, res) => {
    res.on('error', () => {});
    const reply = (status, body) => {
      if (res.destroyed || res.writableEnded) return;
      try { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(body); }
      catch { res.destroy(); }
    };
    try {
      if (req.headers.origin || req.headers.authorization !== `Bearer ${token}`) { reply(403, '{"error":"Forbidden"}'); return; }
      if (req.method === 'GET' && req.url === '/status') {
        const character = state();
        reply(200, JSON.stringify({
          ...snapshot, weather: currentWeather(), fun: currentFun(), vitals: currentVitals(), media: currentMedia(),
          typing: currentTyping(), clipboardCount: currentClipboard().length, ocrAvailable: process.platform === 'win32',
          beat: beatService ? beatService.snapshot() : { mode: 'idle', bpm: 0 },
          lyricsStatus: currentLyrics().status,
          lyricsOffsetMs: currentLyricsOffsetMs(),
          colorCount: currentColors().length,
          fullscreenSuppressed,
          codexMcp: currentCodexMcp(),
          agentActivity, sleeping: isSleeping(), wandering: currentWandering(), laser: currentLaser(), visible: widget.isVisible(), demo: demoMode,
          version: app.getVersion(), activeCharacterId: character.activeCharacterId, characterName: character.characterName,
          characterCount: character.characters.length, followAntigravity: settings.followAntigravity, followSupported, followError,
          stayInAntigravityWindow: settings.stayInAntigravityWindow, windowContainment: windowModeState(),
        }));
        return;
      }
      if (req.method === 'POST' && req.url === '/fun') {
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 4096) { reply(413, '{}'); return; } }
        const input = JSON.parse(body || '{}');
        const result = await handleFunCommand(input);
        reply(200, JSON.stringify(result));
        return;
      }
      if (req.method === 'POST' && req.url === '/hook') {
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 8192) { reply(413, '{}'); return; } }
        const input = JSON.parse(body || '{}');
        if (input.event === 'Stop') {
          setAgentActivity('celebrating', '', 4200);
          void refresh().then(() => {
            sendFunEvent({ kind: 'agent-done', particles: 'stars', bounce: true });
          });
        } else if (input.event === 'PreInvocation' || input.event === 'PostInvocation' || input.event === 'SessionStart') {
          setAgentActivity('working', input.tool || input.toolName || '', 120_000);
          void refresh();
        } else {
          void refresh();
        }
        reply(200, JSON.stringify({ ok: true }));
        return;
      }
      if (req.method !== 'POST' || req.url !== '/action') { reply(404, '{}'); return; }
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 2048) { reply(413, '{}'); return; } }
      const input = JSON.parse(body); await action(input.action); reply(200, JSON.stringify({ ok: true }));
    } catch { reply(400, '{"error":"Invalid action"}'); }
  });
  await new Promise((resolve, reject) => { controlServer.once('error', reject); controlServer.listen(0, '127.0.0.1', resolve); });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'control.json'), JSON.stringify({ port: controlServer.address().port, token, pid: process.pid }), { mode: 0o600 });
  ownsControl = true;
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => widget && show());
  app.whenReady().then(async () => {
    library = new CharacterLibrary({
      dataDir, assetRoot: path.join(root, 'assets'),
      validateImage: file => {
        if (/\.(gif|webp)$/i.test(file)) return;
        const decoded = nativeImage.createFromPath(file);
        if (decoded.isEmpty()) throw new Error(t('无法读取这张图片，请选择有效的 PNG、WebP、GIF 或 JPEG。'));
        const size = decoded.getSize();
        if (size.width > 16384 || size.height > 16384 || size.width * size.height > 64000000) throw new Error(t('图片尺寸过大，请先缩小图片后导入。'));
      },
    });
    if (!library.get(settings.activeCharacterId)?.available) settings.activeCharacterId = library.defaultId;
    source = new AntigravityDataSource({ dataDir, getSettings: () => settings });
    funEngine = new FunEngine({
      dataDir: demoMode ? null : dataDir,
      onUpdate: () => { if (!quitting) broadcast(); },
      onPomodoroComplete: ({ kind }) => {
        if (quitting) return;
        const msg = kind === 'break'
          ? t('休息时间到啦，回来继续闪闪发光喵～ ✨')
          : t('专注完成！起来喝口水伸个懒腰喵～ 🍅✨');
        sendFunEvent({ kind: 'pomodoro-done', particles: 'celebrate', bounce: true, alarm: true, switchPage: 'pomodoro', notice: msg });
      },
    });
    lyricsOffsetStore = new LyricsOffsetStore({ dataDir: demoMode ? null : dataDir });
    lyricsOverrideStore = new LyricsOverrideStore({ dataDir: demoMode ? null : dataDir });
    colorPickerHistory = new ColorPickerHistory({
      onUpdate: () => { if (!quitting && widget && !widget.isDestroyed()) broadcastWidgetState(); },
    });
    if (!demoMode) {
      stopStateWatch = watchStateChanges({ dataDir, onChange: stateFileChanged });
      ocrService = new OcrService();
      translateService = new TranslateService();
      weatherService = new WeatherService({
        dataDir,
        getSettings: () => settings,
        onUpdate: () => { if (!quitting) broadcast(); },
      });
      vitalsMonitor = new SystemVitalsMonitor({
        intervalMs: 3000,
        getIdleSeconds: () => { try { return powerMonitor.getSystemIdleTime(); } catch { return 0; } },
        onUpdate: v => {
          if (quitting || !widget || widget.isDestroyed() || !widget.isVisible()) return;
          broadcastWidgetState();
          const now = Date.now();
          if ((v.cpuPercent >= 92 || v.memPercent >= 93) && now - lastHighLoadNoticeAt > 180_000) {
            lastHighLoadNoticeAt = now;
            sendFunEvent({
              kind: 'high-load',
              notice: v.cpuPercent >= 92
                ? t('🔥 CPU 占用已达 {n}%，星喵扇风降温中喵！', { n: v.cpuPercent })
                : t('💾 内存占用已达 {n}%，注意保存工作喵！', { n: v.memPercent }),
            });
          }
        },
      });
      beatService = new BeatDetectorService({
        isEnabled: () => !quitting && settings.musicSync !== false,
        onBeat: beat => {
          if (quitting || settings.musicSync === false) return;
          if (widget && !widget.isDestroyed() && widget.isVisible()) {
            widget.webContents.send('beat', beat);
          }
          if (lyricsStagePresented && lyricsStageReady && lyricsStageWindow && !lyricsStageWindow.isDestroyed() && lyricsStageWindow.isVisible()) {
            lyricsStageWindow.webContents.send('beat', beat);
          }
        },
      });
      lyricsService = new LyricsService({
        translateService,
        overrideStore: lyricsOverrideStore,
        onUpdate: () => {
          if (!quitting && widget && !widget.isDestroyed()) broadcastWidgetState();
        },
      });
      mediaService = new MediaService({
        intervalMs: 2200,
        isEnabled: () => !quitting && settings.musicSync !== false,
        onUpdate: m => {
          const gen = Number(m?.trackGeneration) || 0;
          if (gen !== lastMediaTrackGen) {
            lastMediaTrackGen = gen;
            invalidateLyricsSearchTokens(null);
            if (lyricsSearchAbort) {
              try { lyricsSearchAbort.abort(); } catch {}
              lyricsSearchAbort = null;
            }
          }
          const isPlaying = settings.musicSync !== false && m?.status === 'playing';
          beatService?.setActive(isPlaying);
          void lyricsService?.syncForMedia(settings.musicSync !== false ? m : { active: false }, settings.lyricsLang);
          wasMusicPlaying = isPlaying;
          if (!quitting && widget && !widget.isDestroyed()) broadcastWidgetState();
        },
      });
      clipboardManager = new ClipboardHistoryManager({
        readText: () => clipboard.readText(),
        writeText: text => clipboard.writeText(text),
        isEnabled: () => !quitting && settings.clipboardHistory !== false,
        onUpdate: () => {
          if (!quitting && widget && !widget.isDestroyed()) broadcastWidgetState();
        },
      });
      typingService = new TypingRhythmService({
        dataDir,
        isEnabled: () => !quitting && settings.typingRhythm !== false,
        onUpdate: () => {
          if (!quitting && widget && !widget.isDestroyed() && widget.isVisible()) broadcastWidgetState();
        },
        onMilestone: ev => {
          if (quitting) return;
          funEngine?.pet({ count: 5 });
          const msg = ev.kind === 'blazing'
            ? t('🔥 手速 {kpm} KPM！今天代码写得飞起喵！(+5 XP)', { kpm: ev.kpm })
            : t('⌨️ 今日敲码突破 {n} 次！送你一朵小红花 ✨ (+5 XP)', { n: ev.todayKeys });
          sendFunEvent({ kind: 'typing-milestone', particles: 'celebrate', bounce: true, notice: msg });
        },
      });
      fullscreenMonitor = new FullscreenMonitor({
        ownPid: process.pid,
        isEnabled: () => !quitting && settings.fullscreenAutoHide !== false,
        onChange: next => {
          fullscreenState = next || { fullscreen: false, monitorRect: null };
          syncEffectiveVisibility();
        },
      });
    } else {
      demoBeatTimer = setInterval(() => {
        if (quitting || settings.musicSync === false || demoMediaState.status !== 'playing') return;
        const b = demoBeat();
        if (widget && !widget.isDestroyed() && widget.isVisible()) {
          widget.webContents.send('beat', b);
        }
        if (lyricsStagePresented && lyricsStageReady && lyricsStageWindow && !lyricsStageWindow.isDestroyed() && lyricsStageWindow.isVisible()) {
          lyricsStageWindow.webContents.send('beat', b);
        }
      }, 100);
      demoBeatTimer.unref?.();
    }
    setupIpc(); await createWidget();
    if (settings.characterPath && fs.existsSync(settings.characterPath)) {
      try {
        await validateBrowserImage(settings.characterPath);
        const legacy = library.migrateLegacy(settings.characterPath);
        if (legacy) { settings.activeCharacterId = legacy.id; settings.characterPath = ''; save(); }
      } catch {}
    }
    tray = new Tray(process.platform === 'win32' ? path.join(root, 'assets', 'app-icon.ico') : path.join(root, 'assets', 'icons', 'tray-32.png'));
    tray.setToolTip(t('Agent 助手 · 时间天气与陪伴')); tray.on('click', show); updateTray();
    screen.on('display-removed', () => { lyricsStageNative.bounds = null; resetPosition({ showWidget: false }); });
    screen.on('display-added', () => { lyricsStageNative.bounds = null; if (lyricsStagePresented) syncLyricsStageWindow({ reposition: true, pushState: false, forceBounds: true }); });
    screen.on('display-metrics-changed', () => { lyricsStageNative.bounds = null; if (lyricsStagePresented) syncLyricsStageWindow({ reposition: true, pushState: false, forceBounds: true }); syncEffectiveVisibility(); });
    globalShortcut.register('Control+Alt+M', () => widgetManuallyHidden ? show() : hide());
    globalShortcut.register('Control+Alt+Q', () => action('bounce'));
    globalShortcut.register('Control+Alt+Shift+M', () => updateSettings({ clickThrough: !settings.clickThrough }));
    globalShortcut.register('Control+Alt+L', () => setLaserMode(!currentLaser().active));
    globalShortcut.register('Control+Alt+O', () => { void startScreenOcr({ autoTranslate: false }); });
    globalShortcut.register('Control+Alt+T', () => { void startScreenOcr({ autoTranslate: true }); });
    colorShortcutRegistered = globalShortcut.register('Control+Alt+C', () => { void startColorPicker(); });
    if (!colorShortcutRegistered) updateTray();
    fullscreenMonitor?.syncEnabled();
    await startControl(); show(); schedule(); scheduleHydration(); refresh();
    wanderEngine = new WanderEngine({
      getBounds: () => (widget && !widget.isDestroyed() ? widget.getBounds() : null),
      getArea: bounds => (bounds ? screen.getDisplayMatching(bounds).workArea : screen.getPrimaryDisplay().workArea),
      isAllowed: () => !quitting && !drag && !appearancePreview && !cornerPeekPreview && !pointerHovered && !laserEngine?.active &&
        widget && !widget.isDestroyed() && widget.isVisible() && !settings.stayInAntigravityWindow && !isSleeping(),
      getSpeed: () => settings.wanderSpeed || 'cozy',
      onStep: ({ x, y, area }) => {
        if (quitting || !widget || widget.isDestroyed() || drag) return;
        setWidgetPosition(x, y);
        const nextMirror = mirrorForBounds({ x, y, ...dimensions() }, area);
        if (nextMirror !== settings.mirror) {
          settings.mirror = nextMirror;
          broadcastWidgetState();
        }
      },
      onRest: ({ x, y }) => {
        if (quitting || drag) return;
        settings.position = { x, y };
        try { save(); } catch {}
      },
      onPhaseChange: () => {
        if (!quitting) broadcastWidgetState();
      },
    });
    wanderEngine.setEnabled(settings.autoWander === true);
    laserEngine = new LaserChaseEngine({
      getCursor: () => {
        const pt = screen.getCursorScreenPoint();
        if (laserWindow && !laserWindow.isDestroyed()) {
          laserWindow.setBounds({ x: Math.round(pt.x - 22), y: Math.round(pt.y - 22), width: 44, height: 44 });
        }
        return pt;
      },
      getBounds: () => {
        if (!widget || widget.isDestroyed()) return null;
        return windowMode?.enabled ? { ...windowMode.getBounds(), ...dimensions() } : widget.getBounds();
      },
      getArea: (bounds, cursor) => {
        if (windowMode?.enabled) return windowMode.getArea();
        const pt = cursor || (bounds ? { x: bounds.x, y: bounds.y } : null);
        return pt ? screen.getDisplayNearestPoint(pt).workArea : screen.getPrimaryDisplay().workArea;
      },
      isAllowed: () => !quitting && !drag && !appearancePreview && !cornerPeekPreview &&
        widget && !widget.isDestroyed() && widget.isVisible(),
      onStep: ({ x, y, area }) => {
        if (quitting || !widget || widget.isDestroyed() || drag) return;
        if (windowMode?.enabled) windowMode.moveTo(x, y);
        else setWidgetPosition(x, y);
        const nextMirror = mirrorForBounds({ x, y, ...dimensions() }, area);
        if (nextMirror !== settings.mirror) {
          settings.mirror = nextMirror;
          broadcastWidgetState();
        }
      },
      onPounce: info => {
        if (quitting) return;
        if (laserWindow && !laserWindow.isDestroyed()) {
          void laserWindow.webContents.executeJavaScript('window.triggerCatch?.()').catch(() => {});
        }
        const res = funEngine ? funEngine.recordLaserCatch() : { catches: 1, xpGain: 3 };
        sendFunEvent({
          kind: 'laser-pounce',
          direction: info?.direction || laserEngine.direction || -1,
          particles: 'pounce',
          bounce: false,
          notice: t('🎯 扑中红点啦！第 {n} 次命中 🐾 (+{xp} XP)', { n: res.catches, xp: res.xpGain }),
        });
      },
      onPhaseChange: () => {
        if (!quitting) broadcastWidgetState();
      },
      onAutoStop: () => {
        closeLaserDotWindow();
        updateTray();
        if (!quitting) {
          broadcastWidgetState();
          sendFunEvent({ kind: 'laser-off', notice: t('红点不动啦，星喵先休息一下喵～') });
        }
      },
    });
    if (!demoMode) {
      if (weatherService) {
        weatherService.start();
        void weatherService.refresh();
      }
      vitalsMonitor?.start();
      mediaService?.start();
      clipboardManager?.start();
      typingService?.start();
      codexPollTimer = setInterval(() => {
        if (!quitting && settings.codexEnabled !== false && widget && !widget.isDestroyed()) {
          void refresh();
        }
      }, 12_000);
      codexPollTimer.unref?.();
      const greet = funEngine?.snapshot()?.greeting;
      if (greet) {
        setTimeout(() => {
          if (!quitting && widget && !widget.isDestroyed() && widget.isVisible()) {
            sendFunEvent({ kind: 'greeting', particles: 'stars', notice: settings.language === 'en' ? greet.en : greet.zh });
          }
        }, 2200).unref?.();
      }
    }
  }).catch(error => { dialog.showErrorBox(t('Agent 助手启动失败'), t(error.message)); app.quit(); });
}

app.on('window-all-closed', () => {});
app.on('before-quit', event => {
  if (chatService?.hasPendingDrafts()) {
    const response = dialog.showMessageBoxSync(chatWindow && !chatWindow.isDestroyed() ? chatWindow : widget, {
      type: 'warning', message: t('有未发送的消息或未保存的编辑。'),
      detail: t('退出会放弃这些运行中草稿；已保存的项目和记忆不受影响。'),
      buttons: [t('返回处理'), t('复制并返回'), t('放弃草稿并退出')], defaultId: 0, cancelId: 0,
    });
    if (response !== 2) { event.preventDefault(); if (response === 1) require('electron').clipboard.writeText(chatService.copyPendingDrafts()); openChatManager(); return; }
    chatService.discardDrafts();
  }
  if (chatService && !chatQuitPrepared) {
    event.preventDefault();
    if (chatQuitPreparing) return;
    chatQuitPreparing = true;
    const showUnconfirmed = () => {
      dialog.showErrorBox(t('聊天退出核对未完成'), t('上次请求状态尚未确认，已保留定位，下次启动后可继续核对。'));
    };
    Promise.resolve().then(() => chatService.prepareClose()).then(result => {
      if (result?.terminalConfirmed === false) showUnconfirmed();
    }, showUnconfirmed).finally(() => {
      chatQuitPrepared = true; chatQuitPreparing = false; app.quit();
    });
    return;
  }
  try { chatService?.close(); } catch { event.preventDefault(); return; }
  cancelPose(true);
  weatherService?.close();
  funEngine?.close();
  vitalsMonitor?.close();
  mediaService?.close();
  beatService?.close();
  try { lyricsSearchAbort?.abort(); } catch {}
  lyricsSearchAbort = null;
  lyricsService?._abortActiveLookup?.();
  clipboardManager?.close();
  typingService?.close();
  fullscreenMonitor?.close();
  ocrService?.close();
  closeSnipWindow();
  closeColorPickerWindow();
  clearInterval(demoBeatTimer);
  clearInterval(codexPollTimer);
  wanderEngine?.close();
  laserEngine?.close();
  closeLaserDotWindow();
  closeLyricsStageWindow();
  clearInterval(hydrationTimer); clearTimeout(agentActivityTimer);
  quitting = true; clearInterval(timer); clearTimeout(stateRefreshTimer); windowMode?.close(); stopStateWatch?.(); desktopMonitor?.stop(); globalShortcut.unregisterAll(); source?.close(); controlServer?.close();
  if (ownsControl) try { fs.unlinkSync(path.join(dataDir, 'control.json')); } catch {}
});
