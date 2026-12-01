'use strict';

// Antigravity 5-hour rolling window & weekly pool reset forecast.
// Pure local calculation from observed Antigravity usage snapshots (never hits codex-reset.com).
const SOURCE = 'https://antigravity.google/docs';
const INTERVAL = 60000;

function empty() {
  return {
    source: SOURCE,
    probability24h: null,
    probability48h: null,
    confidence: 'high',
    lastResetAt: null,
    updatedAt: null,
    fetchedAt: null,
    signal: null,
  };
}

class ResetForecast {
  constructor({ getSnapshot = () => null, onChange = () => {}, now = Date.now, demo = false } = {}) {
    this.getSnapshot = getSnapshot;
    this.onChange = onChange;
    this.now = now;
    this.demo = demo;
    this.enabled = false;
    this.closed = false;
    this.timer = null;
  }

  snapshot() {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    if (!this.enabled) return { ...empty(), status: 'disabled' };
    if (this.demo) {
      return {
        ...empty(),
        status: 'demo',
        probability24h: 100,
        probability48h: 100,
        confidence: 'high',
        lastResetAt: new Date(nowMs - 3 * 3600 * 1000).toISOString(),
        updatedAt: nowIso,
        fetchedAt: nowIso,
        signal: {
          id: 'demo-5h-window',
          at: nowIso,
          state: 'active',
          pending: null,
          score: 93,
          kind: 'watch',
          url: SOURCE,
          summary: 'Antigravity 5 小时滑动窗口运行正常，到时自动释放额度。',
          deadlineAt: new Date(nowMs + 5209 * 1000).toISOString(),
          deadlineKind: 'observation',
          deadlineQuote: '5 小时滑动窗口倒计时（演示数据）',
          deadlineSource: SOURCE,
        },
      };
    }

    const snap = this.getSnapshot();
    const bucket = snap?.buckets?.[0];
    const primary = bucket?.primary;
    if (!primary || !Number.isFinite(primary.resetsAt)) {
      return {
        ...empty(),
        status: snap?.status === 'connecting' ? 'connecting' : 'offline',
        updatedAt: snap?.updatedAt || nowIso,
        fetchedAt: nowIso,
      };
    }
    const deadlineMs = primary.resetsAt * 1000;
    const expired = deadlineMs <= nowMs;
    const windowStartIso = new Date(deadlineMs - 5 * 3600 * 1000).toISOString();
    return {
      ...empty(),
      status: 'live',
      probability24h: 100,
      probability48h: 100,
      confidence: snap?.sourceKind === 'quota-snapshot' ? 'high' : 'medium',
      lastResetAt: windowStartIso,
      updatedAt: snap?.updatedAt || nowIso,
      fetchedAt: nowIso,
      signal: {
        id: `window-${primary.resetsAt}`,
        at: snap?.updatedAt || nowIso,
        state: expired ? 'expired' : 'active',
        pending: null,
        score: 93,
        kind: 'watch',
        url: SOURCE,
        summary: `当前窗口剩余约 ${primary.remainingPercent ?? '--'}%（${bucket.name || 'Antigravity'}）`,
        deadlineAt: new Date(deadlineMs).toISOString(),
        deadlineKind: 'observation',
        deadlineQuote: '基于 Antigravity 本地 5 小时滑动窗口推算',
        deadlineSource: SOURCE,
      },
    };
  }

  setEnabled(enabled) {
    if (this.closed || this.enabled === !!enabled) return;
    this.enabled = !!enabled;
    clearTimeout(this.timer);
    if (this.enabled && !this.demo) {
      this.timer = setInterval(() => { if (!this.closed && this.enabled) this.onChange(); }, INTERVAL);
      this.timer.unref?.();
    }
    this.onChange();
  }

  async refresh() {
    this.onChange();
    return this.snapshot();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }
}

module.exports = { ResetForecast, SOURCE, INTERVAL };
