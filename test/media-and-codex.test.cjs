'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { MediaService, formatAppName, parseMediaPayload, demoMedia } = require('../src/media-service.cjs');
const { CodexUsageReader, codexMcpStatus, installCodexMcp } = require('../src/codex-data.cjs');
const { AntigravityDataSource } = require('../src/antigravity-data.cjs');
const { ConversationReader } = require('../src/conversation-reader.cjs');
const { ActiveConversationDetector } = require('../src/active-conversation.cjs');
const { sanitize } = require('../src/settings.cjs');
const mcp = require('../plugins/antigravity-maid-widget/mcp.cjs');

test('MediaService formats app names, parses payloads, and communicates with worker', async () => {
  assert.equal(formatAppName('cloudmusic.exe'), '网易云音乐');
  assert.equal(formatAppName('QQMusic.exe'), 'QQ 音乐');
  assert.equal(formatAppName('Spotify.exe'), 'Spotify');
  assert.equal(formatAppName('MSEdge'), 'Edge');
  assert.equal(demoMedia().status, 'playing');

  const parsed = parseMediaPayload({
    available: true,
    status: 'Playing',
    title: 'Lo-Fi Beats',
    artist: 'Starcat',
    appId: 'cloudmusic.exe',
  });
  assert.equal(parsed.active, true);
  assert.equal(parsed.status, 'playing');
  assert.equal(parsed.appName, '网易云音乐');

  // Mock persistent PowerShell worker
  let playing = true;
  let track = 'Song A';
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.exitCode = null;
    child.killed = false;
    child.kill = () => { child.killed = true; child.exitCode = 0; };
    child.stdin.on('data', chunk => {
      const line = chunk.toString('utf8').trim();
      const sep = line.indexOf(':');
      const reqId = sep > 0 ? Number(line.slice(0, sep)) : null;
      const cmd = sep > 0 ? line.slice(sep + 1) : line;
      if (cmd === 'toggle') playing = !playing;
      if (cmd === 'next') track = 'Song B';
      const resp = {
        ...(Number.isInteger(reqId) ? { reqId } : {}),
        available: true,
        status: playing ? 'playing' : 'paused',
        title: track,
        artist: 'Artist',
        appId: 'Spotify.exe',
        ok: true,
      };
      child.stdout.write(JSON.stringify(resp) + '\n');
    });
    return child;
  };

  let enabled = true;
  const updates = [];
  const svc = new MediaService({
    platform: 'win32',
    spawn: fakeSpawn,
    isEnabled: () => enabled,
    onUpdate: m => updates.push(m),
  });

  const s1 = await svc.poll();
  assert.equal(s1.status, 'playing');
  assert.equal(s1.title, 'Song A');
  assert.equal(updates.length, 1);

  const toggled = await svc.control('toggle');
  assert.equal(toggled.ok, true);
  assert.equal(toggled.media.status, 'paused');

  const skipped = await svc.control('next');
  assert.equal(skipped.ok, true);
  assert.equal(skipped.media.title, 'Song B');

  enabled = false;
  const off = await svc.poll();
  assert.equal(off.active, false);
  assert.equal(off.status, 'stopped');
  svc.close();
});

