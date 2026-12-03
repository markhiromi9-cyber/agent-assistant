'use strict';
module.exports = function demo() {
  const now = Date.now();
  return {
    status: 'demo',
    updatedAt: new Date(now).toISOString(),
    account: { planType: '演示', authMode: 'demo' },
    activeModel: 'gemini-4-neon-xhigh',
    buckets: [{
      id: 'demo',
      name: '演示窗口',
      primary: { usedPercent: 18, remainingPercent: 82, windowDurationMins: 300, resetsAt: Math.floor(now / 1000) + 5209 },
      secondary: { usedPercent: 36, remainingPercent: 64, windowDurationMins: 10080, resetsAt: Math.floor(now / 1000) + 214449 },
      credits: null,
    }],
    today: { tokens: 128460, turns: 12, source: 'local', scope: 'device', date: new Date().toLocaleDateString('sv-SE'), complete: true },
    weekly: { tokens: 1268450, turns: 97, source: 'local', scope: 'device', ...require('./antigravity-data.cjs').weekRange(new Date(now)), complete: true },
    lastTurn: { tokens: 8420, scope: 'device', model: 'gemini-4-neon-xhigh', timestamp: new Date(now - 90000).toISOString() },
    agents: {
      antigravity: { connected: true, surface: 'Antigravity 2.0', todayTokens: 84200, todayTurns: 8, lastModel: 'gemini-4-neon-xhigh', transcriptCount: 4 },
      codex: { enabled: true, connected: true, homeExists: true, codexHome: '~/.codex', surface: 'Codex Desktop', todayTokens: 44260, todayTurns: 4, lastModel: 'gpt-5-codex', sessionCount: 6, working: false },
    },
  };
};
