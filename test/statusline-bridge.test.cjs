'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseStatusLinePayload, writeQuotaSnapshot } = require('../plugins/antigravity-maid-widget/statusline-bridge.cjs');
const { installStatusline, uninstallStatusline, statuslineStatus } = require('../src/statusline-config.cjs');
const { AntigravityDataSource } = require('../src/antigravity-data.cjs');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('parseStatusLinePayload parses official agy quota, weekly, partner, model, and credits', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const snapshot = parseStatusLinePayload({
    product: 'antigravity',
    model: { id: 'gemini-4-hydrogen', display_name: 'Gemini 4 Hydrogen', effort: 'medium' },
    context_window: { current_usage: 13730, context_window_size: 200000, used_percentage: 6.86 },
    quota: {
      'gemini-pro': { remaining_fraction: 0.85, reset_in_seconds: 14400 },
      'gemini-weekly': { remaining_fraction: 0.9378, reset_time: '2026-12-07T00:00:00Z', reset_in_seconds: 560580 },
      'claude-sonnet': { remaining_fraction: 0.625, reset_in_seconds: 7200 },
      'ai-credits': { remaining_amount: 42 },
    },
  }, now);

  assert.equal(snapshot.source, 'agy-statusline');
  assert.equal(snapshot.exact, true);
  assert.equal(snapshot.activeModel, 'gemini-4-hydrogen');
  assert.equal(snapshot.buckets.length, 2);
  assert.equal(snapshot.buckets[0].id, 'gemini');
  assert.equal(snapshot.buckets[0].primary.remainingPercent, 85);
  assert.equal(snapshot.buckets[0].primary.windowDurationMins, 300);
  assert.equal(snapshot.buckets[0].secondary.remainingPercent, 93.8);
  assert.equal(snapshot.buckets[0].secondary.windowDurationMins, 10080);
  assert.equal(snapshot.buckets[0].credits.balance, '42');
  assert.equal(snapshot.buckets[1].id, 'claude');
  assert.equal(snapshot.buckets[1].primary.remainingPercent, 62.5);
});

test('parseStatusLinePayload promotes weekly-only pool to primary on Free/Plus plans', () => {
  const snapshot = parseStatusLinePayload({
    quota: {
      'gemini-weekly': { remaining_fraction: 0.72, reset_in_seconds: 400000 },
    },
  }, new Date('2026-12-01T10:00:00Z'));

  assert.equal(snapshot.buckets.length, 1);
  assert.equal(snapshot.buckets[0].primary.remainingPercent, 72);
  assert.equal(snapshot.buckets[0].primary.windowDurationMins, 10080);
  assert.equal(snapshot.buckets[0].secondary, null);
});

test('statusline-bridge CLI pipes stdin JSON to quota-snapshot.json and AntigravityDataSource reads exact quota', async () => {
  const dataDir = tmpDir('ag-sl-data-');
  const agHome = tmpDir('ag-sl-home-');
  const bridge = path.resolve(__dirname, '../plugins/antigravity-maid-widget/statusline-bridge.cjs');
  const payload = JSON.stringify({
    model: { id: 'gemini-4-neon-xhigh' },
    quota: {
      'gemini-pro': { remaining_fraction: 0.642, reset_in_seconds: 9000 },
      'gemini-weekly': { remaining_fraction: 0.815, reset_in_seconds: 300000 },
    },
  });

  const proc = spawnSync(process.execPath, [bridge], {
    input: payload,
    env: { ...process.env, ANTIGRAVITY_MAID_HOME: dataDir },
    encoding: 'utf8',
  });
  assert.equal(proc.status, 0);
  assert.ok(fs.existsSync(path.join(dataDir, 'quota-snapshot.json')));

  const source = new AntigravityDataSource({ antigravityHome: agHome, dataDir });
  const live = await source.read();
  assert.equal(live.status, 'live');
  assert.equal(live.sourceKind, 'agy-statusline');
  assert.equal(live.buckets[0].exact, true);
  assert.equal(live.buckets[0].estimated, false);
  assert.equal(live.buckets[0].primary.remainingPercent, 64.2);
  assert.equal(live.buckets[0].secondary.remainingPercent, 81.5);
  assert.equal(live.activeModel, 'gemini-4-neon-xhigh');
  source.close();
});

test('installStatusline and uninstallStatusline preserve existing agy settings.json keys', () => {
  const fakeHome = tmpDir('ag-sl-fakehome-');
  const dataDir = tmpDir('ag-sl-cfgdata-');
  const cliSettings = path.join(fakeHome, '.gemini', 'antigravity-cli', 'settings.json');
  fs.mkdirSync(path.dirname(cliSettings), { recursive: true });
  fs.writeFileSync(cliSettings, JSON.stringify({ theme: 'dark', useG1Credits: true }, null, 2));

  const installed = installStatusline({ dataDir, home: fakeHome });
  assert.equal(installed.configured, true);
  assert.equal(installed.enabled, true);
  assert.equal(installed.bridgeInstalled, true);

  const afterInstall = JSON.parse(fs.readFileSync(cliSettings, 'utf8'));
  assert.equal(afterInstall.theme, 'dark');
  assert.equal(afterInstall.useG1Credits, true);
  assert.equal(afterInstall.statusLine.stack_with_default, true);
  assert.match(afterInstall.statusLine.command, /statusline-bridge\.cjs/);

  const removed = uninstallStatusline({ dataDir, home: fakeHome });
  assert.equal(removed.configured, false);
  assert.equal(removed.enabled, false);
  const afterRemove = JSON.parse(fs.readFileSync(cliSettings, 'utf8'));
  assert.equal(afterRemove.theme, 'dark');
  assert.equal(afterRemove.useG1Credits, true);
  assert.equal('statusLine' in afterRemove, false);
});
