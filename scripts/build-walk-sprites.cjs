'use strict';

// Slices a 2x2 white-background walk cycle sprite sheet into 4 aligned transparent PNGs:
//   assets/characters/starcat-fragile-walk-1.png .. walk-4.png
// Anchors all 4 frames on identical canvas dimensions aligned by head center & feet baseline
// so frame cycling has zero horizontal jitter or scale jumping.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const root = path.resolve(__dirname, '..');
function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const sheetPath = argValue('--sheet', '');
const singlePath = argValue('--single', '');
const prefix = argValue('--prefix', 'starcat-fragile');
const outSinglePath = argValue('--out', path.join(root, 'assets', 'characters', `${prefix}.png`));
const previewPath = argValue('--preview', '');
const skipInnerHoles = process.argv.includes('--no-inner-holes');
const pureWhiteHoles = process.argv.includes('--pure-white-holes');
const outerGapsOnly = process.argv.includes('--outer-gaps');
const keepLargest = process.argv.includes('--keep-largest');
const inputPath = singlePath || sheetPath;
const isSingle = Boolean(singlePath);
if (!inputPath || !fs.existsSync(inputPath)) {
  console.error('Usage: electron scripts/build-walk-sprites.cjs (--sheet <2x2-sheet-path> | --single <idle-path>) [--prefix <id>] [--out <png>] [--preview <out.png>] [--no-inner-holes]');
  process.exit(1);
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'ag-maid-walk-sprites-')));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await win.loadURL('about:blank');
    const b64 = fs.readFileSync(inputPath).toString('base64');
    const mime = /\.png$/i.test(inputPath) ? 'image/png' : 'image/jpeg';

    const result = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image();
      img.src = 'data:${mime};base64,${b64}';
      await img.decode();

      const sw = img.naturalWidth, sh = img.naturalHeight;
      let splitX = Math.floor(sw / 2), splitY = Math.floor(sh / 2);
      if (!${isSingle}) {
        const probe = document.createElement('canvas');
        probe.width = sw; probe.height = sh;
        const pctx = probe.getContext('2d', { willReadFrequently: true });
        pctx.drawImage(img, 0, 0);
        const pd = pctx.getImageData(0, 0, sw, sh).data;
        let bestRowScore = -1, bestColScore = -1;
        for (let y = Math.max(10, splitY - 36); y <= Math.min(sh - 10, splitY + 36); y++) {
          let white = 0;
          for (let x = 0; x < sw; x++) {
            const p = (y * sw + x) * 4;
            if (pd[p] >= 245 && pd[p + 1] >= 245 && pd[p + 2] >= 245) white++;
          }
          if (white > bestRowScore) { bestRowScore = white; splitY = y; }
        }
        for (let x = Math.max(10, splitX - 36); x <= Math.min(sw - 10, splitX + 36); x++) {
          let white = 0;
          for (let y = 0; y < sh; y++) {
            const p = (y * sw + x) * 4;
            if (pd[p] >= 245 && pd[p + 1] >= 245 && pd[p + 2] >= 245) white++;
          }
          if (white > bestColScore) { bestColScore = white; splitX = x; }
        }
      }
      const quadrants = ${isSingle}
        ? [[0, 0, sw, sh]]
        : [
          [0, 0, splitX, splitY],
          [splitX, 0, sw - splitX, splitY],
          [0, splitY, splitX, sh - splitY],
          [splitX, splitY, sw - splitX, sh - splitY],
        ];

      function keyWhiteBackground(qx, qy, qw, qh) {
        const canvas = document.createElement('canvas');
        canvas.width = qw; canvas.height = qh;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, qx, qy, qw, qh, 0, 0, qw, qh);
        const imgData = ctx.getImageData(0, 0, qw, qh);
        const data = imgData.data;
        const total = qw * qh;
        const bg = new Uint8Array(total);
        const queue = new Int32Array(total);
        let head = 0, tail = 0;

        const isNearWhite = idx => {
          const p = idx * 4;
          const r = data[p], g = data[p + 1], b = data[p + 2];
          const min = Math.min(r, g, b), max = Math.max(r, g, b);
          return min >= 232 && (max - min) <= 20;
        };
        const seed = (x, y) => {
          const idx = y * qw + x;
          if (!bg[idx] && isNearWhite(idx)) { bg[idx] = 1; queue[tail++] = idx; }
        };
        for (let x = 0; x < qw; x++) { seed(x, 0); seed(x, qh - 1); }
        for (let y = 0; y < qh; y++) { seed(0, y); seed(qw - 1, y); }
        while (head < tail) {
          const idx = queue[head++], x = idx % qw, y = (idx - x) / qw;
          if (x > 0) { const n = idx - 1; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
          if (x + 1 < qw) { const n = idx + 1; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
          if (y > 0) { const n = idx - qw; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
          if (y + 1 < qh) { const n = idx + qw; if (!bg[n] && isNearWhite(n)) { bg[n] = 1; queue[tail++] = n; } }
        }

        // Also remove pure-white enclosed background pockets trapped between outer hair curls,
        // arms, dress hem, or tail — skipped when --no-inner-holes is passed (e.g. white-haired sprites).
        if (!${skipInnerHoles}) {
        const visited = new Uint8Array(total);
        const isPureHoleWhite = idx => {
          const p = idx * 4;
          const r = data[p], g = data[p + 1], b = data[p + 2];
          const min = Math.min(r, g, b), max = Math.max(r, g, b);
          if (${pureWhiteHoles}) return min >= 249 && (max - min) <= 3;
          return min >= 242 && (max - min) <= 8;
        };
        // Find rough horizontal/vertical bounds of the character first
        let cMinX = qw, cMaxX = 0, cMinY = qh, cMaxY = 0;
        for (let y = 0; y < qh; y++) {
          for (let x = 0; x < qw; x++) {
            if (!bg[y * qw + x]) {
              if (x < cMinX) cMinX = x; if (x > cMaxX) cMaxX = x;
              if (y < cMinY) cMinY = y; if (y > cMaxY) cMaxY = y;
            }
          }
        }
        const cW = Math.max(1, cMaxX - cMinX), cH = Math.max(1, cMaxY - cMinY);
        const comp = new Int32Array(total);
        for (let y = cMinY + 2; y < cMaxY - 2; y++) {
          for (let x = cMinX + 2; x < cMaxX - 2; x++) {
            const start = y * qw + x;
            if (bg[start] || visited[start] || !isPureHoleWhite(start)) continue;
            let ch = 0, ct = 0;
            visited[start] = 1; comp[ct++] = start;
            let sumX = 0, sumY = 0;
            while (ch < ct) {
              const cur = comp[ch++];
              const cx = cur % qw, cy = (cur - cx) / qw;
              sumX += cx; sumY += cy;
              const nbrs = [cur - 1, cur + 1, cur - qw, cur + qw];
              for (const n of nbrs) {
                if (n < 0 || n >= total || bg[n] || visited[n]) continue;
                if (isPureHoleWhite(n)) { visited[n] = 1; comp[ct++] = n; }
              }
            }
            const relX = (sumX / ct - cMinX) / cW;
            const relY = (sumY / ct - cMinY) / cH;
            // Exclude face/eyes/horns/socks/cuffs; target outer hair/wing/tail & lower hem gaps
            const inOuterHairBand = ${outerGapsOnly}
              ? (relY >= 0.16 && relY <= 0.72 && (relX < 0.16 || relX > 0.58) && ct >= 60)
              : ${pureWhiteHoles}
                ? (relY >= 0.34 && relY <= 0.88 && (relX < 0.27 || relX > 0.68))
                : (relY >= 0.24 && relY <= 0.72 && (relX < 0.24 || relX > 0.69));
            const inLowerGap = ${outerGapsOnly}
              ? false
              : ${pureWhiteHoles}
                ? (relY > 0.78 && (relX < 0.30 || relX > 0.66) && ct >= 20)
                : (relY > 0.72 && ct >= 40);
            if (ct >= 18 && ct <= (${pureWhiteHoles} ? 4500 : 9000) && (inOuterHairBand || inLowerGap)) {
              for (let k = 0; k < ct; k++) bg[comp[k]] = 1;
            }
          }
        }
        }

        // Optionally drop tiny detached floating specks (e.g. stray dots outside the main character)
        if (${keepLargest}) {
          const seenFg = new Uint8Array(total);
          const comps = [];
          const q = new Int32Array(total);
          let totalFg = 0;
          for (let i = 0; i < total; i++) {
            if (bg[i] || seenFg[i]) continue;
            let h = 0, t = 0;
            seenFg[i] = 1; q[t++] = i;
            while (h < t) {
              const cur = q[h++], cx = cur % qw, cy = (cur - cx) / qw;
              if (cx > 0) { const n = cur - 1; if (!bg[n] && !seenFg[n]) { seenFg[n] = 1; q[t++] = n; } }
              if (cx + 1 < qw) { const n = cur + 1; if (!bg[n] && !seenFg[n]) { seenFg[n] = 1; q[t++] = n; } }
              if (cy > 0) { const n = cur - qw; if (!bg[n] && !seenFg[n]) { seenFg[n] = 1; q[t++] = n; } }
              if (cy + 1 < qh) { const n = cur + qw; if (!bg[n] && !seenFg[n]) { seenFg[n] = 1; q[t++] = n; } }
            }
            totalFg += t;
            comps.push({ pixels: q.slice(0, t), size: t });
          }
          for (const c of comps) {
            if (c.size < totalFg * 0.015) {
              for (let k = 0; k < c.size; k++) bg[c.pixels[k]] = 1;
            }
          }
        }

        // Feather anti-aliased bright fringe along background boundary
        const edge = new Uint8Array(total);
        for (let y = 1; y < qh - 1; y++) {
          for (let x = 1; x < qw - 1; x++) {
            const idx = y * qw + x;
            if (!bg[idx] && (bg[idx - 1] || bg[idx + 1] || bg[idx - qw] || bg[idx + qw])) edge[idx] = 1;
          }
        }
        const edge2 = new Uint8Array(total);
        for (let y = 1; y < qh - 1; y++) {
          for (let x = 1; x < qw - 1; x++) {
            const idx = y * qw + x;
            if (!bg[idx] && !edge[idx] && (edge[idx - 1] || edge[idx + 1] || edge[idx - qw] || edge[idx + qw])) edge2[idx] = 1;
          }
        }
        for (let i = 0; i < total; i++) {
          const p = i * 4;
          if (bg[i]) { data[p + 3] = 0; continue; }
          const r = data[p], g = data[p + 1], b = data[p + 2];
          const min = Math.min(r, g, b), max = Math.max(r, g, b);
          if (edge[i] && min > 190 && (max - min) < 30) {
            const alpha = Math.max(0, Math.min(1, (244 - min) / 56));
            data[p + 3] = Math.round(alpha * 255);
          } else if (edge2[i] && min > 228 && (max - min) < 18) {
            const alpha = Math.max(0.35, Math.min(1, (250 - min) / 26));
            data[p + 3] = Math.round(alpha * 255);
          }
        }
        ctx.putImageData(imgData, 0, 0);

        // Compute content bounds + upper-head centroid X for rock-steady frame alignment
        let minX = qw, minY = qh, maxX = -1, maxY = -1;
        for (let y = 0; y < qh; y++) {
          for (let x = 0; x < qw; x++) {
            if (data[(y * qw + x) * 4 + 3] > 20) {
              if (x < minX) minX = x; if (x > maxX) maxX = x;
              if (y < minY) minY = y; if (y > maxY) maxY = y;
            }
          }
        }
        const bh = maxY - minY + 1;
        let headSumX = 0, headCount = 0;
        const headBottom = minY + Math.floor(bh * 0.42);
        for (let y = minY; y <= headBottom; y++) {
          for (let x = minX; x <= maxX; x++) {
            if (data[(y * qw + x) * 4 + 3] > 80) { headSumX += x; headCount++; }
          }
        }
        const headCenterX = headCount ? headSumX / headCount : (minX + maxX) / 2;
        return { canvas, minX, minY, maxX, maxY, bw: maxX - minX + 1, bh, headCenterX };
      }

      const items = quadrants.map(([x, y, w, h]) => keyWhiteBackground(x, y, w, h));
      const maxLeft = Math.max(...items.map(it => it.headCenterX - it.minX));
      const maxRight = Math.max(...items.map(it => it.maxX - it.headCenterX));
      const maxH = Math.max(...items.map(it => it.bh));

      const padSide = 16, padTop = 18, padBottom = 8;
      const rawW = Math.ceil(maxLeft + maxRight) + padSide * 2;
      const rawH = maxH + padTop + padBottom;
      const targetMax = ${isSingle} ? 820 : 760;
      const scale = Math.max(rawW, rawH) > targetMax ? targetMax / Math.max(rawW, rawH) : 1;
      const outW = Math.round(rawW * scale);
      const outH = Math.round(rawH * scale);
      const anchorX = (maxLeft + padSide) * scale;
      const anchorBottom = (rawH - padBottom) * scale;

      const frames = items.map((it, idx) => {
        const dest = document.createElement('canvas');
        dest.width = outW; dest.height = outH;
        const dctx = dest.getContext('2d');
        dctx.imageSmoothingEnabled = true;
        dctx.imageSmoothingQuality = 'high';
        // Subtle 4px upward passing bounce on walk frames 2 & 4
        const bounceLift = (!${isSingle} && (idx === 1 || idx === 3)) ? 4 : 0;
        const dx = Math.round(anchorX - (it.headCenterX - it.minX) * scale);
        const dy = Math.round(anchorBottom - it.bh * scale - bounceLift);
        dctx.drawImage(it.canvas, it.minX, it.minY, it.bw, it.bh, dx, dy, Math.round(it.bw * scale), Math.round(it.bh * scale));
        return { dest, png: dest.toDataURL('image/png').split(',')[1] };
      });

      // Build dark-background contact sheet preview so edge cleanliness is easy to inspect
      const preview = document.createElement('canvas');
      preview.width = ${isSingle} ? outW + 20 : outW * 2 + 30;
      preview.height = ${isSingle} ? outH + 20 : outH * 2 + 30;
      const pctx = preview.getContext('2d');
      pctx.fillStyle = '#1e1930';
      pctx.fillRect(0, 0, preview.width, preview.height);
      const offsets = ${isSingle} ? [[10, 10]] : [[10, 10], [outW + 20, 10], [10, outH + 20], [outW + 20, outH + 20]];
      frames.forEach((f, i) => pctx.drawImage(f.dest, offsets[i][0], offsets[i][1]));

      return {
        outW, outH,
        frames: frames.map(f => f.png),
        preview: preview.toDataURL('image/png').split(',')[1],
      };
    })()`);

    const outDir = path.join(root, 'assets', 'characters');
    fs.mkdirSync(outDir, { recursive: true });
    if (isSingle) {
      fs.mkdirSync(path.dirname(outSinglePath), { recursive: true });
      fs.writeFileSync(outSinglePath, Buffer.from(result.frames[0], 'base64'));
      console.log(`Built single transparent sprite (${result.outW}x${result.outH}) -> ${outSinglePath}`);
    } else {
      result.frames.forEach((pngB64, idx) => {
        const outFile = path.join(outDir, `${prefix}-walk-${idx + 1}.png`);
        fs.writeFileSync(outFile, Buffer.from(pngB64, 'base64'));
      });
      console.log(`Built 4 aligned walk sprites (${result.outW}x${result.outH}) for ${prefix} in ${outDir}`);
    }
    if (previewPath) {
      fs.mkdirSync(path.dirname(previewPath), { recursive: true });
      fs.writeFileSync(previewPath, Buffer.from(result.preview, 'base64'));
    }
  } finally {
    win.destroy();
  }
  app.exit(0);
}).catch(err => {
  console.error(err);
  app.exit(1);
});
