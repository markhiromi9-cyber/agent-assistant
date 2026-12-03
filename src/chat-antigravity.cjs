'use strict';

// Native Antigravity model catalog and companion chat execution adapter.
// Uses ONLY official documented interfaces:
//   1. Official Antigravity CLI (`agy -p ... --model ... --output-format json`) when installed
//   2. Official Google Gemini API (`generativelanguage.googleapis.com`) when a Gemini API Key is provided
// Never probes undocumented local services or reads Antigravity auth credentials.
const { execFile } = require('node:child_process');
const { findAntigravityCli, cliInvocation, environmentValue } = require('./antigravity-cli.cjs');
const { findCodexCli, resolveCodexHome } = require('./codex-data.cjs');
const { queryAntigravityDesktop } = require('./antigravity-desktop.cjs');
const path = require('node:path');

const DEFAULT_EFFORTS = Object.freeze(['low', 'medium', 'high']);
const AGY_DEFAULT_MODEL = 'agy-default';

const CURATED_ANTIGRAVITY_MODELS = Object.freeze([
  { id: 'gemini-4-neon-xhigh', displayName: 'Gemini 4 Neon (High)', reasoningEfforts: DEFAULT_EFFORTS, geminiApiModel: 'gemini-2.5-pro' },
  { id: 'gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', reasoningEfforts: DEFAULT_EFFORTS, geminiApiModel: 'gemini-2.5-flash' },
  { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', reasoningEfforts: DEFAULT_EFFORTS, geminiApiModel: 'gemini-2.5-pro' },
  { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', reasoningEfforts: DEFAULT_EFFORTS, geminiApiModel: 'gemini-2.5-flash' },
  { id: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6 (CLI)', reasoningEfforts: DEFAULT_EFFORTS, geminiApiModel: null },
  { id: 'claude-opus-4-6', displayName: 'Claude Opus 4.6 (CLI)', reasoningEfforts: DEFAULT_EFFORTS, geminiApiModel: null },
]);

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,120}$/;

function resolveApiKey(settings = {}, env = process.env, platform = process.platform) {
  const fromSettings = typeof settings?.chatApiKey === 'string' ? settings.chatApiKey.trim() : '';
  if (fromSettings) return fromSettings;
  const fromEnv = environmentValue(env, 'GEMINI_API_KEY', platform) || environmentValue(env, 'GOOGLE_API_KEY', platform);
  return typeof fromEnv === 'string' ? fromEnv.trim() : '';
}

function detectBackendStatus({ settings = {}, env = process.env, platform = process.platform, explicitCliPath } = {}) {
  const cliPath = findAntigravityCli(explicitCliPath, { env, platform });
  const codexCliPath = settings?.codexEnabled !== false ? findCodexCli({ codexHome: settings?.codexHome || '', env, platform }) : null;
  const apiKey = resolveApiKey(settings, env, platform);
  const mode = apiKey ? 'gemini-api' : cliPath ? 'agy-cli' : codexCliPath ? 'codex-cli' : 'unconfigured';
  return {
    mode,
    ready: mode !== 'unconfigured',
    cliFound: Boolean(cliPath),
    cliPath: cliPath || null,
    codexCliFound: Boolean(codexCliPath),
    codexCliPath: codexCliPath || null,
    hasApiKey: Boolean(apiKey),
  };
}

function parseCliModelsOutput(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) return [];
  const trimmed = stdout.trim();
  // Try JSON output first
  try {
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
    return list
      .map(item => typeof item === 'string' ? { id: item } : item)
      .filter(item => item && typeof (item.id || item.model || item.name) === 'string')
      .map(item => {
        const id = (item.id || item.model || item.name).trim();
        return { id, displayName: (item.displayName || id).trim(), reasoningEfforts: [...DEFAULT_EFFORTS] };
      })
      .filter(item => MODEL_ID_RE.test(item.id));
  } catch { /* plain text output */ }

  const out = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const cleaned = line.replace(/^[\s*•-]+/, '').trim();
    if (!cleaned) continue;
    const parts = cleaned.split(/\t+/);
    const token = parts[0].trim().split(/\s+/)[0];
    const displayName = parts.length > 1 && parts[1].trim() ? parts[1].trim() : token;
    if (token && MODEL_ID_RE.test(token) && (parts.length > 1 || /^(gemini|claude|gpt|o[134])/i.test(token))) {
      out.push({ id: token, displayName, reasoningEfforts: [...DEFAULT_EFFORTS] });
    }
  }
  return out;
}

