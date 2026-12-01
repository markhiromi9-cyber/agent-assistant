'use strict';

// Quick CLI diagnostic for local Antigravity telemetry & active conversation detection.
const path = require('node:path');
const os = require('node:os');
const { AntigravityDataSource } = require('../src/antigravity-data.cjs');
const { ConversationReader } = require('../src/conversation-reader.cjs');
const { ActiveConversationDetector } = require('../src/active-conversation.cjs');

(async () => {
  const dataDir = process.env.ANTIGRAVITY_MAID_HOME || path.join(os.homedir(), '.antigravity-maid-widget');
  const source = new AntigravityDataSource({ dataDir });
  const snapshot = await source.read();
  const reader = new ConversationReader({ dataDir });
  const detector = new ActiveConversationDetector({ dataDir });
  const active = await detector.resolve();
  const list = await reader.list();
  let context = null;
  if (active.status === 'ready') {
    const resolved = await reader.resolveId(active.threadId);
    if (resolved.status === 'ready') context = await reader.readContext(resolved);
  }
  console.log(JSON.stringify({ snapshot, active, recentCount: list.threads?.length || 0, context }, null, 2));
  source.close();
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
