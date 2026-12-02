'use strict';

// Autonomous bottom-edge desktop wandering engine for Antigravity Maid Widget.
// Smoothly eases Starcat along the active display's bottom workArea edge, pauses
// politely whenever the pointer hovers, user drags, sleeps, or containment is active.

const SPEED_PX_PER_SEC = Object.freeze({
  slow: 46,
  cozy: 74,
  lively: 112,
});

const EDGE_MARGIN = 12;
const TICK_MS = 24; // ~42 fps native bounds updates — silky yet ultra-low CPU

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function easeInOutQuad(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

class WanderEngine {
  constructor({
    getBounds,
    getArea,
    isAllowed,
    getSpeed = () => 'cozy',
    onStep,
    onRest,
    onPhaseChange,
    now = () => Date.now(),
    random = Math.random,
  }) {
    this.getBounds = getBounds;
    this.getArea = getArea;
    this.isAllowed = isAllowed;
    this.getSpeed = getSpeed;
    this.onStep = onStep;
    this.onRest = typeof onRest === 'function' ? onRest : null;
    this.onPhaseChange = typeof onPhaseChange === 'function' ? onPhaseChange : null;
    this.now = now;
    this.random = random;

    this.enabled = false;
    this.phase = 'paused'; // 'paused' | 'resting' | 'strolling'
    this.direction = 0; // -1 left | 0 still | 1 right
    this.pausedUntil = 0;
    this.restUntil = 0;
    this.leg = null; // { startX, startY, targetX, targetY, startAt, durationMs }
    this.timer = null;
    this.closed = false;
  }

  state() {
    return {
      enabled: this.enabled,
      active: this.enabled && this.phase === 'strolling',
      phase: this.phase,
      direction: this.direction,
    };
  }

  _setPhase(nextPhase, nextDir = 0) {
    if (this.phase === nextPhase && this.direction === nextDir) return;
    this.phase = nextPhase;
    this.direction = nextDir;
    this.onPhaseChange?.(this.state());
  }

  setEnabled(flag) {
    const next = flag === true;
    if (next === this.enabled) return;
    this.enabled = next;
    this.leg = null;
    if (!next) {
      this._stopTimer();
      this._setPhase('paused', 0);
      return;
    }
    this.restUntil = this.now() + 900;
    this._setPhase('resting', 0);
    this._startTimer();
  }

  pauseFor(ms = 1500) {
    const until = this.now() + Math.max(200, ms);
    if (until > this.pausedUntil) this.pausedUntil = until;
    if (this.leg) {
      this.leg = null;
      if (this.enabled) this._setPhase('paused', 0);
    }
  }

  _startTimer() {
    if (this.closed || this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  _stopTimer() {
    clearInterval(this.timer);
    this.timer = null;
  }

  _pickNextLeg(bounds, area, nowMs) {
    const minX = area.x + EDGE_MARGIN;
    const maxX = Math.max(minX, area.x + area.width - bounds.width - EDGE_MARGIN);
    const span = maxX - minX;
    const targetY = area.y + area.height - bounds.height;
    if (span < 40) return null;

    const currentX = clamp(bounds.x, minX, maxX);
    // Prefer strolling toward the roomier side with randomized distance (180px..560px)
    const leftRoom = currentX - minX;
    const rightRoom = maxX - currentX;
    let dir;
    if (leftRoom < 140) dir = 1;
    else if (rightRoom < 140) dir = -1;
    else dir = this.random() < 0.5 ? -1 : 1;

    const room = dir > 0 ? rightRoom : leftRoom;
    const dist = Math.min(room, Math.max(140, Math.round(180 + this.random() * Math.min(420, Math.max(180, room)))));
    const targetX = Math.round(clamp(currentX + dir * dist, minX, maxX));
    const travel = Math.hypot(targetX - bounds.x, targetY - bounds.y);
    if (travel < 24) return null;

    const speedName = this.getSpeed();
    const baseSpeed = SPEED_PX_PER_SEC[speedName] || SPEED_PX_PER_SEC.cozy;
    const speed = baseSpeed * (0.88 + this.random() * 0.24);
    const durationMs = Math.max(1200, Math.round((travel / speed) * 1000));
    return {
      startX: bounds.x,
      startY: bounds.y,
      targetX,
      targetY,
      startAt: nowMs,
      durationMs,
      direction: targetX >= bounds.x ? 1 : -1,
    };
  }

  tick() {
    if (this.closed || !this.enabled) return;
    const nowMs = this.now();
    if (nowMs < this.pausedUntil || !this.isAllowed()) {
      if (this.leg) this.leg = null;
      this._setPhase('paused', 0);
      return;
    }

    const bounds = this.getBounds();
    const area = this.getArea(bounds);
    if (!bounds || !area) {
      this._setPhase('paused', 0);
      return;
    }

    if (!this.leg) {
      if (this.phase === 'paused') {
        this.restUntil = nowMs + 900;
        this._setPhase('resting', 0);
        return;
      }
      if (nowMs < this.restUntil) return;
      const leg = this._pickNextLeg(bounds, area, nowMs);
      if (!leg) {
        this.restUntil = nowMs + 3000;
        this._setPhase('resting', 0);
        return;
      }
      this.leg = leg;
      this._setPhase('strolling', leg.direction);
    }

    const progress = clamp((nowMs - this.leg.startAt) / this.leg.durationMs, 0, 1);
    const eased = easeInOutQuad(progress);
    const x = Math.round(this.leg.startX + (this.leg.targetX - this.leg.startX) * eased);
    const y = Math.round(this.leg.startY + (this.leg.targetY - this.leg.startY) * eased);
    this.onStep({ x, y, area, progress, direction: this.leg.direction });

    if (progress >= 1) {
      const endPos = { x: this.leg.targetX, y: this.leg.targetY, area };
      this.leg = null;
      const restMs = Math.round(4200 + this.random() * 5800);
      this.restUntil = nowMs + restMs;
      this._setPhase('resting', 0);
      this.onRest?.(endPos);
    }
  }

  close() {
    this.closed = true;
    this.enabled = false;
    this.leg = null;
    this._stopTimer();
  }
}

module.exports = {
  WanderEngine,
  SPEED_PX_PER_SEC,
  easeInOutQuad,
};
