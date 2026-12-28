export const SCAN_FILTERS = [
  { id: 'scan', label: '超清 Pro', hint: '白底留红章' },
  { id: 'exam', label: '试卷去手写', hint: '去蓝红批注' },
  { id: 'original', label: '原图', hint: '不做处理' },
  { id: 'bright', label: '增亮', hint: '柔和提亮' },
  { id: 'enhance', label: '增强锐化', hint: '高清彩色' },
  { id: 'bw', label: '黑白打印', hint: '高对比黑白' },
  { id: 'gray', label: '灰度', hint: '清晰灰度' }
];

export const ID_TEMPLATES = [
  { id: 'idcard', label: '身份证', sides: 2, hint: '正反面 1:1 A4 复印件', wRatio: 85.6 / 210, aspect: 85.6 / 54 },
  { id: 'driver', label: '驾驶证', sides: 2, hint: '正副页 A4 居中排版', wRatio: 88 / 210, aspect: 88 / 60 },
  { id: 'bankcard', label: '银行卡', sides: 2, hint: '正反面 1:1 A4 排版', wRatio: 85.6 / 210, aspect: 85.6 / 54 },
  { id: 'hukou', label: '户口本', sides: 2, hint: '户主页+本人页 A4 合印', wRatio: 0.68, aspect: 1.42 },
  { id: 'license', label: '单页证件', sides: 1, hint: '营业执照/护照/证书 A4', wRatio: 0.84, aspect: 1.414 }
];

export function createDefaultPhotoEdit(filter = 'scan') {
  return {
    filter,
    rotate: 0, // 0 | 90 | 180 | 270
    brightness: 0, // -30..30
    contrast: 0, // -30..30
    autoDeskew: true,
    a4Layout: true,
    quad: null,
    signature: null,
    eraseStrokes: [] // [{ r: 0.025, pts: [{x, y}, ...] }]
  };
}

export function clonePhotoEdit(edit) {
  const base = createDefaultPhotoEdit(edit?.filter || 'scan');
  return {
    ...base,
    rotate: ((Number(edit?.rotate) || 0) % 360 + 360) % 360,
    brightness: Math.max(-30, Math.min(30, Number(edit?.brightness) || 0)),
    contrast: Math.max(-30, Math.min(30, Number(edit?.contrast) || 0)),
    autoDeskew: edit?.autoDeskew !== false,
    a4Layout: edit?.a4Layout !== false,
    quad: Array.isArray(edit?.quad) && edit.quad.length === 4
      ? edit.quad.map(pt => ({ x: clamp01(pt.x), y: clamp01(pt.y) }))
      : null,
    signature: edit?.signature?.dataUrl
      ? {
          dataUrl: String(edit.signature.dataUrl),
          x: clamp01(edit.signature.x ?? 0.72),
          y: clamp01(edit.signature.y ?? 0.84),
          widthRatio: Math.max(0.12, Math.min(0.65, Number(edit.signature.widthRatio) || 0.28))
        }
      : null,
    eraseStrokes: Array.isArray(edit?.eraseStrokes)
      ? edit.eraseStrokes.map(st => ({
          r: Math.max(0.01, Math.min(0.08, Number(st.r) || 0.028)),
          pts: Array.isArray(st.pts) ? st.pts.map(p => ({ x: clamp01(p.x), y: clamp01(p.y) })) : []
        }))
      : []
  };
}

function clamp01(v) {
  return Math.max(0, Math.min(1, Number(v) || 0));
}

function clamp255(v) {
  return v < 0 ? 0 : (v > 255 ? 255 : v);
}

export function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片解码失败'));
    };
    img.src = url;
  });
}

