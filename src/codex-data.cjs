'use strict';

// Read-only local OpenAI Codex session telemetry, conversation inspector,
// live activity detector, and optional Codex MCP config helper.
// Reads ONLY documented local session files under ~/.codex/sessions/**/*.jsonl
// and ~/.codex/session_index.jsonl. Never reads ~/.codex/auth.json or secrets.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');

const MAX_LINE = 4 * 1024 * 1024;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const WORKING_STALE_MS = 3 * 60 * 1000;
const MCP_BLOCK_START = '# >>> agent-assistant-mcp >>>';
const MCP_BLOCK_END = '# <<< agent-assistant-mcp <<<';
const dateFormatters = new Map();

const tokenNumber = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const textOrNull = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 160 ? value.trim() : null;

function dateKey(value, timeZone) {
  const date = value instanceof Date ? value : new Date(value);
  const key = timeZone || '';
  let formatter = dateFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric', month: '2-digit', day: '2-digit', ...(timeZone ? { timeZone } : {}),
    });
    dateFormatters.set(key, formatter);
  }
  return formatter.format(date);
}

function weekRange(now, timeZone) {
  const endDate = dateKey(now, timeZone);
  const parsed = new Date(`${endDate}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() - (parsed.getUTCDay() + 6) % 7);
  return { startDate: parsed.toISOString().slice(0, 10), endDate };
}

function resolveCodexHome({ codexHome = '', env = process.env, home = os.homedir() } = {}) {
  const custom = typeof codexHome === 'string' && codexHome.trim() ? codexHome.trim() : '';
  if (custom) {
    if (custom.startsWith('~')) return path.resolve(home, custom.slice(1).replace(/^[\\/]+/, ''));
    return path.resolve(custom);
  }
  if (typeof env.CODEX_HOME === 'string' && env.CODEX_HOME.trim()) {
    return path.resolve(env.CODEX_HOME.trim());
  }
  return path.join(home, '.codex');
}

let desktopCliCache;
function packagedCodexCli() {
  if (desktopCliCache && Date.now() < desktopCliCache.expires) return desktopCliCache.path;
  let file = '';
  try {
    const location = require('node:child_process').execFileSync(require('./windows-system.cjs').powershellExecutable(process.env),
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation'],
      { windowsHide: true, encoding: 'utf8', timeout: 5000 }).trim();
    if (location) file = path.join(location, 'app', 'resources', 'codex.exe');
  } catch {}
  desktopCliCache = { path: file, expires: Date.now() + 300000 };
  return file;
}
function findCodexCli({ codexHome = '', env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const dir = resolveCodexHome({ codexHome, env, home });
  const exeName = platform === 'win32' ? 'codex.exe' : 'codex';
  const candidates = [
    env.CODEX_APP_RUNTIME_CLI_PATH,
    ...(platform === 'win32'
      ? [
          packagedCodexCli(),
        ]
      : ['/usr/local/bin/codex', '/opt/homebrew/bin/codex']),
  ];
  const pathEnv = String(env.PATH || env.Path || '');
  for (const part of pathEnv.split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(part, exeName));
    if (platform === 'win32') candidates.push(path.join(part, 'codex.cmd'));
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  const bundled = path.join(dir, 'plugins', '.plugin-appserver', exeName);
  try { if (fs.statSync(bundled).isFile()) return bundled; } catch {}
  return null;
}

function readCodexSessionIndex(codexHome) {
  const map = new Map();
  if (!codexHome) return map;
  const idxPath = path.join(codexHome, 'session_index.jsonl');
  try {
    const stat = fs.statSync(idxPath);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return map;
    const raw = fs.readFileSync(idxPath, 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (typeof entry?.id === 'string' && entry.id) {
          map.set(entry.id, {
            id: entry.id,
            title: typeof entry.thread_name === 'string' ? entry.thread_name.trim().slice(0, 160) : '',
            updatedAt: typeof entry.updated_at === 'string' ? entry.updated_at : '',
          });
        }
      } catch {}
    }
  } catch {}
  return map;
}

function extractRolloutId(filename) {
  const base = path.basename(filename, '.jsonl');
  const match = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(base);
  return match ? match[1] : base.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
}

async function discoverCodexRollouts(codexHome, { maxAgeDays = 14, filesystem = fsp } = {}) {
  const sessionsDir = path.join(codexHome, 'sessions');
  const found = [];
  const cutoffMs = Date.now() - maxAgeDays * 86400000;

  async function walk(dir, depth) {
    if (depth > 4) return;
    let entries;
    try { entries = await filesystem.readdir(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const stat = await filesystem.stat(full);
          if (stat.isFile() && stat.mtimeMs >= cutoffMs) {
            found.push({
              filename: full,
              id: extractRolloutId(full),
              stat,
              mtimeMs: stat.mtimeMs,
              size: stat.size,
            });
          }
        } catch {}
      }
    }
  }

  await walk(sessionsDir, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found;
}

// Incremental Codex rollout reader: tracks byte offset per session file and computes
// exact token deltas from Codex's cumulative total_token_usage counters (never double-counting!).
class CodexUsageReader {
  constructor({ codexHome = '', env = process.env, home = os.homedir(), timeZone } = {}) {
    this.codexHome = resolveCodexHome({ codexHome, env, home });
    this.env = env;
    this.home = home;
    this.timeZone = timeZone;
    this.files = new Map();
    this.inflight = null;
  }

  setCodexHome(nextHome) {
    const resolved = resolveCodexHome({ codexHome: nextHome, env: this.env, home: this.home });
    if (resolved !== this.codexHome) {
      this.codexHome = resolved;
      this.files.clear();
    }
  }

  read(now = new Date()) {
    if (this.inflight) return this.inflight;
    const inflight = this.readSnapshot(now).finally(() => { if (this.inflight === inflight) this.inflight = null; });
    this.inflight = inflight;
    return inflight;
  }

  async readSnapshot(now) {
    const nowDate = now instanceof Date ? now : new Date(now);
    const nowMs = nowDate.getTime();
    const today = dateKey(nowDate, this.timeZone);
    const range = weekRange(nowDate, this.timeZone);
    const fiveHourCutoff = nowMs - FIVE_HOURS_MS;

    const homeExists = fs.existsSync(this.codexHome);
    const discovered = homeExists ? await discoverCodexRollouts(this.codexHome, { maxAgeDays: 14 }) : [];
    const existing = new Set(discovered.map(item => item.filename));
    for (const filename of this.files.keys()) {
      if (!existing.has(filename)) this.files.delete(filename);
    }

    for (let start = 0; start < discovered.length; start += 12) {
      await Promise.all(discovered.slice(start, start + 12).map(async item => {
        const { filename, id, stat } = item;
        let state = this.files.get(filename);
        if (state && state.offset === stat.size && state.mtimeMs === stat.mtimeMs) return;
        if (!state || stat.size < state.offset || (state.offset === stat.size && state.mtimeMs !== stat.mtimeMs)) {
          state = {
            id,
            offset: 0,
            carry: '',
            decoder: new StringDecoder('utf8'),
            days: new Map(),
            recentEvents: [],
            prevTotalTokens: 0,
            prevInputTokens: 0,
            prevCachedTokens: 0,
            prevOutputTokens: 0,
            turnStartTotal: 0,
            latestModel: null,
            latestOriginator: 'Codex',
            latestCwd: '',
            latestEventMs: 0,
            taskActive: false,
            taskStartedMs: 0,
            lastTurn: null,
            complete: true,
          };
          this.files.set(filename, state);
        }
        try {
          await this.readFile(filename, state, stat.size);
          state.mtimeMs = stat.mtimeMs;
        } catch {
          state.complete = false;
        }
      }));
    }

    let tokens = 0, turns = 0, observed = false, complete = true;
    let weeklyTokens = 0, weeklyTurns = 0, weeklyObserved = false, weeklyComplete = true;
    let lastTurn = null;
    let latestModel = null;
    let latestEventMs = 0;
    let activeSurface = 'Codex';
    let working = false;
    let workingCwd = '';
    const modelLastSeen = new Map();
    const events = [];
    const weekCutoffMs = nowMs - 8 * 86400000;

    for (const state of this.files.values()) {
      if (state.recentEvents.length > 0 && state.recentEvents[0].ts < weekCutoffMs) {
        state.recentEvents = state.recentEvents.filter(ev => ev.ts >= weekCutoffMs);
      }
      if (state.latestEventMs > latestEventMs) {
        latestEventMs = state.latestEventMs;
        if (state.latestModel) latestModel = state.latestModel;
        if (state.latestOriginator) activeSurface = state.latestOriginator;
      }
      if (state.taskActive && (nowMs - Math.max(state.taskStartedMs, state.mtimeMs || 0)) <= WORKING_STALE_MS) {
        working = true;
        if (state.latestCwd) workingCwd = state.latestCwd;
      }

      const day = state.days.get(today);
      if (day) {
        tokens += day.tokens;
        turns += day.turns;
        observed = true;
        complete &&= state.complete;
      }
      for (const [key, activity] of state.days) {
        if (key < range.startDate || key > range.endDate) continue;
        weeklyTokens += activity.tokens;
        weeklyTurns += activity.turns;
        weeklyObserved = true;
      }
      weeklyComplete &&= state.complete;

      for (const ev of state.recentEvents) {
        if (ev.model) {
          const prev = modelLastSeen.get(ev.model) || 0;
          if (ev.ts > prev) modelLastSeen.set(ev.model, ev.ts);
        }
        if (ev.ts >= weekCutoffMs && ev.ts <= nowMs + 60000) events.push(ev);
      }
      if (state.lastTurn && (!lastTurn || state.lastTurn.timestamp > lastTurn.timestamp)) {
        lastTurn = state.lastTurn;
      }
    }

    const fiveHourTokens = events
      .filter(ev => ev.ts >= fiveHourCutoff && ev.ts <= nowMs + 60000)
      .reduce((sum, ev) => sum + ev.tokens, 0);

    const observedModels = [...modelLastSeen.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([model]) => model);

    return {
      connected: homeExists && discovered.length > 0,
      homeExists,
      codexHome: this.codexHome,
      surface: activeSurface,
      sessionCount: discovered.length,
      working,
      workingCwd,
      today: observed ? { tokens, turns, source: 'codex', scope: 'device', date: today, complete } : null,
      weekly: weeklyObserved ? { tokens: weeklyTokens, turns: weeklyTurns, source: 'codex', scope: 'device', ...range, complete: weeklyComplete } : null,
      lastTurn: lastTurn ? { ...lastTurn, agent: 'codex', scope: 'device' } : null,
      fiveHourTokens,
      latestModel,
      observedModels,
      events,
    };
  }

  async readFile(filename, state, end) {
    if (state.offset >= end) return;
    const stream = fs.createReadStream(filename, { start: state.offset, end: end - 1, highWaterMark: 64 * 1024 });
    for await (const chunk of stream) {
      state.offset += chunk.length;
      state.carry += state.decoder.write(chunk);
      let newline;
      while ((newline = state.carry.indexOf('\n')) >= 0) {
        const line = state.carry.slice(0, newline);
        state.carry = state.carry.slice(newline + 1);
        this.consumeLine(state, line);
      }
      if (state.carry.length > MAX_LINE) {
        state.carry = '';
        state.complete = false;
      }
    }
  }

  consumeLine(state, line) {
    if (!line || (
      !line.includes('"session_meta"') &&
      !line.includes('"turn_context"') &&
      !line.includes('"token_count"') &&
      !line.includes('"task_started"') &&
      !line.includes('"task_complete"') &&
      !line.includes('"turn_aborted"')
    )) return;

    let entry;
    try { entry = JSON.parse(line); }
    catch { state.complete = false; return; }
    if (!entry || typeof entry !== 'object') return;

    const ts = Date.parse(entry.timestamp || entry.payload?.timestamp);
    const validTs = Number.isFinite(ts) ? ts : null;
    if (validTs && validTs > state.latestEventMs) state.latestEventMs = validTs;

    if (entry.type === 'session_meta') {
      const p = entry.payload || {};
      if (textOrNull(p.originator)) state.latestOriginator = textOrNull(p.originator);
      if (typeof p.cwd === 'string' && p.cwd.trim()) state.latestCwd = p.cwd.trim();
      return;
    }

    if (entry.type === 'turn_context') {
      const p = entry.payload || {};
      if (textOrNull(p.model)) state.latestModel = textOrNull(p.model);
      if (typeof p.cwd === 'string' && p.cwd.trim()) state.latestCwd = p.cwd.trim();
      return;
    }

    if (entry.type !== 'event_msg' || !entry.payload) return;
    const p = entry.payload;
    const dayKey = validTs ? dateKey(validTs, this.timeZone) : null;
    const ensureDay = () => {
      if (!dayKey) return null;
      let d = state.days.get(dayKey);
      if (!d) { d = { tokens: 0, turns: 0 }; state.days.set(dayKey, d); }
      return d;
    };

    if (p.type === 'task_started') {
      state.taskActive = true;
      state.taskStartedMs = validTs || Date.now();
      state.turnStartTotal = state.prevTotalTokens;
      const day = ensureDay();
      if (day) day.turns += 1;
      return;
    }

    if (p.type === 'turn_aborted') {
      state.taskActive = false;
      return;
    }

    if (p.type === 'task_complete') {
      state.taskActive = false;
      if (validTs) {
        const turnDelta = Math.max(0, state.prevTotalTokens - state.turnStartTotal);
        state.lastTurn = {
          tokens: turnDelta,
          model: state.latestModel,
          timestamp: new Date(validTs).toISOString(),
        };
      }
      return;
    }

    if (p.type === 'token_count' && p.info && typeof p.info === 'object') {
      const total = p.info.total_token_usage || null;
      const last = p.info.last_token_usage || null;
      let deltaTokens = 0;
      let deltaInput = 0;
      let deltaCached = 0;
      let deltaOutput = 0;

      if (total && tokenNumber(total.total_tokens) !== null) {
        const tot = total.total_tokens;
        const inp = tokenNumber(total.input_tokens) ?? 0;
        const cached = tokenNumber(total.cached_input_tokens) ?? 0;
        const out = tokenNumber(total.output_tokens) ?? 0;
        if (tot > state.prevTotalTokens) {
          deltaTokens = tot - state.prevTotalTokens;
          deltaInput = Math.max(0, inp - state.prevInputTokens);
          deltaCached = Math.max(0, cached - state.prevCachedTokens);
          deltaOutput = Math.max(0, out - state.prevOutputTokens);
        }
        if (tot >= state.prevTotalTokens) {
          state.prevTotalTokens = tot;
          state.prevInputTokens = inp;
          state.prevCachedTokens = cached;
          state.prevOutputTokens = out;
        }
      } else if (last && tokenNumber(last.total_tokens) !== null && last.total_tokens > 0) {
        deltaTokens = last.total_tokens;
        deltaInput = tokenNumber(last.input_tokens) ?? 0;
        deltaCached = tokenNumber(last.cached_input_tokens) ?? 0;
        deltaOutput = tokenNumber(last.output_tokens) ?? 0;
        state.prevTotalTokens += deltaTokens;
      }

      if (deltaTokens > 0 && validTs) {
        const day = ensureDay();
        if (day) day.tokens += deltaTokens;
        const uncached = Math.max(0, deltaInput - deltaCached);
        const weightedTokens = uncached + Math.round(deltaCached * 0.1) + deltaOutput * 4;
        state.recentEvents.push({
          ts: validTs,
          tokens: deltaTokens,
          weightedTokens,
          pool: 'partner',
          model: state.latestModel || 'codex',
        });
      }
    }
  }
}

function tomlEscape(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function codexMcpStatus({ codexHome = '', env = process.env, home = os.homedir() } = {}) {
  const dir = resolveCodexHome({ codexHome, env, home });
  const configPath = path.join(dir, 'config.toml');
  if (!fs.existsSync(dir)) {
    return { homeExists: false, installed: false, configPath, codexHome: dir, cliAvailable: Boolean(findCodexCli({ codexHome: dir, env, home })) };
  }
  let installed = false;
  try {
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, 'utf8');
      installed = content.includes(MCP_BLOCK_START) || /\[mcp_servers\.agent_assistant\]/i.test(content);
    }
  } catch {}
  return {
    homeExists: true,
    installed,
    configPath,
    codexHome: dir,
    cliAvailable: Boolean(findCodexCli({ codexHome: dir, env, home })),
  };
}

function installCodexMcp({ codexHome = '', mcpScriptPath, remove = false, env = process.env, home = os.homedir() } = {}) {
  const dir = resolveCodexHome({ codexHome, env, home });
  const configPath = path.join(dir, 'config.toml');
  fs.mkdirSync(dir, { recursive: true });
  let existing = '';
  try {
    if (fs.existsSync(configPath)) existing = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    throw Object.assign(new Error('无法读取 Codex config.toml，请检查文件权限。'), { cause: err });
  }

  // Strip any existing managed block cleanly
  const blockRe = new RegExp(`\\r?\\n?${MCP_BLOCK_START}[\\s\\S]*?${MCP_BLOCK_END}\\r?\\n?`, 'g');
  let cleaned = existing.replace(blockRe, '\n').replace(/\n{3,}/g, '\n\n');
  if (cleaned.trim() === '') cleaned = '';

  let next = cleaned;
  if (!remove) {
    if (!mcpScriptPath || typeof mcpScriptPath !== 'string') {
      throw new Error('缺少 MCP 脚本路径。');
    }
    const block = [
      MCP_BLOCK_START,
      '[mcp_servers.agent_assistant]',
      'command = "node"',
      `args = ["${tomlEscape(path.resolve(mcpScriptPath))}"]`,
      MCP_BLOCK_END,
    ].join('\n');
    next = cleaned.trimEnd() ? `${cleaned.trimEnd()}\n\n${block}\n` : `${block}\n`;
  } else if (next.trimEnd()) {
    next = `${next.trimEnd()}\n`;
  }

  const tmp = `${configPath}.agent-assistant.tmp`;
  fs.writeFileSync(tmp, next, 'utf8');
  fs.renameSync(tmp, configPath);
  return codexMcpStatus({ codexHome: dir, env, home });
}

module.exports = {
  CodexUsageReader,
  resolveCodexHome,
  findCodexCli,
  readCodexSessionIndex,
  discoverCodexRollouts,
  extractRolloutId,
  codexMcpStatus,
  installCodexMcp,
  MCP_BLOCK_START,
  MCP_BLOCK_END,
};
