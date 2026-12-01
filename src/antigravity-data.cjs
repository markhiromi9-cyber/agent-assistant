'use strict';

// Read-only local Antigravity telemetry & usage reader.
// Reads ONLY documented local Antigravity transcript logs under
// ~/.gemini/antigravity*/brain/<id>/.system_generated/logs/transcript.jsonl
// and optional hook state written by the bundled Antigravity plugin.
// Never reads credentials, never probes undocumented local services.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { createHash } = require('node:crypto');

const MAX_LINE = 4 * 1024 * 1024;
const DEFAULT_TAIL_BYTES = Number.POSITIVE_INFINITY;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const DEFAULT_FIVE_HOUR_BUDGET = 10_000_000;
const DEFAULT_WEEKLY_BUDGET = 50_000_000;
const dateFormatters = new Map();

const numberOrNull = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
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

function calendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? parsed : null;
}

function weekRange(now, timeZone) {
  const endDate = dateKey(now, timeZone);
  const monday = calendarDate(endDate);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return { startDate: monday.toISOString().slice(0, 10), endDate };
}

function nextMondayUnixSeconds(now) {
  const d = new Date(now);
  const day = d.getDay(); // 0=Sun, 1=Mon, ...
  const daysUntilMonday = day === 0 ? 1 : 8 - day;
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate() + daysUntilMonday, 0, 0, 0, 0);
  return Math.floor(target.getTime() / 1000);
}

function safeSum(left, right) {
  return tokenNumber(left) !== null && tokenNumber(right) !== null && Number.isSafeInteger(left + right) ? left + right : null;
}

function defaultAntigravityRoots({ env = process.env, home = os.homedir() } = {}) {
  const roots = [];
  if (env.ANTIGRAVITY_HOME && typeof env.ANTIGRAVITY_HOME === 'string') {
    roots.push({ surface: 'Antigravity', dir: path.resolve(env.ANTIGRAVITY_HOME) });
  }
  const geminiRoot = path.join(home, '.gemini');
  roots.push(
    { surface: 'Antigravity 2.0', dir: path.join(geminiRoot, 'antigravity') },
    { surface: 'Antigravity IDE', dir: path.join(geminiRoot, 'antigravity-ide') },
    { surface: 'Antigravity CLI', dir: path.join(geminiRoot, 'antigravity-cli') },
  );
  const seen = new Set();
  return roots.filter(item => {
    const key = process.platform === 'win32' ? item.dir.toLowerCase() : item.dir;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function modelPoolFor(modelName) {
  if (typeof modelName !== 'string' || !modelName.trim()) return 'gemini';
  const lower = modelName.toLowerCase();
  if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus') || lower.includes('gpt') || lower.includes('o1') || lower.includes('o3')) {
    return 'partner';
  }
  return 'gemini';
}

function normalizeWindow(value) {
  if (!value || typeof value !== 'object') return null;
  const used = numberOrNull(value.usedPercent);
  return {
    usedPercent: used,
    remainingPercent: used === null ? null : Math.max(0, Math.min(100, Number((100 - used).toFixed(1)))),
    windowDurationMins: numberOrNull(value.windowDurationMins),
    resetsAt: numberOrNull(value.resetsAt),
  };
}

function normalizeCredits(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    hasCredits: typeof value.hasCredits === 'boolean' ? value.hasCredits : null,
    unlimited: typeof value.unlimited === 'boolean' ? value.unlimited : null,
    balance: typeof value.balance === 'string' ? value.balance : null,
  };
}

function normalizeExternalBuckets(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.buckets)) return null;
  const isExact = data.exact === true || data.source === 'agy-statusline';
  const buckets = data.buckets
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      id: textOrNull(item.id) || 'antigravity',
      name: textOrNull(item.name) || 'Antigravity',
      primary: normalizeWindow(item.primary),
      secondary: normalizeWindow(item.secondary),
      credits: normalizeCredits(item.credits),
      exact: item.exact === true || isExact,
      estimated: false,
      calibrated: false,
    }))
    .filter(item => item.primary || item.secondary);
  return buckets.length ? buckets : null;
}