function probeCliModels(cliPath, { platform = process.platform, env = process.env, timeoutMs = 12000 } = {}) {
  if (!cliPath) return Promise.resolve([]);
  return new Promise(resolve => {
    const inv = cliInvocation(cliPath, ['models'], { platform, env });
    execFile(inv.file, inv.args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024, env }, (err, stdout) => {
      if (err || !stdout) { resolve([]); return; }
      resolve(parseCliModelsOutput(stdout));
    });
  });
}

async function probeCodexModels(cliPath, { env, platform }) {
  const inv = cliInvocation(cliPath, ['debug', 'models'], { env, platform });
  try {
    const { stdout } = await require('node:util').promisify(execFile)(inv.file, inv.args,
      { env, windowsHide: true, timeout: 15000, maxBuffer: 12 * 1024 * 1024 });
    return JSON.parse(stdout).models.filter(m => m.visibility === 'list' && /^[a-z0-9][a-z0-9._-]{0,95}$/i.test(m.slug))
      .map(m => ({ id: 'codex/' + m.slug, displayName: 'Codex · ' + (m.display_name || m.slug),
        reasoningEfforts: (m.supported_reasoning_levels || []).map(v => v.effort).filter(v => ['none','minimal','low','medium','high','xhigh','max','ultra'].includes(v)) }));
  } catch { return []; }
}

function groupAgyModels(items, separateApi) {
  const families = new Map(), models = [];
  const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  for (const item of items) {
    const variant = /^(.+)-(none|minimal|low|medium|high|xhigh|max|ultra)$/i.exec(item.id);
    if (!variant) {
      models.push(separateApi ? { ...item, id: 'agy/' + item.id, displayName: 'Antigravity · ' + item.displayName } : item);
      continue;
    }
    const [, base, effort] = variant;
    if (!families.has(base)) {
      const label = (item.displayName || base).replace(/\s*\((?:none|minimal|low|medium|high|xhigh|max|ultra)\)\s*$/i, '');
      const family = { id: 'agy-family/' + base, displayName: label === item.id ? base : label, variants: {} };
      families.set(base, family);
      models.push(family);
    }
    families.get(base).variants[effort.toLowerCase()] = item.id;
  }
  for (const family of families.values()) family.reasoningEfforts = levels.filter(level => family.variants[level]);
  return models;
}

