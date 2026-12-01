'use strict';
// Builds transparent character sprites and the 1024x1024 app icon master from
// high-resolution reference renders using Chromium Canvas inside Electron.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const root = path.resolve(__dirname, '..');
function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const cheekPath = argValue('--cheek', '');
const fragilePath = argValue('--fragile', '');
const previewPath = argValue('--preview', '');

if (!cheekPath || !fragilePath) {
  console.error('Usage: electron scripts/build-sprites.cjs --cheek <path> --fragile <path> [--preview <path>]');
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
    const cheekB64 = fs.readFileSync(cheekPath).toString('base64');
    const fragileB64 = fs.readFileSync(fragilePath).toString('base64');
    const cheekMime = /\.png$/i.test(cheekPath) ? 'image/png' : 'image/jpeg';
    const fragileMime = /\.png$/i.test(fragilePath) ? 'image/png' : 'image/jpeg';

    const result = await win.webContents.executeJavaScript(`(async () => {
      async function loadImg(src) {
        const img = new Image();
        img.src = src;
        await img.decode();
        return img;
      }

      function removeWhiteBackground(img, options = {}) {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, w, h);
        const data = imgData.data;
        const total = w * h;
        const bg = new Uint8Array(total);
        const queue = new Int32Array(total);
        let head = 0, tail = 0;

        const isNearWhite = (idx) => {
          const p = idx * 4;
          const r = data[p], g = data[p + 1], b = data[p + 2];
          const min = Math.min(r, g, b);
          const max = Math.max(r, g, b);
          return min >= 232 && (max - min) <= 22;
        };

        const seed = (x, y) => {
          const idx = y * w + x;
          if (!bg[idx] && isNearWhite(idx)) {
            bg[idx] = 1;
            queue[tail++] = idx;
          }
        };

        for (let x = 0; x < w; x++) { seed(x, 0); seed(x, h - 1); }
        for (let y = 0; y < h; y++) { seed(0, y); seed(w - 1, y); }

        while (head < tail) {
          const idx = queue[head++];
          const x = idx % w;
          const y = (idx - x) / w;
          if (x > 0) { const n = idx - 1; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
          if (x + 1 < w) { const n = idx + 1; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
          if (y > 0) { const n = idx - w; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
          if (y + 1 < h) { const n = idx + w; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
        }

        // Also detect small pure-white enclosed pockets between hair strands & tail (only pure #fcfcfc+ enclosed by non-skin/dark pixels)
        if (options.clearWhitePockets) {
          const visited = new Uint8Array(total);
          for (let i = 0; i < total; i++) {
            if (bg[i] || visited[i]) continue;
            const p = i * 4;
            if (data[p] < 248 || data[p + 1] < 248 || data[p + 2] < 248) continue;
            // Flood fill pure white pocket
            const comp = [];
            let qh = 0;
            const q = [i];
            visited[i] = 1;
            let touchesSkinOrEye = false;
            let minY = h, maxY = 0;
            while (qh < q.length) {
              const cur = q[qh++];
              comp.push(cur);
              const cx = cur % w, cy = (cur - cx) / w;
              if (cy < minY) minY = cy;
              if (cy > maxY) maxY = cy;
              const neighbors = [];
              if (cx > 0) neighbors.push(cur - 1);
              if (cx + 1 < w) neighbors.push(cur + 1);
              if (cy > 0) neighbors.push(cur - w);
              if (cy + 1 < h) neighbors.push(cur + w);
              for (const nb of neighbors) {
                if (bg[nb]) continue;
                const np = nb * 4;
                const nr = data[np], ng = data[np + 1], nbv = data[np + 2];
                const nmin = Math.min(nr, ng, nbv);
                const nmax = Math.max(nr, ng, nbv);
                if (!visited[nb] && nmin >= 242 && (nmax - nmin) <= 14) {
                  visited[nb] = 1;
                  q.push(nb);
                } else if (nr > 210 && ng > 175 && nbv < 200) {
                  // Warm skin/cream/ear-fluff boundary — NEVER clear!
                  touchesSkinOrEye = true;
                }
              }
            }
            // Only clear pure-white exterior hair/tail gaps on the outer left/right flanks — NEVER inside her white ruffled sleeves/dress or face!
            let minX = w, maxX = 0;
            for (const idx of comp) {
              const cx = idx % w;
              if (cx < minX) minX = cx;
              if (cx > maxX) maxX = cx;
            }
            const inOuterFlank = (maxX < w * 0.28) || (minX > w * 0.66);
            if (!touchesSkinOrEye && inOuterFlank && minY > h * 0.34 && comp.length >= 25 && comp.length <= 14000) {
              for (const idx of comp) bg[idx] = 1;
            }
          }
        }

        // Compute distance-1 and distance-2 edge mask for smooth anti-aliased fringe decontamination
        const edge = new Uint8Array(total);
        for (let y = 1; y < h - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const idx = y * w + x;
            if (bg[idx]) continue;
            if (bg[idx - 1] || bg[idx + 1] || bg[idx - w] || bg[idx + w]) edge[idx] = 1;
          }
        }
        for (let y = 1; y < h - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const idx = y * w + x;
            if (bg[idx] || edge[idx]) continue;
            if (edge[idx - 1] === 1 || edge[idx + 1] === 1 || edge[idx - w] === 1 || edge[idx + w] === 1) edge[idx] = 2;
          }
        }

        for (let i = 0; i < total; i++) {
          const p = i * 4;
          if (bg[i]) {
            data[p + 3] = 0;
            continue;
          }
          if (edge[i] > 0) {
            const r = data[p], g = data[p + 1], b = data[p + 2];
            const min = Math.min(r, g, b);
            const max = Math.max(r, g, b);
            const chroma = max - min;
            if (min > 195 && chroma < 28) {
              const alpha = Math.max(0, Math.min(1, (248 - min) / 56));
              data[p + 3] = Math.round(alpha * 255);
              if (alpha > 0.08) {
                const inv = 1 - alpha;
                data[p] = Math.max(0, Math.min(255, Math.round((r - 255 * inv) / alpha)));
                data[p + 1] = Math.max(0, Math.min(255, Math.round((g - 255 * inv) / alpha)));
                data[p + 2] = Math.max(0, Math.min(255, Math.round((b - 255 * inv) / alpha)));
              }
            }
          }
        }
        ctx.putImageData(imgData, 0, 0);
        return canvas;
      }

      function trimCanvas(source, { padTop = 16, padSide = 16, padBottom = 0, maxWidth = 1024, cropBottomRatio = 1 } = {}) {
        const w = source.width, h = Math.floor(source.height * cropBottomRatio);
        const ctx = source.getContext('2d', { willReadFrequently: true });
        const data = ctx.getImageData(0, 0, w, h).data;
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
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        const outW = bw + padSide * 2;
        const outH = bh + padTop + padBottom;
        const scale = outW > maxWidth ? maxWidth / outW : 1;
        const dest = document.createElement('canvas');
        dest.width = Math.round(outW * scale);
        dest.height = Math.round(outH * scale);
        const dctx = dest.getContext('2d');
        dctx.imageSmoothingEnabled = true;
        dctx.imageSmoothingQuality = 'high';
        dctx.drawImage(source, minX, minY, bw, bh, Math.round(padSide * scale), Math.round(padTop * scale), Math.round(bw * scale), Math.round(bh * scale));
        return { canvas: dest, bounds: { minX, minY, maxX, maxY, bw, bh } };
      }

      function makeStarlightVariant(source) {
        const dest = document.createElement('canvas');
        dest.width = source.width;
        dest.height = source.height;
        const ctx = dest.getContext('2d');
        // Subtle ethereal twilight glow + rich lavender-starlight tint while keeping face crisp
        ctx.save();
        ctx.filter = 'saturate(1.12) contrast(1.03) hue-rotate(-8deg)';
        ctx.drawImage(source, 0, 0);
        ctx.restore();
        // Add tiny crisp sparkling 4-point star accents tucked right onto her hair/collar
        ctx.save();
        ctx.globalCompositeOperation = 'source-atop';
        const grad = ctx.createLinearGradient(0, 0, 0, dest.height);
        grad.addColorStop(0, 'rgba(130, 115, 255, 0.08)');
        grad.addColorStop(0.6, 'rgba(215, 130, 245, 0.05)');
        grad.addColorStop(1, 'rgba(72, 54, 150, 0.14)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, dest.width, dest.height);
        ctx.restore();
        return dest;
      }

      function makeAppIconMaster(cheekCutout) {
        const size = 1024;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        // Rounded-square tile matching codex-maid-widget's soft icon tile
        const margin = 12;
        const radius = 224;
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
        bg.addColorStop(0, '#fcfaff');
        bg.addColorStop(0.55, '#f5f1ff');
        bg.addColorStop(1, '#ebe4ff');
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.clip();

        // Zoom nicely onto her smiling face, cat ears, ahoge, band-aid, and star hairclip!
        // Measure tight bounds of cheekCutout first
        const cw = cheekCutout.width, ch = cheekCutout.height;
        // Head occupies roughly top 78% and horizontal center 68% (tail extends on the right)
        const srcX = cw * 0.06;
        const srcY = ch * 0.00;
        const srcW = cw * 0.77;
        const srcH = srcW;
        const pad = 42;
        ctx.drawImage(cheekCutout, srcX, srcY, srcW, Math.min(ch - srcY, srcH), pad, pad + 18, size - pad * 2, size - pad * 2);

        // Soft subtle bottom vignette to blend cleanly into tile edge
        const fade = ctx.createLinearGradient(0, size * 0.84, 0, size);
        fade.addColorStop(0, 'rgba(245, 241, 255, 0)');
        fade.addColorStop(1, 'rgba(235, 228, 255, 0.75)');
        ctx.fillStyle = fade;
        ctx.fillRect(0, size * 0.84, size, size * 0.16);
        ctx.restore();

        // Crisp subtle border around rounded square
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
        ctx.strokeStyle = 'rgba(122, 108, 186, 0.22)';
        ctx.lineWidth = 8;
        ctx.stroke();
        ctx.restore();
        return canvas;
      }

      const cheekImg = await loadImg('data:${cheekMime};base64,${cheekB64}');
      const fragileImg = await loadImg('data:${fragileMime};base64,${fragileB64}');

      const cheekCut = removeWhiteBackground(cheekImg, { clearWhitePockets: true });
      const fragileCut = removeWhiteBackground(fragileImg, { clearWhitePockets: true });

      const cheekTrim = trimCanvas(cheekCut, { padTop: 14, padSide: 14, padBottom: 0, maxWidth: 1024 }).canvas;
      const fragileTrim = trimCanvas(fragileCut, { padTop: 14, padSide: 14, padBottom: 6, maxWidth: 1024 }).canvas;
      const peekTrim = trimCanvas(cheekCut, { padTop: 14, padSide: 14, padBottom: 0, maxWidth: 1024, cropBottomRatio: 0.79 }).canvas;
      const starlightTrim = makeStarlightVariant(cheekTrim);
      const iconMaster = makeAppIconMaster(cheekTrim);

      // Build visual inspection sheet on dark slate background so any white halo is immediately obvious
      const preview = document.createElement('canvas');
      preview.width = 1600;
      preview.height = 720;
      const pctx = preview.getContext('2d');
      pctx.fillStyle = '#1e1b2e';
      pctx.fillRect(0, 0, preview.width, preview.height);
      const items = [
        ['starcat-cheek', cheekTrim],
        ['starcat-fragile', fragileTrim],
        ['starcat-peek', peekTrim],
        ['starcat-starlight', starlightTrim],
        ['app-icon-master', iconMaster],
      ];
      items.forEach(([label, cv], i) => {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const bx = 24 + col * 520;
        const by = 24 + row * 345;
        pctx.fillStyle = '#2a2640';
        pctx.fillRect(bx, by, 496, 320);
        const s = Math.min(460 / cv.width, 270 / cv.height);
        const dw = cv.width * s, dh = cv.height * s;
        pctx.drawImage(cv, bx + (496 - dw) / 2, by + 12 + (270 - dh) / 2, dw, dh);
        pctx.fillStyle = '#e8e4ff';
        pctx.font = 'bold 18px sans-serif';
        pctx.fillText(label + ' (' + cv.width + 'x' + cv.height + ')', bx + 14, by + 306);
      });

      return {
        cheek: cheekTrim.toDataURL('image/png').split(',')[1],
        fragile: fragileTrim.toDataURL('image/png').split(',')[1],
        peek: peekTrim.toDataURL('image/png').split(',')[1],
        starlight: starlightTrim.toDataURL('image/png').split(',')[1],
        iconMaster: iconMaster.toDataURL('image/png').split(',')[1],
        preview: preview.toDataURL('image/png').split(',')[1],
      };
    })()`);

    fs.mkdirSync(path.join(root, 'assets', 'characters'), { recursive: true });
    fs.writeFileSync(path.join(root, 'assets', 'characters', 'starcat-cheek.png'), Buffer.from(result.cheek, 'base64'));
    fs.writeFileSync(path.join(root, 'assets', 'characters', 'starcat-fragile.png'), Buffer.from(result.fragile, 'base64'));
    fs.writeFileSync(path.join(root, 'assets', 'characters', 'starcat-peek.png'), Buffer.from(result.peek, 'base64'));
    fs.writeFileSync(path.join(root, 'assets', 'maid.png'), Buffer.from(result.starlight, 'base64'));
    fs.writeFileSync(path.join(root, 'assets', 'app-icon-master.png'), Buffer.from(result.iconMaster, 'base64'));
    if (previewPath) {
      fs.mkdirSync(path.dirname(previewPath), { recursive: true });
      fs.writeFileSync(previewPath, Buffer.from(result.preview, 'base64'));
    }
    console.log('Built 4 transparent character sprites + app-icon-master.png.');
  } finally {
    win.destroy();
  }
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
