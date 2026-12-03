'use strict';

// Playful cursor-chasing physics engine for Starcat's Red Laser Pointer mode.
// Tracks cursor position smoothly with acceleration/deceleration along the active
// workArea bottom edge: sprints toward the red dot, hops eagerly when the dot is
// held overhead ("watching"), pounces with reward when lowered within reach, and
// auto-stops cleanly if the cursor stays still for 30 seconds.

const TICK_MS = 16; // ~60fps smooth chase & laser dot tracking
const MAX_SPEED_PX_PER_SEC = 310;
const ACCEL_PX_PER_SEC2 = 980;
const POUNCE_REACH_X = 52;
const WATCH_RANGE_X = 58;
const POUNCE_COOLDOWN_MS = 1320;
const POUNCE_HOLD_MS = 1050;
const IDLE_AUTO_STOP_MS = 30_000;
const EDGE_MARGIN = 8;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

class LaserChaseEngine {
  constructor({
    getCursor,
    getBounds,
    getArea,
    isAllowed,
    onStep,
    onPounce,
    onPhaseChange,
    onAutoStop,
    now = () => Date.now(),
  }) {
    this.getCursor = getCursor;
    this.getBounds = getBounds;
    this.getArea = getArea;
    this.isAllowed = isAllowed;
    this.onStep = onStep;
    this.onPounce = typeof onPounce === 'function' ? onPounce : null;
    this.onPhaseChange = typeof onPhaseChange === 'function' ? onPhaseChange : null;
    this.onAutoStop = typeof onAutoStop === 'function' ? onAutoStop : null;
    this.now = now;

    this.active = false;
    this.phase = 'idle'; // 'idle' | 'chasing' | 'watching' | 'pouncing'
    this.direction = 0; // -1 left | 0 still | 1 right
    this.velocityX = 0;
    this.posX = null;
    this.posY = null;
    this.lastTickAt = 0;
    this.pounceUntil = 0;
    this.lastCursor = null;
    this.lastCursorMovedAt = 0;
    this.timer = null;
    this.closed = false;
  }

  state() {
    return {
      active: this.active,
      phase: this.phase,
      direction: this.direction,
    };
  }

  _setPhase(nextPhase, nextDir = this.direction) {
    if (this.phase === nextPhase && this.direction === nextDir) return;
    this.phase = nextPhase;
    this.direction = nextDir;
    this.onPhaseChange?.(this.state());
  }

  start() {
    if (this.closed || this.active) return false;
    this.active = true;
    this.velocityX = 0;
    this.posX = null;
    this.posY = null;
    this.pounceUntil = 0;
    const t = this.now();
    this.lastTickAt = t;
    this.lastCursorMovedAt = t;
    this.lastCursor = null;
    this._setPhase('watching', 0);
    if (!this.timer) {
      this.timer = setInterval(() => this.tick(), TICK_MS);
      this.timer.unref?.();
    }
    return true;
  }

  stop(reason = 'manual') {
    if (!this.active) return false;
    this.active = false;
    this.velocityX = 0;
    this.posX = null;
    this.posY = null;
    clearInterval(this.timer);
    this.timer = null;
    this._setPhase('idle', 0);
    if (reason === 'idle') this.onAutoStop?.();
    return true;
  }

