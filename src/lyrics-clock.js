(function initLyricsClock(global) {
  'use strict';

  function createLyricsClock({
    nowWall = () => Date.now(),
    nowPerf = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  } = {}) {
    const state = {
      trackKey: '',
      trackGeneration: 0,
      status: 'stopped',
      hasTimeline: false,
      durationMs: 0,
      playbackRate: 1,
      samplePosMs: 0,
      sampleLastUpdatedUtcMs: 0,
      sampleSampledAtMs: 0,
      basePosMs: 0,
      basePerfMs: 0,
      hasAnchor: false,
    };
    const manual = {
      trackKey: '',
      basePosMs: 0,
      basePerfMs: 0,
      pausedPosMs: 0,
      active: false,
      activePlainIdx: -1,
    };

    function clampPos(pos) {
      let p = Math.max(0, Number(pos) || 0);
      if (state.durationMs > 0) p = Math.min(state.durationMs, p);
      return p;
    }

    function projectRunning(perfNow) {
      if (!state.hasAnchor) return 0;
      let pos = state.basePosMs;
      if (state.status === 'playing') {
        pos += Math.max(0, perfNow - state.basePerfMs) * state.playbackRate;
      }
      return clampPos(pos);
    }

    function sync(media = {}) {
      const m = media && typeof media === 'object' ? media : {};
      const active = m.active === true;
      const trackKey = active && m.title ? `${m.title}||${m.artist || ''}` : '';
      const gen = Number(m.trackGeneration) || 0;
      const nextStatus = active ? (m.status || 'stopped') : 'stopped';
      const nextHasTimeline = active && m.hasTimeline === true;
      const nextPos = Math.max(0, Number(m.positionMs) || 0);
      const nextDuration = Math.max(0, Number(m.durationMs) || 0);
      const nextRate = Number(m.playbackRate) > 0 && Number(m.playbackRate) <= 4 ? Number(m.playbackRate) : 1;
      const nextLastUpdated = Number(m.lastUpdatedUtcMs) || 0;
      const nextSampledAt = Number(m.sampledAtMs) || 0;

      const wallNow = nowWall();
      const perfNow = nowPerf();
      const trackChanged = trackKey !== state.trackKey || gen !== state.trackGeneration;
      const statusChanged = nextStatus !== state.status;
      const timelineChanged = nextHasTimeline !== state.hasTimeline;
      const rateChanged = nextRate !== state.playbackRate;
      const durationChanged = nextDuration !== state.durationMs;

      if (trackChanged) {
        manual.trackKey = trackKey;
        manual.basePosMs = 0;
        manual.basePerfMs = 0;
        manual.pausedPosMs = 0;
        manual.active = false;
        manual.activePlainIdx = -1;
      } else if (manual.active) {
        const wasPlaying = state.status === 'playing';
        const nowPlaying = nextStatus === 'playing';
        if (wasPlaying && !nowPlaying) {
          manual.pausedPosMs = manual.basePosMs + Math.max(0, perfNow - manual.basePerfMs) * state.playbackRate;
        } else if (!wasPlaying && nowPlaying) {
          manual.basePosMs = manual.pausedPosMs;
          manual.basePerfMs = perfNow;
        }
      }

      const sampleChanged = nextPos !== state.samplePosMs ||
        (nextLastUpdated > 0 && nextLastUpdated !== state.sampleLastUpdatedUtcMs);

      if (!trackChanged && !statusChanged && !timelineChanged && !rateChanged && !sampleChanged && state.hasAnchor) {
        if (durationChanged) state.durationMs = nextDuration;
        return { trackChanged: false, reanchored: false };
      }

      // Project trusted SMTC sample forward to its exact position AT RECEIPT so basePerfMs
      // is always monotonic and positive (fixes frozen lyrics when opening stage mid-song!).
      let projectedAtReceipt = nextPos;
      if (nextStatus === 'playing' && nextHasTimeline) {
        if (nextLastUpdated > 0 && Math.abs(wallNow - nextLastUpdated) < 60 * 60 * 1000) {
          const ageMs = Math.max(0, wallNow - nextLastUpdated);
          projectedAtReceipt = nextPos + ageMs * nextRate;
        } else if (nextSampledAt > 0 && Math.abs(wallNow - nextSampledAt) < 30_000) {
          const ageMs = Math.max(0, wallNow - nextSampledAt);
          projectedAtReceipt = nextPos + ageMs * nextRate;
        }
      }
      if (nextDuration > 0) projectedAtReceipt = Math.min(nextDuration, projectedAtReceipt);
      projectedAtReceipt = Math.max(0, projectedAtReceipt);

      const wasPlaying = state.status === 'playing';
      const currentRunning = state.hasAnchor && !trackChanged ? projectRunning(perfNow) : -1;

      state.trackKey = trackKey;
      state.trackGeneration = gen;
      state.status = nextStatus;
      state.hasTimeline = nextHasTimeline;
      state.durationMs = nextDuration;
      state.playbackRate = nextRate;
      state.samplePosMs = nextPos;
      state.sampleLastUpdatedUtcMs = nextLastUpdated;
      state.sampleSampledAtMs = nextSampledAt;

      if (!nextHasTimeline || !active) {
        state.basePosMs = 0;
        state.basePerfMs = perfNow;
        state.hasAnchor = false;
        return { trackChanged, reanchored: true };
      }

      if (!trackChanged && statusChanged && wasPlaying && nextStatus !== 'playing' && currentRunning >= 0) {
        const freezePos = Math.abs(projectedAtReceipt - currentRunning) < 1200 ? currentRunning : projectedAtReceipt;
        state.basePosMs = clampPos(freezePos);
        state.basePerfMs = perfNow;
        state.hasAnchor = true;
        return { trackChanged: false, reanchored: true };
      }

      // Absorb minor (< 900ms) SMTC poll jitter while continuously playing so lines never bounce backwards
      if (!trackChanged && !statusChanged && !timelineChanged && !rateChanged && state.hasAnchor && nextStatus === 'playing' && currentRunning >= 0) {
        if (Math.abs(projectedAtReceipt - currentRunning) < 900) {
          return { trackChanged: false, reanchored: false };
        }
      }

      state.basePosMs = projectedAtReceipt;
      state.basePerfMs = perfNow;
      state.hasAnchor = true;
      return { trackChanged, reanchored: true };
    }

    function positionMs(perfNow = nowPerf(), delayMs = 0) {
      let hasPos = false;
      let rawPos = 0;
      if (state.hasTimeline && state.hasAnchor) {
        hasPos = true;
        rawPos = projectRunning(perfNow);
      } else if (manual.active && manual.trackKey === state.trackKey) {
        hasPos = true;
        if (state.status === 'playing') {
          rawPos = manual.basePosMs + Math.max(0, perfNow - manual.basePerfMs) * state.playbackRate;
        } else {
          rawPos = manual.pausedPosMs;
        }
      }
      if (!hasPos) return -1;
      const offset = Number(delayMs) || 0;
      return Math.max(0, rawPos - offset);
    }

    function setManualPosition(lyricTimeMs, plainIdx = -1, delayMs = 0) {
      const perfNow = nowPerf();
      const mediaPos = Math.max(0, Number(lyricTimeMs) || 0) + (Number(delayMs) || 0);
      manual.trackKey = state.trackKey;
      manual.basePosMs = mediaPos;
      manual.pausedPosMs = mediaPos;
      manual.basePerfMs = perfNow;
      manual.active = true;
      manual.activePlainIdx = plainIdx;
    }

    function setActivePlainIdx(idx) {
      manual.activePlainIdx = idx;
    }

    function getActivePlainIdx() {
      return manual.activePlainIdx;
    }

    return {
      sync,
      positionMs,
      setManualPosition,
      setActivePlainIdx,
      getActivePlainIdx,
      getState: () => ({ ...state }),
    };
  }

  const api = { createLyricsClock };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.MaidLyricsClock = api;
})(typeof window !== 'undefined' ? window : globalThis);
