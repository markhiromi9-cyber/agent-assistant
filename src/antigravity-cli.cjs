'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function environmentValue(env, key, platform = process.platform) {
  if (!env || typeof env !== 'object') return '';
  if (Object.hasOwn(env, key) && typeof env[key] === 'string') return env[key];
  if (platform === 'win32') {
    const upper = key.toUpperCase();
    for (const [k, v] of Object.entries(env)) {
      if (k.toUpperCase() === upper && typeof v === 'string') return v;
    }
  }
  return '';
}

function isExecutableFile(file, fsApi = fs) {
  try {
    return fsApi.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findAntigravityCli(explicitPath, { env = process.env, platform = process.platform, home = os.homedir(), fsApi = fs, excludedPaths = null } = {}) {
  const candidates = [];
  const configured = explicitPath || environmentValue(env, 'ANTIGRAVITY_MAID_CLI_PATH', platform) || environmentValue(env, 'AGY_PATH', platform);
  if (configured) candidates.push(configured);

  const pathEnv = environmentValue(env, 'PATH', platform);
  const dirs = pathEnv ? pathEnv.split(platform === 'win32' ? ';' : ':').filter(Boolean) : [];
  const names = platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy.bat'] : ['agy'];
  for (const dir of dirs) {
    for (const name of names) candidates.push(path.join(dir, name));
  }

  if (platform === 'win32') {
    const local = environmentValue(env, 'LOCALAPPDATA', platform) || path.join(home, 'AppData', 'Local');
    candidates.push(
      path.join(local, 'agy', 'bin', 'agy.exe'),
      path.join(local, 'agy', 'bin', 'agy.cmd'),
      path.join(home, '.antigravity', 'bin', 'agy.exe'),
      path.join(home, '.antigravity', 'bin', 'agy.cmd'),
      path.join(local, 'antigravity', 'bin', 'agy.exe'),
      path.join(local, 'antigravity', 'bin', 'agy.cmd'),
      path.join(local, 'Programs', 'Antigravity', 'bin', 'agy.exe'),
      path.join(local, 'Programs', 'Antigravity', 'bin', 'agy.cmd'),
      path.join(local, 'Programs', 'Antigravity', 'agy.exe'),
      path.join(home, '.local', 'bin', 'agy.exe'),
      path.join(home, '.gemini', 'antigravity-cli', 'bin', 'agy.exe'),
      path.join(home, '.gemini', 'antigravity', 'bin', 'agy.exe'),
    );
  } else {
    candidates.push(
      path.join(home, '.antigravity', 'bin', 'agy'),
      '/usr/local/bin/agy',
      '/opt/homebrew/bin/agy',
      path.join(home, '.local', 'bin', 'agy'),
      path.join(home, '.gemini', 'antigravity-cli', 'bin', 'agy'),
    );
  }

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate && !candidate.includes('\0') && isExecutableFile(candidate, fsApi)) {
      const resolved = path.resolve(candidate);
      if (excludedPaths && excludedPaths.has(resolved)) continue;
      return resolved;
    }
  }
  return null;
}

function findAntigravityCandidate(explicitPath, options = {}) {
  const found = findAntigravityCli(explicitPath, options);
  if (!found) {
    throw Object.assign(new Error('未找到 Antigravity CLI (agy)'), { code: 'CLI_MISSING' });
  }
  return found;
}

async function resolveAntigravityExecutable(explicitPath, options = {}) {
  if (typeof options.find === 'function') {
    return options.find(explicitPath, options);
  }
  return findAntigravityCandidate(explicitPath, options);
}

function cliInvocation(executable, args = [], { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const comspec = environmentValue(env, 'ComSpec', platform) || 'cmd.exe';
    return { file: comspec, args: ['/d', '/s', '/c', executable, ...args], windowsVerbatimArguments: false };
  }
  return { file: executable, args, windowsVerbatimArguments: false };
}

module.exports = {
  environmentValue,
  findAntigravityCli,
  findAntigravityCandidate,
  resolveAntigravityExecutable,
  cliInvocation,
  antigravityCommandInvocation: cliInvocation,
};
