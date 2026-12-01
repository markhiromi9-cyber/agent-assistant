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

test('parseStatusLinePayload separates 3p-5h/3p-weekly from gemini buckets and parses object current_usage', () => {
  const snapshot = parseStatusLinePayload({
    model: { id: 'Gemini 4 Neon (High)', display_name: 'Gemini 4 Neon (High)' },
    context_window: {
      context_window_size: 1000000,
      used_percentage: 12.5,
      current_usage: { input_tokens: 5000, cache_read_input_tokens: 120000 },
    },
    quota: {
      'gemini-5h': { remaining_fraction: 0.91, reset_in_seconds: 12000 },
      'gemini-weekly': { remaining_fraction: 0.77, reset_in_seconds: 300000 },
      '3p-5h': { remaining_fraction: 0.55, reset_in_seconds: 9000 },
      '3p-weekly': { remaining_fraction: 0.64, reset_in_seconds: 250000 },
    },
  }, new Date('2026-12-01T10:00:00Z'));

  assert.equal(snapshot.buckets.length, 2);
  assert.equal(snapshot.buckets[0].id, 'gemini');
  assert.equal(snapshot.buckets[0].primary.remainingPercent, 91);
  assert.equal(snapshot.buckets[0].secondary.remainingPercent, 77);
  assert.equal(snapshot.buckets[1].id, 'partner');
  assert.equal(snapshot.buckets[1].primary.remainingPercent, 55);
  assert.equal(snapshot.buckets[1].secondary.remainingPercent, 64);
  assert.equal(snapshot.contextWindow.usedTokens, 125000);
});

test('installStatusline and uninstallStatusline preserve existing agy settings.json keys and normalize legacy agentMode', () => {
  const fakeHome = tmpDir('ag-sl-fakehome-');
  const dataDir = tmpDir('ag-sl-cfgdata-');
  const cliSettings = path.join(fakeHome, '.gemini', 'antigravity-cli', 'settings.json');
  fs.mkdirSync(path.dirname(cliSettings), { recursive: true });
  fs.writeFileSync(cliSettings, JSON.stringify({ agentMode: 'default', theme: 'dark', useG1Credits: true }, null, 2));

  const installed = installStatusline({ dataDir, home: fakeHome });
  assert.equal(installed.configured, true);
  assert.equal(installed.enabled, true);
  assert.equal(installed.bridgeInstalled, true);

  const afterInstall = JSON.parse(fs.readFileSync(cliSettings, 'utf8'));
  assert.equal(afterInstall.agentMode, '');
  assert.equal(afterInstall.theme, 'dark');
  assert.equal(afterInstall.useG1Credits, true);
  assert.equal(afterInstall.statusLine.stack_with_default, true);
  assert.match(afterInstall.statusLine.command, /statusline-bridge\.cjs/);
  if (!/\s/.test(dataDir)) {
    assert.equal(afterInstall.statusLine.command.includes('"'), false);
  }

  const removed = uninstallStatusline({ dataDir, home: fakeHome });
  assert.equal(removed.configured, false);
  assert.equal(removed.enabled, false);
  const afterRemove = JSON.parse(fs.readFileSync(cliSettings, 'utf8'));
  assert.equal(afterRemove.theme, 'dark');
  assert.equal(afterRemove.useG1Credits, true);
  assert.equal('statusLine' in afterRemove, false);
});

