'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ClipboardHistoryManager, isSensitiveText, MAX_ITEMS } = require('../src/clipboard-history.cjs');
const { TypingRhythmService, classifyRhythm } = require('../src/typing-rhythm.cjs');
const { CharacterLibrary } = require('../src/character-library.cjs');
const { LaserChaseEngine } = require('../src/laser-chase.cjs');
const { sanitize, MODES } = require('../src/settings.cjs');

test('ClipboardHistoryManager captures, deduplicates, pins, copies back, clears, and skips secrets', () => {
  let clipText = '';
  let clock = 1000;
  let updates = 0;
  const mgr = new ClipboardHistoryManager({
    readText: () => clipText,
    writeText: text => { clipText = text; },
    onUpdate: () => { updates++; },
    now: () => (clock += 100),
  });

  // Secret patterns are skipped automatically
  assert.equal(isSensitiveText('sk-1234567890abcdefghijklmnop'), true);
  assert.equal(isSensitiveText('AIzaSyA1234567890123456789012345678901'), true);
  assert.equal(isSensitiveText('ghp_123456789012345678901234567890123456'), true);
  assert.equal(isSensitiveText('-----BEGIN OPENSSH PRIVATE KEY-----'), true);
  assert.equal(isSensitiveText('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi789'), true);
  assert.equal(isSensitiveText('npm run test'), false);

  assert.equal(mgr.capture('sk-1234567890abcdefghijklmnop'), false);
  assert.equal(mgr.snapshot().length, 0);

  // Normal text capture & dedupe
  assert.equal(mgr.capture('git status'), true);
  assert.equal(mgr.capture('npm test'), true);
  assert.equal(mgr.capture('git status'), true); // moves to top without duplicating
  let snap = mgr.snapshot();
  assert.equal(snap.length, 2);
  assert.equal(snap[0].preview, 'git status');
  assert.equal(snap[1].preview, 'npm test');

  // Pinning keeps item above unpinned and protects it during unpinned clear
  const secondId = snap[1].id;
  assert.equal(mgr.togglePin(secondId).pinned, true);
  snap = mgr.snapshot();
  assert.equal(snap[0].id, secondId);
  assert.equal(snap[0].pinned, true);

  // Copy back writes to clipboard and does not duplicate on subsequent poll
  const res = mgr.copy(snap[1].id);
  assert.equal(res.ok, true);
  assert.equal(clipText, 'git status');
  assert.equal(mgr.poll(), false);

  // Clear unpinned preserves pinned
  const cleared = mgr.clear({ includePinned: false });
  assert.equal(cleared.remaining, 1);
  assert.equal(mgr.snapshot()[0].id, secondId);

  // Cap at MAX_ITEMS
  for (let i = 0; i < MAX_ITEMS + 5; i++) mgr.capture(`snippet-${i}`);
  assert.equal(mgr.snapshot().length, MAX_ITEMS);
  assert.equal(mgr.snapshot()[0].id, secondId); // pinned still stays at top
  assert.ok(updates > 0);
  mgr.close();
});

