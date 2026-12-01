'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AntigravityUsageReader, AntigravityDataSource, modelPoolFor } = require('../src/antigravity-data.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeTranscript(rootDir, convId, lines) {
  const dir = path.join(rootDir, 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return file;
}

test('modelPoolFor classifies Gemini vs partner models', () => {
  assert.equal(modelPoolFor('gemini-4-neon-xhigh'), 'gemini');
  assert.equal(modelPoolFor('gemini-2.5-pro'), 'gemini');
  assert.equal(modelPoolFor('claude-4-sonnet'), 'partner');
  assert.equal(modelPoolFor('gpt-5'), 'partner');
  assert.equal(modelPoolFor(''), 'gemini');
});

test('AntigravityUsageReader aggregates today, weekly, lastTurn, and rolling 5h window incrementally', async () => {
  const root = makeTempDir('ag-maid-usage-');
  const now = new Date('2026-12-01T10:00:00Z');
  const file = writeTranscript(root, 'conv-001', [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-01T08:00:00Z', content: '<USER_REQUEST>\nHello Antigravity\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T08:00:05Z', model: 'gemini-4-neon-xhigh', input_tokens: 10000, output_tokens: 500, tool_calls: [{ name: 'read_file' }] },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T08:00:15Z', model: 'gemini-4-neon-xhigh', input_tokens: 12000, output_tokens: 800 },
  ]);

  const reader = new AntigravityUsageReader({ antigravityHome: root, timeZone: 'UTC' });
  const snap1 = await reader.read(now);
  assert.equal(snap1.today.tokens, 23300);
  assert.equal(snap1.today.turns, 1);
  assert.equal(snap1.weekly.tokens, 23300);
  assert.equal(snap1.lastTurn.tokens, 23300);
  assert.equal(snap1.lastTurn.model, 'gemini-4-neon-xhigh');
  assert.equal(snap1.pools.gemini.fiveHourTokens, 23300);
  assert.equal(snap1.pools.partner.active, false);

  // Append a partner-model turn and ensure incremental reading picks up only the new bytes
  fs.appendFileSync(file, [
    JSON.stringify({ step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-01T09:30:00Z', content: 'Second turn' }),
    JSON.stringify({ step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T09:30:10Z', model: 'claude-4-sonnet', input_tokens: 4000, output_tokens: 1000 }),
  ].join('\n') + '\n', 'utf8');

  const snap2 = await reader.read(now);
  assert.equal(snap2.today.tokens, 28300);
  assert.equal(snap2.today.turns, 2);
  assert.equal(snap2.lastTurn.tokens, 5000);
  assert.equal(snap2.lastTurn.model, 'claude-4-sonnet');
  assert.equal(snap2.pools.partner.active, true);
  assert.equal(snap2.pools.partner.fiveHourTokens, 5000);
});

test('AntigravityDataSource produces live snapshot and respects external quota-snapshot.json', async () => {
  const root = makeTempDir('ag-maid-src-');
  const dataDir = makeTempDir('ag-maid-data-');
  const now = new Date('2026-12-01T10:00:00Z');
  writeTranscript(root, 'conv-002', [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-01T09:00:00Z', content: 'Build maid widget' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T09:01:00Z', model: 'gemini-4-neon-xhigh', input_tokens: 1000000, output_tokens: 5000 },
  ]);

  const source = new AntigravityDataSource({
    antigravityHome: root,
    dataDir,
    now: () => now,
    getSettings: () => ({ fiveHourTokenBudget: 10_000_000, weeklyTokenBudget: 50_000_000 }),
  });

  const live = await source.read();
  assert.equal(live.status, 'live');
  assert.equal(live.buckets.length, 1);
  assert.equal(live.buckets[0].id, 'gemini');
  assert.ok(live.buckets[0].primary.remainingPercent < 91 && live.buckets[0].primary.remainingPercent > 89);
  assert.equal(live.today.tokens, 1005000);

  // External quota snapshot override
  fs.writeFileSync(path.join(dataDir, 'quota-snapshot.json'), JSON.stringify({
    updatedAt: now.toISOString(),
    account: { planType: 'Pro', authMode: 'google' },
    buckets: [{
      id: 'gemini-pool',
      name: 'Gemini Pool',
      primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: Math.floor(now.getTime() / 1000) + 3600 },
    }],
  }));
  const overridden = await source.read();
  assert.equal(overridden.sourceKind, 'quota-snapshot');
  assert.equal(overridden.buckets[0].primary.remainingPercent, 75);
  assert.equal(overridden.account.planType, 'Pro');
  source.close();
});

test('AntigravityDataSource applies user quotaCalibration and deducts post-calibration weighted usage', async () => {
  const root = makeTempDir('ag-maid-cal-');
  const dataDir = makeTempDir('ag-maid-cal-data-');
  const calibratedAt = Date.parse('2026-12-01T09:00:00Z');
  const now = new Date('2026-12-01T10:00:00Z');
  const resetsAt = Math.floor(Date.parse('2026-12-01T12:00:00Z') / 1000);
  writeTranscript(root, 'conv-cal', [
    { step_index: 0, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T08:30:00Z', model: 'gemini-4-neon-xhigh', input_tokens: 500000, cache_read_tokens: 500000, output_tokens: 10000 },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T09:30:00Z', model: 'gemini-4-neon-xhigh', input_tokens: 500000, cache_read_tokens: 1000000, output_tokens: 100000 },
  ]);
  // Post-calibration weighted tokens: 500k + 100k (10% of 1M cache) + 400k (4x 100k out) = 1,000,000 => 10% of 10M budget
  const source = new AntigravityDataSource({
    antigravityHome: root,
    dataDir,
    now: () => now,
    getSettings: () => ({
      fiveHourTokenBudget: 10_000_000,
      weeklyTokenBudget: 50_000_000,
      quotaCalibration: {
        primaryRemainingPercent: 60,
        secondaryRemainingPercent: 80,
        resetsAt,
        calibratedAt,
      },
    }),
  });
  const snap = await source.read();
  assert.equal(snap.status, 'live');
  assert.equal(snap.buckets[0].calibrated, true);
  assert.equal(snap.buckets[0].primary.remainingPercent, 50);
  assert.equal(snap.buckets[0].primary.resetsAt, resetsAt);
  assert.equal(snap.buckets[0].secondary.remainingPercent, 78);
  assert.deepEqual(snap.observedModels, ['gemini-4-neon-xhigh']);
  source.close();
});