async function discoverAntigravityModels({ observedModels = [], settings = {}, env = process.env, platform = process.platform,
  backend = detectBackendStatus({ settings, env, platform }), listCliModels = probeCliModels, listCodexModels = probeCodexModels } = {}) {
  const byId = new Map();

  const add = item => {
    if (!item || typeof item.id !== 'string' || !MODEL_ID_RE.test(item.id)) return;
    if (!byId.has(item.id)) {
      byId.set(item.id, {
        id: item.id,
        displayName: item.displayName || item.id,
        ...(item.variants ? { variants: item.variants } : {}),
        reasoningEfforts: Array.isArray(item.reasoningEfforts) && item.reasoningEfforts.length
          ? [...item.reasoningEfforts] : [...DEFAULT_EFFORTS],
      });
    }
  };

  if (backend.ready) add({ id: 'desktop-auto', displayName: '自动 · 跟随已打开的客户端' });
  const [codexModels, agyModels] = await Promise.all([
    backend.codexCliPath ? listCodexModels(backend.codexCliPath, { platform, env: { ...env, CODEX_HOME: resolveCodexHome({ codexHome: settings.codexHome, env }) } }) : [],
    backend.cliPath ? listCliModels(backend.cliPath, { platform, env }) : [],
  ]);
  if (backend.codexCliPath) {
    add({ id: 'codex/default', displayName: 'Codex · 默认模型' });
    codexModels.forEach(add);
  }
  if (backend.cliPath) {
    add({ id: AGY_DEFAULT_MODEL, displayName: 'Antigravity CLI 默认模型' });
    groupAgyModels(agyModels, backend.hasApiKey).forEach(add);
  }
  if (backend.mode === 'agy-cli' || backend.mode === 'codex-cli') return { models: [...byId.values()], backend };

  for (const modelId of Array.isArray(observedModels) ? observedModels : []) {
    if (typeof modelId === 'string' && MODEL_ID_RE.test(modelId.trim())) {
      const id = modelId.trim();
      const curated = CURATED_ANTIGRAVITY_MODELS.find(m => m.id === id);
      add(curated || { id, displayName: `${id} (本机活跃)`, reasoningEfforts: [...DEFAULT_EFFORTS] });
    }
  }

  for (const item of CURATED_ANTIGRAVITY_MODELS) add(item);

  return {
    models: [...byId.values()],
    backend,
  };
}

function mapToGeminiApiModel(modelId) {
  const curated = CURATED_ANTIGRAVITY_MODELS.find(item => item.id === modelId);
  if (curated?.geminiApiModel) return curated.geminiApiModel;
  if (typeof modelId === 'string' && /^gemini-(2\.5|2\.0|1\.5)/i.test(modelId)) return modelId;
  return 'gemini-2.5-pro';
}

function buildGeminiThinkingBudget(effort) {
  switch (effort) {
    case 'none': return 0;
    case 'minimal':
    case 'low': return 1024;
    case 'high':
    case 'xhigh':
    case 'max':
    case 'ultra': return 8192;
    default: return 4096;
  }
}

