'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ConversationReader, extractTitleFromUserContent } = require('../src/conversation-reader.cjs');
const { ActiveConversationDetector } = require('../src/active-conversation.cjs');
const { updateHookState } = require('../plugins/antigravity-maid-widget/hook-notify.cjs');
const { dispatch, safeValue } = require('../plugins/antigravity-maid-widget/mcp.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('extractTitleFromUserContent unwraps <USER_REQUEST> cleanly', () => {
  assert.equal(extractTitleFromUserContent('<USER_REQUEST>\n  制作一个 Antigravity 女仆  \n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>'), '制作一个 Antigravity 女仆');
  assert.equal(extractTitleFromUserContent('Plain prompt line'), 'Plain prompt line');
});

test('ConversationReader, ActiveConversationDetector, and hook-notify work together', async () => {
  const agHome = makeTempDir('ag-conv-home-');
  const dataDir = makeTempDir('ag-conv-data-');
  const convId = '1b6a8d32-4b7d-4c99-a22f-eb8d5d2c28d1';
  const logsDir = path.join(agHome, 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), [
    JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-01T03:41:50Z', content: '<USER_REQUEST>\n帮我做星喵挂件\n</USER_REQUEST>' }),
    JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T03:42:00Z', model: 'gemini-4-neon-xhigh', input_tokens: 10000, cache_read_tokens: 140000, output_tokens: 1200 }),
    JSON.stringify({ step_index: 2, source: 'SYSTEM', type: 'CONTEXT_COMPACTION', status: 'DONE', created_at: '2026-12-01T03:43:00Z' }),
  ].join('\n') + '\n');

  updateHookState({
    conversationId: convId,
    cwd: 'C:\\projects\\demo-repo',
    workspacePaths: ['C:\\projects\\demo-repo'],
    modelName: 'gemini-4-neon-xhigh',
    hookEventName: 'Stop',
    terminationReason: 'NO_TOOL_CALL',
  }, dataDir);

  const detector = new ActiveConversationDetector({ antigravityHome: agHome, dataDir });
  const active = await detector.resolve();
  assert.equal(active.status, 'ready');
  assert.equal(active.threadId, convId);
  assert.equal(active.source, 'antigravity-hook');

  const reader = new ConversationReader({ antigravityHome: agHome, dataDir });
  const list = await reader.list();
  assert.equal(list.status, 'ready');
  assert.equal(list.threads.length, 1);
  assert.equal(list.threads[0].title, '帮我做星喵挂件');
  assert.equal(list.threads[0].workspaceLabel, 'demo-repo');

  const resolved = await reader.resolveId(convId);
  assert.equal(resolved.status, 'ready');
  const ctx = await reader.readContext(resolved);
  assert.equal(ctx.status, 'ready');
  assert.equal(ctx.usedTokens, 150000);
  assert.equal(ctx.windowTokens, 1_000_000);
  assert.equal(ctx.percent, 15);

  const comp = await reader.readCompactions(resolved);
  assert.equal(comp.status, 'ready');
  assert.equal(comp.count, 1);
});

test('MCP server protocol responds cleanly and redacts secrets / custom labels', async () => {
  const init = await dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.serverInfo.name, 'antigravity-maid-widget');

  const tools = await dispatch({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(tools.result.tools.map(t => t.name), ['get_widget_status', 'control_widget', 'play_with_maid']);

  const scrubbed = safeValue({
    activeCharacterId: 'starcat-fragile',
    characterName: 'Private Filename',
    token: 'secret-token',
    today: { tokens: 1234 },
  });
  assert.equal(scrubbed.characterName, '星喵-脆皮');
  assert.equal(safeValue({ activeCharacterId: 'silver-dragon-maid', characterName: 'Custom' }).characterName, '银龙女仆');
  assert.equal('token' in scrubbed, false);
  assert.equal(scrubbed.today.tokens, 1234);
});

test('ChatService lists and configures a Gemini API model without probing agy', async () => {
  const { ChatService } = require('../src/chat-service.cjs');
  const dataDir = makeTempDir('ag-chat-models-');
  let saved = { chatModel: 'gemini-4-neon-xhigh', chatReasoningEffort: 'medium', chatApiKey: 'test-key' };
  const service = new ChatService({
    dataDir,
    autoConnect: false,
    getSettings: () => saved,
    getObservedModels: () => ['gemini-4-neon-xhigh', 'gemini-custom-test'],
    updateSettings: patch => { saved = { ...saved, ...patch }; },
  });
  const catalog = await service.listModels();
  assert.ok(Array.isArray(catalog.models) && catalog.models.length >= 6);
  assert.ok(catalog.models.some(m => m.id === 'gemini-custom-test'));
  assert.ok(catalog.models.some(m => m.id === 'gemini-2.5-pro'));
  const configured = await service.configure({ model: 'gemini-2.5-pro', reasoningEffort: 'high' });
  assert.equal(configured.model, 'gemini-2.5-pro');
  assert.equal(configured.reasoningEffort, 'high');
  assert.equal(saved.chatModel, 'gemini-2.5-pro');
  assert.equal(saved.chatReasoningEffort, 'high');
  service.close();
});

test('agy offers its own catalog and keeps the CLI default when the list is unavailable', async () => {
  const { discoverAntigravityModels, parseCliModelsOutput } = require('../src/chat-antigravity.cjs');
  const backend = { mode: 'agy-cli', cliPath: 'agy' };
  const options = { backend, observedModels: ['old-model', 'gemini-2.5-pro'] };
  const listCliModels = async () => parseCliModelsOutput('Fetching available models...\ncustom-chat\tCustom Chat\ngemini-4-neon-high\tGemini 4 Neon (High)');
  const listed = await discoverAntigravityModels({ ...options, listCliModels });
  assert.deepEqual(listed.models.map(item => item.id), ['agy-default', 'custom-chat', 'agy-family/gemini-4-neon']);
  assert.equal(listed.models[2].displayName, 'Gemini 4 Neon');
  assert.deepEqual(listed.models[2].reasoningEfforts, ['high']);
  assert.equal(listed.models[2].variants.high, 'gemini-4-neon-high');
  const offline = await discoverAntigravityModels({ ...options, listCliModels: async () => [] });
  assert.deepEqual(offline.models.map(item => item.id), ['agy-default']);
});

test('auto follows either desktop, prefers Codex when both are open and respects disabled Codex', () => {
  const { automaticModel } = require('../src/chat-antigravity.cjs');
  const both = { cliPath: 'agy', codexCliPath: 'codex' };
  const agy = { path: 'Antigravity.exe' }, codex = { path: 'ChatGPT.exe' };
  assert.equal(automaticModel(both, [agy]), 'agy-default');
  assert.equal(automaticModel(both, [codex]), 'codex/default');
  assert.equal(automaticModel(both, [agy, codex]), 'codex/default');
  assert.equal(automaticModel({ cliPath: 'agy' }, [codex]), 'agy-default');
});
