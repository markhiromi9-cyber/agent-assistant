'use strict';

// Read local Antigravity conversation metadata, context usage, and compaction counts
// from documented transcript.jsonl files and optional hook-state.json.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { defaultAntigravityRoots } = require('./antigravity-data.cjs');
const { resolveCodexHome, readCodexSessionIndex, discoverCodexRollouts } = require('./codex-data.cjs');

const LIST_LIMIT = 30;
const PREFIX_BYTES = 64 * 1024;
const TAIL_BYTES = 2 * 1024 * 1024;
const validId = value => typeof value === 'string' && /^(?:codex:)?[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(value);
const tokenNumber = value => Number.isSafeInteger(value) && value >= 0;
const unavailable = reason => ({ status: 'unavailable', reason });

function selectionError(reason) {
  return Object.assign(new Error('无法选择此本地聊天，请刷新列表后重试。'), { code: reason });
}

function modelContextWindow(modelName) {
  if (typeof modelName !== 'string') return 1_000_000;
  const lower = modelName.toLowerCase();
  if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus')) return 200_000;
  if (lower.includes('gpt-4') || lower.includes('gpt-5') || lower.includes('o1') || lower.includes('o3')) return 200_000;
  if (lower.includes('gemini-1.5-pro') || lower.includes('gemini-2.0-pro')) return 2_000_000;
  return 1_000_000;
}

function workspaceLabel(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return '无工作区';
  const flavor = /^[a-zA-Z]:[\\/]|^\\\\/.test(cwd) ? path.win32 : path;
  return flavor.basename(cwd.replace(/[\\/]+$/, '')) || flavor.parse(cwd).root || '工作区';
}

function extractTitleFromUserContent(content) {
  if (typeof content !== 'string' || !content.trim()) return null;
  let text = content;
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
  if (match) text = match[1];
  text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 80) : null;
}

function plainTitle(value, fallbackId = '') {
  if (typeof value === 'string' && value.trim()) {
    return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160);
  }
  return fallbackId ? `对话 ${fallbackId.slice(0, 8)}` : '未命名聊天';
}

function readHookWorkspaces(dataDir) {
  if (!dataDir) return Object.create(null);
  try {
    const file = path.join(dataDir, 'hook-state.json');
    if (fs.statSync(file).size > 128 * 1024) return Object.create(null);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const map = Object.create(null);
    if (data?.conversations && typeof data.conversations === 'object') {
      for (const [id, info] of Object.entries(data.conversations)) {
        if (validId(id) && info && typeof info === 'object') {
          map[id] = {
            cwd: typeof info.cwd === 'string' && info.cwd ? info.cwd : (Array.isArray(info.workspacePaths) && info.workspacePaths[0] ? info.workspacePaths[0] : ''),
            modelName: typeof info.modelName === 'string' ? info.modelName : null,
            lastUserInput: typeof info.lastUserInput === 'string' ? info.lastUserInput : null,
          };
        }
      }
    }
    if (validId(data?.conversationId)) {
      map[data.conversationId] = {
        cwd: typeof data.cwd === 'string' && data.cwd ? data.cwd : (Array.isArray(data.workspacePaths) && data.workspacePaths[0] ? data.workspacePaths[0] : ''),
        modelName: typeof data.modelName === 'string' ? data.modelName : null,
        lastUserInput: typeof data.lastUserInput === 'string' ? data.lastUserInput : null,
      };
    }
    return map;
  } catch {
    return Object.create(null);
  }
}

class ConversationReader {
  constructor({ antigravityRoots = null, antigravityHome = null, codexHome = null, enableCodex = null, getSettings = null,
    dataDir = null, selectionFile = null, filesystem = fsp, timeoutMs = 1500, selectionTimeoutMs = 2000 } = {}) {
    this.roots = Array.isArray(antigravityRoots)
      ? antigravityRoots.map(r => typeof r === 'string' ? { surface: 'Antigravity', dir: path.resolve(r) } : r)
      : antigravityHome
        ? [{ surface: 'Antigravity', dir: path.resolve(antigravityHome) }]
        : defaultAntigravityRoots();
    const isolatedTest = Boolean(antigravityRoots || antigravityHome) && !codexHome && enableCodex !== true;
    this.codexHomeOverride = codexHome ? path.resolve(codexHome) : null;
    this.codexAllowed = !isolatedTest;
    this.getSettings = typeof getSettings === 'function' ? getSettings : () => ({});
    this.dataDir = dataDir ? path.resolve(dataDir) : null;
    this.selectionFile = selectionFile ? path.resolve(selectionFile) : null;
    this.filesystem = filesystem;
    this.timeoutMs = timeoutMs;
    this.selectionTimeoutMs = selectionTimeoutMs;
    this.selectedId = null;
    this.selectionLoaded = false;
    this.selectionLoadPromise = null;
    this.selectionEpoch = 0;
    this.selectionController = null;
  }

