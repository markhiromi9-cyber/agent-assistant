'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { WanderEngine, easeInOutQuad } = require('../src/wander-engine.cjs');
const { sanitize } = require('../src/settings.cjs');
const mcp = require('../plugins/antigravity-maid-widget/mcp.cjs');

test('WanderEngine strolls smoothly within workArea bounds, rests, and pauses politely when disallowed', () => {
  let clock = 10000;
  let pos = { x: 1600, y: 792, width: 228, height: 288 };
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  let allowed = true;
  const phases = [];
  let restCount = 0;

  const engine = new WanderEngine({
    getBounds: () => ({ ...pos }),
    getArea: () => area,
    isAllowed: () => allowed,
    getSpeed: () => 'lively',
    onStep: ({ x, y }) => {
      pos.x = x;
      pos.y = y;
      assert.ok(x >= area.x + 12 && x <= area.x + area.width - pos.width - 12);
      assert.equal(y, area.y + area.height - pos.height);
    },
    onRest: () => { restCount += 1; },
    onPhaseChange: st => phases.push(st.phase),
    now: () => clock,
    random: () => 0.4,
  });

  assert.equal(easeInOutQuad(0), 0);
  assert.equal(easeInOutQuad(0.5), 0.5);
  assert.equal(easeInOutQuad(1), 1);

  engine.setEnabled(true);
  assert.equal(engine.state().phase, 'resting');

  // Advance past initial 900ms rest -> starts strolling
  clock += 1000;
  engine.tick();
  assert.equal(engine.state().phase, 'strolling');
  assert.equal(engine.state().active, true);
  const startX = pos.x;

  // Step halfway through leg
  clock += 1000;
  engine.tick();
  assert.notEqual(pos.x, startX);

  // Hovering (disallowed) pauses immediately
  allowed = false;
  engine.tick();
  assert.equal(engine.state().phase, 'paused');
  assert.equal(engine.state().active, false);

  // Re-allow, finish a complete stroll leg and assert onRest fires
  allowed = true;
  engine.tick(); // enters resting
  clock += 1000;
  engine.tick(); // starts new leg
  assert.equal(engine.state().phase, 'strolling');
  clock += 15000;
  engine.tick(); // finishes leg
  assert.equal(engine.state().phase, 'resting');
  assert.equal(restCount, 1);

  engine.setEnabled(false);
  assert.equal(engine.state().enabled, false);
  engine.close();
});

test('settings persist autoWander and wanderSpeed; MCP exposes wander tool mode', async () => {
  const s = sanitize({ autoWander: true, wanderSpeed: 'lively' });
  assert.equal(s.autoWander, true);
  assert.equal(s.wanderSpeed, 'lively');
  assert.equal(sanitize({ wanderSpeed: 'supersonic' }).wanderSpeed, 'cozy');

  assert.ok(mcp.ACTIONS.includes('wander'));
  assert.ok(mcp.FUN_MODES.includes('wander'));

  const bad = await mcp.dispatch({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'play_with_maid', arguments: { mode: 'wander', speed: 'warp' } },
  });
  assert.equal(bad.error.code, -32602);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mcp-wander-'));
  const token = 'wandertoken_0123456789abcdef';
  const received = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ url: req.url, body: JSON.parse(body || '{}') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, enabled: true, speed: 'cozy' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  fs.writeFileSync(path.join(dir, 'control.json'), JSON.stringify({ port: server.address().port, token }));
  const prevHome = process.env.ANTIGRAVITY_MAID_HOME;
  process.env.ANTIGRAVITY_MAID_HOME = dir;
  try {
    const res = await mcp.dispatch({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'play_with_maid', arguments: { mode: 'wander', enabled: true, speed: 'slow' } },
    });
    assert.equal(res.result.isError, undefined);
    assert.equal(received[0].url, '/fun');
    assert.equal(received[0].body.mode, 'wander');
    assert.equal(received[0].body.enabled, true);
    assert.equal(received[0].body.speed, 'slow');
  } finally {
    if (prevHome === undefined) delete process.env.ANTIGRAVITY_MAID_HOME;
    else process.env.ANTIGRAVITY_MAID_HOME = prevHome;
    server.close();
  }
});

test('CharacterLibrary bundles 4 transparent walk animation sprites for both built-in characters', () => {
  const { CharacterLibrary } = require('../src/character-library.cjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-walk-lib-'));
  const assetRoot = path.resolve(__dirname, '..', 'assets');
  const lib = new CharacterLibrary({ dataDir, assetRoot });
  for (const id of ['starcat-fragile', 'silver-dragon-maid']) {
    const ch = lib.get(id);
    assert.ok(Array.isArray(ch.walkUrls), `${id} should have walkUrls`);
    assert.equal(ch.walkUrls.length, 4, `${id} should have 4 walk frames`);
    for (let i = 1; i <= 4; i++) {
      assert.ok(ch.walkUrls[i - 1].endsWith(`${id}-walk-${i}.png`));
    }
  }
});
