(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CharacterTheme = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Periwinkle-lavender & pastel star-violet theme matching the Starcat character
  const STARCAT_CHEEK_THEME = {
    '--theme-outline': '#6a61ad',
    '--theme-fill-start': '#ffffff',
    '--theme-fill-end': '#f6f2ff',
    '--theme-text': '#322b4d',
    '--theme-accent': '#5c4fa3',
    '--theme-muted': '#726996',
    '--theme-track': '#ebe6f8',
    '--theme-progress-start': '#d49ef0',
    '--theme-progress-end': '#6f64bf',
    '--theme-pill': '#f0ebfc',
    '--theme-pill-hover': '#e3daf8',
    '--theme-soft': '#fbf9ff',
    '--theme-toolbar-border': '#dfd7f2',
    '--theme-toolbar-text': '#675ca3',
    '--theme-notice': '#2e264a',
    '--theme-quota-base': '#584b9e',
    '--theme-quota-mid': '#9b74cf',
    '--theme-quota-deep': '#41357a',
    '--theme-quota-glow': '#e2cffc',
  };

  const STARCAT_FRAGILE_THEME = {
    '--theme-outline': '#8b5e9c',
    '--theme-fill-start': '#ffffff',
    '--theme-fill-end': '#fdf4fb',
    '--theme-text': '#3f2a47',
    '--theme-accent': '#7e4a91',
    '--theme-muted': '#84658f',
    '--theme-track': '#f2e4f5',
    '--theme-progress-start': '#e5a4d6',
    '--theme-progress-end': '#8b5ca8',
    '--theme-pill': '#f7e9f9',
    '--theme-pill-hover': '#ecd6f0',
    '--theme-soft': '#fefaff',
    '--theme-toolbar-border': '#e9d5ee',
    '--theme-toolbar-text': '#825596',
    '--theme-notice': '#3a2242',
    '--theme-quota-base': '#76438a',
    '--theme-quota-mid': '#b96da9',
    '--theme-quota-deep': '#572f69',
    '--theme-quota-glow': '#f2c8e8',
  };

  const STARCAT_STARLIGHT_THEME = {
    '--theme-outline': '#5a53a0',
    '--theme-fill-start': '#ffffff',
    '--theme-fill-end': '#f2f1ff',
    '--theme-text': '#282647',
    '--theme-accent': '#4a438f',
    '--theme-muted': '#64608c',
    '--theme-track': '#e4e3f6',
    '--theme-progress-start': '#a8a2e8',
    '--theme-progress-end': '#5b53a6',
    '--theme-pill': '#eae9fa',
    '--theme-pill-hover': '#dad8f5',
    '--theme-soft': '#f9f9ff',
    '--theme-toolbar-border': '#d8d6f0',
    '--theme-toolbar-text': '#575096',
    '--theme-notice': '#242142',
    '--theme-quota-base': '#48408c',
    '--theme-quota-mid': '#7b74c7',
    '--theme-quota-deep': '#342d6e',
    '--theme-quota-glow': '#cdc9fb',
  };

  // Cool icy periwinkle-lavender & midnight gothic slate theme matching Silver Dragon Maid
  const SILVER_DRAGON_MAID_THEME = {
    '--theme-outline': '#4c5286',
    '--theme-fill-start': '#ffffff',
    '--theme-fill-end': '#f2f4ff',
    '--theme-text': '#252842',
    '--theme-accent': '#474e8a',
    '--theme-muted': '#646b94',
    '--theme-track': '#e4e8f8',
    '--theme-progress-start': '#9da8ee',
    '--theme-progress-end': '#4e5699',
    '--theme-pill': '#eaedfc',
    '--theme-pill-hover': '#dce1f8',
    '--theme-soft': '#f8f9ff',
    '--theme-toolbar-border': '#d4daf2',
    '--theme-toolbar-text': '#4d548c',
    '--theme-notice': '#232642',
    '--theme-quota-base': '#3f4680',
    '--theme-quota-mid': '#7984cc',
    '--theme-quota-deep': '#2d3261',
    '--theme-quota-glow': '#cdd4ff',
  };

  const BUILT_INS = {
    'starcat-fragile': STARCAT_FRAGILE_THEME,
    'silver-dragon-maid': SILVER_DRAGON_MAID_THEME,
  };

  function builtinTheme(id) {
    return Object.prototype.hasOwnProperty.call(BUILT_INS, id) ? { ...BUILT_INS[id] } : null;
  }

  function hsl(hue, saturation, lightness) {
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const section = hue / 60;
    const second = chroma * (1 - Math.abs(section % 2 - 1));
    const channels = section < 1 ? [chroma, second, 0]
      : section < 2 ? [second, chroma, 0]
        : section < 3 ? [0, chroma, second]
          : section < 4 ? [0, second, chroma]
            : section < 5 ? [second, 0, chroma] : [chroma, 0, second];
    const offset = lightness - chroma / 2;
    return '#' + channels.map(value => Math.round((value + offset) * 255).toString(16).padStart(2, '0')).join('');
  }

  function luminance(hex) {
    const values = [1, 3, 5].map(index => {
      const value = parseInt(hex.slice(index, index + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
  }

  function contrast(first, second) {
    const a = luminance(first);
    const b = luminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }

  function paletteForHue(value) {
    const hue = Number.isFinite(value) ? ((value % 360) + 360) % 360 : 258;
    const fill = hsl(hue, 0.55, 0.97);
    const color = (saturation, lightness) => hsl(hue, saturation, lightness);
    const readable = (saturation, initialLightness, minimum = 4.5) => {
      let lightness = initialLightness;
      let result = color(saturation, lightness);
      while (lightness > 0.08 && contrast(result, fill) < minimum) {
        lightness -= 0.01;
        result = color(saturation, lightness);
      }
      return result;
    };
    return {
      '--theme-outline': readable(0.35, 0.43),
      '--theme-fill-start': color(0.35, 0.995),
      '--theme-fill-end': fill,
      '--theme-text': readable(0.28, 0.24, 7),
      '--theme-accent': readable(0.42, 0.34),
      '--theme-muted': readable(0.20, 0.40),
      '--theme-track': color(0.20, 0.91),
      '--theme-progress-start': color(0.45, 0.70),
      '--theme-progress-end': color(0.42, 0.43),
      '--theme-pill': color(0.34, 0.93),
      '--theme-pill-hover': color(0.36, 0.87),
      '--theme-soft': color(0.50, 0.985),
      '--theme-toolbar-border': color(0.30, 0.88),
      '--theme-toolbar-text': readable(0.34, 0.39),
      '--theme-notice': color(0.32, 0.20),
      '--theme-quota-base': readable(0.46, 0.31),
      '--theme-quota-mid': readable(0.47, 0.43, 3),
      '--theme-quota-deep': readable(0.48, 0.26),
      '--theme-quota-glow': color(0.52, 0.76),
    };
  }

  function themeFromPixels(pixels) {
    if (!pixels || !Number.isFinite(pixels.length) || pixels.length < 4) return builtinTheme('starcat-fragile');
    const buckets = new Float64Array(36);
    const candidates = [];
    for (let index = 0; index + 3 < pixels.length; index += 4) {
      const alpha = pixels[index + 3] / 255;
      if (alpha < 0.82) continue;
      const red = pixels[index] / 255;
      const green = pixels[index + 1] / 255;
      const blue = pixels[index + 2] / 255;
      const max = Math.max(red, green, blue);
      const min = Math.min(red, green, blue);
      const chroma = max - min;
      const saturation = max > 0 ? chroma / max : 0;
      const lightness = (max + min) / 2;
      if (max < 0.23 || chroma < 0.075 || saturation < 0.16 || lightness > 0.94) continue;
      let hue = max === red ? 60 * (((green - blue) / chroma) % 6)
        : max === green ? 60 * ((blue - red) / chroma + 2) : 60 * ((red - green) / chroma + 4);
      hue = (hue + 360) % 360;
      if (hue <= 55 && saturation <= 0.67 && max >= 0.5 && red >= green && green >= blue) continue;
      const weight = chroma ** 0.8 * saturation ** 0.65 * alpha ** 2 * (1 - Math.abs(lightness - 0.55) * 0.6);
      buckets[Math.floor(hue / 10)] += weight;
      candidates.push({ hue, weight });
    }
    if (!candidates.length) return builtinTheme('starcat-fragile');

    let best = 0;
    let bestScore = -1;
    for (let index = 0; index < buckets.length; index++) {
      const at = offset => buckets[(index + offset + buckets.length) % buckets.length];
      const score = at(0) + (at(-1) + at(1)) * 0.85 + (at(-2) + at(2)) * 0.5;
      if (score > bestScore) { best = index; bestScore = score; }
    }
    const center = best * 10 + 5;
    let x = 0;
    let y = 0;
    for (const candidate of candidates) {
      const difference = Math.abs(((candidate.hue - center + 540) % 360) - 180);
      if (difference > 30) continue;
      const angle = candidate.hue * Math.PI / 180;
      x += Math.cos(angle) * candidate.weight;
      y += Math.sin(angle) * candidate.weight;
    }
    return paletteForHue(Math.atan2(y, x) * 180 / Math.PI);
  }

  return { builtinTheme, paletteForHue, themeFromPixels };
});
