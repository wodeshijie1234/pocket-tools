// SVG 渲染公共能力（html_to_pptx 与 pptx_insert_slides 共用）：
// - rasterizeSvg：SVG 元素 → 透明底 PNG dataURL
// - recordSvgGif：带动画（SMIL）的 SVG → 循环 GIF（逐帧烘焙时间轴 + gifenc 编码）
// - svgElementFromString / svgHasAnimation / rasterizeSvgString / recordSvgGifString：字符串入口
// 说明：依赖浏览器 DOM / canvas / Image（在 App WebView 里运行；Node 仅能测非 DOM 逻辑）。

// 裁掉四周纯透明 / 纯白的空白（SVG 画布经常画得比内容大很多），返回 { dataUrl, w, h, trim }
function trimEmptyBorder(canvas, ctx) {
  const w = canvas.width, h = canvas.height;
  let data;
  try { data = ctx.getImageData(0, 0, w, h).data; } catch { return null; }
  let minx = w, miny = h, maxx = -1, maxy = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = data[i + 3];
      if (a < 14) continue;
      if (data[i] >= 250 && data[i + 1] >= 250 && data[i + 2] >= 250) continue;
      if (x < minx) minx = x;
      if (x > maxx) maxx = x;
      if (y < miny) miny = y;
      if (y > maxy) maxy = y;
    }
  }
  if (maxx < 0) return null;
  const pad = 4;
  const sx = Math.max(0, minx - pad), sy = Math.max(0, miny - pad);
  const sw = Math.min(w, maxx + 1 + pad) - sx, sh = Math.min(h, maxy + 1 + pad) - sy;
  if (sw >= w - 2 && sh >= h - 2) return null;
  if (sw < 8 || sh < 8) return null;
  const out = document.createElement('canvas');
  out.width = sw; out.height = sh;
  const octx = out.getContext('2d');
  if (!octx) return null;
  octx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return { canvas: out, rect: { sx, sy, sw, sh, w, h } };
}

export async function rasterizeSvg(svgEl, css, maxW = 1400, opts = {}) {
  const clone = svgEl.cloneNode(true);
  let w = parseFloat(clone.getAttribute('width')) || 0;
  let h = parseFloat(clone.getAttribute('height')) || 0;
  const vb = String(clone.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if ((!w || !h) && vb.length === 4 && vb[2] > 0 && vb[3] > 0) { w = vb[2]; h = vb[3]; }
  if (!w || !h) { w = 1200; h = 675; }
  const scale = Math.min(1, maxW / w);
  const cw = Math.max(2, Math.round(w * scale));
  const ch = Math.max(2, Math.round(h * scale));
  clone.setAttribute('width', String(cw));
  clone.setAttribute('height', String(ch));
  if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  // 页面里的 <style> 注入到 SVG 内，避免 class / CSS 变量样式丢失
  const styleText = String(css || '').trim();
  if (styleText) {
    const st = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    st.textContent = styleText;
    clone.insertBefore(st, clone.firstChild);
  }
  const xml = new XMLSerializer().serializeToString(clone);
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('SVG 渲染失败'));
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建画布');
  ctx.drawImage(img, 0, 0, cw, ch);
  if (opts.trim) {
    const tr = trimEmptyBorder(canvas, ctx);
    if (tr) return { dataUrl: tr.canvas.toDataURL('image/png'), w: tr.canvas.width, h: tr.canvas.height, trim: tr.rect };
  }
  return { dataUrl: canvas.toDataURL('image/png'), w: cw, h: ch };
}

// ===== SMIL 动画：按时间烘焙属性 + 录制成 GIF（PPT 放映时自动播放） =====

function parseTimeSec(v) {
  const m = /^(-?[\d.]+)\s*(ms|s|min)?$/i.exec(String(v || '').trim());
  if (!m) return 0;
  let n = parseFloat(m[1]);
  const unit = (m[2] || 's').toLowerCase();
  if (unit === 'ms') n /= 1000;
  else if (unit === 'min') n *= 60;
  return n;
}