// Draw source image rotated by 0/90/180/270 and scaled to maxSide
export function drawRotatedCanvas(img, rotateDeg, maxSide) {
  const deg = ((Number(rotateDeg) || 0) % 360 + 360) % 360;
  const sw = img.naturalWidth || img.width || 1;
  const sh = img.naturalHeight || img.height || 1;
  const swapped = deg === 90 || deg === 270;
  const rw = swapped ? sh : sw;
  const rh = swapped ? sw : sh;
  const scale = Math.min(1, maxSide / Math.max(rw, rh));
  const cw = Math.max(1, Math.round(rw * scale));
  const ch = Math.max(1, Math.round(rh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.save();
  ctx.translate(cw / 2, ch / 2);
  ctx.rotate((deg * Math.PI) / 180);
  const dw = swapped ? ch : cw;
  const dh = swapped ? cw : ch;
  ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
  return canvas;
}

// Solve 8x8 linear system (Gaussian elimination) for projective homography
function solveHomography(srcPts, dstPts) {
  const A = [];
  const B = [];
  for (let i = 0; i < 4; i++) {
    const x = srcPts[i].x;
    const y = srcPts[i].y;
    const u = dstPts[i].x;
    const v = dstPts[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    B.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    B.push(v);
  }
  const n = 8;
  for (let i = 0; i < n; i++) {
    let maxRow = i;
    for (let k = i + 1; k < n; k++) {
      if (Math.abs(A[k][i]) > Math.abs(A[maxRow][i])) maxRow = k;
    }
    [A[i], A[maxRow]] = [A[maxRow], A[i]];
    [B[i], B[maxRow]] = [B[maxRow], B[i]];
    const piv = A[i][i];
    if (Math.abs(piv) < 1e-10) return null;
    for (let j = i; j < n; j++) A[i][j] /= piv;
    B[i] /= piv;
    for (let k = 0; k < n; k++) {
      if (k === i) continue;
      const f = A[k][i];
      for (let j = i; j < n; j++) A[k][j] -= f * A[i][j];
      B[k] -= f * B[i];
    }
  }
  return [B[0], B[1], B[2], B[3], B[4], B[5], B[6], B[7], 1];
}

// Perspective warp quad [TL, TR, BR, BL] (normalized 0..1) into a flat rectangle
function warpQuadCanvas(srcCanvas, quad, maxSide) {
  const sw = srcCanvas.width;
  const sh = srcCanvas.height;
  const pts = quad.map(p => ({ x: clamp01(p.x) * (sw - 1), y: clamp01(p.y) * (sh - 1) }));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const topW = dist(pts[0], pts[1]);
  const botW = dist(pts[3], pts[2]);
  const leftH = dist(pts[0], pts[3]);
  const rightH = dist(pts[1], pts[2]);
  let outW = Math.max(32, Math.round((topW + botW) / 2));
  let outH = Math.max(32, Math.round((leftH + rightH) / 2));
  const scale = Math.min(1, maxSide / Math.max(outW, outH));
  outW = Math.max(32, Math.round(outW * scale));
  outH = Math.max(32, Math.round(outH * scale));

  // Inverse mapping: destination rectangle -> source quad
  const dstRect = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 }
  ];
  const H = solveHomography(dstRect, pts);
  if (!H) return srcCanvas;

  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const srcData = srcCtx.getImageData(0, 0, sw, sh).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  const outImg = outCtx.createImageData(outW, outH);
  const dst = outImg.data;

  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = H;
  for (let y = 0; y < outH; y++) {
    const rowOff = y * outW * 4;
    for (let x = 0; x < outW; x++) {
      const denom = h6 * x + h7 * y + h8;
      const sx = (h0 * x + h1 * y + h2) / denom;
      const sy = (h3 * x + h4 * y + h5) / denom;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const di = rowOff + x * 4;
      if (x0 < 0 || y0 < 0 || x0 >= sw - 1 || y0 >= sh - 1) {
        const cx = Math.max(0, Math.min(sw - 1, Math.round(sx)));
        const cy = Math.max(0, Math.min(sh - 1, Math.round(sy)));
        const si = (cy * sw + cx) * 4;
        dst[di] = srcData[si];
        dst[di + 1] = srcData[si + 1];
        dst[di + 2] = srcData[si + 2];
        dst[di + 3] = 255;
        continue;
      }
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;
      dst[di] = (srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11) | 0;
      dst[di + 1] = (srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11) | 0;
      dst[di + 2] = (srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11) | 0;
      dst[di + 3] = 255;
    }
  }
  outCtx.putImageData(outImg, 0, 0);
  return outCanvas;
}

// Estimate local paper background illumination map (removes shadows, folds, uneven lighting)
function buildBackgroundMap(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const maxGrid = 128;
  const scale = Math.min(1, maxGrid / Math.max(w, h));
  const gw = Math.max(12, Math.round(w * scale));
  const gh = Math.max(12, Math.round(h * scale));

  const small = document.createElement('canvas');
  small.width = gw;
  small.height = gh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(canvas, 0, 0, gw, gh);
  const img = sctx.getImageData(0, 0, gw, gh);
  let cur = new Uint8ClampedArray(img.data);
  let tmp = new Uint8ClampedArray(cur.length);

  // 1 pass of 3x3 morphological dilation (local max) to ignore dark text & stamps without bleeding edges
  for (let pass = 0; pass < 1; pass++) {
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let mr = 0, mg = 0, mb = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.max(0, Math.min(gh - 1, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.max(0, Math.min(gw - 1, x + dx));
            const idx = (yy * gw + xx) * 4;
            if (cur[idx] > mr) mr = cur[idx];
            if (cur[idx + 1] > mg) mg = cur[idx + 1];
            if (cur[idx + 2] > mb) mb = cur[idx + 2];
          }
        }
        const di = (y * gw + x) * 4;
        tmp[di] = mr;
        tmp[di + 1] = mg;
        tmp[di + 2] = mb;
        tmp[di + 3] = 255;
      }
    }
    [cur, tmp] = [tmp, cur];
  }

  // 1 pass of 3x3 box blur for smooth lighting surface
  for (let pass = 0; pass < 1; pass++) {
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let sr = 0, sg = 0, sb = 0, cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.max(0, Math.min(gh - 1, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.max(0, Math.min(gw - 1, x + dx));
            const idx = (yy * gw + xx) * 4;
            sr += cur[idx];
            sg += cur[idx + 1];
            sb += cur[idx + 2];
            cnt++;
          }
        }
        const di = (y * gw + x) * 4;
        tmp[di] = (sr / cnt) | 0;
        tmp[di + 1] = (sg / cnt) | 0;
        tmp[di + 2] = (sb / cnt) | 0;
        tmp[di + 3] = 255;
      }
    }
    [cur, tmp] = [tmp, cur];
  }

  img.data.set(cur);
  sctx.putImageData(img, 0, 0);

  // Hardware bilinear upsample back to full canvas size
  const full = document.createElement('canvas');
  full.width = w;
  full.height = h;
  const fctx = full.getContext('2d', { willReadFrequently: true });
  fctx.imageSmoothingEnabled = true;
  fctx.imageSmoothingQuality = 'high';
  fctx.drawImage(small, 0, 0, w, h);
  return fctx.getImageData(0, 0, w, h).data;
}