test('CodexUsageReader incrementally tracks token deltas without double counting, detects live working, and merges simultaneously with Antigravity', async () => {
  const now = new Date('2026-12-03T08:00:00.000Z');
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-codex-home-'));
  const agHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-dual-home-'));
  const sessionDir = path.join(codexHome, 'sessions', '2026', '12', '03');
  fs.mkdirSync(sessionDir, { recursive: true });

  const codexId = '01a237b2-e0e1-7702-9e36-ab3b60454adf';
  const rolloutPath = path.join(sessionDir, `rollout-2026-12-03T07-55-00-${codexId}.jsonl`);
  fs.writeFileSync(path.join(codexHome, 'session_index.jsonl'), JSON.stringify({
    id: codexId,
    thread_name: 'Refactor Codex dual bridge',
    updated_at: '2026-12-03T07:59:00.000Z',
  }) + '\n');

  const codexLines = [
    { timestamp: '2026-12-03T07:55:00.000Z', type: 'session_meta', payload: { id: codexId, cwd: 'C:\\work\\codex-proj', originator: 'Codex Desktop', context_window: 258400 } },
    { timestamp: '2026-12-03T07:55:01.000Z', type: 'turn_context', payload: { model: 'gpt-6.2-astra', cwd: 'C:\\work\\codex-proj' } },
    { timestamp: '2026-12-03T07:55:02.000Z', type: 'event_msg', payload: { type: 'task_started' } },
    { timestamp: '2026-12-03T07:56:00.000Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 10000, cached_input_tokens: 6000, output_tokens: 500, total_tokens: 10500 }, last_token_usage: { input_tokens: 10000, cached_input_tokens: 6000, output_tokens: 500, total_tokens: 10500 }, model_context_window: 258400 } } },
    { timestamp: '2026-12-03T07:57:00.000Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 15000, cached_input_tokens: 9000, output_tokens: 800, total_tokens: 15800 }, last_token_usage: { input_tokens: 5000, cached_input_tokens: 3000, output_tokens: 300, total_tokens: 5300 }, model_context_window: 258400 } } },
    { timestamp: '2026-12-03T07:57:30.000Z', type: 'compacted', payload: {} },
    { timestamp: '2026-12-03T07:58:00.000Z', type: 'event_msg', payload: { type: 'task_complete' } },
    { timestamp: '2026-12-03T07:59:30.000Z', type: 'event_msg', payload: { type: 'task_started' } },
  ];
  fs.writeFileSync(rolloutPath, codexLines.map(x => JSON.stringify(x)).join('\n') + '\n');

  const reader = new CodexUsageReader({ codexHome, timeZone: 'UTC' });
  const cxSnap = await reader.read(now);
  assert.equal(cxSnap.connected, true);
  assert.equal(cxSnap.surface, 'Codex Desktop');
  assert.equal(cxSnap.today.tokens, 15800); // exact delta sum, NOT 10500 + 15800!
  assert.equal(cxSnap.today.turns, 2);
  assert.equal(cxSnap.lastTurn.tokens, 15800);
  assert.equal(cxSnap.working, true);
  assert.equal(cxSnap.latestModel, 'gpt-6.2-astra');

  // Seed an Antigravity transcript as well and verify simultaneous dual-agent merge!
  const agConvId = '11111111-2222-3333-4444-555555555555';
  const agLogs = path.join(agHome, 'brain', agConvId, '.system_generated', 'logs');
  fs.mkdirSync(agLogs, { recursive: true });
  fs.writeFileSync(path.join(agLogs, 'transcript.jsonl'), [
    JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: '2026-12-03T07:40:00.000Z', content: '<USER_REQUEST>\nAG task\n</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-03T07:41:00.000Z', model: 'gemini-4-neon-xhigh', input_tokens: 4000, cache_read_tokens: 1000, output_tokens: 200 }),
  ].join('\n') + '\n');

  let cfg = sanitize({ codexEnabled: true });
  const dual = new AntigravityDataSource({
    antigravityHome: agHome,
    codexHome,
    timeZone: 'UTC',
    now: () => now,
    getSettings: () => cfg,
  });
  const snap = await dual.read();
  assert.equal(snap.status, 'live');
  assert.equal(snap.agents.antigravity.connected, true);
  assert.equal(snap.agents.codex.connected, true);
  assert.equal(snap.today.source, 'dual');
  assert.equal(snap.today.tokens, 15800 + 5200);
  assert.equal(snap.today.turns, 3);
  assert.equal(snap.lastTurn.agent, 'codex');
  assert.ok(snap.observedModels.includes('gemini-4-neon-xhigh'));
  assert.ok(snap.observedModels.includes('gpt-6.2-astra'));

  // Disabling Codex keeps Antigravity connected cleanly
  cfg = sanitize({ codexEnabled: false });
  dual.invalidate();
  const agOnly = await dual.read();
  assert.equal(agOnly.agents.antigravity.connected, true);
  assert.equal(agOnly.agents.codex.connected, false);
  assert.equal(agOnly.today.tokens, 5200);
  dual.close();

  // Dual ConversationReader & ActiveConversationDetector inspect Codex threads seamlessly!
  const convReader = new ConversationReader({ antigravityHome: agHome, codexHome });
  const listed = await convReader.list();
  assert.equal(listed.status, 'ready');
  assert.equal(listed.threads.length, 2);
  const cxThread = listed.threads.find(item => item.id === `codex:${codexId}`);
  assert.ok(cxThread);
  assert.ok(cxThread.title.includes('[Codex]') && cxThread.title.includes('Refactor Codex dual bridge'));
  assert.equal(cxThread.workspaceLabel, 'codex-proj');

  const resolved = await convReader.resolveId(`codex:${codexId}`);
  assert.equal(resolved.status, 'ready');
  assert.equal(resolved.cwd, 'C:\\work\\codex-proj');
  const ctx = await convReader.readContext(resolved);
  assert.equal(ctx.status, 'ready');
  assert.equal(ctx.usedTokens, 5000);
  assert.equal(ctx.windowTokens, 258400);
  const comp = await convReader.readCompactions(resolved);
  assert.equal(comp.status, 'ready');
  assert.equal(comp.count, 1);

  const detector = new ActiveConversationDetector({ antigravityHome: agHome, codexHome });
  const active = await detector.resolve();
  assert.equal(active.status, 'ready');
  assert.ok(active.threadId === `codex:${codexId}` || active.threadId === agConvId);
});

