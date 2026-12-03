'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CharacterLibrary } = require('../src/character-library.cjs');
const CharacterTheme = require('../src/character-theme.js');
const { DEFAULTS, sanitize, readSettings, writeSettings, snapBounds, bottomCorner, cornerPeekOffset } = require('../src/settings.cjs');
const { classifyAntigravityDesktop } = require('../src/antigravity-identity.cjs');
const { desktopRoots } = require('../src/antigravity-desktop.cjs');

const repoRoot = path.resolve(__dirname, '..');

test('CharacterLibrary ships built-in starcat-fragile and silver-dragon-maid sprites with real PNG files', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-lib-'));
  const lib = new CharacterLibrary({ dataDir, assetRoot: path.join(repoRoot, 'assets') });
  assert.equal(lib.defaultId, 'starcat-fragile');
  const list = lib.list();
  assert.equal(list.length, 2);
  assert.deepEqual(list.map(c => c.id), ['starcat-fragile', 'silver-dragon-maid']);
  for (const item of list) {
    assert.equal(item.builtIn, true);
    assert.equal(item.available, true, `Expected ${item.id} asset to exist`);
    assert.throws(() => lib.remove(item.id), { code: 'BUILTIN_CHARACTER_PROTECTED' });
  }
});

test('CharacterTheme provides built-in themes for both characters and extracts hue from pixels', () => {
  const fragile = CharacterTheme.builtinTheme('starcat-fragile');
  const dragon = CharacterTheme.builtinTheme('silver-dragon-maid');
  assert.ok(fragile && fragile['--theme-outline'].startsWith('#'));
  assert.ok(dragon && dragon['--theme-outline'].startsWith('#'));
  assert.notEqual(fragile['--theme-outline'], dragon['--theme-outline']);
  // Vivid purple pixel sample
  const pixels = new Uint8ClampedArray([140, 90, 220, 255, 145, 95, 225, 255]);
  const extracted = CharacterTheme.themeFromPixels(pixels);
  assert.ok(extracted['--theme-outline'].startsWith('#'));
});

test('settings sanitize, persist, snap, and corner-peek calculations work', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-settings-'));
  const file = path.join(dir, 'settings.json');
  const initial = readSettings(file);
  assert.equal(initial.activeCharacterId, DEFAULTS.activeCharacterId);
  assert.equal(initial.followAntigravity, true);

  writeSettings(file, { ...initial, scale: 1.25, language: 'en', stayInAntigravityWindow: true });
  const reloaded = readSettings(file);
  assert.equal(reloaded.scale, 1.25);
  assert.equal(reloaded.language, 'en');
  assert.equal(reloaded.stayInAntigravityWindow, true);

  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const snapped = snapBounds({ x: 1680, y: 745, width: 228, height: 288 }, area);
  assert.equal(snapped.x, 1920 - 228);
  assert.equal(snapped.y, 1040 - 288);
  assert.equal(bottomCorner({ ...snapped, width: 228, height: 288 }, area), 'right');
  const peek = cornerPeekOffset('right', { width: 228, height: 288 }, { peekSidePercent: 100, peekBottomPercent: 50 });
  assert.ok(peek.x > 0 && peek.y > 0);
});

test('Antigravity Windows identity and desktopRoots classify official executables', () => {
  const localAppData = 'C:\\Users\\Alice\\AppData\\Local';
  const programFiles = 'C:\\Program Files';
  assert.equal(classifyAntigravityDesktop({ path: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe', packageFamilyName: null }, { localAppData, programFiles }), true);
  assert.equal(classifyAntigravityDesktop({ path: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Antigravity IDE\\Antigravity IDE.exe', packageFamilyName: null }, { localAppData, programFiles }), true);
  assert.equal(classifyAntigravityDesktop({ path: 'C:\\Temp\\Fake\\Antigravity.exe', packageFamilyName: null }, { localAppData, programFiles }), false);

  const roots = desktopRoots([
    { pid: 100, parentPid: 50, name: 'Antigravity.exe', path: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe', sessionId: 1, officialDesktop: true },
    { pid: 101, parentPid: 100, name: 'Antigravity.exe', path: 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe', sessionId: 1, officialDesktop: true },
  ]);
  assert.equal(roots.length, 1);
  assert.equal(roots[0].pid, 100);
});