// Apply CamScanner-grade document filter in-place on canvas
export function applyDocumentFilter(canvas, edit) {
  const filter = edit?.filter || 'scan';
  const bright = Number(edit?.brightness) || 0; // -30..30
  const contr = Number(edit?.contrast) || 0; // -30..30

  if (filter === 'original' && bright === 0 && contr === 0) return canvas;

  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  const needBg = filter === 'scan' || filter === 'exam' || filter === 'bw' || filter === 'gray' || filter === 'enhance' || filter === 'bright';
  const bg = needBg ? buildBackgroundMap(canvas) : null;

  // Contrast/brightness modifiers
  const bOff = bright * 1.4;
  const cFactor = (100 + contr * 1.5) / 100;

  if (filter === 'scan') {
    // CamScanner / Quark Pro-grade: flat-field illumination + 3x3 USM stroke sharpening + laser-print black curve + vivid red stamp
    const whitePt = Math.max(190, Math.min(246, 226 - contr * 0.55 - bright * 0.5));
    const blackPt = Math.max(98, Math.min(204, 172 + contr * 0.55 - bright * 0.45));
    const span = Math.max(14, whitePt - blackPt);
    const totalPx = w * h;

    // Pass 1: flat-field normalized RGB + luminance buffer
    const normR = new Uint8Array(totalPx);
    const normG = new Uint8Array(totalPx);
    const normB = new Uint8Array(totalPx);
    const lumBuf = new Uint8Array(totalPx);
    for (let p = 0, i = 0; p < totalPx; p++, i += 4) {
      const br = bg[i] > 36 ? bg[i] : 36;
      const bgc = bg[i + 1] > 36 ? bg[i + 1] : 36;
      const bb = bg[i + 2] > 36 ? bg[i + 2] : 36;
      const nr = Math.min(255, (d[i] * 255) / br) | 0;
      const ng = Math.min(255, (d[i + 1] * 255) / bgc) | 0;
      const nb = Math.min(255, (d[i + 2] * 255) / bb) | 0;
      normR[p] = nr;
      normG[p] = ng;
      normB[p] = nb;
      lumBuf[p] = (0.299 * nr + 0.587 * ng + 0.114 * nb) | 0;
    }

    // Pass 2: selective 3x3 Unsharp Mask (laser-sharpens thin Chinese strokes while keeping white paper spotless)
    const usmAmount = 1.65;
    for (let y = 0; y < h; y++) {
      const y0 = y > 0 ? y - 1 : 0;
      const y2 = y < h - 1 ? y + 1 : h - 1;
      const row = y * w;
      const row0 = y0 * w;
      const row2 = y2 * w;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        const i = p * 4;
        const nr = normR[p];
        const ng = normG[p];
        const nb = normB[p];
        const cLum = lumBuf[p];

        let sharpLum = cLum;
        if (cLum < whitePt + 6) {
          const x0 = x > 0 ? x - 1 : 0;
          const x2 = x < w - 1 ? x + 1 : w - 1;
          const avg = (
            lumBuf[row0 + x0] + lumBuf[row0 + x] + lumBuf[row0 + x2] +
            lumBuf[row + x0] + cLum + lumBuf[row + x2] +
            lumBuf[row2 + x0] + lumBuf[row2 + x] + lumBuf[row2 + x2]
          ) / 9;
          const diff = cLum - avg;
          sharpLum = clamp255(cLum + diff * usmAmount);
        }

        const maxGB = ng > nb ? ng : nb;
        const redness = nr - maxGB;

        if (redness > 16 && nr > 75) {
          // Vivid red official stamp / red header preservation
          const redMix = redness >= 36 ? 1 : (redness - 16) / 20;
          const rr = clamp255(nr * 1.06 + 18 + bOff * 0.4);
          const rg = clamp255(ng * 0.50 - 10);
          const rb = clamp255(nb * 0.50 - 10);
          let t = (sharpLum - blackPt) / span;
          t = t <= 0 ? 0 : (t >= 1 ? 1 : t * t);
          const base = Math.round(8 + t * 247);
          d[i] = clamp255(base * (1 - redMix) + rr * redMix);
          d[i + 1] = clamp255(base * (1 - redMix) + rg * redMix);
          d[i + 2] = clamp255(base * (1 - redMix) + rb * redMix);
        } else if (sharpLum >= whitePt) {
          d[i] = 255;
          d[i + 1] = 255;
          d[i + 2] = 255;
        } else {
          let t = (sharpLum - blackPt) / span;
          if (t <= 0) t = 0;
          else if (t >= 1) t = 1;
          else t = t * t; // Laser-print dark ink curve
          const v = clamp255(Math.round(6 + t * 249));
          d[i] = v;
          d[i + 1] = v;
          d[i + 2] = v;
        }
        d[i + 3] = 255;
      }
    }
  } else if (filter === 'exam') {
    // Exam Paper Cleaner: erase blue/red/purple handwritten ink & grading marks, keep crisp black printed text!
    const whitePt = Math.max(188, Math.min(244, 222 - contr * 0.5 - bright * 0.5));
    const blackPt = Math.max(92, Math.min(196, 162 + contr * 0.5 - bright * 0.4));
    const span = Math.max(14, whitePt - blackPt);
    for (let i = 0; i < d.length; i += 4) {
      const br = bg[i] > 36 ? bg[i] : 36;
      const bgc = bg[i + 1] > 36 ? bg[i + 1] : 36;
      const bb = bg[i + 2] > 36 ? bg[i + 2] : 36;
      const nr = Math.min(255, (d[i] * 255) / br);
      const ng = Math.min(255, (d[i + 1] * 255) / bgc);
      const nb = Math.min(255, (d[i + 2] * 255) / bb);
      const maxC = Math.max(nr, ng, nb);
      const minC = Math.min(nr, ng, nb);
      const chroma = maxC - minC;
      const lum = 0.299 * nr + 0.587 * ng + 0.114 * nb;

      // Any chromatic stroke (blue pen, red teacher grading, highlighter, purple ink) -> pure white paper
      if (chroma > 24 || lum >= whitePt) {
        d[i] = 255;
        d[i + 1] = 255;
        d[i + 2] = 255;
      } else {
        let t = (lum - blackPt) / span;
        if (t <= 0) t = 0;
        else if (t >= 1) t = 1;
        else t = t * t;
        const v = clamp255(Math.round(8 + t * 247));
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
      }
      d[i + 3] = 255;
    }
  } else if (filter === 'bw') {
    const thresh = Math.max(110, Math.min(225, 186 - bright * 0.8 + contr * 0.5));
    const soft = 26;
    for (let i = 0; i < d.length; i += 4) {
      const br = bg[i] > 36 ? bg[i] : 36;
      const bgc = bg[i + 1] > 36 ? bg[i + 1] : 36;
      const bb = bg[i + 2] > 36 ? bg[i + 2] : 36;
      const nr = Math.min(255, (d[i] * 255) / br);
      const ng = Math.min(255, (d[i + 1] * 255) / bgc);
      const nb = Math.min(255, (d[i + 2] * 255) / bb);
      const lum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
      let v;
      if (lum >= thresh + soft) v = 255;
      else if (lum <= thresh - soft) v = 12;
      else v = Math.round(((lum - (thresh - soft)) / (soft * 2)) * 243 + 12);
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
  } else if (filter === 'gray') {
    const whitePt = Math.max(185, Math.min(248, 228 - bright * 0.5));
    for (let i = 0; i < d.length; i += 4) {
      const br = bg[i] > 36 ? bg[i] : 36;
      const bgc = bg[i + 1] > 36 ? bg[i + 1] : 36;
      const bb = bg[i + 2] > 36 ? bg[i + 2] : 36;
      const nr = Math.min(255, (d[i] * 255) / br);
      const ng = Math.min(255, (d[i + 1] * 255) / bgc);
      const nb = Math.min(255, (d[i + 2] * 255) / bb);
      let lum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
      if (lum >= whitePt) lum = 255;
      else lum = clamp255((lum - 128) * (1.28 * cFactor) + 128 + bOff);
      d[i] = lum;
      d[i + 1] = lum;
      d[i + 2] = lum;
      d[i + 3] = 255;
    }
  } else if (filter === 'bright') {
    for (let i = 0; i < d.length; i += 4) {
      const br = bg[i] > 42 ? bg[i] : 42;
      const bgc = bg[i + 1] > 42 ? bg[i + 1] : 42;
      const bb = bg[i + 2] > 42 ? bg[i + 2] : 42;
      const nr = d[i] * 0.45 + Math.min(255, (d[i] * 255) / br) * 0.55;
      const ng = d[i + 1] * 0.45 + Math.min(255, (d[i + 1] * 255) / bgc) * 0.55;
      const nb = d[i + 2] * 0.45 + Math.min(255, (d[i + 2] * 255) / bb) * 0.55;
      d[i] = clamp255((nr - 128) * (1.12 * cFactor) + 144 + bOff);
      d[i + 1] = clamp255((ng - 128) * (1.12 * cFactor) + 144 + bOff);
      d[i + 2] = clamp255((nb - 128) * (1.12 * cFactor) + 144 + bOff);
      d[i + 3] = 255;
    }
  } else if (filter === 'enhance') {
    for (let i = 0; i < d.length; i += 4) {
      const br = bg[i] > 40 ? bg[i] : 40;
      const bgc = bg[i + 1] > 40 ? bg[i + 1] : 40;
      const bb = bg[i + 2] > 40 ? bg[i + 2] : 40;
      // Gentle 70% illumination correction + color saturation boost
      const nr = d[i] * 0.3 + Math.min(255, (d[i] * 255) / br) * 0.7;
      const ng = d[i + 1] * 0.3 + Math.min(255, (d[i + 1] * 255) / bgc) * 0.7;
      const nb = d[i + 2] * 0.3 + Math.min(255, (d[i + 2] * 255) / bb) * 0.7;
      d[i] = clamp255((nr - 128) * (1.22 * cFactor) + 134 + bOff);
      d[i + 1] = clamp255((ng - 128) * (1.22 * cFactor) + 134 + bOff);
      d[i + 2] = clamp255((nb - 128) * (1.22 * cFactor) + 134 + bOff);
      d[i + 3] = 255;
    }
  } else {
    // original + optional brightness/contrast
    for (let i = 0; i < d.length; i += 4) {
      d[i] = clamp255((d[i] - 128) * cFactor + 128 + bOff);
      d[i + 1] = clamp255((d[i + 1] - 128) * cFactor + 128 + bOff);
      d[i + 2] = clamp255((d[i + 2] - 128) * cFactor + 128 + bOff);
      d[i + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function loadImageFromUrl(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('签名图片加载失败'));
    img.src = url;
  });
}

export function drawWatermarkOnCanvas(canvas, text) {
  const label = String(text || '').trim();
  if (!label) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const fontSize = Math.max(16, Math.round(w * 0.032));
  ctx.save();
  ctx.font = `600 ${fontSize}px sans-serif`;
  ctx.fillStyle = 'rgba(110, 120, 128, 0.20)';
  ctx.translate(w / 2, h / 2);
  ctx.rotate((-28 * Math.PI) / 180);
  const stepX = Math.max(fontSize * 10, ctx.measureText(label).width + fontSize * 4);
  const stepY = Math.max(fontSize * 6, Math.round(h * 0.16));
  for (let y = -h; y <= h; y += stepY) {
    for (let x = -w; x <= w; x += stepX) {
      ctx.fillText(label, x, y);
    }
  }
  ctx.restore();
}

export async function compositeSignatureOnCanvas(canvas, signature) {
  if (!signature?.dataUrl) return;
  try {
    const sigImg = await loadImageFromUrl(signature.dataUrl);
    const w = canvas.width;
    const h = canvas.height;
    const drawW = Math.max(24, Math.round(w * (signature.widthRatio || 0.28)));
    const ratio = (sigImg.naturalHeight || 1) / Math.max(1, sigImg.naturalWidth || 1);
    const drawH = Math.max(16, Math.round(drawW * ratio));
    const cx = Math.round(clamp01(signature.x ?? 0.72) * w);
    const cy = Math.round(clamp01(signature.y ?? 0.84) * h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(sigImg, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
  } catch { /* ignore */ }
}

// Clean dark folded-edge/table-shadow strips connected to the outer 4.5% rim
function cleanBorderShadows(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const marginX = Math.max(6, Math.round(w * 0.045));
  const marginY = Math.max(6, Math.round(h * 0.035));

  const isInk = (x, y) => {
    const i = (y * w + x) * 4;
    return d[i] < 210 || d[i + 1] < 210 || d[i + 2] < 210;
  };
  const setWhite = (x, y) => {
    const i = (y * w + x) * 4;
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
    d[i + 3] = 255;
  };

  // Flood-whiten any dark artifact that touches the very outer edge within the rim band
  const visited = new Uint8Array(w * h);
  const queue = [];
  const tryPush = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    if (x >= marginX && x < w - marginX && y >= marginY && y < h - marginY) return;
    const idx = y * w + x;
    if (visited[idx] || !isInk(x, y)) return;
    visited[idx] = 1;
    queue.push(idx);
  };

  for (let x = 0; x < w; x++) {
    tryPush(x, 0);
    tryPush(x, 1);
    tryPush(x, h - 1);
    tryPush(x, h - 2);
  }
  for (let y = 0; y < h; y++) {
    tryPush(0, y);
    tryPush(1, y);
    tryPush(w - 1, y);
    tryPush(w - 2, y);
  }

  // Also seed any high-density dark border/fold strips inside the outer 6% rim (handles borders inset by a few pixels)
  const rimX = Math.max(8, Math.round(w * 0.065));
  const rimY = Math.max(8, Math.round(h * 0.05));
  for (let x = 0; x < rimX; x++) {
    let cntL = 0, cntR = 0;
    const rx = w - 1 - x;
    for (let y = 0; y < h; y += 2) {
      if (isInk(x, y)) cntL++;
      if (isInk(rx, y)) cntR++;
    }
    if (cntL > h * 0.16) { for (let y = 0; y < h; y++) tryPush(x, y); }
    if (cntR > h * 0.16) { for (let y = 0; y < h; y++) tryPush(rx, y); }
  }
  for (let y = 0; y < rimY; y++) {
    let cntT = 0, cntB = 0;
    const by = h - 1 - y;
    for (let x = 0; x < w; x += 2) {
      if (isInk(x, y)) cntT++;
      if (isInk(x, by)) cntB++;
    }
    if (cntT > w * 0.16) { for (let x = 0; x < w; x++) tryPush(x, y); }
    if (cntB > w * 0.16) { for (let x = 0; x < w; x++) tryPush(x, by); }
  }

  let head = 0;
  while (head < queue.length) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    setWhite(x, y);
    tryPush(x - 1, y);
    tryPush(x + 1, y);
    tryPush(x, y - 1);
    tryPush(x, y + 1);
  }

  // Also whiten 3px outer frame unconditionally so no scanner border line remains
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < 3; x++) { setWhite(x, y); setWhite(w - 1 - x, y); }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < 3; y++) { setWhite(x, y); setWhite(x, h - 1 - y); }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

