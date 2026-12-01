'use strict';

// Installs, inspects, and uninstalls the official Antigravity CLI (`agy`)
// statusLine quota bridge in ~/.gemini/antigravity-cli/settings.json.
// Never overwrites unrelated settings keys; always writes atomically.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findAntigravityCli } = require('./antigravity-cli.cjs');

const BRIDGE_FILENAME = 'statusline-bridge.cjs';

function cliSettingsPath({ home = os.homedir(), env = process.env } = {}) {
  if (env.ANTIGRAVITY_CLI_SETTINGS && typeof env.ANTIGRAVITY_CLI_SETTINGS === 'string') {
    return path.resolve(env.ANTIGRAVITY_CLI_SETTINGS);
  }
  return path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
}

function defaultBridgeSource() {
  return path.join(__dirname, '..', 'plugins', 'antigravity-maid-widget', BRIDGE_FILENAME);
}

function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return { exists: false, data: {} };
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!text) return { exists: true, data: {} };
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Antigravity CLI settings.json 格式无效，未做修改。');
    }
    return { exists: true, data: parsed };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, data: {} };
    throw error;
  }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function isOurStatusLineCommand(cmd) {
  return typeof cmd === 'string' && cmd.toLowerCase().includes(BRIDGE_FILENAME);
}

function readSnapshotMeta(dataDir) {
  if (!dataDir) return null;
  try {
    const file = path.join(dataDir, 'quota-snapshot.json');
    const stat = fs.statSync(file);
    if (stat.size > 128 * 1024) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      source: typeof data?.source === 'string' ? data.source : 'external',
      exact: data?.exact === true || data?.source === 'agy-statusline',
      updatedAt: typeof data?.updatedAt === 'string' ? data.updatedAt : new Date(stat.mtimeMs).toISOString(),
      bucketCount: Array.isArray(data?.buckets) ? data.buckets.length : 0,
      activeModel: typeof data?.activeModel === 'string' ? data.activeModel : null,
    };
  } catch {
    return null;
  }
}

function statuslineStatus({ dataDir, home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  const cliPath = findAntigravityCli(undefined, { env, platform, home });
  const settingsFile = cliSettingsPath({ home, env });
  const bridgePath = dataDir ? path.join(dataDir, BRIDGE_FILENAME) : null;
  let configured = false;
  let enabled = false;
  let existingCommand = null;
  let settingsError = null;
  try {
    const { data } = readJsonSafe(settingsFile);
    const sl = data?.statusLine;
    if (sl && typeof sl === 'object') {
      existingCommand = typeof sl.command === 'string' ? sl.command : null;
      configured = isOurStatusLineCommand(existingCommand);
      enabled = configured && sl.enabled !== false;
    }
  } catch (error) {
    settingsError = error.message;
  }
  const bridgeInstalled = Boolean(bridgePath && fs.existsSync(bridgePath));
  const snapshot = readSnapshotMeta(dataDir);
  return {
    cliFound: Boolean(cliPath),
    cliPath: cliPath || null,
    settingsFile,
    bridgePath,
    bridgeInstalled,
    configured,
    enabled: enabled && bridgeInstalled,
    existingCommand,
    settingsError,
    snapshot,
  };
}

function installStatusline({ sourceBridge = defaultBridgeSource(), dataDir, home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  if (!dataDir) throw new Error('Missing dataDir for statusLine bridge.');
  if (!fs.existsSync(sourceBridge)) throw new Error('Missing statusline-bridge.cjs source file: ' + sourceBridge);

  fs.mkdirSync(dataDir, { recursive: true });
  const destBridge = path.join(dataDir, BRIDGE_FILENAME);
  // Read & write rather than fs.copyFileSync so reading from inside Electron app.asar always works cleanly!
  const scriptContent = fs.readFileSync(sourceBridge, 'utf8');
  fs.writeFileSync(destBridge, scriptContent, 'utf8');

  const settingsFile = cliSettingsPath({ home, env });
  const { data } = readJsonSafe(settingsFile);
  // `agy` splits `statusLine.command` by whitespace and passes args directly to exec.Command
  // without shell quote stripping, so wrapping paths in literal quotes breaks Node on Windows!
  const command = /\s/.test(destBridge) ? `node "${destBridge}"` : `node ${destBridge}`;
  const next = {
    ...data,
    statusLine: {
      type: 'command',
      command,
      enabled: true,
      stack_with_default: true,
    },
  };
  // Newer `agy` rejects legacy `"agentMode": "default"` and falls back to defaults,
  // which would silently disable our statusLine hook. Normalize to "" (documented default).
  if (next.agentMode === 'default') {
    next.agentMode = '';
  }
  writeJsonAtomic(settingsFile, next);
  return statuslineStatus({ dataDir, home, env, platform });
}

function uninstallStatusline({ dataDir, home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  const settingsFile = cliSettingsPath({ home, env });
  const { exists, data } = readJsonSafe(settingsFile);
  if (exists && data.statusLine && isOurStatusLineCommand(data.statusLine.command)) {
    const next = { ...data };
    delete next.statusLine;
    writeJsonAtomic(settingsFile, next);
  }
  return statuslineStatus({ dataDir, home, env, platform });
}

module.exports = {
  BRIDGE_FILENAME,
  cliSettingsPath,
  defaultBridgeSource,
  statuslineStatus,
  installStatusline,
  uninstallStatusline,
};