test('TypingRhythmService tracks KPM, tiers, persistence, milestones, and daily reset anonymously', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-typing-test-'));
  let clock = new Date('2026-12-03T10:00:00Z').getTime();
  const milestones = [];

  assert.equal(classifyRhythm(0).level, 'idle');
  assert.equal(classifyRhythm(40).level, 'steady');
  assert.equal(classifyRhythm(120).level, 'fast');
  assert.equal(classifyRhythm(200).level, 'blazing');

  const svc = new TypingRhythmService({
    dataDir: dir,
    platform: 'win32',
    onMilestone: ev => milestones.push(ev),
    now: () => clock,
  });

  // Burst of 20 keystrokes inside 4s -> 300 KPM (blazing!)
  svc.recordPulse(20, clock);
  let snap = svc.snapshot(clock);
  assert.equal(snap.todayKeys, 20);
  assert.ok(snap.kpm >= 180, `Expected blazing KPM >= 180, got ${snap.kpm}`);
  assert.equal(snap.level, 'blazing');
  assert.equal(snap.peakKpm, snap.kpm);
  assert.equal(milestones.length, 1);
  assert.equal(milestones[0].kind, 'blazing');

  // Crossing 1,000 keys triggers keys milestone
  for (let i = 0; i < 35; i++) {
    clock += 1000;
    svc.recordPulse(30, clock);
  }
  snap = svc.snapshot(clock);
  assert.equal(snap.todayKeys, 20 + 35 * 30);
  assert.ok(milestones.some(m => m.kind === 'keys'));

  // Persist & reload on same day preserves aggregates
  svc._saveSync();
  const reloaded = new TypingRhythmService({ dataDir: dir, platform: 'win32', now: () => clock });
  assert.equal(reloaded.snapshot(clock).todayKeys, snap.todayKeys);
  assert.equal(reloaded.snapshot(clock).peakKpm, snap.peakKpm);

  // Rolling over to next calendar day resets todayKeys while keeping totalKeys & peakKpm
  const nextDay = clock + 24 * 60 * 60 * 1000;
  const rolledSnap = reloaded.snapshot(nextDay);
  assert.equal(rolledSnap.todayKeys, 0);
  assert.equal(rolledSnap.totalKeys, snap.totalKeys);
  assert.equal(rolledSnap.peakKpm, snap.peakKpm);

  // Manual reset clears todayKeys & sparkline bars
  svc.resetToday();
  assert.equal(svc.snapshot(clock).todayKeys, 0);
  assert.equal(svc.snapshot(clock).kpm, 0);
  svc.close();
  reloaded.close();
});

test('CharacterLibrary bundles bespoke pounce sprites for both built-in characters', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pounce-lib-'));
  const assetRoot = path.resolve(__dirname, '..', 'assets');
  const lib = new CharacterLibrary({ dataDir, assetRoot });
  for (const id of ['starcat-fragile', 'silver-dragon-maid']) {
    const ch = lib.get(id);
    assert.ok(typeof ch.pounceUrl === 'string' && ch.pounceUrl.endsWith(`${id}-pounce.png`), `${id} missing pounceUrl`);
    assert.ok(fs.existsSync(path.join(assetRoot, 'characters', `${id}-pounce.png`)), `${id} pounce png missing on disk`);
  }
});

test('LaserChaseEngine holds pouncing phase with direction and transitions smoothly', () => {
  let clock = 5000;
  let cursor = { x: 850, y: 980 };
  let bounds = { x: 760, y: 792, width: 228, height: 288 };
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  const pounces = [];

  const engine = new LaserChaseEngine({
    getCursor: () => cursor,
    getBounds: () => ({ ...bounds }),
    getArea: () => area,
    isAllowed: () => true,
    onStep: ({ x, y }) => { bounds.x = x; bounds.y = y; },
    onPounce: info => pounces.push(info),
    now: () => clock,
  });

  engine.start();
  clock += 40;
  engine.tick();
  assert.equal(pounces.length, 1);
  assert.ok(pounces[0].direction === 1 || pounces[0].direction === -1);
  assert.equal(engine.state().phase, 'pouncing');

  // Still holding pounce pose at +400ms
  clock += 400;
  engine.tick();
  assert.equal(engine.state().phase, 'pouncing');

  // Transitions cleanly out of pouncing after POUNCE_HOLD_MS (1050ms)
  clock += 750;
  engine.tick();
  assert.notEqual(engine.state().phase, 'pouncing');
  engine.close();
});

test('settings register tools bubble page plus clipboardHistory and typingRhythm toggles', () => {
  assert.ok(MODES.includes('tools'));
  const s = sanitize({});
  assert.equal(s.clipboardHistory, true);
  assert.equal(s.typingRhythm, true);
  assert.ok(s.bubblePageOrder.includes('tools'));
  const off = sanitize({ clipboardHistory: false, typingRhythm: false });
  assert.equal(off.clipboardHistory, false);
  assert.equal(off.typingRhythm, false);
});
