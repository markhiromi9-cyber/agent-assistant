'use strict';

// Lightweight local PC system vitals sampler (CPU %, RAM GB/%, uptime, idle sleep).
// Pure Node `os` module with zero external processes or polling bloat.
const os = require('node:os');

function snapshotCpuTimes() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times || {};
    idle += t.idle || 0;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.irq || 0) + (t.idle || 0);
  }
  return { idle, total, cores: cpus.length };
}

class SystemVitalsMonitor {
  constructor({ intervalMs = 3000, getIdleSeconds = null, onUpdate = null } = {}) {
    this.intervalMs = intervalMs;
    this.getIdleSeconds = typeof getIdleSeconds === 'function' ? getIdleSeconds : () => 0;
    this.onUpdate = typeof onUpdate === 'function' ? onUpdate : null;
    this.prevCpu = snapshotCpuTimes();
    this.timer = null;
    this.closed = false;
    this.last = this._sample(false);
  }

  _sample(useDelta = true) {
    const nowCpu = snapshotCpuTimes();
    let cpuPercent = 0;
    if (useDelta && this.prevCpu) {
      const idleDiff = Math.max(0, nowCpu.idle - this.prevCpu.idle);
      const totalDiff = Math.max(0, nowCpu.total - this.prevCpu.total);
      cpuPercent = totalDiff > 0 ? Math.max(0, Math.min(100, Math.round(((totalDiff - idleDiff) / totalDiff) * 100))) : 0;
    }
    this.prevCpu = nowCpu;
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const memPercent = totalMem > 0 ? Math.max(0, Math.min(100, Math.round((usedMem / totalMem) * 100))) : 0;
    let idleSeconds = 0;
    try {
      const raw = Number(this.getIdleSeconds());
      if (Number.isFinite(raw) && raw >= 0) idleSeconds = Math.floor(raw);
    } catch {}
    return {
      cpuPercent,
      cpuCores: nowCpu.cores,
      memPercent,
      memUsedGb: Number((usedMem / (1024 ** 3)).toFixed(1)),
      memTotalGb: Number((totalMem / (1024 ** 3)).toFixed(1)),
      uptimeSeconds: Math.floor(os.uptime()),
      idleSeconds,
      sampledAt: Date.now(),
    };
  }

  snapshot() {
    return { ...this.last };
  }

  sampleNow() {
    this.last = this._sample(true);
    if (!this.closed && this.onUpdate) this.onUpdate(this.snapshot());
    return this.snapshot();
  }

  start() {
    if (this.closed || this.timer) return;
    this.timer = setInterval(() => {
      if (!this.closed) this.sampleNow();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = null;
  }
}

function demoVitals() {
  return {
    cpuPercent: 24,
    cpuCores: 16,
    memPercent: 52,
    memUsedGb: 16.6,
    memTotalGb: 32.0,
    uptimeSeconds: 18420,
    idleSeconds: 0,
    sampledAt: Date.now(),
  };
}

module.exports = {
  SystemVitalsMonitor,
  snapshotCpuTimes,
  demoVitals,
};