  tick() {
    if (this.closed || !this.active) return;
    const nowMs = this.now();
    const dt = clamp((nowMs - this.lastTickAt) / 1000, 0.004, 0.06);
    this.lastTickAt = nowMs;

    const cursor = this.getCursor?.();
    if (!cursor || !Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return;

    // Auto-stop if cursor stays still for 30s
    if (!this.lastCursor || Math.hypot(cursor.x - this.lastCursor.x, cursor.y - this.lastCursor.y) > 3) {
      this.lastCursor = { x: cursor.x, y: cursor.y };
      this.lastCursorMovedAt = nowMs;
    } else if (nowMs - this.lastCursorMovedAt >= IDLE_AUTO_STOP_MS) {
      this.stop('idle');
      return;
    }

    if (!this.isAllowed?.()) {
      this.velocityX = 0;
      this.posX = null;
      this.posY = null;
      return;
    }

    const bounds = this.getBounds?.();
    const area = this.getArea?.(bounds, cursor);
    if (!bounds || !area) return;

    if (this.posX === null) this.posX = bounds.x;
    if (this.posY === null) this.posY = bounds.y;

    // During pounce celebration hold, keep pouncing pose cleanly through the full lunge & pin impact
    if (nowMs < this.pounceUntil) {
      this.velocityX = 0;
      if (this.phase === 'pouncing' && nowMs >= this.pounceUntil - (POUNCE_COOLDOWN_MS - POUNCE_HOLD_MS)) {
        this._setPhase('watching', this.direction);
      }
      return;
    }

    const minX = area.x + EDGE_MARGIN;
    const maxX = Math.max(minX, area.x + area.width - bounds.width - EDGE_MARGIN);
    const groundY = area.y + area.height - bounds.height;

    // Target X aligns Starcat's character center with the red dot
    const desiredCenterX = clamp(cursor.x, minX + bounds.width / 2, maxX + bounds.width / 2);
    const currentCenterX = this.posX + bounds.width / 2;
    const dx = desiredCenterX - currentCenterX;
    const absDx = Math.abs(dx);

    // Smoothly settle Y down to the bottom edge if Starcat started floating higher up
    const dy = groundY - this.posY;
    if (Math.abs(dy) > 1) {
      this.posY += Math.sign(dy) * Math.min(Math.abs(dy), 320 * dt);
    } else {
      this.posY = groundY;
    }

    // Check vertical reach: cursor is within Starcat's body band (lower 72% of widget window)
    const bodyTopY = this.posY + bounds.height * 0.28;
    const cursorInReachY = cursor.y >= bodyTopY - 24 && cursor.y <= this.posY + bounds.height + 40;

    if (absDx <= POUNCE_REACH_X && cursorInReachY && Math.abs(dy) < 12) {
      this.velocityX = 0;
      this.pounceUntil = nowMs + POUNCE_COOLDOWN_MS;
      const dir = absDx > 2 ? (dx > 0 ? 1 : -1) : (this.direction || -1);
      // Slide slightly toward the dot on impact so the forward pounce lands right over it
      const lungeStep = clamp(dx * 0.45, -24, 24);
      this.posX = clamp(this.posX + lungeStep, minX, maxX);
      this._setPhase('pouncing', dir);
      this.onStep?.({ x: Math.round(this.posX), y: Math.round(this.posY), area, cursor, direction: dir, phase: 'pouncing' });
      this.onPounce?.({ x: Math.round(this.posX), y: Math.round(this.posY), direction: dir, cursor, area });
      return;
    }

    if (absDx <= WATCH_RANGE_X && !cursorInReachY) {
      // Laser dot is held up high right above Starcat!
      this.velocityX *= 0.72;
      const dir = absDx > 4 ? (dx > 0 ? 1 : -1) : (this.direction || -1);
      this._setPhase('watching', dir);
      this.onStep?.({ x: Math.round(this.posX), y: Math.round(this.posY), area, cursor, direction: dir, phase: 'watching' });
      return;
    }

    // Smooth velocity-ramped sprint toward the laser dot!
    const targetSpeed = Math.min(MAX_SPEED_PX_PER_SEC, Math.max(95, absDx * 2.4));
    const desiredVx = Math.sign(dx) * targetSpeed;
    const dv = desiredVx - this.velocityX;
    const maxStepV = ACCEL_PX_PER_SEC2 * dt;
    this.velocityX += clamp(dv, -maxStepV, maxStepV);

    this.posX = clamp(this.posX + this.velocityX * dt, minX, maxX);
    const dir = this.velocityX >= 0 ? 1 : -1;
    this._setPhase('chasing', dir);
    this.onStep?.({ x: Math.round(this.posX), y: Math.round(this.posY), area, cursor, direction: dir, phase: 'chasing' });
  }

  close() {
    this.closed = true;
    this.stop('close');
  }
}

module.exports = {
  LaserChaseEngine,
  MAX_SPEED_PX_PER_SEC,
  POUNCE_REACH_X,
  IDLE_AUTO_STOP_MS,
};
