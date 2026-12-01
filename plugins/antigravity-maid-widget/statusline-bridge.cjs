'use strict';

// Official Antigravity CLI (`agy`) statusLine bridge for Antigravity Maid Widget.
// Receives the documented statusLine JSON payload on stdin, converts official
// server-side quota fractions and reset timestamps into
// ~/.antigravity-maid-widget/quota-snapshot.json, and pings the local widget.
// Always exits 0 so `agy` never disables the statusLine hook.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

function resolveDataDir(env = process.env) {
  if (env.ANTIGRAVITY_MAID_HOME && typeof env.ANTIGRAVITY_MAID_HOME === 'string') {
    return path.resolve(env.ANTIGRAVITY_MAID_HOME);
  }
  return path.join(os.homedir(), '.antigravity-maid-widget');
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function textOrNull(value, maxLen = 160) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, maxLen) : null;
}

function parseResetUnixSeconds(entry, nowMs) {
  if (!entry || typeof entry !== 'object') return null;
  const resetSec = finiteNumber(entry.reset_in_seconds ?? entry.resetInSeconds);
  if (resetSec !== null && resetSec >= 0) {
    return Math.floor(nowMs / 1000 + resetSec);
  }
  const iso = textOrNull(entry.reset_time ?? entry.resetTime, 80);
  if (iso) {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return null;
}

function classifyBucketKey(rawKey, entry, nowMs) {
  const key = String(rawKey || '').trim();
  const lower = key.toLowerCase();
  const resetSec = finiteNumber(entry?.reset_in_seconds ?? entry?.resetInSeconds);
  const resetsAt = parseResetUnixSeconds(entry, nowMs);
  const remainingSecs = resetSec !== null ? resetSec : (resetsAt !== null ? Math.max(0, resetsAt - Math.floor(nowMs / 1000)) : null);

  const isWeekly = /week|7d|10080/i.test(lower) || (remainingSecs !== null && remainingSecs > 24 * 3600);
  const family = /claude|sonnet|opus|anthropic/i.test(lower)
    ? 'claude'
    : /(?:^|[-_])3p(?:$|[-_])|gpt|openai|partner|third[-_]?party/i.test(lower)
      ? 'partner'
      : /credit|g1/i.test(lower)
        ? 'credits'
        : 'gemini';

  const windowDurationMins = isWeekly ? 10080 : 300;
  return { key, lower, family, isWeekly, windowDurationMins, resetsAt };
}

function familyDisplayName(family, fallbackKey) {
  switch (family) {
    case 'gemini': return 'Gemini 官方额度';
    case 'claude': return 'Claude 官方额度';
    case 'partner': return 'Claude & GPT 官方额度';
    default: return fallbackKey || 'Antigravity 官方额度';
  }
}

function extractFraction(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const frac = finiteNumber(entry.remaining_fraction ?? entry.remainingFraction);
  if (frac !== null) return Math.max(0, Math.min(1, frac));
  const pct = finiteNumber(entry.remaining_percentage ?? entry.remainingPercentage);
  if (pct !== null) return Math.max(0, Math.min(1, pct / 100));
  const usedPct = finiteNumber(entry.used_percentage ?? entry.usedPercentage);
  if (usedPct !== null) return Math.max(0, Math.min(1, 1 - usedPct / 100));
  return null;
}

function parseStatusLinePayload(payload, now = new Date()) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const quotaObj = payload.quota && typeof payload.quota === 'object' && !Array.isArray(payload.quota)
    ? payload.quota : null;

  let credits = null;
  const grouped = new Map();

  if (quotaObj) {
    for (const [rawKey, entry] of Object.entries(quotaObj)) {
      if (!entry || typeof entry !== 'object' || entry.disabled === true) continue;
      const meta = classifyBucketKey(rawKey, entry, nowMs);
      const frac = extractFraction(entry);
      const amount = finiteNumber(entry.remaining_amount ?? entry.remainingAmount);

      if (meta.family === 'credits' && frac === null && amount !== null) {
        credits = { hasCredits: amount > 0, unlimited: false, balance: String(amount) };
        continue;
      }
      if (frac === null) continue;

      const remainingPercent = Number((frac * 100).toFixed(1));
      const usedPercent = Number((100 - remainingPercent).toFixed(1));
      const windowObj = {
        usedPercent,
        remainingPercent,
        windowDurationMins: meta.windowDurationMins,
        resetsAt: meta.resetsAt,
        sourceKey: meta.key,
      };

      let group = grouped.get(meta.family);
      if (!group) {
        group = {
          id: meta.family,
          name: familyDisplayName(meta.family, meta.key),
          primaryCandidates: [],
          secondaryCandidates: [],
        };
        grouped.set(meta.family, group);
      }
      if (meta.isWeekly) group.secondaryCandidates.push(windowObj);
      else group.primaryCandidates.push(windowObj);
    }
  }

  // Also check top-level ai_credits / credits if present
  const topCredits = finiteNumber(payload.ai_credits?.remaining ?? payload.ai_credits ?? payload.credits?.balance);
  if (!credits && topCredits !== null) {
    credits = { hasCredits: topCredits > 0, unlimited: false, balance: String(topCredits) };
  }

  const familyRank = id => id === 'gemini' ? 0 : id === 'claude' ? 1 : id === 'partner' ? 2 : 3;
  const buckets = [...grouped.values()]
    .sort((a, b) => familyRank(a.id) - familyRank(b.id) || a.id.localeCompare(b.id))
    .map(group => {
      // Pick the tightest (lowest remaining) bucket if multiple short-window buckets share a family
      group.primaryCandidates.sort((a, b) => a.remainingPercent - b.remainingPercent);
      group.secondaryCandidates.sort((a, b) => a.remainingPercent - b.remainingPercent);
      let primary = group.primaryCandidates[0] || null;
      let secondary = group.secondaryCandidates[0] || null;
      // Plans with weekly-only limits (Free / Plus) promote weekly to primary
      if (!primary && secondary) {
        primary = secondary;
        secondary = null;
      }
      return {
        id: group.id,
        name: group.name,
        primary,
        secondary,
        credits: group.id === 'gemini' ? credits : null,
        exact: true,
        estimated: false,
      };
    })
    .filter(item => item.primary || item.secondary);

  if (!buckets.length) return null;

  const modelObj = payload.model && typeof payload.model === 'object' ? payload.model : null;
  const activeModel = textOrNull(modelObj?.id || payload.model_id || (typeof payload.model === 'string' ? payload.model : null));
  const modelDisplayName = textOrNull(modelObj?.display_name || modelObj?.displayName);

  const ctxObj = payload.context_window && typeof payload.context_window === 'object' ? payload.context_window : null;
  let usedTokens = null;
  if (ctxObj) {
    if (ctxObj.current_usage && typeof ctxObj.current_usage === 'object') {
      const inp = finiteNumber(ctxObj.current_usage.input_tokens) || 0;
      const cacheRead = finiteNumber(ctxObj.current_usage.cache_read_input_tokens ?? ctxObj.current_usage.cache_read_tokens) || 0;
      const cacheCreate = finiteNumber(ctxObj.current_usage.cache_creation_input_tokens) || 0;
      usedTokens = inp + cacheRead + cacheCreate;
    } else {
      usedTokens = finiteNumber(ctxObj.current_usage) ?? finiteNumber(ctxObj.total_input_tokens);
    }
  }
  const contextWindow = ctxObj ? {
    usedTokens,
    windowTokens: finiteNumber(ctxObj.context_window_size),
    usedPercent: finiteNumber(ctxObj.used_percentage),
  } : null;

  return {
    version: 1,
    source: 'agy-statusline',
    exact: true,
    updatedAt: nowDate.toISOString(),
    account: {
      planType: 'Antigravity CLI · 官方实时',
      authMode: 'agy-statusline',
    },
    activeModel,
    modelDisplayName,
    contextWindow,
    buckets,
  };
}

