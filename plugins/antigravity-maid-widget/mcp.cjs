'use strict';

// Local MCP stdio server for Antigravity Maid Widget.
// Never starts the desktop app or reads credentials. stdout is JSON-RPC only.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { StringDecoder } = require('node:string_decoder');

const ACTIONS = ['show', 'hide', 'refresh', 'bounce', 'celebrate', 'feed', 'wander', 'laser', 'settings'];
const FUN_MODES = ['fortune', 'dice', 'coin', 'lunch', 'rps', 'feed', 'celebrate', 'pomodoro', 'ambient', 'todo', 'wander', 'laser', 'media'];
const MEDIA_COMMANDS = ['toggle', 'play', 'pause', 'next', 'previous', 'play-pause'];
const RPS_CHOICES = ['rock', 'paper', 'scissors'];
const SNACKS = ['fish', 'catnip'];
const AMBIENT_PRESETS = ['rain', 'ocean', 'fire', 'cafe', 'off'];
const WANDER_SPEEDS = ['slow', 'cozy', 'lively'];
const CHARACTER_NAMES = new Map([
  ['starcat-fragile', '星喵-脆皮'],
  ['silver-dragon-maid', '银龙女仆'],
]);
const MAX_BYTES = 1024 * 1024;
const TOOLS = [
  {
    name: 'get_widget_status',
    description: '查看正在运行的 Agent 助手桌面挂件状态、实时天气、电脑 CPU/内存监控、亲密度、待办与本地 token 用量汇总。桌面挂件须先启动。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: '查看 Agent 助手状态', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'control_widget',
    description: '控制本机 Agent 助手桌面挂件：show 显示、hide 隐藏、refresh 刷新、bounce 弹跳互动、celebrate 庆祝撒花、feed 投喂小鱼干、wander 切换桌面漫步、laser 切换逗猫激光笔、settings 打开设置。',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ACTIONS } }, required: ['action'], additionalProperties: false },
    annotations: { title: '控制 Agent 助手挂件', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'play_with_maid',
    description: '与桌面 Agent 助手互动娱乐：fortune 今日码农抽签、dice 掷骰子、coin 抛硬币、lunch 今天吃什么、rps 猜拳、feed 投喂小鱼干/猫薄荷、celebrate 撒花庆祝、pomodoro 番茄钟、ambient 专注白噪音、todo 添加气泡便签、wander 开启/暂停桌面漫步、laser 开启/关闭逗猫激光笔。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: FUN_MODES },
        choice: { type: 'string', enum: RPS_CHOICES, description: '仅 mode=rps 时必填：rock / paper / scissors' },
        sides: { type: 'integer', minimum: 2, maximum: 100, description: '仅 mode=dice 时可选，默认 6（如 6、20、100）' },
        reroll: { type: 'boolean', description: '仅 mode=fortune 时可选，true 表示改运重抽' },
        snack: { type: 'string', enum: SNACKS, description: '仅 mode=feed 时可选：fish 或 catnip' },
        minutes: { type: 'integer', minimum: 0, maximum: 120, description: '仅 mode=pomodoro 时可选，>0 启动对应分钟计时，0 重置' },
        preset: { type: 'string', enum: AMBIENT_PRESETS, description: '仅 mode=ambient 时可选：rain / ocean / fire / cafe / off' },
        volume: { type: 'number', minimum: 0.05, maximum: 1, description: '仅 mode=ambient 时可选音量 (0.05–1)' },
        text: { type: 'string', minLength: 1, maxLength: 60, description: '仅 mode=todo 时必填，要记入气泡的待办内容' },
        enabled: { type: 'boolean', description: '仅 mode=wander 或 laser 时可选，true 开启 / false 关闭，省略则切换' },
        speed: { type: 'string', enum: WANDER_SPEEDS, description: '仅 mode=wander 时可选速度：slow / cozy / lively' },
        command: { type: 'string', enum: MEDIA_COMMANDS, description: '仅 mode=media 时可选媒体指令：toggle / play / pause / next / previous' },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    annotations: { title: '星喵娱乐互动', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

function dataHome(env = process.env) {
  const stable = path.join(os.homedir(), '.antigravity-maid-widget');
  return env.AGENT_ASSISTANT_HOME || env.ANTIGRAVITY_MAID_HOME || (fs.existsSync(stable) ? stable : path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'antigravity-maid-widget'));
}

function endpoint() {
  let value;
  try {
    const file = path.join(dataHome(), 'control.json');
    if (fs.statSync(file).size > 16384) throw new Error('invalid');
    value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('桌面挂件尚未运行。请先在项目目录双击 start.cmd 或运行 npm start，再重试。');
  }
  if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
      typeof value.token !== 'string' || !/^[A-Za-z0-9_-]{16,256}$/.test(value.token)) {
    throw new Error('挂件控制信息无效。请退出挂件后重新启动。');
  }
  return value;
}