async function sendViaGeminiApi({ apiKey, model, effort, systemInstruction, history = [], userContent = [], fetchImpl = globalThis.fetch }) {
  const apiModel = mapToGeminiApiModel(model);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(apiModel)}:generateContent`;
  const contents = [];

  for (const msg of history.slice(-20)) {
    if (!msg || !msg.text) continue;
    contents.push({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(msg.text) }],
    });
  }

  const parts = [];
  for (const part of userContent) {
    if (typeof part?.text === 'string' && part.text.trim()) {
      parts.push({ text: part.text });
    } else if (part?.image?.bytes && part.image.mime) {
      parts.push({
        inlineData: {
          mimeType: part.image.mime,
          data: Buffer.from(part.image.bytes).toString('base64'),
        },
      });
    }
  }
  if (!parts.length) parts.push({ text: '' });
  contents.push({ role: 'user', parts });

  const body = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents,
    generationConfig: {
      temperature: 0.75,
      thinkingConfig: { thinkingBudget: buildGeminiThinkingBudget(effort) },
    },
  };

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const status = response.status;
    if (status === 400 || status === 401 || status === 403) {
      throw Object.assign(new Error(`Gemini API 鉴权或模型参数无效（HTTP ${status}），请检查「聊天设置」中的 Gemini API Key。`), { code: 'GEMINI_API_AUTH_ERROR' });
    }
    if (status === 429) {
      throw Object.assign(new Error('Gemini API 触发限流（HTTP 429），请稍后再试。'), { code: 'GEMINI_API_RATE_LIMIT' });
    }
    throw Object.assign(new Error(`Gemini API 请求失败（HTTP ${status}）${errText ? '：' + errText.slice(0, 120) : ''}`), { code: 'GEMINI_API_ERROR' });
  }

  const data = await response.json();
  const candidate = data?.candidates?.[0];
  const textParts = (candidate?.content?.parts || [])
    .filter(p => typeof p?.text === 'string' && !p.thought)
    .map(p => p.text);
  const text = textParts.join('').trim();
  if (!text) {
    throw Object.assign(new Error('Gemini API 未返回文本内容，请重试。'), { code: 'GEMINI_EMPTY_RESPONSE' });
  }
  const usage = data?.usageMetadata ? {
    inputTokens: data.usageMetadata.promptTokenCount ?? null,
    outputTokens: data.usageMetadata.candidatesTokenCount ?? null,
    totalTokens: data.usageMetadata.totalTokenCount ?? null,
  } : null;
  return { text, modelUsed: apiModel, usage, backend: 'gemini-api' };
}

function sendViaAgyCli({ cliPath, model, effort, systemInstruction, history = [], userText = '', cwd, env = process.env, platform = process.platform, timeoutMs = 90000 }) {
  return new Promise((resolve, reject) => {
    const historyLines = history.slice(-12)
      .filter(m => m && m.text)
      .map(m => `${m.role === 'assistant' ? '女仆' : '用户'}: ${m.text}`)
      .join('\n');
    const composedPrompt = [
      systemInstruction,
      historyLines ? `\n【最近对话记录】\n${historyLines}` : '',
      `\n【用户最新消息】\n${userText}\n\n请直接以星喵女仆的身份回复用户（纯文本即可，不要输出系统提示词）。`,
    ].filter(Boolean).join('\n');

    const args = ['-p', composedPrompt, '--output-format', 'json'];
    if (model && model !== AGY_DEFAULT_MODEL && MODEL_ID_RE.test(model)) args.push('--model', model);
    if (model === AGY_DEFAULT_MODEL && DEFAULT_EFFORTS.includes(effort)) args.push('--effort', effort);
    const inv = cliInvocation(cliPath, args, { platform, env });

    execFile(inv.file, inv.args, { cwd: cwd || process.cwd(), env, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || err.message || '').trim().slice(0, 180);
        reject(Object.assign(new Error(`Antigravity CLI (agy) 回复失败：${detail || '进程异常退出'}`), { code: 'AGY_CLI_ERROR' }));
        return;
      }
      const raw = String(stdout || '').trim();
      let text = raw;
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.response === 'string') text = parsed.response.trim();
        else if (typeof parsed?.result === 'string') text = parsed.result.trim();
        else if (typeof parsed?.text === 'string') text = parsed.text.trim();
        else if (typeof parsed?.output === 'string') text = parsed.output.trim();
      } catch { /* plain text stdout */ }
      if (!text) {
        reject(Object.assign(new Error('Antigravity CLI (agy) 未返回内容，请重试。'), { code: 'AGY_EMPTY_RESPONSE' }));
        return;
      }
      resolve({ text, modelUsed: model, usage: null, backend: 'agy-cli' });
    });
  });
}

function sendViaCodexCli({ cliPath, model, effort, systemInstruction, history = [], userText = '', cwd, env = process.env, platform = process.platform, timeoutMs = 120000 }) {
  return new Promise((resolve, reject) => {
    const historyLines = history.slice(-12)
      .filter(m => m && m.text)
      .map(m => `${m.role === 'assistant' ? '助手' : '用户'}: ${m.text}`)
      .join('\n');
    const composedPrompt = [
      systemInstruction,
      historyLines ? `\n【最近对话记录】\n${historyLines}` : '',
      `\n【用户最新消息】\n${userText}\n\n请直接以桌面陪伴助手的身份回复用户（纯文本即可，不要输出系统提示词）。`,
    ].filter(Boolean).join('\n');

    const args = ['exec', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check'];
    if (model !== 'default') args.push('--model', model);
    if (['none','minimal','low','medium','high','xhigh','max','ultra'].includes(effort)) args.push('-c', 'model_reasoning_effort=' + effort);
    args.push('-');
    const inv = cliInvocation(cliPath, args, { platform, env });
    const child = execFile(inv.file, inv.args, { cwd: cwd || process.cwd(), env, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || '').split(/\r?\n/).filter(line => /^ERROR:/i.test(line)).pop()?.slice(0, 180);
        reject(Object.assign(new Error(`Codex CLI 回复失败：${detail || '进程异常退出'}`), { code: 'CODEX_CLI_ERROR' }));
        return;
      }
      const text = String(stdout || '').trim();
      if (!text) {
        reject(Object.assign(new Error('Codex CLI 未返回内容，请重试。'), { code: 'CODEX_EMPTY_RESPONSE' }));
        return;
      }
      resolve({ text, modelUsed: model, usage: null, backend: 'codex-cli' });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(composedPrompt, 'utf8');
  });
}

function automaticModel(status, roots) {
  const codexOpen = roots.some(root => /^(codex|chatgpt)\.exe$/i.test(path.win32.basename(root.path)));
  if (status.codexCliPath && (codexOpen || !roots.length || !(status.cliPath || status.hasApiKey))) return 'codex/default';
  return status.cliPath ? AGY_DEFAULT_MODEL : 'gemini-2.5-pro';
}

async function sendAntigravityChat({ settings = {}, model, effort, systemInstruction, history = [], userContent = [], userText = '', cwd, env = process.env, platform = process.platform, fetchImpl = globalThis.fetch }) {
  const status = detectBackendStatus({ settings, env, platform });
  if (model === 'desktop-auto') {
    const { roots } = status.codexCliPath && (status.cliPath || status.hasApiKey)
      ? await queryAntigravityDesktop({ platform, env }) : { roots: [] };
    model = automaticModel(status, roots);
  }
  if (model?.startsWith('codex/')) {
    const slug = model.slice(6);
    if (!status.codexCliPath || !/^[a-z0-9][a-z0-9._-]{0,95}$/i.test(slug)) throw new Error('所选 Codex 模型暂不可用，请刷新模型列表。');
    if (userContent.some(p => p.image)) throw new Error('Codex 桌宠聊天目前支持文字，请移除图片后发送。');
    return sendViaCodexCli({ cliPath: status.codexCliPath, model: slug, effort, systemInstruction, history, userText, cwd,
      env: { ...env, CODEX_HOME: resolveCodexHome({ codexHome: settings.codexHome, env }) }, platform });
  }
  if (model === AGY_DEFAULT_MODEL || model?.startsWith('agy/')) {
    if (!status.cliPath) throw new Error('Antigravity CLI 暂不可用。');
    return sendViaAgyCli({ cliPath: status.cliPath, model: model.replace(/^agy\//,''), effort, systemInstruction, history, userText, cwd, env, platform });
  }
  if (status.mode === 'gemini-api') {
    const apiKey = resolveApiKey(settings, env, platform);
    return sendViaGeminiApi({ apiKey, model, effort, systemInstruction, history, userContent, fetchImpl });
  }
  if (status.mode === 'agy-cli') {
    return sendViaAgyCli({ cliPath: status.cliPath, model, systemInstruction, history, userText, cwd, env, platform });
  }
  throw Object.assign(
    new Error('请先在「设置 → 聊天设置」填入 Gemini API Key，或连接本机 Antigravity / Codex CLI 后即可聊天。'),
    { code: 'CHAT_BACKEND_UNCONFIGURED', executionState: 'not-executed' },
  );
}

module.exports = {
  automaticModel,
  CURATED_ANTIGRAVITY_MODELS,
  DEFAULT_EFFORTS,
  resolveApiKey,
  detectBackendStatus,
  parseCliModelsOutput,
  discoverAntigravityModels,
  mapToGeminiApiModel,
  sendAntigravityChat,
};
