'use strict';
// Builds the transparent starcat-fragile sprite (when --fragile is provided)
// and/or refreshes assets/app-icon-master.png from assets/characters/starcat-fragile.png.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const root = path.resolve(__dirname, '..');
function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const fragileInput = argValue('--fragile', '');
const existingSprite = path.join(root, 'assets', 'characters', 'starcat-fragile.png');
const sourcePath = fragileInput || existingSprite;
const alreadyTransparent = !fragileInput;

if (!fs.existsSync(sourcePath)) {
  console.error('Missing source image:', sourcePath);
  process.exit(1);
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-sprites-')));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await win.loadURL('about:blank');
    const b64 = fs.readFileSync(sourcePath).toString('base64');
    const mime = /\.png$/i.test(sourcePath) ? 'image/png' : 'image/jpeg';

    const result = await win.webContents.executeJavaScript(`(async () => {
      async function loadImg(src) {
        const img = new Image();
        img.src = src;
        await img.decode();
        return img;
      }

      function removeWhiteBackground(img) {
        const w = img.naturalWidth, h = img.naturalHeight;
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, w, h);
        const data = imgData.data;
        const total = w * h;
        const bg = new Uint8Array(total);
        const queue = new Int32Array(total);
        let head = 0, tail = 0;

        const isNearWhite = idx => {
          const p = idx * 4;
          const r = data[p], g = data[p + 1], b = data[p + 2];
          const min = Math.min(r, g, b), max = Math.max(r, g, b);
          return min >= 232 && (max - min) <= 22;
        };
        const seed = (x, y) => {
          const idx = y * w + x;
          if (!bg[idx] && isNearWhite(idx)) { bg[idx] = 1; queue[tail++] = idx; }
        };
        for (let x = 0; x < w; x++) { seed(x, 0); seed(x, h - 1); }
        for (let y = 0; y < h; y++) { seed(0, y); seed(w - 1, y); }
        while (head < tail) {
          const idx = queue[head++], x = idx % w, y = (idx - x) / w;
          if (x > 0) { const n = idx - 1; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
          if (x + 1 < w) { const n = idx + 1; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
          if (y > 0) { const n = idx - w; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
          if (y + 1 < h) { const n = idx + w; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
        }
        const edge = new Uint8Array(total);
        for (let y = 1; y < h - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const idx = y * w + x;
            if (!bg[idx] && (bg[idx - 1] || bg[idx + 1] || bg[idx - w] || bg[idx + w])) edge[idx] = 1;
          }
        }
        for (let i = 0; i < total; i++) {
          const p = i * 4;
          if (bg[i]) { data[p + 3] = 0; continue; }
          if (edge[i]) {
            const r = data[p], g = data[p + 1], b = data[p + 2];
            const min = Math.min(r, g, b), max = Math.max(r, g, b);
            if (min > 195 && (max - min) < 28) {
              const alpha = Math.max(0, Math.min(1, (248 - min) / 56));
              data[p + 3] = Math.round(alpha * 255);
            }
          }
        }
        ctx.putImageData(imgData, 0, 0);
        return canvas;
      }

      function trimCanvas(source, { padTop = 14, padSide = 14, padBottom = 6, maxWidth = 1024 } = {}) {
        const w = source.width, h = source.height;
        const data = source.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
        let minX = w, minY = h, maxX = -1, maxY = -1;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            if (data[(y * w + x) * 4 + 3] > 16) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        const outW = bw + padSide * 2, outH = bh + padTop + padBottom;
        const scale = outW > maxWidth ? maxWidth / outW : 1;
        const dest = document.createElement('canvas');
        dest.width = Math.round(outW * scale);
        dest.height = Math.round(outH * scale);
        const dctx = dest.getContext('2d');
        dctx.imageSmoothingEnabled = true;
        dctx.imageSmoothingQuality = 'high';
        dctx.drawImage(source, minX, minY, bw, bh, Math.round(padSide * scale), Math.round(padTop * scale), Math.round(bw * scale), Math.round(bh * scale));
        return dest;
      }

      function makeAppIconMaster(fragileCanvas) {
        const size = 1024;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const margin = 12, radius = 224;
        const x = margin, y = margin, w = size - margin * 2, h = size - margin * 2;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
        const bg = ctx.createLinearGradient(0, 0, size, size);
        bg.addColorStop(0, '#fffafe');
        bg.addColorStop(0.55, '#faf0fc');
        bg.addColorStop(1, '#f0e2f7');
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.clip();

        // Crop nicely around Starcat Fragile's adorable head, ears, ahoge, band-aid, star hairclip, and paws!
        const cw = fragileCanvas.width, ch = fragileCanvas.height;
        const srcX = cw * 0.08;
        const srcY = ch * 0.00;
        const srcW = cw * 0.72;
        const srcH = srcW;
        const pad = 34;
        ctx.drawImage(fragileCanvas, srcX, srcY, srcW, Math.min(ch - srcY, srcH), pad, pad + 16, size - pad * 2, size - pad * 2);

        const fade = ctx.createLinearGradient(0, size * 0.85, 0, size);
        fade.addColorStop(0, 'rgba(245, 232, 250, 0)');
        fade.addColorStop(1, 'rgba(240, 226, 247, 0.78)');
        ctx.fillStyle = fade;
        ctx.fillRect(0, size * 0.85, size, size * 0.15);
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
        ctx.strokeStyle = 'rgba(139, 94, 156, 0.24)';
        ctx.lineWidth = 8;
        ctx.stroke();
        ctx.restore();
        return canvas;
      }

      const img = await loadImg('data:${mime};base64,${b64}');
      let spriteCanvas;
      if (${alreadyTransparent}) {
        spriteCanvas = document.createElement('canvas');
        spriteCanvas.width = img.naturalWidth;
        spriteCanvas.height = img.naturalHeight;
        spriteCanvas.getContext('2d').drawImage(img, 0, 0);
      } else {
        spriteCanvas = trimCanvas(removeWhiteBackground(img));
      }
      const iconMaster = makeAppIconMaster(spriteCanvas);
      return {
        fragile: ${alreadyTransparent} ? null : spriteCanvas.toDataURL('image/png').split(',')[1],
        iconMaster: iconMaster.toDataURL('image/png').split(',')[1],
      };
    })()`);

    if (result.fragile) {
      fs.mkdirSync(path.join(root, 'assets', 'characters'), { recursive: true });
      fs.writeFileSync(existingSprite, Buffer.from(result.fragile, 'base64'));
    }
    fs.writeFileSync(path.join(root, 'assets', 'app-icon-master.png'), Buffer.from(result.iconMaster, 'base64'));
    console.log('Built starcat-fragile app-icon-master.png.');
  } finally {
    win.destroy();
  }
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