function interpValues(valuesStr, from, to, p) {
  let vals = [];
  if (valuesStr) vals = String(valuesStr).split(';').map(s => s.trim()).filter(Boolean);
  else if (from != null || to != null) {
    const f = from != null ? String(from) : String(to);
    const t = to != null ? String(to) : String(from);
    vals = [f, t];
  }
  if (!vals.length) return '';
  if (vals.length === 1) return vals[0];
  const idxF = Math.min(1, Math.max(0, p)) * (vals.length - 1);
  const i0 = Math.min(vals.length - 2, Math.floor(idxF));
  const frac = Math.min(1, Math.max(0, idxF - i0));
  const a = vals[i0].split(/[\s,]+/).map(Number);
  const b = vals[i0 + 1].split(/[\s,]+/).map(Number);
  if (a.length && b.length && a.every(Number.isFinite) && b.every(Number.isFinite)) {
    const n = Math.max(a.length, b.length);
    const out = [];
    for (let i = 0; i < n; i++) {
      const av = a[Math.min(i, a.length - 1)];
      const bv = b[Math.min(i, b.length - 1)];
      out.push(Math.round((av + (bv - av) * frac) * 1000) / 1000);
    }
    return out.join(' ');
  }
  // 颜色插值（#rgb / #rrggbb）
  const hexOf = (s) => {
    const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(String(s).trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  };
  const ca = hexOf(vals[i0]), cb = hexOf(vals[i0 + 1]);
  if (ca && cb) {
    const c = ca.map((v, i) => Math.round(v + (cb[i] - v) * frac));
    return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
  }
  return frac < 0.5 ? vals[i0] : vals[i0 + 1];
}

/** 把 SVG 里所有 SMIL 动画按时间点 t（秒）烘焙成静态属性，并移除动画标签，得到一帧静态 SVG 克隆。 */
export function bakeSmil(root, t) {
  const anims = [...root.querySelectorAll('animate, animateTransform, animateMotion, set')];
  const transformParts = new Map();
  for (const a of anims) {
    const tag = String(a.localName || a.tagName || '').toLowerCase();
    const parent = a.parentElement;
    if (parent && tag !== 'set') {
      const beginRaw = String(a.getAttribute('begin') || '0s').split(';')[0];
      const begin = parseTimeSec(beginRaw);
      const dur = Math.abs(parseTimeSec(a.getAttribute('dur') || '0s'));
      const fill = String(a.getAttribute('fill') || '').toLowerCase();
      const repeatRaw = String(a.getAttribute('repeatCount') || 'indefinite').trim().toLowerCase();
      const lt = t - begin;
      let p = 0;
      if (lt < 0) p = -1;
      else if (dur > 0) {
        const cyc = lt / dur;
        if (repeatRaw === 'indefinite') p = cyc - Math.floor(cyc);
        else {
          const reps = parseFloat(repeatRaw);
          const limit = Number.isFinite(reps) ? reps : 1;
          if (cyc >= limit) p = fill === 'freeze' ? 1 : -1;
          else p = cyc - Math.floor(cyc);
        }
      } else p = 0;
      if (p >= 0) {
        if (tag === 'animatetransform') {
          const type = a.getAttribute('type') || 'translate';
          const valStr = interpValues(a.getAttribute('values'), a.getAttribute('from'), a.getAttribute('to'), p);
          if (valStr) {
            if (!transformParts.has(parent)) transformParts.set(parent, []);
            transformParts.get(parent).push(`${type}(${valStr})`);
          }
        } else if (tag === 'animatemotion') {
          // 路径动画：按 path 采样太复杂，忽略（保留原静态位置）
        } else {
          const attr = a.getAttribute('attributeName') || '';
          if (attr) {
            const valStr = interpValues(a.getAttribute('values'), a.getAttribute('from'), a.getAttribute('to'), p);
            if (valStr !== '') parent.setAttribute(attr, valStr);
          }
        }
      }
    } else if (parent && tag === 'set') {
      const attr = a.getAttribute('attributeName') || '';
      const to = a.getAttribute('to');
      const begin = parseTimeSec(String(a.getAttribute('begin') || '0s').split(';')[0]);
      if (attr && to != null && t >= begin) parent.setAttribute(attr, to);
    }
    a.remove();
  }
  for (const [el, parts] of transformParts) {
    if (parts.length) el.setAttribute('transform', parts.join(' '));
  }
}

function sampleAnimMaxDur(svgEl) {
  let maxDur = 0;
  for (const a of svgEl.querySelectorAll('animate, animateTransform, animateMotion')) {
    const d = Math.abs(parseTimeSec(a.getAttribute('dur') || '0s'));
    if (d > maxDur) maxDur = d;
  }
  return maxDur;
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * 把带动画的 SVG 按时间轴逐帧烘焙 → 画到 canvas → 编码成 GIF（循环播放）。
 * 无动画时返回 null，由调用方回退到静态 PNG。
 */
export async function recordSvgGif(svgEl, css, theme, opts = {}) {
  const maxW = opts.maxW || 640;
  const fps = opts.fps || 8;
  const durCap = opts.durCap || 3.2;
  const maxColors = opts.colors || 128;

  const maxDur = sampleAnimMaxDur(svgEl);
  if (!(maxDur > 0)) return null;

  let w = parseFloat(svgEl.getAttribute('width')) || 0;
  let h = parseFloat(svgEl.getAttribute('height')) || 0;
  const vb = String(svgEl.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if ((!w || !h) && vb.length === 4 && vb[2] > 0 && vb[3] > 0) { w = vb[2]; h = vb[3]; }
  if (!w || !h) { w = 1000; h = 560; }
  const scale = Math.min(1, maxW / w);
  const cw = Math.max(2, Math.round(w * scale));
  const ch = Math.max(2, Math.round(h * scale));

  const duration = Math.min(durCap, Math.max(1.0, maxDur));
  const frames = Math.max(6, Math.min(40, Math.round(duration * fps)));
  const delay = Math.max(40, Math.round((duration * 1000) / frames));

  const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
  const gif = GIFEncoder();
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  for (let i = 0; i < frames; i++) {
    const t = (i / frames) * duration;
    const clone = svgEl.cloneNode(true);
    clone.setAttribute('width', String(cw));
    clone.setAttribute('height', String(ch));
    if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    bakeSmil(clone, t);
    if (css) {
      const st = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      st.textContent = css;
      clone.insertBefore(st, clone.firstChild);
    }
    const xml = new XMLSerializer().serializeToString(clone);
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('SVG 帧渲染失败'));
      img.src = url;
    });
    ctx.fillStyle = '#' + (theme.bg || '0B1220');
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    const data = ctx.getImageData(0, 0, cw, ch).data;
    const palette = quantize(data, maxColors, { format: 'rgb444' });
    const index = applyPalette(data, palette, 'rgb444');
    gif.writeFrame(index, cw, ch, { palette, delay, repeat: 0 });
    // 每帧让出主线程，避免界面卡住
    await new Promise(r => setTimeout(r, 0));
  }
  gif.finish();
  const bytes = gif.bytes();
  return {
    dataUrl: 'data:image/gif;base64,' + bytesToBase64(bytes),
    bytes: bytes.length, w: cw, h: ch, frames, duration
  };
}

