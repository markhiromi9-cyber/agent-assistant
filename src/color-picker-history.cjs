'use strict';

// Pure-RAM recent screen-picked color history (up to 12 unique swatches, zero disk bloat).
const MAX_COLORS = 12;

function clampByte(n) {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.max(0, Math.min(255, v)) : 0;
}

function rgbToHex(r, g, b) {
  return '#' + [clampByte(r), clampByte(g), clampByte(b)].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function rgbToHsl(r, g, b) {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  return { h, s: Math.round(s * 100), l: Math.round(l * 100) };
}

function formatColorRecord({ r, g, b, format = 'hex' }) {
  const cr = clampByte(r);
  const cg = clampByte(g);
  const cb = clampByte(b);
  const hex = rgbToHex(cr, cg, cb);
  const rgb = `rgb(${cr}, ${cg}, ${cb})`;
  const hslObj = rgbToHsl(cr, cg, cb);
  const hsl = `hsl(${hslObj.h}, ${hslObj.s}%, ${hslObj.l}%)`;
  const normalizedFormat = ['hex', 'rgb', 'hsl'].includes(format) ? format : 'hex';
  const copyText = normalizedFormat === 'rgb' ? rgb : normalizedFormat === 'hsl' ? hsl : hex;
  return { r: cr, g: cg, b: cb, hex, rgb, hsl, format: normalizedFormat, copyText };
}

class ColorPickerHistory {
  constructor({ maxItems = MAX_COLORS, onUpdate = () => {} } = {}) {
    this.maxItems = maxItems;
    this.onUpdate = onUpdate;
    this.items = [];
  }

  record(input) {
    const rec = formatColorRecord(input || {});
    this.items = [{ ...rec, pickedAt: Date.now() }, ...this.items.filter(it => it.hex !== rec.hex)].slice(0, this.maxItems);
    this.onUpdate(this.snapshot());
    return this.items[0];
  }

  clear() {
    this.items = [];
    this.onUpdate(this.snapshot());
  }

  snapshot() {
    return this.items.map(it => ({ ...it }));
  }
}

function demoColors() {
  return [
    formatColorRecord({ r: 125, g: 104, b: 214 }),
    formatColorRecord({ r: 249, g: 188, b: 255 }),
    formatColorRecord({ r: 139, g: 182, b: 255 }),
    formatColorRecord({ r: 255, g: 226, b: 150 }),
  ];
}

module.exports = {
  ColorPickerHistory,
  formatColorRecord,
  rgbToHex,
  rgbToHsl,
  demoColors,
};