// Detect text-line skew angle (-10°..+10° accurate to 0.2°) via Horizontal Projection Variance Maximization
function detectTextSkewAngle(canvas) {
  const maxDim = 260;
  const scale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
  const sw = Math.max(40, Math.round(canvas.width * scale));
  const sh = Math.max(40, Math.round(canvas.height * scale));

  const small = document.createElement('canvas');
  small.width = sw;
  small.height = sh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(canvas, 0, 0, sw, sh);
  const data = sctx.getImageData(0, 0, sw, sh).data;

  // Collect interior dark text points (ignore outer 8% margin and red stamps)
  const ptsX = [];
  const ptsY = [];
  const cx = sw / 2;
  const cy = sh / 2;
  const xStart = Math.floor(sw * 0.08);
  const xEnd = Math.floor(sw * 0.92);
  const yStart = Math.floor(sh * 0.08);
  const yEnd = Math.floor(sh * 0.92);
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const i = (y * sw + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const redness = r - Math.max(g, b);
      if (lum < 165 && redness < 30) {
        ptsX.push(x - cx);
        ptsY.push(y - cy);
      }
    }
  }
  if (ptsX.length < 40) return 0;

  const bins = sh + 40;
  const hist = new Int32Array(bins);
  const scoreAngle = deg => {
    hist.fill(0);
    const rad = (deg * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    const off = bins >> 1;
    for (let k = 0; k < ptsX.length; k++) {
      const ry = Math.round(-ptsX[k] * sin + ptsY[k] * cos) + off;
      if (ry >= 0 && ry < bins) hist[ry]++;
    }
    // Sharp horizontal text lines maximize projection gradient energy & sum-of-squares
    let energy = 0;
    for (let r = 1; r < bins; r++) {
      const diff = hist[r] - hist[r - 1];
      energy += diff * diff + hist[r] * hist[r] * 0.25;
    }
    return energy;
  };

  // Coarse search: -10° to +10° step 1°
  let bestDeg = 0;
  let bestScore = -1;
  for (let d = -10; d <= 10; d += 1) {
    const s = scoreAngle(d);
    if (s > bestScore) { bestScore = s; bestDeg = d; }
  }
  // Fine search: bestDeg ± 1.0° step 0.2°
  let fineDeg = bestDeg;
  for (let d = bestDeg - 1.0; d <= bestDeg + 1.01; d += 0.2) {
    const s = scoreAngle(d);
    if (s > bestScore) { bestScore = s; fineDeg = d; }
  }
  return Math.abs(fineDeg) < 0.35 ? 0 : fineDeg;
}