function desktopRequest(route, body) {
  let target;
  try { target = endpoint(); } catch (error) { return Promise.reject(error); }
  return new Promise((resolve, reject) => {
    const encoded = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      hostname: '127.0.0.1', port: target.port, path: route,
      method: encoded ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${target.token}`, Accept: 'application/json',
        ...(encoded ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(encoded) } : {}),
      },
    }, res => {
      const chunks = []; let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BYTES) { res.destroy(); reject(new Error('挂件返回的状态过大，请重启挂件。')); }
        else chunks.push(chunk);
      });
      res.on('error', () => reject(new Error('挂件连接中断，请重新启动 start.cmd。')));
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(res.statusCode === 401 ? '挂件认证已更新，请重试；若持续失败请重新启动挂件。' : '挂件暂时无法完成操作，请在桌面挂件中重试。'));
          return;
        }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new Error('挂件返回了无效状态，请重启挂件。')); }
      });
    });
    req.setTimeout(body?.action === 'refresh' ? 40000 : 5000, () => req.destroy(new Error('timeout')));
    req.on('error', () => reject(new Error('未连接到桌面挂件。请先运行 start.cmd，或在托盘中恢复挂件后重试。')));
    if (encoded) req.write(encoded);
    req.end();
  });
}

function safeValue(value, depth = 0) {
  if (depth > 16) return null;
  if (Array.isArray(value)) return value.map(item => safeValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (/^(?:token|secret|password|api[_-]?key|authorization|cookie|access_token|refresh_token|controlFile|antigravityHome|dataHome)$/i.test(key)) continue;
      if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
      if (key === 'characterName') {
        result[key] = CHARACTER_NAMES.get(value.activeCharacterId) || '自定义形象';
        continue;
      }
      result[key] = safeValue(item, depth + 1);
    }
    return result;
  }
  return value;
}

const toolResult = (value, isError = false) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(safeValue(value), null, 2) }],
  ...(isError ? { isError: true } : {}),
});

async function dispatch(message) {
  const validId = message && (typeof message.id === 'string' || Number.isInteger(message.id));
  if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      (Object.hasOwn(message, 'id') && !validId)) {
    return { jsonrpc: '2.0', id: validId ? message.id : null, error: { code: -32600, message: 'Invalid Request' } };
  }
  if (!Object.hasOwn(message, 'id')) return null;
  const reply = result => ({ jsonrpc: '2.0', id: message.id, result });
  const fail = (code, text) => ({ jsonrpc: '2.0', id: message.id, error: { code, message: text } });
  if (message.method === 'initialize') {
    const requested = message.params?.protocolVersion;
    const supported = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
    return reply({
      protocolVersion: supported.includes(requested) ? requested : '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'antigravity-maid-widget', version: require('./plugin.json').version },
      instructions: '本机 Antigravity 桌面女仆挂件控制器。用量来自本机日志快照；没有数据时请如实说明，不推算账单金额。',
    });
  }
  if (message.method === 'ping') return reply({});
  if (message.method === 'tools/list') return reply({ tools: TOOLS });
  if (message.method !== 'tools/call') return fail(-32601, 'Method not found');
  const name = message.params?.name;
  const args = message.params?.arguments ?? {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) return fail(-32602, '工具参数必须是对象。');
  if (name === 'get_widget_status') {
    if (Object.keys(args).length) return fail(-32602, 'get_widget_status 不接受参数。');
    try { return reply(toolResult(await desktopRequest('/status'))); }
    catch (error) { return reply(toolResult(error.message, true)); }
  }
  if (name === 'control_widget') {
    if (!ACTIONS.includes(args.action) || Object.keys(args).some(key => key !== 'action')) return fail(-32602, 'action 必须为 show、hide、refresh、bounce、celebrate、feed、wander、laser 或 settings。');
    try { return reply(toolResult(await desktopRequest('/action', { action: args.action }))); }
    catch (error) { return reply(toolResult(error.message, true)); }
  }
  if (name === 'play_with_maid') {
    const allowed = new Set(['mode', 'choice', 'sides', 'reroll', 'snack', 'minutes', 'preset', 'volume', 'text', 'enabled', 'speed', 'command']);
    if (!FUN_MODES.includes(args.mode) || Object.keys(args).some(key => !allowed.has(key))) {
      return fail(-32602, 'play_with_maid 参数无效，请检查 mode 与可选参数。');
    }
    if (args.command !== undefined && !MEDIA_COMMANDS.includes(args.command)) {
      return fail(-32602, 'command 必须为 toggle、play、pause、next 或 previous。');
    }
    if (args.enabled !== undefined && typeof args.enabled !== 'boolean') {
      return fail(-32602, 'enabled 必须为布尔值。');
    }
    if (args.speed !== undefined && !WANDER_SPEEDS.includes(args.speed)) {
      return fail(-32602, 'speed 必须为 slow、cozy 或 lively。');
    }
    if (args.mode === 'rps' && !RPS_CHOICES.includes(args.choice)) {
      return fail(-32602, '猜拳模式需要传入 choice：rock、paper 或 scissors。');
    }
    if (args.sides !== undefined && (!Number.isInteger(args.sides) || args.sides < 2 || args.sides > 100)) {
      return fail(-32602, 'sides 必须为 2 到 100 之间的整数。');
    }
    if (args.snack !== undefined && !SNACKS.includes(args.snack)) {
      return fail(-32602, 'snack 必须为 fish 或 catnip。');
    }
    if (args.minutes !== undefined && (!Number.isInteger(args.minutes) || args.minutes < 0 || args.minutes > 120)) {
      return fail(-32602, 'minutes 必须为 0 到 120 之间的整数。');
    }
    if (args.reroll !== undefined && typeof args.reroll !== 'boolean') {
      return fail(-32602, 'reroll 必须为布尔值。');
    }
    if (args.preset !== undefined && !AMBIENT_PRESETS.includes(args.preset)) {
      return fail(-32602, 'preset 必须为 rain、ocean、fire、cafe 或 off。');
    }
    if (args.volume !== undefined && (typeof args.volume !== 'number' || !Number.isFinite(args.volume) || args.volume < 0.05 || args.volume > 1)) {
      return fail(-32602, 'volume 必须为 0.05 到 1 之间的数字。');
    }
    if (args.mode === 'todo' && (typeof args.text !== 'string' || !args.text.trim() || args.text.trim().length > 60)) {
      return fail(-32602, 'todo 模式需要提供 1–60 字的 text。');
    }
    const payload = {
      ...args,
      mode: args.mode === 'todo' ? 'todo-add' : args.mode,
      switchPage: ['fortune', 'dice', 'coin', 'lunch', 'rps'].includes(args.mode) ? 'fun'
        : args.mode === 'pomodoro' ? 'pomodoro'
          : (args.mode === 'ambient' || args.mode === 'todo') ? 'desk' : undefined,
    };
    try { return reply(toolResult(await desktopRequest('/fun', payload))); }
    catch (error) { return reply(toolResult(error.message, true)); }
  }
  return fail(-32602, 'Unknown tool');
}

function runStdio() {
  const decoder = new StringDecoder('utf8'); let buffer = '';
  const send = value => { if (value !== null) process.stdout.write(JSON.stringify(value) + '\n'); };
  process.stdout.on('error', () => process.exit(0));
  process.stdin.on('data', chunk => {
    buffer += decoder.write(chunk);
    if (Buffer.byteLength(buffer) > MAX_BYTES && !buffer.includes('\n')) { process.stderr.write('MCP input is too large.\n'); process.exit(1); return; }
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim(); buffer = buffer.slice(newline + 1);
      if (!line) continue;
      if (Buffer.byteLength(line) > MAX_BYTES) { send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }); continue; }
      let message;
      try { message = JSON.parse(line); }
      catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      dispatch(message).then(send, () => send({ jsonrpc: '2.0', id: message.id ?? null, error: { code: -32603, message: 'Internal error' } }));
    }
  });
}

if (require.main === module) runStdio();
module.exports = { ACTIONS, FUN_MODES, TOOLS, dataHome, dispatch, safeValue };
