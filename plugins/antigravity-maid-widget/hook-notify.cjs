'use strict';

// Antigravity lifecycle hook bridge for Antigravity Maid Widget.
// Reads camelCase hook payload from stdin, updates ~/.antigravity-maid-widget/hook-state.json
// with active conversation/workspace metadata (no prompt bodies or secrets), pings the running
// local widget on Stop so it bounces ("duang!"), and ALWAYS outputs {} to stdout.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const MAX_STDIN = 512 * 1024;
const MAX_CONVERSATIONS = 50;

function dataHome(env = process.env) {
  return env.ANTIGRAVITY_MAID_HOME || path.join(os.homedir(), '.antigravity-maid-widget');
}

function safeString(value, limit = 512) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit);
}

function updateHookState(payload, dir = dataHome()) {
  const file = path.join(dir, 'hook-state.json');
  let prev = { version: 1, conversations: {} };
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      prev = { version: 1, ...parsed, conversations: parsed.conversations && typeof parsed.conversations === 'object' ? { ...parsed.conversations } : {} };
    }
  } catch {}

  const nowIso = new Date().toISOString();
  const conversationId = safeString(payload?.conversationId, 200);
  const cwd = safeString(payload?.cwd, 1024);
  const workspacePaths = Array.isArray(payload?.workspacePaths)
    ? payload.workspacePaths.filter(p => typeof p === 'string' && p.trim()).map(p => safeString(p, 1024)).slice(0, 8)
    : [];
  const primaryWorkspace = cwd || workspacePaths[0] || '';
  const workspaceName = primaryWorkspace ? path.basename(primaryWorkspace.replace(/[\\/]+$/, '')) : '';
  const modelName = safeString(payload?.modelName, 160);
  const hookEventName = safeString(payload?.hookEventName, 64);

  const next = {
    version: 1,
    updatedAt: nowIso,
    lastEvent: hookEventName || prev.lastEvent || '',
    conversationId: conversationId || prev.conversationId || '',
    cwd: primaryWorkspace || prev.cwd || '',
    workspacePaths: workspacePaths.length ? workspacePaths : (prev.workspacePaths || []),
    workspaceName: workspaceName || prev.workspaceName || '',
    modelName: modelName || prev.modelName || '',
    lastStopAt: hookEventName === 'Stop' ? nowIso : (prev.lastStopAt || null),
    terminationReason: hookEventName === 'Stop' ? safeString(payload?.terminationReason, 64) : (prev.terminationReason || ''),
    conversations: prev.conversations || {},
  };

  if (conversationId) {
    next.conversations[conversationId] = {
      cwd: primaryWorkspace || next.conversations[conversationId]?.cwd || '',
      workspacePaths: workspacePaths.length ? workspacePaths : (next.conversations[conversationId]?.workspacePaths || []),
      modelName: modelName || next.conversations[conversationId]?.modelName || '',
      updatedAt: nowIso,
    };
    const entries = Object.entries(next.conversations)
      .sort((a, b) => String(b[1]?.updatedAt || '').localeCompare(String(a[1]?.updatedAt || '')))
      .slice(0, MAX_CONVERSATIONS);
    next.conversations = Object.fromEntries(entries);
  }

  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.hook-state-${process.pid}-${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch {}
  }
  return next;
}

function pingWidget(eventName, dir = dataHome()) {
  return new Promise(resolve => {
    let control;
    try {
      const raw = fs.readFileSync(path.join(dir, 'control.json'), 'utf8');
      control = JSON.parse(raw);
    } catch { resolve(false); return; }
    if (!Number.isInteger(control?.port) || typeof control?.token !== 'string') { resolve(false); return; }
    const body = JSON.stringify({ event: eventName });
    const req = http.request({
      hostname: '127.0.0.1',
      port: control.port,
      path: '/hook',
      method: 'POST',
      headers: {
        Authorization: `Bearer ${control.token}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 450,
    }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode === 200));
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.write(body);
    req.end();
  });
}

async function main() {
  let raw = '';
  try {
    for await (const chunk of process.stdin) {
      raw += chunk.toString('utf8');
      if (Buffer.byteLength(raw, 'utf8') > MAX_STDIN) break;
    }
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const dir = dataHome();
    updateHookState(payload, dir);
    const eventName = safeString(payload?.hookEventName, 64);
    if (eventName === 'Stop' || eventName === 'SessionStart') {
      await pingWidget(eventName, dir);
    }
  } catch {
    // Hooks must never break or block the Antigravity execution loop.
  }
  process.stdout.write('{}\n');
}

if (require.main === module) {
  void main();
}

module.exports = { dataHome, updateHookState, pingWidget };
