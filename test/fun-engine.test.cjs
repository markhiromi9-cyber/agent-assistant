'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { FunEngine, levelFromXp, drawFortune, judgeRps } = require('../src/fun-engine.cjs');
const { sanitize, MODES } = require('../src/settings.cjs');
const mcp = require('../plugins/antigravity-maid-widget/mcp.cjs');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('drawFortune is deterministic per day and changes on reroll; judgeRps and levelFromXp work', () => {
  const a = drawFortune({ dateKey: '2026-12-02', reroll: 0 });
  const b = drawFortune({ dateKey: '2026-12-02', reroll: 0 });
  const c = drawFortune({ dateKey: '2026-12-02', reroll: 1 });
  assert.deepEqual(a, b);
  assert.notEqual(`${a.tierId}:${a.doZh}:${a.blessingZh}`, `${c.tierId}:${c.doZh}:${c.blessingZh}`);

  assert.equal(judgeRps('rock', 'scissors'), 'win');
  assert.equal(judgeRps('rock', 'paper'), 'lose');
  assert.equal(judgeRps('paper', 'paper'), 'draw');
  assert.throws(() => judgeRps('lizard', 'rock'));

  assert.equal(levelFromXp(0).level, 1);
  assert.equal(levelFromXp(30).level, 2);
  assert.equal(levelFromXp(75).level, 3);
  assert.equal(levelFromXp(75).titleZh, '贴贴搭子');
});

test('FunEngine persists pats, fish feeding, RPS streaks, rolls, and pomodoro lifecycle', () => {
  const dir = tmpDir('ag-fun-');
  let clock = Date.parse('2026-12-02T04:00:00Z');
  // Deterministic random sequence: 0.9 -> scissors (idx 2), 0.1 -> rock (idx 0)
  const seq = [0.9, 0.9, 0.1, 0.25, 0.75];
  let idx = 0;
  const completed = [];
  const eng = new FunEngine({
    dataDir: dir,
    now: () => clock,
    random: () => seq[idx++ % seq.length],
    onPomodoroComplete: info => completed.push(info.kind),
  });

  eng.pet({ count: 5 });
  const fed = eng.feed({ snack: 'fish' });
  assert.equal(fed.xpGain, 10);
  const fedCatnip = eng.feed({ snack: 'catnip' });
  assert.equal(fedCatnip.xpGain, 12);
  assert.equal(eng.snapshot().affection.level, 2); // 5*2 + 10 + 12 = 32 xp -> Lv.2

  // RPS: maid picks scissors (0.9 -> 2), player rock -> win!
  const r1 = eng.playRps('rock');
  assert.equal(r1.round.outcome, 'win');
  assert.equal(r1.round.streak, 1);
  const r2 = eng.playRps('rock');
  assert.equal(r2.round.outcome, 'win');
  assert.equal(r2.round.streak, 2);
  // Maid picks rock (0.1 -> 0), player scissors -> lose, streak resets!
  const r3 = eng.playRps('scissors');
  assert.equal(r3.round.outcome, 'lose');
  assert.equal(r3.round.streak, 0);
  assert.equal(eng.snapshot().stats.rpsBestStreak, 2);

  // Rolls: dice, coin, lunch
  const dice = eng.roll({ kind: 'dice', sides: 20 });
  assert.ok(dice.roll.value >= 1 && dice.roll.value <= 20);
  const coin = eng.roll({ kind: 'coin' });
  assert.ok(['heads', 'tails'].includes(coin.roll.value));
  const lunch = eng.roll({ kind: 'lunch' });
  assert.ok(lunch.roll.labelZh.length > 0 && lunch.roll.labelEn.length > 0);

  // Pomodoro preset, start, pause, resume, complete via clock advance
  eng.setPomodoroPreset(15, 'focus');
  assert.equal(eng.snapshot().pomodoro.durationSec, 900);
  eng.startPomodoro();
  assert.equal(eng.snapshot().pomodoro.status, 'running');
  clock += 300 * 1000;
  eng.pausePomodoro();
  assert.equal(eng.snapshot().pomodoro.status, 'paused');
  assert.equal(eng.snapshot().pomodoro.remainingSec, 600);
  eng.startPomodoro();
  clock += 601 * 1000;
  const afterDone = eng.snapshot();
  assert.equal(afterDone.pomodoro.status, 'done');
  assert.equal(afterDone.stats.pomodoroToday, 1);
  assert.equal(afterDone.stats.pomodoroTotal, 1);
  assert.deepEqual(completed, ['focus']);
  eng.close();

  // Reload from disk and verify persistence
  const reloaded = new FunEngine({ dataDir: dir, now: () => clock });
  const snap = reloaded.snapshot();
  assert.equal(snap.stats.pats, 5);
  assert.equal(snap.stats.snacks, 2);
  assert.equal(snap.stats.rpsWins, 2);
  assert.equal(snap.stats.rpsBestStreak, 2);
  assert.equal(snap.stats.pomodoroTotal, 1);
  reloaded.close();
});

