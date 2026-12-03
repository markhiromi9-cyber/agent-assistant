'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { LaserChaseEngine, IDLE_AUTO_STOP_MS } = require('../src/laser-chase.cjs');
const { FunEngine } = require('../src/fun-engine.cjs');
const mcp = require('../plugins/antigravity-maid-widget/mcp.cjs');

test('LaserChaseEngine sprints toward cursor, watches overhead, pounces within reach with cooldown, and auto-stops after 30s idle', () => {
  let clock = 50000;
  let pos = { x: 1400, y: 792, width: 228, height: 288 };
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  let cursor = { x: 400, y: 920 };
  let pounces = 0;
  let autoStops = 0;
  const phases = [];

  const engine = new LaserChaseEngine({
    getCursor: () => ({ ...cursor }),
    getBounds: () => ({ ...pos }),
    getArea: () => area,
    isAllowed: () => true,
    onStep: ({ x, y }) => {
      pos.x = x;
      pos.y = y;
      assert.ok(x >= area.x + 8 && x <= area.x + area.width - pos.width - 8);
    },
    onPounce: () => { pounces += 1; },
    onPhaseChange: st => phases.push(`${st.phase}:${st.direction}`),
    onAutoStop: () => { autoStops += 1; },
    now: () => clock,
  });

  assert.equal(engine.start(), true);
  assert.equal(engine.state().active, true);
  assert.equal(engine.state().phase, 'watching');

  // Sprint left toward cursor at x=400
  const startX = pos.x;
  for (let i = 0; i < 25; i++) {
    clock += 16;
    engine.tick();
  }
  assert.equal(engine.state().phase, 'chasing');
  assert.equal(engine.state().direction, -1);
  assert.ok(pos.x < startX - 50, `Expected leftward sprint, startX=${startX}, posX=${pos.x}`);

  // Hold laser overhead right above Starcat's current center -> enters watching
  cursor = { x: pos.x + pos.width / 2, y: 200 };
  clock += 16;
  engine.tick();
  assert.equal(engine.state().phase, 'watching');
  assert.equal(pounces, 0);

  // Lower laser into Starcat's body band -> triggers pounce + cooldown
  cursor = { x: pos.x + pos.width / 2, y: pos.y + pos.height * 0.6 };
  clock += 16;
  engine.tick();
  assert.equal(engine.state().phase, 'pouncing');
  assert.equal(pounces, 1);

  // During 1250ms cooldown, another tick must not re-pounce
  clock += 200;
  engine.tick();
  assert.equal(pounces, 1);

  // Leave cursor stationary for IDLE_AUTO_STOP_MS -> auto-stops cleanly
  clock += IDLE_AUTO_STOP_MS;
  engine.tick();
  assert.equal(engine.state().active, false);
  assert.equal(engine.state().phase, 'idle');
  assert.equal(autoStops, 1);

  engine.close();
});

test('FunEngine.recordLaserCatch increments laserCatches, awards +3 XP, and persists to disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-laser-fun-'));
  const fun1 = new FunEngine({ dataDir: dir });
  const beforeXp = fun1.snapshot().affection.xp;
  const r1 = fun1.recordLaserCatch();
  assert.equal(r1.catches, 1);
  assert.equal(r1.xpGain, 3);
  const r2 = fun1.recordLaserCatch();
  assert.equal(r2.catches, 2);
  assert.equal(fun1.snapshot().stats.laserCatches, 2);
  assert.equal(fun1.snapshot().affection.xp, beforeXp + 6);
  fun1.close();

  // Reload from disk to confirm persistence
  const fun2 = new FunEngine({ dataDir: dir });
  assert.equal(fun2.snapshot().stats.laserCatches, 2);
  assert.equal(fun2.snapshot().affection.xp, beforeXp + 6);
  fun2.close();
});

test('MCP exposes laser mode in play_with_maid and control_widget and dispatches cleanly', async () => {
  assert.ok(mcp.ACTIONS.includes('laser'));
  assert.ok(mcp.FUN_MODES.includes('laser'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mcp-laser-'));
  const token = 'lasertoken_0123456789abcdef';
  const received = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ url: req.url, body: JSON.parse(body || '{}') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, active: true, phase: 'watching', direction: 0 }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  fs.writeFileSync(path.join(dir, 'control.json'), JSON.stringify({ port: server.address().port, token }));
  const prevHome = process.env.ANTIGRAVITY_MAID_HOME;
  process.env.ANTIGRAVITY_MAID_HOME = dir;
  try {
    const rFun = await mcp.dispatch({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'play_with_maid', arguments: { mode: 'laser', enabled: true } },
    });
    assert.equal(rFun.result.isError, undefined);
    assert.equal(received[0].url, '/fun');
    assert.equal(received[0].body.mode, 'laser');
    assert.equal(received[0].body.enabled, true);

    const rAct = await mcp.dispatch({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'control_widget', arguments: { action: 'laser' } },
    });
    assert.equal(rAct.result.isError, undefined);
    assert.equal(received[1].url, '/action');
    assert.equal(received[1].body.action, 'laser');
  } finally {
    if (prevHome === undefined) delete process.env.ANTIGRAVITY_MAID_HOME;
    else process.env.ANTIGRAVITY_MAID_HOME = prevHome;
    server.close();
  }
});
