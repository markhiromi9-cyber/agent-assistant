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
  const { sanitize } = require('../src/settings.cjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-smoke-data-'));
  const lib = new CharacterLibrary({ dataDir, assetRoot: path.join(root, 'assets') });
  const characters = lib.list();
  if (characters.length !== 1 || !characters.every(c => c.available)) {
    throw new Error('Expected 1 available built-in Starcat character, got: ' + JSON.stringify(characters));
  }
  const active = lib.get('starcat-fragile');
  const demoState = {
    settings: sanitize({ mode: 'quota', autoHideSeconds: 0, showBubble: true }),
    settingsRevision: 1,
    snapshot: demo(),
    resetForecast: {
      status: 'demo', probability24h: 100, probability48h: 100, confidence: 'high',
      lastResetAt: new Date(Date.now() - 3 * 3600000).toISOString(),
      updatedAt: new Date().toISOString(), fetchedAt: new Date().toISOString(),
      signal: {
        id: 'demo', at: new Date().toISOString(), state: 'active', kind: 'watch',
        summary: 'Antigravity 5 小时滑动窗口运行正常',
        deadlineAt: new Date(Date.now() + 5209000).toISOString(), deadlineKind: 'observation',
      },
    },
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
    characterName: active.name,
    accountManagement: { accounts: [], count: 0, storageError: false },
    statusline: { cliFound: true, enabled: true, configured: true, snapshot: null },
  };

  // Register real IPC handlers matching preload.cjs!
  ipcMain.handle('state', () => demoState);
  ipcMain.handle('settings', (_e, patch) => {
    demoState.settings = sanitize({ ...demoState.settings, ...patch });
    demoState.settingsRevision++;
    return demoState;
  });
  ipcMain.handle('refresh', () => demoState.snapshot);
  ipcMain.handle('statusline-status', () => demoState.statusline);
  ipcMain.handle('configure-statusline', (_e, enable) => ({ ...demoState.statusline, enabled: !!enable, configured: !!enable }));
  ipcMain.handle('refresh-reset-forecast', () => demoState.resetForecast);
  ipcMain.handle('list-conversations', () => ({ status: 'ready', threads: [], selectedId: null, selectionMode: 'auto' }));
  ipcMain.handle('inspect-conversation', () => ({ status: 'unavailable' }));
  ipcMain.handle('list-accounts', () => demoState.accountManagement);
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
  await widgetWin.loadFile(path.join(root, 'src', 'index.html'));
  await waitUntil(widgetWin, `(async () => {
    const img = document.getElementById('maid-image');
    const bubble = document.getElementById('bubble');
    const content = document.querySelector('.bubble-content');
    if (!img || !img.complete || img.naturalWidth < 100) return false;
    try { await img.decode(); } catch {}
    return !bubble.classList.contains('hidden-bubble')
      && parseFloat(getComputedStyle(bubble).opacity) >= 0.99
      && parseFloat(getComputedStyle(content).opacity) >= 0.99;
  })()`);

  const check = await widgetWin.webContents.executeJavaScript(`({
    title: document.title,
    imgComplete: document.getElementById('maid-image').complete,
    imgWidth: document.getElementById('maid-image').naturalWidth,
    remaining: document.getElementById('remaining').textContent,
    themeChar: document.getElementById('widget').dataset.themeCharacter,
    bubbleHidden: document.getElementById('bubble').classList.contains('hidden-bubble'),
    bubbleOpacity: parseFloat(getComputedStyle(document.getElementById('bubble')).opacity),
  })`);
  if (!check.imgComplete || check.imgWidth < 100) throw new Error('Sprite failed to load: ' + JSON.stringify(check));
  if (check.themeChar !== 'starcat-fragile') throw new Error('Theme mismatch: ' + JSON.stringify(check));
  if (check.bubbleHidden || check.bubbleOpacity < 0.99) throw new Error('Bubble not visible: ' + JSON.stringify(check));

  if (screenshotDir) {
    fs.mkdirSync(screenshotDir, { recursive: true });
    // Let the rolling number animation finish so quota displays crisp 82%
    await new Promise(r => setTimeout(r, 750));
    fs.writeFileSync(path.join(screenshotDir, 'widget-quota.png'), (await captureOffscreenFrame(widgetWin)).toPNG());
    await widgetWin.webContents.executeJavaScript(`document.getElementById('talk').click(); true`);
    await waitUntil(widgetWin, `!document.getElementById('phrase-view').hidden && document.getElementById('phrase').textContent.length > 0`);
    await new Promise(r => setTimeout(r, 350));
    fs.writeFileSync(path.join(screenshotDir, 'widget-phrase.png'), (await captureOffscreenFrame(widgetWin)).toPNG());
  }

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
  await waitUntil(settingsWin, `document.querySelectorAll('.character-card').length === 1 && document.querySelectorAll('.bubble-page-card').length === 8`);

  const settingsCheck = await settingsWin.webContents.executeJavaScript(`({
    title: document.title,
    charCards: document.querySelectorAll('.character-card').length,
    pageCards: document.querySelectorAll('.bubble-page-card').length,
    statusText: document.getElementById('status-text').textContent,
    chatModelCount: document.getElementById('chat-config-model')?.options?.length || 0,
    hasCalibration: Boolean(document.getElementById('cal-primary')),
  })`);
  if (settingsCheck.charCards !== 1 || settingsCheck.pageCards !== 8 || settingsCheck.chatModelCount < 6 || !settingsCheck.hasCalibration) {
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
  console.log('Smoke test PASSED:', JSON.stringify({ check, settingsCheck }));
  app.exit(0);
}).catch(error => {
  console.error('Smoke test FAILED:', error);
  app.exit(1);
});