  _deadline(operation, onTimeout, milliseconds = this.timeoutMs) {
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => { try { resolve(onTimeout()); } catch (error) { reject(error); } }, milliseconds);
    });
    return Promise.race([operation(), timeout]).finally(() => clearTimeout(timer));
  }

  async _selected() {
    if (this.selectionLoaded) return this.selectedId;
    if (!this.selectionLoadPromise) {
      this.selectionLoadPromise = (async () => {
        if (this.selectionFile) {
          try {
            const stat = await this.filesystem.stat(this.selectionFile);
            if (stat.size <= 4096) {
              const saved = JSON.parse(await this.filesystem.readFile(this.selectionFile, 'utf8'));
              if (saved.version === 1 && validId(saved.selectedId)) this.selectedId = saved.selectedId;
            }
          } catch {}
        }
        this.selectionLoaded = true;
      })();
    }
    await this.selectionLoadPromise;
    return this.selectedId;
  }

  _codexHome() {
    if (!this.codexAllowed) return null;
    const settings = this.getSettings() || {};
    if (settings.codexEnabled === false && !this.codexHomeOverride) return null;
    return this.codexHomeOverride || resolveCodexHome({ codexHome: settings.codexHome || '' });
  }

  async _scanTranscripts() {
    const found = [];
    const seen = new Set();
    for (const root of this.roots) {
      const brainDir = path.join(root.dir, 'brain');
      let entries;
      try { entries = await this.filesystem.readdir(brainDir, { withFileTypes: true }); }
      catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory() || !validId(entry.name) || entry.name === 'tempmediaStorage') continue;
        if (seen.has(entry.name)) continue;
        const transcriptPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const stat = await this.filesystem.stat(transcriptPath);
          if (stat.isFile()) {
            seen.add(entry.name);
            found.push({ id: entry.name, agent: 'antigravity', rolloutPath: path.resolve(transcriptPath), surface: root.surface, mtimeMs: stat.mtimeMs, size: stat.size });
          }
        } catch {}
      }
    }
    const codexHome = this._codexHome();
    if (codexHome) {
      const codexFiles = await discoverCodexRollouts(codexHome, { maxAgeDays: 14, filesystem: this.filesystem });
      for (const item of codexFiles) {
        const namespacedId = `codex:${item.id}`;
        if (!validId(namespacedId) || seen.has(namespacedId)) continue;
        seen.add(namespacedId);
        found.push({
          id: namespacedId,
          rawId: item.id,
          agent: 'codex',
          rolloutPath: path.resolve(item.filename),
          surface: 'Codex',
          mtimeMs: item.mtimeMs,
          size: item.size,
        });
      }
    }
    found.sort((a, b) => b.mtimeMs - a.mtimeMs || b.id.localeCompare(a.id));
    return found;
  }

  async _readCodexHeader(rolloutPath, rawId, indexMap) {
    let cwd = '';
    let fallbackTitle = indexMap?.get(rawId)?.title || '';
    let handle;
    try {
      handle = await this.filesystem.open(rolloutPath, 'r');
      const stat = await handle.stat();
      const prefix = Buffer.alloc(Math.min(stat.size, PREFIX_BYTES));
      const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
      const lines = prefix.subarray(0, bytesRead).toString('utf8').split('\n');
      for (const line of lines) {
        if (!line) continue;
        if (line.includes('"session_meta"') || line.includes('"turn_context"')) {
          try {
            const parsed = JSON.parse(line);
            const p = parsed?.payload || {};
            if (!cwd && typeof p.cwd === 'string' && p.cwd.trim()) cwd = p.cwd.trim();
          } catch {}
        }
        if (!fallbackTitle && line.includes('"response_item"') && line.includes('"user"')) {
          try {
            const parsed = JSON.parse(line);
            const content = parsed?.payload?.content;
            if (parsed?.payload?.role === 'user' && Array.isArray(content)) {
              const textPart = content.find(c => typeof c?.text === 'string' && c.text.trim());
              if (textPart) fallbackTitle = extractTitleFromUserContent(textPart.text) || '';
            }
          } catch {}
        }
        if (cwd && fallbackTitle) break;
      }
    } catch {}
    finally { await handle?.close().catch(() => {}); }
    return { cwd, title: plainTitle(fallbackTitle, rawId) };
  }

  async _readHeaderTitle(transcriptPath, fallbackId) {
    let handle;
    try {
      handle = await this.filesystem.open(transcriptPath, 'r');
      const stat = await handle.stat();
      const prefix = Buffer.alloc(Math.min(stat.size, PREFIX_BYTES));
      const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
      const lines = prefix.subarray(0, bytesRead).toString('utf8').split('\n');
      for (const line of lines) {
        if (!line.includes('"USER_INPUT"')) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed?.type === 'USER_INPUT' && parsed.source !== 'SYSTEM') {
            const title = extractTitleFromUserContent(parsed.content);
            if (title) return title;
          }
        } catch {}
      }
    } catch {}
    finally { await handle?.close().catch(() => {}); }
    return plainTitle('', fallbackId);
  }

  async _lookup(id) {
    if (!validId(id)) return unavailable('selection-missing');
    const items = await this._scanTranscripts();
    const match = items.find(item => item.id === id);
    if (!match) return unavailable('selection-expired');
    if (match.agent === 'codex') {
      const codexHome = this._codexHome();
      const indexMap = codexHome ? readCodexSessionIndex(codexHome) : null;
      const meta = await this._readCodexHeader(match.rolloutPath, match.rawId || id.replace(/^codex:/, ''), indexMap);
      return {
        status: 'ready',
        threadId: match.id,
        agent: 'codex',
        cwd: meta.cwd || '',
        rolloutPath: match.rolloutPath,
        surface: 'Codex',
        title: `[Codex] ${meta.title}`,
      };
    }
    const hookMap = readHookWorkspaces(this.dataDir);
    const hookInfo = hookMap[id] || null;
    const title = await this._readHeaderTitle(match.rolloutPath, id);
    return {
      status: 'ready',
      threadId: match.id,
      agent: 'antigravity',
      cwd: hookInfo?.cwd || '',
      rolloutPath: match.rolloutPath,
      surface: match.surface,
      title: plainTitle(title, id),
    };
  }

  list() {
    return this._deadline(() => this._list(), () => ({ ...unavailable('local-data-timeout'), threads: [], selectedId: null }));
  }

  async _list() {
    const selectedId = await this._selected();
    const items = await this._scanTranscripts();
    const hookMap = readHookWorkspaces(this.dataDir);
    const codexHome = this._codexHome();
    const codexIndex = codexHome ? readCodexSessionIndex(codexHome) : null;
    const limited = items.slice(0, LIST_LIMIT);
    const threads = await Promise.all(limited.map(async item => {
      if (item.agent === 'codex') {
        const meta = await this._readCodexHeader(item.rolloutPath, item.rawId || item.id.replace(/^codex:/, ''), codexIndex);
        return {
          id: item.id,
          agent: 'codex',
          title: `[Codex] ${meta.title}`,
          workspaceLabel: meta.cwd ? workspaceLabel(meta.cwd) : 'Codex',
        };
      }
      const title = await this._readHeaderTitle(item.rolloutPath, item.id);
      const cwd = hookMap[item.id]?.cwd || '';
      return {
        id: item.id,
        agent: 'antigravity',
        title: plainTitle(title, item.id),
        workspaceLabel: cwd ? workspaceLabel(cwd) : item.surface,
      };
    }));
    const current = threads.some(thread => thread.id === selectedId) ? selectedId : null;
    return { status: 'ready', threads, selectedId: current };
  }

  select(id) {
    const epoch = ++this.selectionEpoch;
    this.selectionController?.abort();
    const controller = new AbortController();
    this.selectionController = controller;
    const assertCurrent = () => {
      if (controller.signal.aborted || epoch !== this.selectionEpoch) throw selectionError('selection-superseded');
    };
    return this._deadline(() => this._select(id, assertCurrent, controller.signal), () => {
      if (epoch === this.selectionEpoch) this.selectionEpoch++;
      controller.abort();
      throw selectionError('selection-timeout');
    }, this.selectionTimeoutMs).finally(() => {
      if (this.selectionController === controller) this.selectionController = null;
    });
  }

  async _select(id, assertCurrent, signal) {
    assertCurrent();
    if (!validId(id)) throw selectionError('selection-missing');
    const checked = await this._lookup(id);
    assertCurrent();
    if (checked.status !== 'ready') throw selectionError(checked.reason);
    if (this.selectionFile) {
      const temporary = `${this.selectionFile}.${process.pid}.${randomUUID()}.tmp`;
      try {
        assertCurrent();
        await this.filesystem.mkdir(path.dirname(this.selectionFile), { recursive: true });
        assertCurrent();
        await this.filesystem.writeFile(temporary, JSON.stringify({ version: 1, selectedId: id }), { flag: 'wx', mode: 0o600, signal });
        assertCurrent();
        await this.filesystem.rename(temporary, this.selectionFile);
        assertCurrent();
      } catch (error) {
        await this.filesystem.rm(temporary, { force: true }).catch(() => {});
        assertCurrent();
        throw selectionError(error?.code === 'selection-superseded' ? error.code : 'selection-save-failed');
      }
    }
    this.selectedId = id;
    this.selectionLoaded = true;
    return { status: 'ready', selectedId: id };
  }

  resolve() {
    return this._deadline(() => this._resolve(), () => unavailable('local-data-timeout'));
  }

  resolveId(id) {
    return this._deadline(() => this._lookup(id), () => unavailable('local-data-timeout'));
  }

  async _resolve() {
    const selection = await this._lookup(await this._selected());
    if (selection.status !== 'ready') return selection;
    const { title, ...safeSelection } = selection;
    return safeSelection;
  }

  readContext(selection) {
    return this._deadline(() => this._readContext(selection), () => unavailable('context-timeout'));
  }

  async _readContext(selection) {
    if (selection?.status !== 'ready' || !validId(selection.threadId)) return unavailable('selection-missing');
    const checked = await this._lookup(selection.threadId);
    if (checked.status !== 'ready') return checked;
    let handle;
    try {
      handle = await this.filesystem.open(checked.rolloutPath, 'r');
      const stat = await handle.stat();
      if (!stat.isFile()) return unavailable('rollout-missing');
      const offset = Math.max(0, stat.size - TAIL_BYTES);
      const tail = Buffer.alloc(stat.size - offset);
      const read = await handle.read(tail, 0, tail.length, offset);
      const lines = tail.subarray(0, read.bytesRead).toString('utf8').split('\n');
      if (offset > 0) lines.shift();
      for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index];
        if (!line) continue;
        if (checked.agent === 'codex') {
          if (!line.includes('"token_count"')) continue;
          try {
            const entry = JSON.parse(line);
            const info = entry?.payload?.type === 'token_count' ? entry.payload.info : null;
            const last = info?.last_token_usage;
            const usedTokens = tokenNumber(last?.input_tokens) ? last.input_tokens : (tokenNumber(last?.total_tokens) ? last.total_tokens : 0);
            if (usedTokens <= 0) continue;
            const windowTokens = tokenNumber(info?.model_context_window) && info.model_context_window > 0 ? info.model_context_window : 258400;
            const used = Math.min(usedTokens, windowTokens);
            return { status: 'ready', usedTokens: used, windowTokens, percent: (used / windowTokens) * 100 };
          } catch {}
          continue;
        }
        if (!line.includes('"PLANNER_RESPONSE"')) continue;
        try {
          const entry = JSON.parse(line);
          if (entry?.type !== 'PLANNER_RESPONSE') continue;
          const inputTokens = tokenNumber(entry.input_tokens) ? entry.input_tokens : 0;
          const cacheReadTokens = tokenNumber(entry.cache_read_tokens) ? entry.cache_read_tokens : 0;
          const usedTokens = inputTokens + cacheReadTokens;
          if (usedTokens <= 0) continue;
          const windowTokens = modelContextWindow(entry.model);
          const used = Math.min(usedTokens, windowTokens);
          return { status: 'ready', usedTokens: used, windowTokens, percent: (used / windowTokens) * 100 };
        } catch {}
      }
      return unavailable('context-missing');
    } catch { return unavailable('rollout-unavailable'); }
    finally { await handle?.close().catch(() => {}); }
  }

  readCompactions(selection) {
    return this._deadline(() => this._readCompactions(selection), () => unavailable('compaction-timeout'));
  }

  async _readCompactions(selection) {
    if (selection?.status !== 'ready' || !validId(selection.threadId)) return unavailable('selection-missing');
    const checked = await this._lookup(selection.threadId);
    if (checked.status !== 'ready') return checked;
    try {
      const stat = await this.filesystem.stat(checked.rolloutPath);
      const complete = stat.size <= 16 * 1024 * 1024;
      const limit = Math.min(stat.size, 16 * 1024 * 1024);
      const handle = await this.filesystem.open(checked.rolloutPath, 'r');
      let count = 0;
      try {
        const buf = Buffer.alloc(limit);
        const { bytesRead } = await handle.read(buf, 0, limit, stat.size - limit);
        const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
        for (const line of lines) {
          if (!line) continue;
          if (line.includes('"COMPACTION"') || line.includes('"CONTEXT_COMPACTION"') || line.includes('"compacted"')) {
            try {
              const entry = JSON.parse(line);
              const t = String(entry?.type || '').toLowerCase();
              if (t.includes('compact')) count++;
            } catch {}
          }
        }
      } finally { await handle.close(); }
      return { status: 'ready', count, complete };
    } catch {
      return unavailable('compaction-unavailable');
    }
  }
}

module.exports = { ConversationReader, modelContextWindow, extractTitleFromUserContent };