// ===== 字符串入口（pptx_insert_slides 的 svg / svgPath 用）=====

export function svgHasAnimation(svgText) {
  return /<(?:animate|animateTransform|animateMotion|set)\b/i.test(String(svgText || ''));
}

export function svgElementFromString(svgText) {
  const raw = String(svgText || '').trim();
  if (!raw) throw new Error('SVG 内容为空');
  let el = null;
  try {
    const doc = new DOMParser().parseFromString(raw, 'image/svg+xml');
    const cand = doc && doc.documentElement;
    if (cand && /svg/i.test(cand.tagName || '') && !(doc.querySelector && doc.querySelector('parsererror'))) el = cand;
  } catch { el = null; }
  if (!el) {
    try {
      const d2 = new DOMParser().parseFromString('<body>' + raw + '</body>', 'text/html');
      el = d2.querySelector('svg');
    } catch { el = null; }
  }
  if (!el) throw new Error('不是有效的 SVG（需要 <svg ...>…</svg>）');
  if (!el.getAttribute('xmlns')) el.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  return el;
}

export async function rasterizeSvgString(svgText, opts = {}) {
  const el = svgElementFromString(svgText);
  const css = String(opts.css || '');
  const bg = String(opts.bg || '').replace(/^#/, '');
  if (bg) {
    const st = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    st.textContent = 'svg{background:#' + bg + '}';
    el.insertBefore(st, el.firstChild);
  }
  // 插进 PPT 的示意图默认裁掉四周空白（让内容在页面上真正放大）；opts.trim=false 可关闭
  return rasterizeSvg(el, css, opts.maxW || 1400, { trim: opts.trim !== false });
}

export async function recordSvgGifString(svgText, opts = {}) {
  if (!svgHasAnimation(svgText)) return null;
  const el = svgElementFromString(svgText);
  const theme = { bg: String(opts.bg || 'FFFFFF').replace(/^#/, '') };
  return recordSvgGif(el, String(opts.css || ''), theme, opts);
}
