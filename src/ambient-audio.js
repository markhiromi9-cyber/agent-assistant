(function (root) {
  'use strict';

  // Zero-asset procedural ambient focus soundscapes built on pure Web Audio API.
  // Generates seamless rain, ocean surf, cozy fireplace crackle, and soft cafe hum.
  const PRESETS = [
    { id: 'rain', labelZh: '🌧️ 雨声', labelEn: '🌧️ Rain' },
    { id: 'ocean', labelZh: '🌊 海浪', labelEn: '🌊 Ocean' },
    { id: 'fire', labelZh: '🔥 壁炉', labelEn: '🔥 Fire' },
    { id: 'cafe', labelZh: '☕ 咖啡', labelEn: '☕ Cafe' },
  ];

  function createNoiseBuffer(ctx, kind = 'pink', seconds = 3) {
    const length = Math.max(4096, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const out = buffer.getChannelData(ch);
      if (kind === 'brown') {
        let last = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          last = (last + 0.025 * white) / 1.025;
          out[i] = Math.max(-1, Math.min(1, last * 3.4));
        }
      } else {
        // Paul Kellet pink noise filter
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          out[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.095));
          b6 = white * 0.115926;
        }
      }
      // Crossfade loop seam so looping is 100% click-free
      const fade = Math.min(2048, Math.floor(length * 0.04));
      for (let i = 0; i < fade; i++) {
        const t = i / fade;
        out[i] = out[i] * t + out[length - fade + i] * (1 - t);
      }
    }
    return buffer;
  }

  function create() {
    let ctx = null;
    let masterGain = null;
    let activeNodes = [];
    let crackleTimer = null;
    let presetId = 'rain';
    let playing = false;
    let volume = 0.35;

    function ensureContext() {
      const AudioCtx = root.AudioContext || root.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!ctx) {
        ctx = new AudioCtx();
        masterGain = ctx.createGain();
        masterGain.gain.value = 0.0001;
        masterGain.connect(ctx.destination);
      }
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      return ctx;
    }

    function teardownNodes() {
      clearInterval(crackleTimer);
      crackleTimer = null;
      for (const node of activeNodes) {
        try { node.stop?.(); } catch {}
        try { node.disconnect?.(); } catch {}
      }
      activeNodes = [];
    }

    function buildPreset(id) {
      const audio = ensureContext();
      if (!audio) return false;
      teardownNodes();

      if (id === 'rain') {
        const src = audio.createBufferSource();
        src.buffer = createNoiseBuffer(audio, 'pink', 3);
        src.loop = true;
        const hp = audio.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 320;
        const lp = audio.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 3800;
        src.connect(hp); hp.connect(lp); lp.connect(masterGain);
        src.start();
        activeNodes.push(src, hp, lp);
      } else if (id === 'ocean') {
        const src = audio.createBufferSource();
        src.buffer = createNoiseBuffer(audio, 'brown', 4);
        src.loop = true;
        const lp = audio.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 680;
        const surfGain = audio.createGain();
        surfGain.gain.value = 0.65;
        const lfo = audio.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = 0.13;
        const lfoDepth = audio.createGain();
        lfoDepth.gain.value = 0.35;
        lfo.connect(lfoDepth); lfoDepth.connect(surfGain.gain);
        src.connect(lp); lp.connect(surfGain); surfGain.connect(masterGain);
        src.start(); lfo.start();
        activeNodes.push(src, lp, surfGain, lfo, lfoDepth);
      } else if (id === 'fire') {
        const src = audio.createBufferSource();
        src.buffer = createNoiseBuffer(audio, 'brown', 3);
        src.loop = true;
        const lp = audio.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 340;
        src.connect(lp); lp.connect(masterGain);
        src.start();
        activeNodes.push(src, lp);
        crackleTimer = setInterval(() => {
          if (!ctx || !playing) return;
          if (Math.random() > 0.45) return;
          const pop = ctx.createBufferSource();
          const buf = ctx.createBuffer(1, 320, ctx.sampleRate);
          const data = buf.getChannelData(0);
          for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / 55);
          pop.buffer = buf;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = 1800 + Math.random() * 2200;
          const g = ctx.createGain();
          g.gain.value = 0.25 + Math.random() * 0.35;
          pop.connect(bp); bp.connect(g); g.connect(masterGain);
          pop.start();
        }, 280);
      } else {
        // Warm soft cafe hum
        const src = audio.createBufferSource();
        src.buffer = createNoiseBuffer(audio, 'pink', 4);
        src.loop = true;
        const bp = audio.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 620;
        bp.Q.value = 0.55;
        const hum = audio.createOscillator();
        hum.type = 'sine';
        hum.frequency.value = 110;
        const humGain = audio.createGain();
        humGain.gain.value = 0.03;
        src.connect(bp); bp.connect(masterGain);
        hum.connect(humGain); humGain.connect(masterGain);
        src.start(); hum.start();
        activeNodes.push(src, bp, hum, humGain);
      }

      const now = audio.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(Math.max(0.01, volume * 0.65), now, 0.12);
      return true;
    }

    return {
      presets: PRESETS,
      getState() {
        return { playing, presetId, volume };
      },
      play(nextPreset = presetId) {
        if (PRESETS.some(p => p.id === nextPreset)) presetId = nextPreset;
        playing = true;
        return buildPreset(presetId);
      },
      stop() {
        playing = false;
        if (ctx && masterGain) {
          const now = ctx.currentTime;
          masterGain.gain.cancelScheduledValues(now);
          masterGain.gain.setTargetAtTime(0.0001, now, 0.08);
          setTimeout(() => { if (!playing) teardownNodes(); }, 220);
        } else {
          teardownNodes();
        }
      },
      toggle(nextPreset = presetId) {
        if (playing && nextPreset === presetId) { this.stop(); return false; }
        this.play(nextPreset);
        return true;
      },
      setVolume(nextVol) {
        volume = Math.max(0.05, Math.min(1, Number(nextVol) || 0.35));
        if (ctx && masterGain && playing) {
          masterGain.gain.setTargetAtTime(volume * 0.65, ctx.currentTime, 0.06);
        }
        return volume;
      },
    };
  }

  root.MaidAmbientAudio = { PRESETS, create };
})(typeof window !== 'undefined' ? window : globalThis);