function appendQuotaHistory(snapshot, dataDir = resolveDataDir()) {
  if (!snapshot || !Array.isArray(snapshot.buckets) || !snapshot.buckets.length) return;
  const updatedAtMs = Date.parse(snapshot.updatedAt) || Date.now();
  const buckets = {};
  for (const b of snapshot.buckets) {
    if (!b || typeof b.id !== 'string') continue;
    buckets[b.id] = {
      primaryRemaining: finiteNumber(b.primary?.remainingPercent),
      primaryResetsAt: finiteNumber(b.primary?.resetsAt),
      primaryWindowMins: finiteNumber(b.primary?.windowDurationMins),
      secondaryRemaining: finiteNumber(b.secondary?.remainingPercent),
      secondaryResetsAt: finiteNumber(b.secondary?.resetsAt),
      secondaryWindowMins: finiteNumber(b.secondary?.windowDurationMins),
    };
  }
  const entry = { updatedAtMs, buckets };
  const file = path.join(dataDir, 'quota-history.json');
  let history = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) history = parsed.filter(item => item && Number.isFinite(item.updatedAtMs) && item.buckets);
  } catch {}

  const last = history[history.length - 1];
  const sameValues = last && JSON.stringify(last.buckets) === JSON.stringify(entry.buckets);
  if (sameValues && Math.abs(entry.updatedAtMs - last.updatedAtMs) < 5 * 60 * 1000) {
    return;
  }
  if (last && Math.abs(entry.updatedAtMs - last.updatedAtMs) < 30 * 1000) {
    history[history.length - 1] = entry;
  } else {
    history.push(entry);
  }
  // Keep at most 30 numeric calibration points within the last 14 days
  const cutoff = updatedAtMs - 14 * 86400 * 1000;
  history = history.filter(item => item.updatedAtMs >= cutoff).slice(-30);

  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(history, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function writeQuotaSnapshot(snapshot, dataDir = resolveDataDir()) {
  if (!snapshot) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, 'quota-snapshot.json');
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, target);
  try { appendQuotaHistory(snapshot, dataDir); } catch {}
  return target;
}