test('settings include fun & pomodoro bubble pages and petParticles toggle', () => {
  assert.ok(MODES.includes('fun'));
  assert.ok(MODES.includes('pomodoro'));
  const s = sanitize({ petParticles: false, mode: 'fun' });
  assert.equal(s.petParticles, false);
  assert.equal(s.mode, 'fun');
  assert.ok(s.bubblePageOrder.includes('fun'));
  assert.ok(s.bubblePageOrder.includes('pomodoro'));
});

test('MCP server exposes play_with_maid, validates inputs, and dispatches to /fun', async () => {
  const list = await mcp.dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const names = list.result.tools.map(t => t.name);
  assert.ok(names.includes('play_with_maid'));
  assert.ok(mcp.ACTIONS.includes('celebrate'));
  assert.ok(mcp.ACTIONS.includes('feed'));

  // Validation error when rps is missing choice
  const bad = await mcp.dispatch({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'play_with_maid', arguments: { mode: 'rps' } },
  });
  assert.equal(bad.error.code, -32602);

  // Spin up mock loopback desktop server to verify /fun round-trip
  const dir = tmpDir('ag-mcp-fun-');
  const token = 'testtoken_0123456789abcdef';
  const received = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, fortune: { tierZh: '大吉' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  fs.writeFileSync(path.join(dir, 'control.json'), JSON.stringify({ port: server.address().port, token }));
  const prevHome = process.env.ANTIGRAVITY_MAID_HOME;
  process.env.ANTIGRAVITY_MAID_HOME = dir;
  try {
    const res = await mcp.dispatch({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'play_with_maid', arguments: { mode: 'fortune', reroll: true } },
    });
    assert.equal(res.result.isError, undefined);
    assert.equal(received.length, 1);
    assert.equal(received[0].url, '/fun');
    assert.equal(received[0].body.mode, 'fortune');
    assert.equal(received[0].body.reroll, true);
    assert.equal(received[0].body.switchPage, 'fun');

    const amb = await mcp.dispatch({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'play_with_maid', arguments: { mode: 'ambient', preset: 'rain', volume: 0.4 } },
    });
    assert.equal(amb.result.isError, undefined);
    assert.equal(received[1].body.mode, 'ambient');
    assert.equal(received[1].body.preset, 'rain');
    assert.equal(received[1].body.switchPage, 'desk');

    const td = await mcp.dispatch({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'play_with_maid', arguments: { mode: 'todo', text: 'Ship v0.5.0' } },
    });
    assert.equal(td.result.isError, undefined);
    assert.equal(received[2].body.mode, 'todo-add');
    assert.equal(received[2].body.text, 'Ship v0.5.0');
  } finally {
    if (prevHome === undefined) delete process.env.ANTIGRAVITY_MAID_HOME;
    else process.env.ANTIGRAVITY_MAID_HOME = prevHome;
    server.close();
  }
});

test('FunEngine manages todos, file-eater XP, greetings, and SystemVitalsMonitor samples CPU/RAM', () => {
  const { SystemVitalsMonitor } = require('../src/system-vitals.cjs');
  const { timeGreeting } = require('../src/fun-engine.cjs');
  const dir = tmpDir('ag-desk-');
  const eng = new FunEngine({ dataDir: dir });

  const added = eng.addTodo('写完单元测试');
  assert.equal(eng.snapshot().todos.length, 1);
  const toggled = eng.toggleTodo(added.item.id);
  assert.equal(toggled.completed, true);
  assert.equal(eng.snapshot().affection.xp, 4);
  const cleared = eng.clearDoneTodos();
  assert.equal(cleared.cleared, 1);
  assert.equal(eng.snapshot().todos.length, 0);

  const eaten = eng.recordFileEat(2);
  assert.equal(eaten.xpGain, 10);
  assert.equal(eng.snapshot().stats.filesEaten, 2);
  eng.close();

  const greet = timeGreeting(new Date('2026-12-02T09:00:00').getTime());
  assert.equal(greet.period, 'morning');

  const vitals = new SystemVitalsMonitor({ getIdleSeconds: () => 42 });
  const snap = vitals.sampleNow();
  assert.ok(snap.cpuPercent >= 0 && snap.cpuPercent <= 100);
  assert.ok(snap.memTotalGb > 0);
  assert.equal(snap.idleSeconds, 42);
  vitals.close();

  const s = sanitize({ fileEater: false, idleSleep: false, hydrationMinutes: 60 });
  assert.equal(s.fileEater, false);
  assert.equal(s.idleSleep, false);
  assert.equal(s.hydrationMinutes, 60);
  assert.ok(MODES.includes('desk'));
});