test('Hybrid engine self-learns account capacity from single official snapshot and tracks post-snapshot turns + 5h rollover live', async () => {
  const dataDir = tmpDir('ag-hybrid-data-');
  const agHome = tmpDir('ag-hybrid-home-');
  const snapTime = new Date('2026-12-01T17:05:00Z');
  const resetsAt = Math.floor(Date.parse('2026-12-01T21:50:00Z') / 1000); // window started at 16:50Z
  const weeklyResetsAt = Math.floor(Date.parse('2026-12-08T06:00:00Z') / 1000);

  // Write transcript with 200k weighted tokens inside [16:50Z, 17:05Z] -> official usedPercent 4% implies 5M 5h budget!
  // Plus 250k weighted tokens AFTER 17:05Z -> should deduct 5.0% (from 96% -> 91.0%)!
  const logDir = path.join(agHome, 'brain', 'conv-live', '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), [
    JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T16:55:00Z', model: 'gemini-4-neon-xhigh', input_tokens: 160000, output_tokens: 10000 }), // 160k + 40k = 200k weighted
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T17:20:00Z', model: 'gemini-4-neon-xhigh', input_tokens: 210000, output_tokens: 10000 }), // 210k + 40k = 250k weighted
  ].join('\n') + '\n', 'utf8');

  const snapshot = parseStatusLinePayload({
    model: { id: 'Gemini 4 Neon (High)' },
    quota: {
      'gemini-5h': { remaining_fraction: 0.96, reset_time: new Date(resetsAt * 1000).toISOString() },
      'gemini-weekly': { remaining_fraction: 0.80, reset_time: new Date(weeklyResetsAt * 1000).toISOString() },
      '3p-5h': { remaining_fraction: 1.0, reset_time: new Date(resetsAt * 1000).toISOString() },
    },
  }, snapTime);
  writeQuotaSnapshot(snapshot, dataDir);
  assert.ok(fs.existsSync(path.join(dataDir, 'quota-history.json')));

  // 1) Read at 17:30Z (still inside same 5h window): learned 5h budget = 5,000,000 -> 250k deducts 5% => 91%
  let clock = new Date('2026-12-01T17:30:00Z');
  const source = new AntigravityDataSource({ antigravityHome: agHome, dataDir, now: () => clock });
  const tracked = await source.read();
  assert.equal(tracked.status, 'live');
  assert.equal(tracked.buckets[0].id, 'gemini');
  assert.equal(tracked.buckets[0].exact, true);
  assert.equal(tracked.buckets[0].liveTracked, true);
  assert.equal(tracked.buckets[0].primary.remainingPercent, 91);
  assert.equal(tracked.buckets[0].primary.resetsAt, resetsAt);
  assert.equal(tracked.learnedBudget.fiveHour, 5000000);
  assert.equal(tracked.buckets[1].name, 'Claude & GPT 官方额度');
  assert.equal(tracked.buckets[1].primary.remainingPercent, 100);

  // 2) Advance past 5h reset (22:10Z) with a fresh 50k turn at 22:05Z: should roll over cleanly to 99% (100% - 1%)!
  fs.appendFileSync(path.join(logDir, 'transcript.jsonl'),
    JSON.stringify({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T22:05:00Z', model: 'gemini-4-neon-xhigh', input_tokens: 50000, output_tokens: 0 }) + '\n',
    'utf8');
  clock = new Date('2026-12-01T22:10:00Z');
  const rolled = await source.read();
  assert.equal(rolled.buckets[0].rolledOver, true);
  assert.equal(rolled.buckets[0].primary.remainingPercent, 99);
  assert.equal(rolled.buckets[0].primary.resetsAt, Math.floor(Date.parse('2026-12-02T03:05:00Z') / 1000));
  source.close();
});

test('Hybrid engine learns capacity from two official snapshots in quota-history.json', async () => {
  const dataDir = tmpDir('ag-hist-data-');
  const agHome = tmpDir('ag-hist-home-');
  const resetsAt = Math.floor(Date.parse('2026-12-01T22:00:00Z') / 1000);

  const logDir = path.join(agHome, 'brain', 'conv-hist', '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), [
    // 400k weighted between 17:10Z and 17:20Z -> 5% drop implies 8,000,000 budget!
    JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T17:15:00Z', model: 'gemini-4-neon-xhigh', input_tokens: 400000, output_tokens: 0 }),
    // 200k weighted after 17:20Z -> 2.5% drop from 90% => 87.5%
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T17:25:00Z', model: 'gemini-4-neon-xhigh', input_tokens: 200000, output_tokens: 0 }),
  ].join('\n') + '\n', 'utf8');

  writeQuotaSnapshot(parseStatusLinePayload({
    quota: { 'gemini-5h': { remaining_fraction: 0.95, reset_time: new Date(resetsAt * 1000).toISOString() } },
  }, new Date('2026-12-01T17:10:00Z')), dataDir);
  writeQuotaSnapshot(parseStatusLinePayload({
    quota: { 'gemini-5h': { remaining_fraction: 0.90, reset_time: new Date(resetsAt * 1000).toISOString() } },
  }, new Date('2026-12-01T17:20:00Z')), dataDir);

  const source = new AntigravityDataSource({ antigravityHome: agHome, dataDir, now: () => new Date('2026-12-01T17:30:00Z') });
  const snap = await source.read();
  assert.equal(snap.learnedBudget.source, 'history');
  assert.equal(snap.learnedBudget.fiveHour, 8000000);
  assert.equal(snap.buckets[0].primary.remainingPercent, 87.5);
  source.close();
});