// Rotate canvas by fine deskew angle onto pure white background
function applyDeskewRotation(canvas, deg) {
  if (Math.abs(deg) < 0.35) return canvas;
  const w = canvas.width;
  const h = canvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((-deg * Math.PI) / 180);
  ctx.drawImage(canvas, -w / 2, -h / 2);
  ctx.restore();
  return out;
}

// Compose straightened document cleanly onto standard A4 white paper with balanced margins
function composeOnA4Paper(canvas, maxSide) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const data = ctx.getImageData(0, 0, w, h).data;

  // Find tight bounding box of actual document content (text + red stamps)
  let minX = w, minY = h, maxX = -1, maxY = -1;
  const step = Math.max(1, Math.floor(Math.max(w, h) / 400));
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4;
      if (data[i] < 238 || data[i + 1] < 238 || data[i + 2] < 238) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Standard A4 portrait (or landscape if source is landscape)
  const isLandscape = w > h * 1.15;
  const a4H = maxSide;
  const a4W = Math.round(maxSide / 1.41421356);
  const outW = isLandscape ? a4H : a4W;
  const outH = isLandscape ? a4W : a4H;

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const octx = out.getContext('2d', { willReadFrequently: true });
  octx.fillStyle = '#ffffff';
  octx.fillRect(0, 0, outW, outH);
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';

  const padX = Math.round(outW * 0.068);
  const padY = Math.round(outH * 0.062);
  const availW = outW - padX * 2;
  const availH = outH - padY * 2;

  if (maxX <= minX || maxY <= minY) {
    const scale = Math.min(availW / w, availH / h);
    const dw = Math.round(w * scale);
    const dh = Math.round(h * scale);
    octx.drawImage(canvas, Math.round((outW - dw) / 2), padY, dw, dh);
    return out;
  }

  // Add slight breathing padding around detected content box
  const bx0 = Math.max(0, minX - step * 3);
  const by0 = Math.max(0, minY - step * 3);
  const bx1 = Math.min(w, maxX + step * 3);
  const by1 = Math.min(h, maxY + step * 3);
  const cw = Math.max(1, bx1 - bx0);
  const ch = Math.max(1, by1 - by0);

  const scale = Math.min(availW / cw, availH / ch);
  const dw = Math.max(1, Math.round(cw * scale));
  const dh = Math.max(1, Math.round(ch * scale));
  const dx = Math.round((outW - dw) / 2);
  // Top-aligned with natural A4 top margin (just like Word/WPS documents!)
  const dy = dh < availH * 0.85 ? padY : Math.round((outH - dh) / 2);
  octx.drawImage(canvas, bx0, by0, cw, ch, dx, dy, dw, dh);
  return out;
}