test('installCodexMcp idempotently updates and removes managed MCP block while preserving existing config.toml', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-codex-mcp-'));
  const cfgPath = path.join(dir, 'config.toml');
  const original = 'model = "gpt-5-codex"\n\n[projects."C:\\\\demo"]\ntrust_level = "trusted"\n';
  fs.writeFileSync(cfgPath, original, 'utf8');

  assert.equal(codexMcpStatus({ codexHome: dir }).installed, false);
  const afterInstall = installCodexMcp({ codexHome: dir, mcpScriptPath: 'C:\\tools\\mcp.cjs' });
  assert.equal(afterInstall.installed, true);
  const text1 = fs.readFileSync(cfgPath, 'utf8');
  assert.ok(text1.includes('model = "gpt-5-codex"'));
  assert.ok(text1.includes('[mcp_servers.agent_assistant]'));
  assert.ok(text1.includes('C:\\\\tools\\\\mcp.cjs'));

  // Idempotent reinstall should not duplicate block
  installCodexMcp({ codexHome: dir, mcpScriptPath: 'C:\\tools\\mcp.cjs' });
  const text2 = fs.readFileSync(cfgPath, 'utf8');
  assert.equal((text2.match(/\[mcp_servers\.agent_assistant\]/g) || []).length, 1);

  // Clean removal restores original lines
  const afterRemove = installCodexMcp({ codexHome: dir, remove: true });
  assert.equal(afterRemove.installed, false);
  const text3 = fs.readFileSync(cfgPath, 'utf8');
  assert.ok(text3.includes('model = "gpt-5-codex"'));
  assert.ok(!text3.includes('agent_assistant'));
});

test('MCP exposes media command in play_with_maid and validates command enum', async () => {
  assert.ok(mcp.FUN_MODES.includes('media'));
  const bad = await mcp.dispatch({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'play_with_maid', arguments: { mode: 'media', command: 'rewind-10x' } },
  });
  assert.equal(bad.error.code, -32602);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mcp-media-'));
  const token = 'mediatoken_0123456789abcdef';
  const received = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ url: req.url, body: JSON.parse(body || '{}') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, command: 'next', media: demoMedia() }));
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
      params: { name: 'play_with_maid', arguments: { mode: 'media', command: 'next' } },
    });
    assert.equal(res.result.isError, undefined);
    assert.equal(received[0].url, '/fun');
    assert.equal(received[0].body.mode, 'media');
    assert.equal(received[0].body.command, 'next');
  } finally {
    if (prevHome === undefined) delete process.env.ANTIGRAVITY_MAID_HOME;
    else process.env.ANTIGRAVITY_MAID_HOME = prevHome;
    server.close();
  }
});