// Incremental transcript reader: scans metadata first, reads only appended bytes.
// Prompt and model text content is discarded immediately; only numeric token counters,
// timestamps, model identifiers, and turn boundaries are retained.
class AntigravityUsageReader {
  constructor(options = {}) {
    this.roots = Array.isArray(options.roots)
      ? options.roots.map(r => typeof r === 'string' ? { surface: 'Antigravity', dir: path.resolve(r) } : r)
      : options.antigravityHome
        ? [{ surface: 'Antigravity', dir: path.resolve(options.antigravityHome) }]
        : defaultAntigravityRoots(options);
    this.timeZone = options.timeZone;
    this.maxTailBytes = options.maxTailBytes || DEFAULT_TAIL_BYTES;
    this.files = new Map();
    this.inflight = null;
  }

  async discoverTranscripts() {
    const found = [];
    for (const root of this.roots) {
      const brainDir = path.join(root.dir, 'brain');
      let entries;
      try { entries = await fsp.readdir(brainDir, { withFileTypes: true }); }
      catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.') || entry.name === 'tempmediaStorage') continue;
        const transcriptPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const stat = await fsp.stat(transcriptPath);
          if (stat.isFile()) {
            found.push({ filename: transcriptPath, conversationId: entry.name, surface: root.surface, stat });
          }
        } catch { /* No transcript yet in this folder. */ }
      }
    }
    return found;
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

    const discovered = await this.discoverTranscripts();
    const existing = new Set(discovered.map(item => item.filename));
    for (const filename of this.files.keys()) {
      if (!existing.has(filename)) this.files.delete(filename);
    }

    for (let start = 0; start < discovered.length; start += 12) {
      await Promise.all(discovered.slice(start, start + 12).map(async item => {
        const { filename, conversationId, surface, stat } = item;
        let state = this.files.get(filename);
        if (state && state.offset === stat.size && state.mtimeMs === stat.mtimeMs) return;
        if (!state || stat.size < state.offset || (state.offset === stat.size && state.mtimeMs !== stat.mtimeMs)) {
          state = {
            conversationId,
            surface,
            offset: 0,
            carry: '',
            decoder: new StringDecoder('utf8'),
            days: new Map(),
            recentEvents: [], // bounded to 7 days of numeric events { ts, tokens, pool, model }
            activeTurn: null,
            lastTurn: null,
            latestModel: null,
            latestEventMs: 0,
            complete: true,
          };
          if (stat.size > this.maxTailBytes) {
            state.offset = stat.size - this.maxTailBytes;
            state.skipFirst = true;
            state.complete = false;
          }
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
    let activeSurface = null;

    const pools = {
      gemini: { fiveHourTokens: 0, fiveHourWeightedTokens: 0, oldestFiveHourMs: null, weeklyTokens: 0, weeklyWeightedTokens: 0, events: [], active: false },
      partner: { fiveHourTokens: 0, fiveHourWeightedTokens: 0, oldestFiveHourMs: null, weeklyTokens: 0, weeklyWeightedTokens: 0, events: [], active: false },
    };
    const modelLastSeen = new Map();

    const weekCutoffMs = nowMs - 8 * 86400000;

    for (const state of this.files.values()) {
      // Prune events older than 8 days to keep memory bounded
      if (state.recentEvents.length > 0 && state.recentEvents[0].ts < weekCutoffMs) {
        state.recentEvents = state.recentEvents.filter(ev => ev.ts >= weekCutoffMs);
      }

      if (state.latestEventMs > latestEventMs) {
        latestEventMs = state.latestEventMs;
        if (state.latestModel) latestModel = state.latestModel;
        activeSurface = state.surface;
      }

      const day = state.days.get(today);
      if (day) {
        tokens = safeSum(tokens, day.tokens);
        turns = safeSum(turns, day.turns);
        observed = true;
        complete &&= state.complete;
      }

      for (const [key, activity] of state.days) {
        if (key < range.startDate || key > range.endDate) continue;
        weeklyTokens = safeSum(weeklyTokens, activity.tokens);
        weeklyTurns = safeSum(weeklyTurns, activity.turns);
        weeklyObserved = true;
      }
      weeklyComplete &&= state.complete;

      for (const ev of state.recentEvents) {
        const pool = pools[ev.pool] || pools.gemini;
        const weighted = Number.isFinite(ev.weightedTokens) ? ev.weightedTokens : ev.tokens;
        if (ev.model) {
          const prev = modelLastSeen.get(ev.model) || 0;
          if (ev.ts > prev) modelLastSeen.set(ev.model, ev.ts);
        }
        const evDate = dateKey(ev.ts, this.timeZone);
        if (evDate >= range.startDate && evDate <= range.endDate) {
          pool.weeklyTokens += ev.tokens;
          pool.weeklyWeightedTokens += weighted;
          pool.active = true;
          pool.events.push(ev);
        }
        if (ev.ts >= fiveHourCutoff && ev.ts <= nowMs + 60000) {
          pool.fiveHourTokens += ev.tokens;
          pool.fiveHourWeightedTokens += weighted;
          pool.active = true;
          if (pool.oldestFiveHourMs === null || ev.ts < pool.oldestFiveHourMs) {
            pool.oldestFiveHourMs = ev.ts;
          }
        }
      }

      if (state.lastTurn && (!lastTurn || state.lastTurn.timestamp > lastTurn.timestamp)) {
        lastTurn = state.lastTurn;
      }
    }

    const observedModels = [...modelLastSeen.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([model]) => model);

    return {
      today: observed && tokens !== null && turns !== null
        ? { tokens, turns, source: 'local', scope: 'device', date: today, complete }
        : null,
      weekly: weeklyObserved && weeklyTokens !== null && weeklyTurns !== null
        ? { tokens: weeklyTokens, turns: weeklyTurns, source: 'local', scope: 'device', ...range, complete: weeklyComplete }
        : null,
      lastTurn: lastTurn ? { ...lastTurn, scope: 'device' } : null,
      pools,
      latestModel,
      observedModels,
      activeSurface,
      transcriptCount: discovered.length,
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
        if (state.skipFirst) { state.skipFirst = false; continue; }
        this.consumeLine(state, line);
      }
      if (state.carry.length > MAX_LINE) {
        state.carry = '';
        state.skipFirst = true;
        state.complete = false;
      }
    }
  }

  consumeLine(state, line) {
    if (!line || (!line.includes('"USER_INPUT"') && !line.includes('"PLANNER_RESPONSE"'))) return;
    let entry;
    try { entry = JSON.parse(line); }
    catch { state.complete = false; return; }
    if (!entry || typeof entry !== 'object') return;

    const timestamp = new Date(entry.created_at || entry.timestamp);
    const ts = timestamp.getTime();
    if (!Number.isFinite(ts)) return;
    const iso = timestamp.toISOString();
    const dayKey = dateKey(timestamp, this.timeZone);
    let day = state.days.get(dayKey);
    if (!day) { day = { tokens: 0, turns: 0 }; state.days.set(dayKey, day); }

    if (entry.type === 'USER_INPUT' && entry.source !== 'SYSTEM') {
      state.activeTurn = { tokens: 0, inputTokens: 0, outputTokens: 0, model: null, startedAt: iso };
      day.turns = safeSum(day.turns, 1);
      if (day.turns === null) state.complete = false;
      if (ts > state.latestEventMs) state.latestEventMs = ts;
      return;
    }

    if (entry.type !== 'PLANNER_RESPONSE') return;

    const input = tokenNumber(entry.input_tokens) ?? 0;
    const cacheRead = tokenNumber(entry.cache_read_tokens) ?? 0;
    const output = tokenNumber(entry.output_tokens) ?? 0;
    const stepTokens = safeSum(safeSum(input, cacheRead), output);
    // Weighted quota tokens reflect Gemini context-caching (~10% cache weight) and output (~4x weight)
    const weightedTokens = input + Math.round(cacheRead * 0.1) + output * 4;
    const model = textOrNull(entry.model);
    if (model) state.latestModel = model;
    if (ts > state.latestEventMs) state.latestEventMs = ts;

    if (stepTokens !== null && stepTokens > 0) {
      day.tokens = safeSum(day.tokens, stepTokens);
      if (day.tokens === null) state.complete = false;
      if (state.activeTurn) {
        state.activeTurn.tokens = safeSum(state.activeTurn.tokens, stepTokens);
        state.activeTurn.inputTokens = safeSum(state.activeTurn.inputTokens, input) ?? state.activeTurn.inputTokens;
        state.activeTurn.outputTokens = safeSum(state.activeTurn.outputTokens, output) ?? state.activeTurn.outputTokens;
        if (model) state.activeTurn.model = model;
      }
      state.recentEvents.push({ ts, tokens: stepTokens, weightedTokens, pool: modelPoolFor(model), model });
    }

    const hasToolCalls = Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0;
    if (entry.status === 'DONE' && !hasToolCalls) {
      const turnTokens = state.activeTurn && state.activeTurn.tokens > 0 ? state.activeTurn.tokens : stepTokens;
      if (turnTokens !== null && turnTokens > 0) {
        state.lastTurn = {
          tokens: turnTokens,
          model: model || state.activeTurn?.model || null,
          timestamp: iso,
        };
      }
      state.activeTurn = null;
    }
  }
}

function readHookState(dataDir) {
  if (!dataDir) return null;
  try {
    const file = path.join(dataDir, 'hook-state.json');
    if (fs.statSync(file).size > 65536) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readExternalQuotaSnapshot(dataDir, nowMs) {
  if (!dataDir) return null;
  try {
    const file = path.join(dataDir, 'quota-snapshot.json');
    const stat = fs.statSync(file);
    if (stat.size > 128 * 1024) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const maxAgeMs = parsed?.source === 'agy-statusline' ? 12 * 3600 * 1000 : 6 * 3600 * 1000;
    if (nowMs - stat.mtimeMs > maxAgeMs) return null;
    const buckets = normalizeExternalBuckets(parsed);
    if (!buckets) return null;
    return {
      buckets,
      source: textOrNull(parsed.source) || 'quota-snapshot',
      exact: parsed.exact === true || parsed.source === 'agy-statusline',
      activeModel: textOrNull(parsed.activeModel),
      account: parsed.account && typeof parsed.account === 'object'
        ? { planType: textOrNull(parsed.account.planType), authMode: textOrNull(parsed.account.authMode) || 'antigravity' }
        : null,
      updatedAt: textOrNull(parsed.updatedAt) || new Date(stat.mtimeMs).toISOString(),
    };
  } catch {
    return null;
  }
}

function friendlyError(error) {
  if (error?.code === 'CLOSED') return '连接已关闭。';
  if (error?.code === 'NO_TRANSCRIPTS') return '暂未发现 Antigravity 本地对话日志，请先打开 Antigravity 开始一轮对话。';
  return '暂时无法读取 Antigravity 本地数据，请稍后刷新。';
}

class AntigravityDataSource {
  constructor(options = {}) {
    this.options = options;
    this.now = options.now || (() => new Date());
    this.dataDir = options.dataDir || null;
    this.getSettings = typeof options.getSettings === 'function' ? options.getSettings : () => ({});
    this.local = options.localReader || new AntigravityUsageReader(options);
    this.inflight = null;
    this.closed = false;
    this.revision = 0;
    this.generation = 0;
    this.accountIdentity = null;
    Object.defineProperty(this, 'accountPresentation', { value: null, writable: true, enumerable: false });
  }

  read() {
    if (this.inflight) return this.inflight;
    const revision = this.revision;
    const inflight = this.readSnapshot(revision).finally(() => { if (this.inflight === inflight) this.inflight = null; });
    this.inflight = inflight;
    return inflight;
  }

  invalidate() {
    this.revision++;
    this.generation++;
    this.inflight = null;
    return this.generation;
  }

  _buildEstimatedBuckets(local, nowMs, settings) {
    const fiveHourBudget = Number.isFinite(settings?.fiveHourTokenBudget) && settings.fiveHourTokenBudget > 0
      ? settings.fiveHourTokenBudget : DEFAULT_FIVE_HOUR_BUDGET;
    const weeklyBudget = Number.isFinite(settings?.weeklyTokenBudget) && settings.weeklyTokenBudget > 0
      ? settings.weeklyTokenBudget : DEFAULT_WEEKLY_BUDGET;
    const weeklyResetAt = nextMondayUnixSeconds(nowMs);
    const cal = settings?.quotaCalibration && typeof settings.quotaCalibration === 'object' ? settings.quotaCalibration : null;
    const nowSec = Math.floor(nowMs / 1000);
    const range = weekRange(nowMs, this.local?.timeZone);

    const buildPool = (id, name, pool) => {
      const fiveHourWeight = Number.isFinite(pool.fiveHourWeightedTokens) ? pool.fiveHourWeightedTokens : pool.fiveHourTokens;
      const weeklyWeight = Number.isFinite(pool.weeklyWeightedTokens) ? pool.weeklyWeightedTokens : pool.weeklyTokens;
      let primaryUsed = Math.min(100, Number(((fiveHourWeight / fiveHourBudget) * 100).toFixed(1)));
      let primaryRemaining = Math.max(0, Number((100 - primaryUsed).toFixed(1)));
      let secondaryUsed = Math.min(100, Number(((weeklyWeight / weeklyBudget) * 100).toFixed(1)));
      let secondaryRemaining = Math.max(0, Number((100 - secondaryUsed).toFixed(1)));
      let resetsAt = pool.oldestFiveHourMs !== null
        ? Math.floor((pool.oldestFiveHourMs + FIVE_HOURS_MS) / 1000)
        : Math.floor((nowMs + FIVE_HOURS_MS) / 1000);
      let calibrated = false;

      // Apply user calibration baseline (from Antigravity Settings -> Models & Usage) on the primary Gemini pool.
      if (id === 'gemini' && cal && Number.isFinite(cal.primaryRemainingPercent) && Number.isFinite(cal.calibratedAt)) {
        const calResetAt = Number.isFinite(cal.resetsAt) && cal.resetsAt > 0
          ? cal.resetsAt
          : Math.floor((cal.calibratedAt + FIVE_HOURS_MS) / 1000);
        const events = Array.isArray(pool.events) ? pool.events : [];
        if (nowSec < calResetAt) {
          const postCalPrimary = events
            .filter(ev => ev.ts > cal.calibratedAt && ev.ts <= nowMs + 60000)
            .reduce((sum, ev) => sum + (Number.isFinite(ev.weightedTokens) ? ev.weightedTokens : ev.tokens), 0);
          const deltaPct = (postCalPrimary / fiveHourBudget) * 100;
          primaryRemaining = Math.max(0, Math.min(100, Number((cal.primaryRemainingPercent - deltaPct).toFixed(1))));
          primaryUsed = Number((100 - primaryRemaining).toFixed(1));
          resetsAt = calResetAt;
          calibrated = true;
        } else {
          // 5h window rolled over after calibrated reset: count only usage after reset
          const postReset = events
            .filter(ev => ev.ts >= calResetAt * 1000 && ev.ts >= nowMs - FIVE_HOURS_MS && ev.ts <= nowMs + 60000)
            .reduce((sum, ev) => sum + (Number.isFinite(ev.weightedTokens) ? ev.weightedTokens : ev.tokens), 0);
          primaryUsed = Math.min(100, Number(((postReset / fiveHourBudget) * 100).toFixed(1)));
          primaryRemaining = Math.max(0, Number((100 - primaryUsed).toFixed(1)));
        }

        const calWeekDay = dateKey(cal.calibratedAt, this.local?.timeZone);
        if (Number.isFinite(cal.secondaryRemainingPercent) && calWeekDay >= range.startDate && calWeekDay <= range.endDate) {
          const postCalWeekly = events
            .filter(ev => ev.ts > cal.calibratedAt && ev.ts <= nowMs + 60000)
            .reduce((sum, ev) => sum + (Number.isFinite(ev.weightedTokens) ? ev.weightedTokens : ev.tokens), 0);
          const deltaWeekPct = (postCalWeekly / weeklyBudget) * 100;
          secondaryRemaining = Math.max(0, Math.min(100, Number((cal.secondaryRemainingPercent - deltaWeekPct).toFixed(1))));
          secondaryUsed = Number((100 - secondaryRemaining).toFixed(1));
        }
      }

      return {
        id,
        name,
        primary: {
          usedPercent: primaryUsed,
          remainingPercent: primaryRemaining,
          windowDurationMins: 300,
          resetsAt,
        },
        secondary: {
          usedPercent: secondaryUsed,
          remainingPercent: secondaryRemaining,
          windowDurationMins: 10080,
          resetsAt: weeklyResetAt,
        },
        credits: null,
        estimated: !calibrated,
        calibrated,
      };
    };

    const buckets = [buildPool('gemini', 'Gemini 5h 窗口', local.pools.gemini)];
    if (local.pools.partner.active) {
      buckets.push(buildPool('partner', 'Partner 模型池', local.pools.partner));
    }
    return buckets;
  }

  async readSnapshot(revision) {
    const now = new Date(this.now());
    const nowMs = now.getTime();
    const base = {
      status: 'offline',
      updatedAt: now.toISOString(),
      account: null,
      buckets: [],
      today: null,
      weekly: null,
      lastTurn: null,
      activeModel: null,
      sourceKind: 'local-transcripts',
      generation: this.generation,
      accountChanged: false,
      clearPrevious: false,
    };
    if (this.closed) return { ...base, error: friendlyError({ code: 'CLOSED' }) };

    try {
      const local = await this.local.read(now);
      if (revision !== this.revision) return { ...base, invalidated: true };
      const hookState = readHookState(this.dataDir);
      const external = readExternalQuotaSnapshot(this.dataDir, nowMs);
      const settings = this.getSettings() || {};

      base.today = local.today || null;
      base.weekly = local.weekly || null;
      base.lastTurn = local.lastTurn || null;
      base.activeModel = textOrNull(hookState?.modelName) || local.latestModel || null;
      base.observedModels = Array.isArray(local.observedModels) ? local.observedModels : [];

      // If Stop hook fired more recently than transcript flush, surface turn timestamp so "duang" triggers promptly.
      if (hookState?.lastStopAt && (!base.lastTurn || hookState.lastStopAt > base.lastTurn.timestamp)) {
        base.lastTurn = {
          tokens: base.lastTurn?.tokens ?? 0,
          model: base.activeModel,
          timestamp: hookState.lastStopAt,
          scope: 'device',
        };
      }

      const surfaceName = local.activeSurface || (hookState ? 'Antigravity' : null);
      const hasAnyData = Boolean(external || hookState || local.transcriptCount > 0 || local.today || local.weekly || local.lastTurn);

      if (external) {
        base.buckets = external.buckets;
        base.account = external.account || { planType: 'Antigravity', authMode: 'local' };
        base.sourceKind = external.source === 'agy-statusline' ? 'agy-statusline' : 'quota-snapshot';
        base.updatedAt = external.updatedAt || base.updatedAt;
        if (external.activeModel) {
          base.activeModel = external.activeModel;
          if (!base.observedModels.includes(external.activeModel)) base.observedModels.unshift(external.activeModel);
        }
        base.status = 'live';
      } else if (hasAnyData) {
        base.buckets = this._buildEstimatedBuckets(local, nowMs, settings);
        base.account = { planType: surfaceName || 'Antigravity', authMode: 'local-budget' };
        base.sourceKind = hookState ? 'hook+transcripts' : 'local-transcripts';
        base.status = 'live';
      } else {
        base.status = 'offline';
        base.error = friendlyError({ code: 'NO_TRANSCRIPTS' });
      }

      if (base.status === 'live') {
        const identityKey = createHash('sha256').update(JSON.stringify(['antigravity', surfaceName || 'local', os.userInfo().username || 'user'])).digest('hex');
        base.accountChanged = !!(this.accountIdentity && this.accountIdentity !== identityKey);
        if (base.accountChanged) this.generation++;
        this.accountIdentity = identityKey;
        base.generation = this.generation;
        this.accountPresentation = {
          key: identityKey,
          generation: base.generation,
          profileNickname: surfaceName || 'Antigravity 本机',
          displayName: surfaceName || 'Antigravity 本机',
          email: null,
          workspaceName: textOrNull(hookState?.workspaceName) || null,
        };
      }
      return base;
    } catch (error) {
      if (revision !== this.revision) return { ...base, invalidated: true };
      return { ...base, status: 'offline', error: friendlyError(error) };
    }
  }

  close() {
    this.closed = true;
    this.revision++;
    this.accountPresentation = null;
  }
}

module.exports = {
  AntigravityDataSource,
  AntigravityUsageReader,
  defaultAntigravityRoots,
  normalizeWindow,
  normalizeCredits,
  normalizeExternalBuckets,
  friendlyError,
  dateKey,
  weekRange,
  nextMondayUnixSeconds,
  modelPoolFor,
  DEFAULT_FIVE_HOUR_BUDGET,
  DEFAULT_WEEKLY_BUDGET,
};
