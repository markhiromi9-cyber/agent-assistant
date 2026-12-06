'use strict';

// Headless smoke test: verifies Electron loads index.html and settings.html
// with Starcat sprites, valid themes, zero renderer errors, and captures preview screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const screenshotDir = process.argv.includes('--screenshots')
  ? process.argv[process.argv.indexOf('--screenshots') + 1]
  : null;

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-smoke-')));

app.whenReady().then(async () => {
  const { CharacterLibrary } = require('../src/character-library.cjs');
  const demo = require('../src/demo.cjs');
  const { demoWeather } = require('../src/weather-service.cjs');
  const { demoVitals } = require('../src/system-vitals.cjs');
  const { demoMedia } = require('../src/media-service.cjs');
  const { demoBeat } = require('../src/beat-service.cjs');
  const { demoLyrics } = require('../src/lyrics-service.cjs');
  const { demoClipboard } = require('../src/clipboard-history.cjs');
  const { demoTyping } = require('../src/typing-rhythm.cjs');
  const { demoOcr } = require('../src/ocr-service.cjs');
  const { demoColors } = require('../src/color-picker-history.cjs');
  const { FunEngine } = require('../src/fun-engine.cjs');
  const { sanitize } = require('../src/settings.cjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-smoke-data-'));
  const lib = new CharacterLibrary({ dataDir, assetRoot: path.join(root, 'assets') });
  const funEngine = new FunEngine({ dataDir: null });
  funEngine.pet({ count: 6 });
  funEngine.feed({ snack: 'fish' });
  funEngine.addTodo('喝口水，准备发版 v0.5.0');
  const characters = lib.list();
  if (characters.length !== 2 || !characters.every(c => c.available)) {
    throw new Error('Expected 2 available built-in characters, got: ' + JSON.stringify(characters));
  }
  const active = lib.get('starcat-fragile');
  const dragon = lib.get('silver-dragon-maid');
  const demoState = {
    settings: sanitize({ mode: 'weather', autoHideSeconds: 0, showBubble: true }),
    settingsRevision: 1,
    snapshot: demo(),
    weather: demoWeather('C'),
    fun: funEngine.snapshot(),
    vitals: demoVitals(),
    media: demoMedia(),
    lyrics: demoLyrics('bilingual'),
    lyricsOffsetMs: 0,
    lyricsOffsetRev: 0,
    clipboard: demoClipboard(),
    typing: demoTyping(),
    ocr: demoOcr(),
    colors: demoColors(),
    colorShortcutRegistered: true,
    fullscreenSuppressed: false,
    codexMcp: { homeExists: true, installed: false, cliAvailable: true },
    agentActivity: { status: 'idle', tool: '', updatedAt: 0 },
    sleeping: false,
    wandering: { enabled: false, active: false, phase: 'paused', direction: 0 },
    laser: { active: false, phase: 'idle', direction: 0 },
    demo: true,
    version: require('../package.json').version,
    characters,
    followSupported: true,
    followError: '',
    windowContainment: { supported: true, enabled: false, visible: false, reason: 'disabled' },
    cornerDock: { corner: null, peeking: false },
    visualPose: { offset: { x: 0, y: 0 }, moving: false },
    activeCharacterId: active.id,
    characterUrl: active.url,
    walkUrls: active.walkUrls || [],
    pounceUrl: active.pounceUrl || '',
    musicUrl: active.musicUrl || '',
    characterName: active.name,
  };

  // Register real IPC handlers matching preload.cjs!
  ipcMain.handle('state', () => demoState);
  ipcMain.handle('settings', (_e, patch) => {
    demoState.settings = sanitize({ ...demoState.settings, ...patch });
    demoState.weather = demoWeather(demoState.settings.weatherUnit);
    demoState.settingsRevision++;
    return demoState;
  });
  ipcMain.handle('refresh', () => demoState.snapshot);
  ipcMain.handle('refresh-weather', () => demoWeather(demoState.settings.weatherUnit));
  ipcMain.handle('fun-action', (_e, payload = {}) => {
    if (payload.mode === 'feed') funEngine.feed({ snack: payload.snack });
    else if (payload.mode === 'fortune') funEngine.fortune({ reroll: payload.reroll === true });
    else if (payload.mode === 'rps') funEngine.playRps(payload.choice || 'rock');
    else if (payload.mode === 'pomodoro-preset') funEngine.setPomodoroPreset(payload.minutes, payload.kind);
    else if (payload.mode === 'pomodoro-start') funEngine.startPomodoro({ minutes: payload.minutes });
    else if (payload.mode === 'pomodoro-pause') funEngine.pausePomodoro();
    else if (payload.mode === 'pomodoro-reset') funEngine.resetPomodoro();
    else if (payload.mode === 'laser') {
      const next = payload.enabled === undefined ? !demoState.laser.active : payload.enabled === true;
      demoState.laser = { active: next, phase: next ? 'watching' : 'idle', direction: 0 };
    } else if (payload.mode === 'lyrics-lang') {
      const lang = payload.language || 'bilingual';
      demoState.settings = sanitize({ ...demoState.settings, lyricsLang: lang });
      demoState.lyrics = demoLyrics(lang);
      demoState.settingsRevision++;
      widgetWin.webContents.send('state', demoState);
    } else if (payload.mode === 'lyrics-search') {
      return {
        ok: true,
        query: payload.query || 'Starlight Coding Lo-Fi',
        items: [
          {
            token: 'smoke-tok-1',
            title: "Une vie à t'aimer",
            artist: 'Lorien Testard',
            album: 'Clair Obscur: Expedition 33',
            durationMs: 660_000,
            provider: 'kugou',
            badge: '酷狗 KRC',
            synced: true,
            durationMatch: true,
          },
        ],
      };
    } else if (payload.mode === 'lyrics-select') {
      if (payload.token !== 'smoke-tok-1') return { ok: false };
      demoState.lyrics = {
        ...demoLyrics(demoState.settings.lyricsLang),
        provider: 'kugou-krc',
        manualOverride: true,
        lyricsRevision: (demoState.lyrics.lyricsRevision || 1) + 1,
      };
      widgetWin.webContents.send('state', demoState);
      return { ok: true, lyrics: demoState.lyrics };
    } else if (payload.mode === 'lyrics-override-clear') {
      demoState.lyrics = {
        ...demoLyrics(demoState.settings.lyricsLang),
        manualOverride: false,
        lyricsRevision: (demoState.lyrics.lyricsRevision || 1) + 1,
      };
      widgetWin.webContents.send('state', demoState);
      return { ok: true, lyrics: demoState.lyrics };
    }
    demoState.fun = funEngine.snapshot();
    return { ok: true, fun: demoState.fun };
  });
  ipcMain.handle('list-conversations', () => ({ status: 'ready', threads: [], selectedId: null, selectionMode: 'auto' }));
  ipcMain.handle('inspect-conversation', () => ({ status: 'unavailable' }));
  ipcMain.handle('action', () => {});
  const { CURATED_ANTIGRAVITY_MODELS } = require('../src/chat-antigravity.cjs');
  ipcMain.handle('chat-state', () => ({ connected: false, project: null, models: [] }));
  ipcMain.handle('chat-models', () => ({
    models: CURATED_ANTIGRAVITY_MODELS.map(m => ({ id: m.id, displayName: m.displayName, reasoningEfforts: [...m.reasoningEfforts] })),
    selectedModel: demoState.settings.chatModel,
    selectedReasoningEffort: demoState.settings.chatReasoningEffort,
    backend: { mode: 'unconfigured', ready: false, cliFound: false, hasApiKey: false },
  }));
  ipcMain.handle('chat-configure', (_e, sel) => {
    demoState.settings = sanitize({ ...demoState.settings, chatModel: sel.model, chatReasoningEffort: sel.reasoningEffort });
    return { ...sel, applies: 'next-request' };
  });
  ipcMain.handle('widget-input-active', () => true);
  ipcMain.on('pointer-region', () => {});
  let stagePayload = {
    settings: demoState.settings,
    media: demoMedia(),
    lyrics: { ...demoLyrics('bilingual'), isWordTimed: true },
    lyricsOffsetMs: 0,
    lyricsOffsetRev: 0,
    activeCharacterId: active.id,
    characterUrl: active.url,
    hasStageOffset: false,
  };
  ipcMain.handle('lyrics-stage-state', () => stagePayload);
  ipcMain.handle('lyrics-stage-dismiss', () => ({ ok: true }));
  ipcMain.handle('lyrics-stage-size', () => ({ ok: true }));
  ipcMain.handle('lyrics-stage-reset-pos', () => ({ ok: true }));
  ipcMain.on('lyrics-stage-drag', () => {});
  ipcMain.on('lyrics-stage-pointer', () => {});

  const { captureOffscreenFrame } = require('./offscreen-frame.cjs');
  const errors = [];
  const preloadPath = path.join(root, 'src', 'preload.cjs');

  async function waitUntil(win, expr, timeoutMs = 4000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await win.webContents.executeJavaScript(expr)) return true;
      await new Promise(r => setTimeout(r, 60));
    }
    return false;
  }

  // 1. Test main widget window (index.html) using real preload + contextIsolation + sandbox
  const widgetWin = new BrowserWindow({
    width: 380, height: 480, show: false, useContentSize: true, backgroundColor: '#1d1830',
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false },
  });
  widgetWin.webContents.setFrameRate(60);
  widgetWin.webContents.on('console-message', event => {
    if (event.level === 'error' || event.level === 'warning') errors.push(`widget(${event.level}): ${event.message}`);
  });
  demoState.media = demoMedia();
  await widgetWin.loadFile(path.join(root, 'src', 'index.html'));
  await waitUntil(widgetWin, `(async () => {
    const img = document.getElementById('maid-image');
    const singing = document.getElementById('singing-bubble');
    if (!img || !img.complete || img.naturalWidth < 100) return false;
    try { await img.decode(); } catch {}
    return singing && !singing.hidden
      && !singing.classList.contains('hidden-bubble')
      && parseFloat(getComputedStyle(singing).opacity) >= 0.99
      && document.querySelectorAll('#singing-main .k-tok').length >= 6;
  })()`);

  // Send a live beat packet and verify exclusive pure pendulum sway + auto-switched singing bubble + progressive karaoke tokens!
  widgetWin.webContents.send('beat', demoBeat());
  await new Promise(r => setTimeout(r, 380));
  const check = await widgetWin.webContents.executeJavaScript(`({
    title: document.title,
    imgComplete: document.getElementById('maid-image').complete,
    imgWidth: document.getElementById('maid-image').naturalWidth,
    imgAnimation: getComputedStyle(document.getElementById('maid-image')).animationName,
    clockTime: document.getElementById('clock-time').textContent,
    weatherTemp: document.getElementById('weather-temp').textContent,
    weatherCondition: document.getElementById('weather-condition').textContent,
    hasQuotaView: Boolean(document.getElementById('quota-view')),
    hasLaserToggle: Boolean(document.getElementById('fun-laser-toggle')),
    hasMediaTab: Boolean(document.getElementById('desk-tab-media')),
    hasLyricsView: Boolean(document.getElementById('lyrics-view')),
    musicDancing: document.getElementById('widget').classList.contains('is-music-dancing'),
    usingMusicSprite: document.getElementById('maid-image').src.includes('starcat-fragile-music.png'),
    singingStageActive: document.getElementById('widget').classList.contains('is-singing-stage'),
    singingVisible: !document.getElementById('singing-bubble').hidden && !document.getElementById('singing-bubble').classList.contains('hidden-bubble'),
    normalHiddenWhileSinging: document.getElementById('bubble').classList.contains('hidden-bubble'),
    karaokeTokenCount: document.querySelectorAll('#singing-main .k-tok').length,
    karaokeDoneCount: document.querySelectorAll('#singing-main .k-tok.is-done').length,
    karaokeFutureCount: document.querySelectorAll('#singing-main .k-tok.is-future').length,
    singingSubText: document.getElementById('singing-sub').textContent,
    mediaPillVisible: !document.getElementById('weather-media-pill').hidden,
    themeChar: document.getElementById('widget').dataset.themeCharacter,
  })`);
  if (!check.imgComplete || check.imgWidth < 100) throw new Error('Sprite failed to load: ' + JSON.stringify(check));
  if (check.themeChar !== 'starcat-fragile') throw new Error('Theme mismatch: ' + JSON.stringify(check));
  if (check.hasQuotaView) throw new Error('Quota view should be completely removed!');
  if (!check.hasLaserToggle) throw new Error('Laser toggle button missing in Playground Pet panel!');
  if (check.imgAnimation !== 'none') throw new Error('Character image animation should be suppressed during music sway: ' + JSON.stringify(check));
  if (!check.hasMediaTab || !check.hasLyricsView || !check.musicDancing || !check.usingMusicSprite || !check.mediaPillVisible) throw new Error('Music sync / headphone sprite check failed: ' + JSON.stringify(check));
  if (!check.singingStageActive || !check.singingVisible || !check.normalHiddenWhileSinging || check.karaokeTokenCount < 6 || check.karaokeDoneCount < 1 || check.karaokeFutureCount < 1) {
    throw new Error('Dedicated progressive karaoke singing bubble check failed: ' + JSON.stringify(check));
  }
  if (!/^\d{2}:\d{2}$/.test(check.clockTime) || !check.weatherTemp.includes('22')) {
    throw new Error('Time & weather view did not render: ' + JSON.stringify(check));
  }

  if (screenshotDir) {
    fs.mkdirSync(screenshotDir, { recursive: true });
    fs.writeFileSync(path.join(screenshotDir, 'widget-lyrics.png'), (await captureOffscreenFrame(widgetWin)).toPNG());
  }

  // Click Back button inside singing bubble -> dismisses singing stage for this track and restores normal Clock & Weather bubble!
  await widgetWin.webContents.executeJavaScript(`document.getElementById('singing-back').click(); true`);
  const backOk = await waitUntil(widgetWin, `document.getElementById('singing-bubble').hidden && !document.getElementById('bubble').classList.contains('hidden-bubble') && parseFloat(getComputedStyle(document.getElementById('bubble')).opacity) >= 0.99 && !document.getElementById('weather-view').hidden`);
  if (!backOk) throw new Error('Back button failed to restore normal bubble');

  // Verify dismissal persists across state updates while same song keeps playing, then pause for classic weather shot
  widgetWin.webContents.send('state', demoState);
  await new Promise(r => setTimeout(r, 120));
  const stillDismissed = await widgetWin.webContents.executeJavaScript(`document.getElementById('singing-bubble').hidden`);
  if (!stillDismissed) throw new Error('Singing bubble unexpectedly re-opened on same track after dismissal');

  demoState.media = { ...demoMedia(), status: 'paused' };
  widgetWin.webContents.send('state', demoState);
  await waitUntil(widgetWin, `!document.getElementById('weather-view').hidden && document.getElementById('maid-image').src.includes('starcat-fragile.png') && document.getElementById('maid-image').complete`);

  if (screenshotDir) {
    fs.mkdirSync(screenshotDir, { recursive: true });
    await new Promise(r => setTimeout(r, 350));
    fs.writeFileSync(path.join(screenshotDir, 'widget-weather.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    // Resume playing on same trackGeneration (stays dismissed on normal bubble so we can capture Desk & Music mini-player cleanly!)
    demoState.media = demoMedia();
    widgetWin.webContents.send('state', demoState);
    await waitUntil(widgetWin, `document.getElementById('maid-image').src.includes('starcat-fragile-music.png') && document.getElementById('maid-image').complete`);

    // Next page -> Desk Helper (desk) + capture Music mini-player tab
    await widgetWin.webContents.executeJavaScript(`document.getElementById('next-page').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('desk-view').hidden && document.getElementById('vital-cpu-val').textContent.includes('%')`);
    await new Promise(r => setTimeout(r, 350));
    fs.writeFileSync(path.join(screenshotDir, 'widget-desk.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    await widgetWin.webContents.executeJavaScript(`document.getElementById('desk-tab-media').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('desk-panel-media').hidden && document.getElementById('media-title').textContent.includes('Starlight')`);
    widgetWin.webContents.send('beat', demoBeat());
    await new Promise(r => setTimeout(r, 300));
    fs.writeFileSync(path.join(screenshotDir, 'widget-music.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    // Verify inline manual lyrics search & version switcher ("🔍 换词") on Lyrics page!
    await widgetWin.webContents.executeJavaScript(`document.getElementById('next-page').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('lyrics-view').hidden`);
    await widgetWin.webContents.executeJavaScript(`document.getElementById('lyrics-search-toggle').click(); true`);
    const pickerOk = await waitUntil(widgetWin, `!document.getElementById('lyrics-search-panel').hidden && document.querySelectorAll('#lyrics-search-list .lyrics-cand-row').length === 1`);
    if (!pickerOk) throw new Error('Manual lyrics search picker failed to open or render candidate');
    await widgetWin.webContents.executeJavaScript(`document.querySelector('#lyrics-search-list .lyrics-cand-row').click(); true`);
    const selectOk = await waitUntil(widgetWin, `document.getElementById('lyrics-search-panel').hidden && !document.getElementById('lyrics-override-reset').hidden`);
    if (!selectOk) throw new Error('Manual lyrics selection failed to close picker and mark override');
    await widgetWin.webContents.executeJavaScript(`document.getElementById('next-page').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('tools-view').hidden && document.querySelectorAll('.clip-item').length === 3`);
    await new Promise(r => setTimeout(r, 300));
    fs.writeFileSync(path.join(screenshotDir, 'widget-clipboard.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    await widgetWin.webContents.executeJavaScript(`document.getElementById('tools-tab-typing').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('tools-panel-typing').hidden && document.getElementById('typing-kpm').textContent === '132'`);
    await new Promise(r => setTimeout(r, 300));
    fs.writeFileSync(path.join(screenshotDir, 'widget-typing.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    await widgetWin.webContents.executeJavaScript(`document.getElementById('tools-tab-ocr').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('tools-panel-ocr').hidden && document.getElementById('ocr-translated').textContent.includes('截屏取字') && document.querySelectorAll('#color-swatches .color-swatch-chip').length === 4`);
    await new Promise(r => setTimeout(r, 300));
    fs.writeFileSync(path.join(screenshotDir, 'widget-ocr.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    // Next page -> Starcat Playground (fun)
    await widgetWin.webContents.executeJavaScript(`document.getElementById('next-page').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('fun-view').hidden && document.getElementById('fortune-tier').textContent.length > 0`);
    await new Promise(r => setTimeout(r, 350));
    fs.writeFileSync(path.join(screenshotDir, 'widget-fun.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    // Next page -> Focus Pomodoro (pomodoro)
    await widgetWin.webContents.executeJavaScript(`document.getElementById('next-page').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('pomodoro-view').hidden && document.getElementById('pomo-time').textContent === '25:00'`);
    await new Promise(r => setTimeout(r, 350));
    fs.writeFileSync(path.join(screenshotDir, 'widget-pomodoro.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    // Talk button -> Maid's Note (phrase)
    await widgetWin.webContents.executeJavaScript(`document.getElementById('talk').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('phrase-view').hidden && document.getElementById('phrase').textContent.length > 0`);
    await new Promise(r => setTimeout(r, 350));
    fs.writeFileSync(path.join(screenshotDir, 'widget-phrase.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    // Simulate active strolling so we also verify & preview the 4-frame walk sprite cycle in-widget!
    demoState.wandering = { enabled: true, active: true, phase: 'strolling', direction: -1 };
    widgetWin.webContents.send('state', demoState);
    await waitUntil(widgetWin, `document.getElementById('widget').classList.contains('has-walk-sprites') && document.getElementById('maid-image').src.includes('starcat-fragile-walk-') && document.getElementById('maid-image').complete`);
    await new Promise(r => setTimeout(r, 250));
    fs.writeFileSync(path.join(screenshotDir, 'widget-walk.png'), (await captureOffscreenFrame(widgetWin)).toPNG());
    demoState.wandering = { enabled: false, active: false, phase: 'paused', direction: 0 };
    widgetWin.webContents.send('state', demoState);

    // Switch to built-in Silver Dragon Maid with a new trackGeneration -> auto-opens dedicated celestial artistic singing bubble!
    demoState.activeCharacterId = dragon.id;
    demoState.characterUrl = dragon.url;
    demoState.walkUrls = dragon.walkUrls || [];
    demoState.pounceUrl = dragon.pounceUrl || '';
    demoState.musicUrl = dragon.musicUrl || '';
    demoState.characterName = dragon.name;
    demoState.media = { ...demoMedia(), trackGeneration: 2, positionMs: 16_300, lastUpdatedUtcMs: Date.now() };
    demoState.settings = sanitize({ ...demoState.settings, activeCharacterId: dragon.id, mode: 'weather' });
    demoState.settingsRevision++;
    widgetWin.webContents.send('state', demoState);
    widgetWin.webContents.send('beat', demoBeat());
    await waitUntil(widgetWin, `document.getElementById('widget').dataset.themeCharacter === 'silver-dragon-maid' && !document.getElementById('singing-bubble').hidden && parseFloat(getComputedStyle(document.getElementById('singing-bubble')).opacity) >= 0.99 && document.getElementById('maid-image').src.includes('silver-dragon-maid-music.png') && document.getElementById('maid-image').complete`);
    await new Promise(r => setTimeout(r, 320));
    fs.writeFileSync(path.join(screenshotDir, 'widget-dragon-music.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    // Pause music -> automatically restores normal Clock & Weather bubble and idle dragon sprite!
    demoState.media = { ...demoMedia(), trackGeneration: 2, status: 'paused' };
    demoState.settings = sanitize({ ...demoState.settings, activeCharacterId: dragon.id, mode: 'weather' });
    demoState.settingsRevision++;
    widgetWin.webContents.send('state', demoState);
    await waitUntil(widgetWin, `document.getElementById('singing-bubble').hidden && !document.getElementById('bubble').classList.contains('hidden-bubble') && document.getElementById('maid-image').src.includes('silver-dragon-maid.png') && document.getElementById('maid-image').complete`);
    await new Promise(r => setTimeout(r, 280));
    fs.writeFileSync(path.join(screenshotDir, 'widget-dragon.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    demoState.wandering = { enabled: true, active: true, phase: 'strolling', direction: -1 };
    widgetWin.webContents.send('state', demoState);
    await waitUntil(widgetWin, `document.getElementById('widget').classList.contains('has-walk-sprites') && document.getElementById('maid-image').src.includes('silver-dragon-maid-walk-') && document.getElementById('maid-image').complete`);
    await new Promise(r => setTimeout(r, 250));
    fs.writeFileSync(path.join(screenshotDir, 'widget-dragon-walk.png'), (await captureOffscreenFrame(widgetWin)).toPNG());

    // Restore Starcat default (with music paused -> base sprite check, then pounce)
    demoState.wandering = { enabled: false, active: false, phase: 'paused', direction: 0 };
    demoState.activeCharacterId = active.id;
    demoState.characterUrl = active.url;
    demoState.walkUrls = active.walkUrls || [];
    demoState.pounceUrl = active.pounceUrl || '';
    demoState.musicUrl = active.musicUrl || '';
    demoState.characterName = active.name;
    demoState.settings = sanitize({ ...demoState.settings, activeCharacterId: active.id, mode: 'weather' });
    demoState.settingsRevision++;
    widgetWin.webContents.send('state', demoState);
    await waitUntil(widgetWin, `document.getElementById('maid-image').src.includes('starcat-fragile.png') && document.getElementById('maid-image').complete`);

    // Capture bespoke laser pounce screenshot (mid-pounce sprite + impact badge + particles)
    demoState.laser = { active: true, phase: 'pouncing', direction: -1 };
    widgetWin.webContents.send('state', demoState);
    widgetWin.webContents.send('fun-event', { kind: 'laser-pounce', direction: -1, particles: 'pounce', notice: '🎯 扑中红点啦！第 1 次命中 🐾 (+3 XP)' });
    await waitUntil(widgetWin, `document.getElementById('widget').classList.contains('is-laser-pouncing') && document.getElementById('maid-image').src.includes('starcat-fragile-pounce.png') && document.getElementById('maid-image').complete`);
    await new Promise(r => setTimeout(r, 420));
    fs.writeFileSync(path.join(screenshotDir, 'widget-pounce.png'), (await captureOffscreenFrame(widgetWin)).toPNG());
    demoState.laser = { active: false, phase: 'idle', direction: 0 };
    widgetWin.webContents.send('state', demoState);
  }

  // Verify laser chase visual states (watching badge, chasing 4-frame sprint, and bespoke pounce sprite)
  demoState.laser = { active: true, phase: 'watching', direction: 1 };
  widgetWin.webContents.send('state', demoState);
  const watchOk = await waitUntil(widgetWin, `document.getElementById('widget').classList.contains('is-laser-watching') && !document.getElementById('maid-status-badge').hidden`);
  if (!watchOk) throw new Error('Laser watching state did not activate badge/class');
  demoState.laser = { active: true, phase: 'chasing', direction: -1 };
  widgetWin.webContents.send('state', demoState);
  const chaseOk = await waitUntil(widgetWin, `document.getElementById('widget').classList.contains('has-walk-sprites') && document.getElementById('maid-image').src.includes('starcat-fragile-walk-')`);
  if (!chaseOk) throw new Error('Laser chasing state did not activate 4-frame sprint');
  demoState.laser = { active: true, phase: 'pouncing', direction: -1 };
  widgetWin.webContents.send('state', demoState);
  const pounceOk = await waitUntil(widgetWin, `document.getElementById('widget').classList.contains('is-laser-pouncing') && document.getElementById('maid-image').src.includes('starcat-fragile-pounce.png')`);
  if (!pounceOk) throw new Error('Laser pouncing state did not swap to bespoke pounce sprite');
  demoState.laser = { active: false, phase: 'idle', direction: 0 };
  widgetWin.webContents.send('state', demoState);

  // Verify laser-dot.html loads cleanly with capture burst helper and zero console errors
  const laserWin = new BrowserWindow({
    width: 44, height: 44, show: false, transparent: true, frame: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true },
  });
  laserWin.webContents.on('console-message', event => {
    if (event.level === 'error' || event.level === 'warning') errors.push(`laser(${event.level}): ${event.message}`);
  });
  await laserWin.loadFile(path.join(root, 'src', 'laser-dot.html'));
  const laserDotReady = await laserWin.webContents.executeJavaScript(`Boolean(document.querySelector('.dot') && document.querySelector('.ring') && document.querySelector('.burst') && typeof window.triggerCatch === 'function')`);
  if (!laserDotReady) throw new Error('laser-dot.html failed to render dot, ring, burst & triggerCatch');
  laserWin.destroy();

  // Verify snip-overlay.html loads cleanly with zero console errors
  const snipWin = new BrowserWindow({
    width: 640, height: 360, show: false, transparent: true, frame: false,
    webPreferences: { preload: path.join(root, 'src', 'snip-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true },
  });
  snipWin.webContents.on('console-message', event => {
    if (event.level === 'error' || event.level === 'warning') errors.push(`snip(${event.level}): ${event.message}`);
  });
  await snipWin.loadFile(path.join(root, 'src', 'snip-overlay.html'));
  const snipReady = await snipWin.webContents.executeJavaScript(`Boolean(document.getElementById('selection') && document.getElementById('hint') && typeof window.snip?.submit === 'function')`);
  if (!snipReady) throw new Error('snip-overlay.html failed to initialize overlay UI & preload');
  snipWin.destroy();

  // Verify color-picker-overlay.html loads cleanly, decodes bitmap, maps exact RGB pixel, and cycles format on Tab!
  const colorWin = new BrowserWindow({
    width: 320, height: 240, show: false, frame: false,
    webPreferences: { preload: path.join(root, 'src', 'color-picker-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true },
  });
  colorWin.webContents.on('console-message', event => {
    if (event.level === 'error' || event.level === 'warning') errors.push(`colorPicker(${event.level}): ${event.message}`);
  });
  await colorWin.loadFile(path.join(root, 'src', 'color-picker-overlay.html'));
  // Generate an exact 1x1 RGB PNG (#7D68D6 = rgb(125, 104, 214)) to verify bitmap pixel sampling
  const zlib = require('node:zlib');
  const crc32 = buf => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const pngChunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const idat = zlib.deflateSync(Buffer.from([0, 125, 104, 214]));
  const solidPng = 'data:image/png;base64,' + Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
  colorWin.webContents.send('color-picker-init', { imageUrl: solidPng, lang: 'zh-CN', initialClientX: 160, initialClientY: 120 });
  const colorHexOk = await waitUntil(colorWin, `document.getElementById('code-primary').textContent === '#7D68D6'`);
  if (!colorHexOk) throw new Error('color-picker-overlay.html failed to sample exact pixel color');
  await colorWin.webContents.executeJavaScript(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); true`);
  const colorRgbOk = await waitUntil(colorWin, `document.getElementById('code-primary').textContent === 'rgb(125, 104, 214)'`);
  if (!colorRgbOk) throw new Error('color-picker-overlay.html failed to cycle HEX -> RGB on Tab');
  colorWin.destroy();

  // Verify dedicated 640x188 DIP floating artistic karaoke lyrics stage window (Starcat & Silver Dragon Maid)!
  const stageWin = new BrowserWindow({
    width: 640, height: 188, show: false, useContentSize: true, backgroundColor: '#1d1830',
    webPreferences: { preload: path.join(root, 'src', 'lyrics-stage-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false },
  });
  stageWin.webContents.setFrameRate(60);
  stageWin.webContents.on('console-message', event => {
    if (event.level === 'error' || event.level === 'warning') errors.push(`stage(${event.level}): ${event.message}`);
  });
  stagePayload.media = demoMedia();
  await stageWin.loadFile(path.join(root, 'src', 'lyrics-stage.html'));
  await waitUntil(stageWin, `document.querySelectorAll('#stage-main .k-tok').length >= 6 && document.querySelectorAll('#stage-main .k-tok.is-done').length >= 1 && document.querySelectorAll('#stage-main .k-tok.is-future').length >= 1`);

  // Verify duplicate state broadcasts (vitals/typing/media ticks) NEVER rebuild existing karaoke token DOM nodes!
  await stageWin.webContents.executeJavaScript(`window.__stageTokRef = document.querySelector('#stage-main .k-tok'); true`);
  for (let i = 0; i < 3; i++) {
    stageWin.webContents.send('lyrics-stage-state', { ...stagePayload });
    await new Promise(r => setTimeout(r, 40));
  }
  const sameTokNode = await stageWin.webContents.executeJavaScript(`window.__stageTokRef === document.querySelector('#stage-main .k-tok')`);
  if (!sameTokNode) throw new Error('Floating lyrics stage rebuilt karaoke token DOM on duplicate broadcast (flicker regression!)');

  // Verify pre-boot mid-song SMTC anchor (lastUpdatedUtcMs older than window boot) still advances instead of freezing!
  const midSongPayload = {
    ...stagePayload,
    media: { ...demoMedia(), trackGeneration: 99, positionMs: 36, lastUpdatedUtcMs: Date.now() - 16_264 },
  };
  stageWin.webContents.send('lyrics-stage-state', midSongPayload);
  const midSongOk = await waitUntil(stageWin, `Array.from(document.querySelectorAll('#stage-main .k-base')).map(n => n.textContent).join('').includes('星光落在耳畔') && document.querySelectorAll('#stage-main .k-tok.is-done').length >= 1`);
  if (!midSongOk) throw new Error('Mid-song pre-boot SMTC anchor froze karaoke lyrics!');
  stageWin.webContents.send('lyrics-stage-state', { ...stagePayload, media: { ...demoMedia(), trackGeneration: 100, positionMs: 16_300, lastUpdatedUtcMs: Date.now() } });
  await waitUntil(stageWin, `document.querySelectorAll('#stage-main .k-tok.is-done').length >= 1 && document.querySelectorAll('#stage-main .k-tok.is-future').length >= 1`);

  // Verify dynamic pointer tail slides on anchor updates & flips cleanly when placement === 'below'
  stageWin.webContents.send('lyrics-stage-anchor', { pointerRatio: 0.82, placement: 'below' });
  const anchorBelowOk = await waitUntil(stageWin, `document.getElementById('stage-root').classList.contains('is-below') && document.getElementById('stage-shape').getAttribute('d').includes('525 5')`);
  if (!anchorBelowOk) throw new Error('Dynamic lyrics stage anchor flip/tail failed');
  stageWin.webContents.send('lyrics-stage-anchor', { pointerRatio: 0.5, placement: 'above' });
  await waitUntil(stageWin, `!document.getElementById('stage-root').classList.contains('is-below') && document.getElementById('stage-shape').getAttribute('d').includes('320 183')`);

  // Verify 12-band real-time spectrum bars activate on beat packet + offset badge updates cleanly
  stageWin.webContents.send('beat', demoBeat());
  const spectrumOk = await waitUntil(stageWin, `!document.getElementById('stage-spectrum').hidden && document.querySelectorAll('#stage-spectrum i').length === 12`);
  if (!spectrumOk) throw new Error('Floating lyrics stage 12-band spectrum did not activate');

  stageWin.webContents.send('lyrics-stage-state', { ...stagePayload, lyricsOffsetMs: 1500, lyricsOffsetRev: 1 });
  const offsetBadgeOk = await waitUntil(stageWin, `document.getElementById('stage-offset-reset').textContent === '+1.5s' && document.getElementById('stage-offset-reset').classList.contains('is-nonzero')`);
  if (!offsetBadgeOk) throw new Error('Floating lyrics stage offset badge failed to update');

  // Restore 0ms offset & fresh timestamp for crisp 640x188 screenshots before resizing
  stageWin.webContents.send('lyrics-stage-state', { ...stagePayload, media: { ...demoMedia(), trackGeneration: 100, positionMs: 16_300, lastUpdatedUtcMs: Date.now() }, lyricsOffsetMs: 0, lyricsOffsetRev: 2 });
  stageWin.webContents.send('beat', demoBeat());
  await waitUntil(stageWin, `document.getElementById('stage-offset-reset').textContent === '⏱' && document.querySelectorAll('#stage-main .k-tok.is-done').length >= 1`);

  if (screenshotDir) {
    stageWin.webContents.send('beat', demoBeat());
    await new Promise(r => setTimeout(r, 200));
    fs.writeFileSync(path.join(screenshotDir, 'lyrics-stage.png'), (await captureOffscreenFrame(stageWin)).toPNG());
    stagePayload = { ...stagePayload, activeCharacterId: dragon.id, characterUrl: dragon.url, media: { ...demoMedia(), positionMs: 16_300, lastUpdatedUtcMs: Date.now() } };
    stageWin.webContents.send('lyrics-stage-state', stagePayload);
    stageWin.webContents.send('beat', demoBeat());
    await waitUntil(stageWin, `document.getElementById('stage-root').dataset.themeCharacter === 'silver-dragon-maid'`);
    await new Promise(r => setTimeout(r, 250));
    fs.writeFileSync(path.join(screenshotDir, 'lyrics-stage-dragon.png'), (await captureOffscreenFrame(stageWin)).toPNG());
  }

  // Verify dock & lyrics fit inside compact 540x174 mode without clipping
  stageWin.setContentSize(540, 174);
  stageWin.webContents.send('lyrics-stage-state', { ...stagePayload, activeCharacterId: active.id, characterUrl: active.url, settings: sanitize({ ...demoState.settings, lyricsStageSize: 'medium' }), lyricsOffsetMs: 1500, lyricsOffsetRev: 3 });
  await waitUntil(stageWin, `document.getElementById('stage-root').classList.contains('is-compact') && document.getElementById('stage-offset-reset').textContent === '+1.5s'`);
  const compactDockFits = await stageWin.webContents.executeJavaScript(`(() => {
    const dock = document.querySelector('.stage-dock').getBoundingClientRect();
    const card = document.getElementById('stage-card').getBoundingClientRect();
    return dock.left >= card.left && dock.right <= card.right && dock.width > 180;
  })()`);
  if (!compactDockFits) throw new Error('Compact 540x174 lyrics stage dock overflowed stage card');

  const stageCheck = await stageWin.webContents.executeJavaScript(`({
    themeChar: document.getElementById('stage-root').dataset.themeCharacter,
    fontSize: parseFloat(getComputedStyle(document.getElementById('stage-main')).fontSize),
    tokens: document.querySelectorAll('#stage-main .k-tok').length,
    sub: document.getElementById('stage-sub').textContent,
    spectrumBars: document.querySelectorAll('#stage-spectrum i').length,
    krcBadgeVisible: !document.getElementById('stage-krc-badge').hidden,
    sameTokNode: ${JSON.stringify(sameTokNode)},
    midSongOk: ${JSON.stringify(midSongOk)},
    anchorBelowOk: ${JSON.stringify(anchorBelowOk)},
    spectrumOk: ${JSON.stringify(spectrumOk)},
    offsetBadgeOk: ${JSON.stringify(offsetBadgeOk)},
    compactDockFits: ${JSON.stringify(compactDockFits)},
  })`);
  if (stageCheck.themeChar !== 'starcat-fragile' || stageCheck.fontSize < 22 || stageCheck.tokens < 6 || stageCheck.spectrumBars !== 12 || !stageCheck.krcBadgeVisible || !stageCheck.sameTokNode || !stageCheck.midSongOk || !stageCheck.anchorBelowOk || !stageCheck.spectrumOk || !stageCheck.offsetBadgeOk || !stageCheck.compactDockFits) {
    throw new Error('Floating lyrics stage check failed: ' + JSON.stringify(stageCheck));
  }
  stageWin.destroy();

  // 2. Test settings window (settings.html)
  const settingsWin = new BrowserWindow({
    width: 560, height: 780, show: false, useContentSize: true, backgroundColor: '#f7f4ff',
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false },
  });
  settingsWin.webContents.setFrameRate(60);
  settingsWin.webContents.on('console-message', event => {
    if (event.level === 'error' || event.level === 'warning') errors.push(`settings(${event.level}): ${event.message}`);
  });
  await settingsWin.loadFile(path.join(root, 'src', 'settings.html'));
  await waitUntil(settingsWin, `document.querySelectorAll('.character-card').length === 2 && document.querySelectorAll('.bubble-page-card').length === 11`);

  const settingsCheck = await settingsWin.webContents.executeJavaScript(`({
    title: document.title,
    charCards: document.querySelectorAll('.character-card').length,
    pageCards: document.querySelectorAll('.bubble-page-card').length,
    statusText: document.getElementById('status-text').textContent,
    chatModelCount: document.getElementById('chat-config-model')?.options?.length || 0,
    hasWeatherCity: Boolean(document.getElementById('weatherCity')),
    hasPetParticles: Boolean(document.getElementById('petParticles')),
    hasFileEater: Boolean(document.getElementById('fileEater')),
    hasHydration: Boolean(document.getElementById('hydrationMinutes')),
    hasAutoWander: Boolean(document.getElementById('autoWander')),
    hasWanderSpeed: Boolean(document.getElementById('wanderSpeed')),
    hasMusicSync: Boolean(document.getElementById('musicSync')),
    hasAutoLyricsBubble: Boolean(document.getElementById('autoLyricsBubble')),
    hasLyricsLang: Boolean(document.getElementById('lyricsLang')),
    hasLyricsStageSize: Boolean(document.getElementById('lyricsStageSize')),
    hasClipboardHistory: Boolean(document.getElementById('clipboardHistory')),
    hasTypingRhythm: Boolean(document.getElementById('typingRhythm')),
    hasOcrAutoTranslate: Boolean(document.getElementById('ocrAutoTranslate')),
    hasFullscreenAutoHide: Boolean(document.getElementById('fullscreenAutoHide')),
    hasCodexEnabled: Boolean(document.getElementById('codexEnabled')),
    hasCodexHome: Boolean(document.getElementById('codexHome')),
    hasCodexMcpBtn: Boolean(document.getElementById('codex-mcp-toggle')),
    hasQuotaCalibration: Boolean(document.getElementById('cal-primary')),
  })`);
  if (settingsCheck.charCards !== 2 || settingsCheck.pageCards !== 11 || settingsCheck.chatModelCount < 6 || !settingsCheck.hasWeatherCity || !settingsCheck.hasPetParticles || !settingsCheck.hasFileEater || !settingsCheck.hasHydration || !settingsCheck.hasAutoWander || !settingsCheck.hasWanderSpeed || !settingsCheck.hasMusicSync || !settingsCheck.hasAutoLyricsBubble || !settingsCheck.hasLyricsLang || !settingsCheck.hasLyricsStageSize || !settingsCheck.hasClipboardHistory || !settingsCheck.hasTypingRhythm || !settingsCheck.hasOcrAutoTranslate || !settingsCheck.hasFullscreenAutoHide || !settingsCheck.hasCodexEnabled || !settingsCheck.hasCodexHome || !settingsCheck.hasCodexMcpBtn || settingsCheck.hasQuotaCalibration) {
    throw new Error('Settings UI check failed: ' + JSON.stringify(settingsCheck));
  }
  if (screenshotDir) {
    await new Promise(r => setTimeout(r, 200));
    fs.writeFileSync(path.join(screenshotDir, 'settings-general.png'), (await captureOffscreenFrame(settingsWin)).toPNG());
    await settingsWin.webContents.executeJavaScript(`document.getElementById('settings-tab-appearance').click(); true`);
    await waitUntil(settingsWin, `Array.from(document.querySelectorAll('.character-preview img')).every(img => img.complete && img.naturalWidth > 0)`);
    await new Promise(r => setTimeout(r, 250));
    fs.writeFileSync(path.join(screenshotDir, 'settings-appearance.png'), (await captureOffscreenFrame(settingsWin)).toPNG());
  }

  widgetWin.destroy();
  settingsWin.destroy();

  if (errors.length) {
    throw new Error('Console errors detected:\n' + errors.join('\n'));
  }
  console.log('Smoke test PASSED:', JSON.stringify({ check, stageCheck, settingsCheck }));
  app.exit(0);
}).catch(error => {
  console.error('Smoke test FAILED:', error);
  app.exit(1);
});