export function applyEraseStrokesOnCanvas(canvas, strokes) {
  if (!Array.isArray(strokes) || !strokes.length) return canvas;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const ref = Math.max(w, h);
  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const st of strokes) {
    if (!st?.pts?.length) continue;
    const lw = Math.max(6, Math.round((st.r || 0.028) * ref));
    ctx.lineWidth = lw;
    if (st.pts.length === 1) {
      ctx.beginPath();
      ctx.arc(st.pts[0].x * w, st.pts[0].y * h, lw / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(st.pts[0].x * w, st.pts[0].y * h);
      for (let i = 1; i < st.pts.length; i++) {
        ctx.lineTo(st.pts[i].x * w, st.pts[i].y * h);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
  return canvas;
}

export function processPhotoToCanvas(img, edit, maxSide = 1800) {
  const safe = clonePhotoEdit(edit);
  let canvas = drawRotatedCanvas(img, safe.rotate, maxSide);
  if (safe.quad) {
    canvas = warpQuadCanvas(canvas, safe.quad, maxSide);
  }
  canvas = applyDocumentFilter(canvas, safe);

  const isDocFilter = safe.filter === 'scan' || safe.filter === 'exam' || safe.filter === 'bw' || safe.filter === 'gray';
  if (isDocFilter) {
    canvas = cleanBorderShadows(canvas);
    if (safe.autoDeskew) {
      const skew = detectTextSkewAngle(canvas);
      if (Math.abs(skew) >= 0.35) {
        canvas = applyDeskewRotation(canvas, skew);
      }
    }
    if (safe.a4Layout) {
      canvas = composeOnA4Paper(canvas, maxSide);
    }
  }
  if (safe.eraseStrokes?.length) {
    applyEraseStrokesOnCanvas(canvas, safe.eraseStrokes);
  }
  return canvas;
}

// Compose 1:1 millimeter-proportioned ID card / certificate onto standard A4 white paper
export async function composeIdCardToJpegBlob(frontFile, backFile, templateId = 'idcard', watermark = '', maxH = 2339) {
  const tpl = ID_TEMPLATES.find(t => t.id === templateId) || ID_TEMPLATES[0];
  const a4H = maxH;
  const a4W = Math.round(a4H / 1.41421356);
  const out = document.createElement('canvas');
  out.width = a4W;
  out.height = a4H;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, a4W, a4H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const drawCard = async (file, centerY, targetW) => {
    if (!file) return;
    const img = await loadImageFromFile(file);
    let c = drawRotatedCanvas(img, 0, 1400);
    // Keep natural color with clean gentle enhancement for ID photos
    c = applyDocumentFilter(c, { filter: 'bright', brightness: 4, contrast: 8 });
    const aspect = c.width / Math.max(1, c.height);
    const drawW = Math.round(targetW);
    const drawH = Math.round(drawW / Math.max(0.4, aspect));
    const dx = Math.round((a4W - drawW) / 2);
    const dy = Math.round(centerY - drawH / 2);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.08)';
    ctx.shadowBlur = 6;
    ctx.drawImage(c, dx, dy, drawW, drawH);
    ctx.restore();
    ctx.strokeStyle = 'rgba(0,0,0,0.08)';
    ctx.lineWidth = 2;
    ctx.strokeRect(dx, dy, drawW, drawH);
  };

  const cardW = Math.round(a4W * tpl.wRatio);
  if (tpl.sides === 1 || !backFile) {
    await drawCard(frontFile, a4H * 0.44, cardW);
  } else {
    await drawCard(frontFile, a4H * 0.30, cardW);
    await drawCard(backFile, a4H * 0.66, cardW);
  }

  if (watermark) drawWatermarkOnCanvas(out, watermark);
  return new Promise(resolve => out.toBlob(resolve, 'image/jpeg', 0.94));
}

// Split a 2-page open book photo down the spine into [leftBlob, rightBlob]
export async function splitBookSpreadToFiles(file) {
  const img = await loadImageFromFile(file);
  const full = drawRotatedCanvas(img, 0, 2200);
  const w = full.width;
  const h = full.height;
  const half = Math.max(1, Math.floor(w / 2));

  const sliceToFile = async (sx, sw, suffix) => {
    const c = document.createElement('canvas');
    c.width = sw;
    c.height = h;
    c.getContext('2d').drawImage(full, sx, 0, sw, h, 0, 0, sw, h);
    const blob = await new Promise(resolve => c.toBlob(resolve, 'image/jpeg', 0.94));
    const stem = (file.name || '书页').replace(/\.[^.]+$/, '');
    return new File([blob], `${stem}-${suffix}.jpg`, { type: 'image/jpeg' });
  };

  const left = await sliceToFile(0, half, '左页');
  const right = await sliceToFile(half, w - half, '右页');
  return [left, right];
}

// Compose 2-in-1 or 4-in-1 scanned pages onto single A4 sheets (great for receipts/notes printing)
export async function composeCollagePagesToBlobs(photos, perPage = 2, watermark = '') {
  const a4H = 2339;
  const a4W = Math.round(a4H / 1.41421356);
  const cols = perPage === 4 ? 2 : 1;
  const rows = 2;
  const pad = Math.round(a4W * 0.05);
  const gap = Math.round(a4W * 0.03);
  const cellW = Math.floor((a4W - pad * 2 - gap * (cols - 1)) / cols);
  const cellH = Math.floor((a4H - pad * 2 - gap * (rows - 1)) / rows);

  const blobs = [];
  for (let start = 0; start < photos.length; start += perPage) {
    const out = document.createElement('canvas');
    out.width = a4W;
    out.height = a4H;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, a4W, a4H);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const slice = photos.slice(start, start + perPage);
    for (let k = 0; k < slice.length; k++) {
      const img = await loadImageFromFile(slice[k].file);
      const c = processPhotoToCanvas(img, { ...slice[k].edit, a4Layout: false }, 1400);
      if (slice[k].edit?.signature?.dataUrl) await compositeSignatureOnCanvas(c, slice[k].edit.signature);
      const col = k % cols;
      const row = Math.floor(k / cols);
      const boxX = pad + col * (cellW + gap);
      const boxY = pad + row * (cellH + gap);
      const scale = Math.min(cellW / Math.max(1, c.width), cellH / Math.max(1, c.height));
      const dw = Math.max(1, Math.round(c.width * scale));
      const dh = Math.max(1, Math.round(c.height * scale));
      const dx = boxX + Math.round((cellW - dw) / 2);
      const dy = boxY + Math.round((cellH - dh) / 2);
      ctx.drawImage(c, dx, dy, dw, dh);
      ctx.strokeStyle = 'rgba(0,0,0,0.08)';
      ctx.lineWidth = 2;
      ctx.strokeRect(dx, dy, dw, dh);
    }
    if (watermark) drawWatermarkOnCanvas(out, watermark);
    const blob = await new Promise(resolve => out.toBlob(resolve, 'image/jpeg', 0.93));
    if (blob) blobs.push(blob);
  }
  return blobs;
}

// Stitch multiple scanned pages into one crisp vertical long image
export async function stitchPhotosToLongJpegBlob(photos, watermark = '') {
  const limit = Math.min(photos.length, 10);
  const targetW = 1080;
  const rendered = [];
  let totalH = 0;
  for (let i = 0; i < limit; i++) {
    const img = await loadImageFromFile(photos[i].file);
    const c = processPhotoToCanvas(img, photos[i].edit, 1400);
    if (photos[i].edit?.signature?.dataUrl) await compositeSignatureOnCanvas(c, photos[i].edit.signature);
    if (watermark) drawWatermarkOnCanvas(c, watermark);
    const h = Math.max(1, Math.round(targetW * (c.height / Math.max(1, c.width))));
    rendered.push({ c, h });
    totalH += h + (i > 0 ? 12 : 0);
  }
  const out = document.createElement('canvas');
  out.width = targetW;
  out.height = Math.max(1, totalH);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#eceff2';
  ctx.fillRect(0, 0, targetW, totalH);
  let y = 0;
  for (const item of rendered) {
    ctx.drawImage(item.c, 0, y, targetW, item.h);
    y += item.h + 12;
  }
  return new Promise(resolve => out.toBlob(resolve, 'image/jpeg', 0.92));
}

export async function renderPhotoToJpegBlob(file, edit, maxSide = 2200, quality = 0.95, watermark = '') {
  const img = await loadImageFromFile(file);
  const canvas = processPhotoToCanvas(img, edit, maxSide);
  if (edit?.signature?.dataUrl) await compositeSignatureOnCanvas(canvas, edit.signature);
  if (watermark) drawWatermarkOnCanvas(canvas, watermark);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
  return blob || file;
}

export async function renderPhotoPreviewUrl(file, edit, maxSide = 540) {
  const blob = await renderPhotoToJpegBlob(file, edit, maxSide, 0.85, '');
  return URL.createObjectURL(blob);
}

export function defaultCropQuad() {
  return [
    { x: 0.05, y: 0.05 },
    { x: 0.95, y: 0.05 },
    { x: 0.95, y: 0.95 },
    { x: 0.05, y: 0.95 }
  ];
}

// Fast automatic paper-edge & dark-border detector (trims dark table borders & folded side shadows)
export function autoDetectPaperQuad(img, rotateDeg = 0) {
  try {
    const c = drawRotatedCanvas(img, rotateDeg, 160);
    const w = c.width;
    const h = c.height;
    if (w < 24 || h < 24) return null;
    const data = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    const lumAt = (x, y) => {
      const i = (y * w + x) * 4;
      return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    };

    // Estimate paper brightness from central 50% (75th percentile ignores dark text)
    const samples = [];
    for (let y = Math.floor(h * 0.25); y < Math.floor(h * 0.75); y += 2) {
      for (let x = Math.floor(w * 0.25); x < Math.floor(w * 0.75); x += 2) {
        samples.push(lumAt(x, y));
      }
    }
    if (!samples.length) return null;
    samples.sort((a, b) => a - b);
    const paperLum = samples[Math.floor(samples.length * 0.75)];
    if (paperLum < 85) return null; // Too dark overall, don't auto-crop

    const darkCut = Math.max(40, paperLum - 26);
    const colPaperRatio = x => {
      let ok = 0;
      let total = 0;
      for (let y = Math.floor(h * 0.12); y < Math.floor(h * 0.88); y += 2) {
        total++;
        if (lumAt(x, y) >= darkCut) ok++;
      }
      return total ? ok / total : 1;
    };
    const rowPaperRatio = y => {
      let ok = 0;
      let total = 0;
      for (let x = Math.floor(w * 0.12); x < Math.floor(w * 0.88); x += 2) {
        total++;
        if (lumAt(x, y) >= darkCut) ok++;
      }
      return total ? ok / total : 1;
    };

    const maxXTrim = Math.floor(w * 0.24);
    const maxYTrim = Math.floor(h * 0.24);
    let left = 0;
    while (left < maxXTrim && colPaperRatio(left) < 0.72) left++;
    let right = w - 1;
    while (right > w - 1 - maxXTrim && colPaperRatio(right) < 0.72) right--;
    let top = 0;
    while (top < maxYTrim && rowPaperRatio(top) < 0.72) top++;
    let bottom = h - 1;
    while (bottom > h - 1 - maxYTrim && rowPaperRatio(bottom) < 0.72) bottom--;

    const x0 = left / w;
    const x1 = (right + 1) / w;
    const y0 = top / h;
    const y1 = (bottom + 1) / h;

    // Only apply if meaningfully trimming a border while preserving >= 55% of the page
    const trimmed = x0 > 0.025 || (1 - x1) > 0.025 || y0 > 0.025 || (1 - y1) > 0.025;
    if (!trimmed || (x1 - x0) < 0.55 || (y1 - y0) < 0.55) return null;

    return [
      { x: clamp01(x0), y: clamp01(y0) },
      { x: clamp01(x1), y: clamp01(y0) },
      { x: clamp01(x1), y: clamp01(y1) },
      { x: clamp01(x0), y: clamp01(y1) }
    ];
  } catch {
    return null;
  }
}