function notifyWidget(dataDir = resolveDataDir(), timeoutMs = 350) {
  return new Promise(resolve => {
    let ctrl;
    try {
      ctrl = JSON.parse(fs.readFileSync(path.join(dataDir, 'control.json'), 'utf8'));
    } catch { resolve(false); return; }
    if (!Number.isInteger(ctrl?.port) || typeof ctrl?.token !== 'string') { resolve(false); return; }
    const body = JSON.stringify({ event: 'StatusLine' });
    const req = http.request({
      host: '127.0.0.1',
      port: ctrl.port,
      path: '/hook',
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctrl.token}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: timeoutMs,
    }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode >= 200 && res.statusCode < 300));
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end(body);
  });
}

async function runFromStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return;
  let payload;
  try { payload = JSON.parse(raw); } catch { return; }
  const dataDir = resolveDataDir();
  const snapshot = parseStatusLinePayload(payload);
  if (!snapshot) {
    // Record non-sensitive schema keys so we can diagnose unexpected agy payload shapes.
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const quotaKeys = payload?.quota && typeof payload.quota === 'object'
        ? Object.fromEntries(Object.entries(payload.quota).map(([k, v]) => [k, v && typeof v === 'object' ? Object.keys(v) : typeof v]))
        : null;
      fs.writeFileSync(path.join(dataDir, 'statusline-last-seen.json'), JSON.stringify({
        receivedAt: new Date().toISOString(),
        topKeys: payload && typeof payload === 'object' ? Object.keys(payload) : [],
        quotaType: payload?.quota === undefined ? 'missing' : (payload.quota === null ? 'null' : (Array.isArray(payload.quota) ? 'array' : typeof payload.quota)),
        quotaKeys,
      }, null, 2) + '\n', 'utf8');
    } catch {}
    return;
  }
  writeQuotaSnapshot(snapshot, dataDir);
  try { fs.unlinkSync(path.join(dataDir, 'statusline-last-seen.json')); } catch {}
  await notifyWidget(dataDir);
  if (process.argv.includes('--print')) {
    const p = snapshot.buckets[0]?.primary;
    if (p && Number.isFinite(p.remainingPercent)) {
      process.stdout.write(`✦ 星喵同步 ${p.remainingPercent}%\n`);
    }
  }
}

if (require.main === module) {
  runFromStdin().catch(() => {}).finally(() => { process.exitCode = 0; });
}

module.exports = {
  resolveDataDir,
  parseStatusLinePayload,
  writeQuotaSnapshot,
  notifyWidget,
};
