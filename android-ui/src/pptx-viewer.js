// 轻量 PPTX 渲染器（App 内预览 / 修改模式底图）：
// - canvas 画母版/版式/本页的底色、形状、图片（保留原版式版面）
// - 文本不烙进 canvas，而是输出为 HTML 覆盖层（原位置/字号/颜色/对齐），可长按选中复制
// 只用 DOMParser / canvas / fflate，无外部依赖；不支持的效果（阴影/动画/图表/SmartArt）忽略。
import { unzipSync } from 'fflate';

const dec = new TextDecoder();
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function resolvePart(baseDir, target) {
  let t = String(target || '');
  if (!t) return '';
  if (t.startsWith('/')) return t.replace(/^\/+/, '');
  const parts = (baseDir ? baseDir.split('/') : []).concat(t.split('/'));
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop(); else out.push(p);
  }
  return out.join('/');
}

function parseRels(xml, relsPath) {
  const m = /^(.*)\/_rels\/([^/]+)\.rels$/.exec(relsPath);
  const base = m ? m[1] : '';
  const map = {};
  for (const mm of String(xml || '').matchAll(/<Relationship\b[^>]*?\/>/g)) {
    const tag = mm[0];
    const id = (/\bId="([^"]+)"/.exec(tag) || [])[1] || '';
    const type = (/\bType="([^"]+)"/.exec(tag) || [])[1] || '';
    const target = (/\bTarget="([^"]+)"/.exec(tag) || [])[1] || '';
    if (id) map[id] = { type, target, path: resolvePart(base, target) };
  }
  return map;
}

function parseXml(text) {
  try {
    const doc = new DOMParser().parseFromString(String(text || ''), 'application/xml');
    if (doc && doc.documentElement && !/parsererror/i.test(doc.documentElement.localName || '')) return doc;
  } catch { /* ignore */ }
  return null;
}
function kids(el, local) {
  const out = [];
  if (!el) return out;
  for (const c of el.children) if (!local || c.localName === local) out.push(c);
  return out;
}
function first(el, local) {
  if (!el) return null;
  for (const c of el.children) if (c.localName === local) return c;
  return null;
}
function deep(el, local) {
  // 注意：XML DOM 里 getElementsByTagName 要写带前缀的限定名（a:xfrm），这里按 localName 递归找
  if (!el) return null;
  const walk = (node) => {
    const ch = node.children;
    if (!ch) return null;
    for (let i = 0; i < ch.length; i++) {
      const c = ch[i];
      if (c.localName === local) return c;
      const r = walk(c);
      if (r) return r;
    }
    return null;
  };
  return walk(el);
}
function num(el, name, d = 0) {
  if (!el) return d;
  const v = parseFloat(el.getAttribute(name));
  return Number.isFinite(v) ? v : d;
}
function ridOf(el, name) {
  if (!el) return '';
  return el.getAttributeNS(NS_R, name) || el.getAttribute('r:' + name) || '';
}

const PRST = { white: 'FFFFFF', black: '000000', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', ltGray: 'D3D3D3', dkGray: 'A9A9A9', orange: 'FFA500' };
const ALIAS = { tx1: 'dk1', bg1: 'lt1', tx2: 'dk2', bg2: 'lt2' };

function parseTheme(xml) {
  const colors = {};
  const doc = parseXml(xml);
  const scheme = doc ? deep(doc, 'clrScheme') : null;
  if (scheme) {
    for (const c of kids(scheme)) {
      const col = kids(c)[0];
      if (!col) continue;
      const v = col.getAttribute('val') || col.getAttribute('lastClr');
      if (v && /^[0-9a-fA-F]{6}$/.test(v)) colors[c.localName] = v.toUpperCase();
    }
  }
  return colors;
}

function parseColor(node, theme) {
  if (!node) return null;
  theme = theme || {};
  const tag = node.localName;
  let hex = null;
  if (tag === 'srgbClr') hex = node.getAttribute('val');
  else if (tag === 'schemeClr') { const v = node.getAttribute('val'); hex = theme[ALIAS[v] || v] || theme.accent1 || '000000'; }
  else if (tag === 'sysClr') hex = node.getAttribute('lastClr') || '000000';
  else if (tag === 'prstClr') hex = PRST[node.getAttribute('val')] || '000000';
  if (!hex || !/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  let r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  let a = 1;
  for (const m of kids(node)) {
    const v = num(m, 'val', 100000) / 100000;
    if (m.localName === 'alpha') a *= v;
    else if (m.localName === 'lumMod' || m.localName === 'shade') { r *= v; g *= v; b *= v; }
    else if (m.localName === 'lumOff') { const o = v * 255; r += o; g += o; b += o; }
    else if (m.localName === 'tint') { r = r + (255 - r) * (1 - v); g = g + (255 - g) * (1 - v); b = b + (255 - b) * (1 - v); }
  }
  const c = x => Math.max(0, Math.min(255, Math.round(x)));
  return { r: c(r), g: c(g), b: c(b), a: Math.max(0, Math.min(1, a)) };
}
function css(c, alphaMul = 1) {
  if (!c) return 'rgba(0,0,0,0)';
  return `rgba(${c.r},${c.g},${c.b},${(c.a * alphaMul).toFixed(3)})`;
}
function hexOf(c) {
  const t = x => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0');
  return (c ? t(c.r) + t(c.g) + t(c.b) : '000000').toUpperCase();
}

function parseFill(spPr, theme) {
  if (!spPr) return null;
  if (first(spPr, 'noFill')) return { type: 'none' };
  const solid = first(spPr, 'solidFill');
  if (solid) {
    const c = parseColor(kids(solid)[0], theme);
    return c ? { type: 'solid', color: c } : null;
  }
  const grad = first(spPr, 'gradFill');
  if (grad) {
    const gs = deep(grad, 'gsLst');
    const stops = [];
    for (const g of kids(gs, 'gs')) {
      const c = parseColor(kids(g)[0], theme);
      if (c) stops.push({ pos: Math.max(0, Math.min(1, num(g, 'pos', 0) / 100000)), color: c });
    }
    const lin = first(grad, 'lin');
    const ang = lin ? num(lin, 'ang', 0) / 60000 : 90;
    if (stops.length) return { type: 'grad', stops, ang };
    return null;
  }
  if (first(spPr, 'blipFill')) return { type: 'blip' };
  if (first(spPr, 'pattFill')) {
    const c = parseColor(kids(first(spPr, 'pattFill'))[0], theme);
    return c ? { type: 'solid', color: c } : null;
  }
  return null;
}

function parseLine(spPr, theme) {
  const ln = spPr ? first(spPr, 'ln') : null;
  if (!ln) return null;
  if (first(ln, 'noFill')) return null;
  const solid = first(ln, 'solidFill');
  const c = solid ? parseColor(kids(solid)[0], theme) : null;
  const w = num(ln, 'w', 12700);
  if (!c) return null;
  return { color: c, w };
}

function xfrmOf(el) {
  const x = deep(el, 'xfrm');
  if (!x) return null;
  const off = first(x, 'off'), ext = first(x, 'ext');
  if (!off || !ext) return null;
  return { x: num(off, 'x'), y: num(off, 'y'), cx: num(ext, 'cx'), cy: num(ext, 'cy'), rot: num(x, 'rot'), flipH: x.getAttribute('flipH') === '1', flipV: x.getAttribute('flipV') === '1',
    chX: num(first(x, 'chOff'), 'x', 0), chY: num(first(x, 'chOff'), 'y', 0), chW: num(first(x, 'chExt'), 'cx', 0), chH: num(first(x, 'chExt'), 'cy', 0) };
}

function phKey(ph) {
  if (!ph) return null;
  return { type: ph.getAttribute('type') || 'body', idx: ph.getAttribute('idx') || '' };
}

function findPhXfrm(doc, key) {
  if (!doc || !key) return null;
  if (!key.idx && !key.type) return null;
  const sps = [];
  for (const el of doc.getElementsByTagName('*')) if (el.localName === 'sp') sps.push(el);
  for (const sp of sps) {
    const ph = deep(sp, 'ph');
    if (!ph) continue;
    const k = phKey(ph);
    if ((k.idx && key.idx && k.idx === key.idx) || (k.type && key.type && k.type === key.type)) {
      const x = xfrmOf(first(sp, 'spPr'));
      if (x) return x;
    }
  }
  return null;
}

function drawShapePath(ctx, geom, x, y, w, h) {
  ctx.beginPath();
  const g = String(geom || 'rect');
  if (g === 'ellipse' || g === 'circle' || g === 'custEllipse') { ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w) / 2, Math.abs(h) / 2, 0, 0, Math.PI * 2); return; }
  if (g === 'roundRect') {
    const r = Math.max(0, Math.min(Math.abs(w), Math.abs(h)) * 0.12);
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); return;
  }
  ctx.rect(x, y, w, h);
}

function drawGradient(ctx, fill, x, y, w, h) {
  const ang = ((fill.ang || 0) - 90) * Math.PI / 180;
  const cx = x + w / 2, cy = y + h / 2;
  const r = Math.max(Math.abs(w), Math.abs(h)) / 2;
  const dx = Math.cos(ang) * r, dy = Math.sin(ang) * r;
  const grd = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
  for (const s of fill.stops) grd.addColorStop(s.pos, css(s.color));
  return grd;
}

function textOf(sp, theme, ptPerPx = 1) {
  const tx = first(sp, 'txBody');
  if (!tx) return null;
  const paras = [];
  for (const p of kids(tx, 'p')) {
    const runs = [];
    for (const r of kids(p)) {
      if (r.localName === 'r' || r.localName === 'fld') {
        const t = first(r, 't');
        const txt = t ? (t.textContent || '') : '';
        if (!txt) continue;
        const rPr = first(r, 'rPr');
        runs.push({ t: txt, sz: rPr ? num(rPr, 'sz', 0) : 0, b: rPr ? rPr.getAttribute('b') === '1' : false, color: null, rPr });
      } else if (r.localName === 'br') {
        runs.push({ t: '\n', br: true });
      }
    }
    if (!runs.length) continue;
    const pPr = first(p, 'pPr');
    const bu = pPr ? first(pPr, 'buChar') : null;
    let lh = 1.2, sb = 0;
    if (pPr) {
      const ln = first(pPr, 'lnSpc');
      const pct = ln ? first(ln, 'spcPct') : null;
      const pts = ln ? first(ln, 'spcPts') : null;
      if (pct) lh = Math.max(0.8, Math.min(3, num(pct, 'val', 100000) / 100000));
      else if (pts) lh = Math.max(0.8, Math.min(3, (num(pts, 'val', 1200) / 100) * ptPerPx / Math.max(8, 12 * ptPerPx)));
      const bef = first(pPr, 'spcBef');
      const bpts = bef ? first(bef, 'spcPts') : null;
      if (bpts) sb = (num(bpts, 'val', 0) / 100) * ptPerPx;
    }
    paras.push({ runs, algn: pPr ? (pPr.getAttribute('algn') || '') : '', bullet: bu ? (bu.getAttribute('char') || '•') : '', lvl: pPr ? num(pPr, 'lvl', 0) : 0, lh, sb });
  }
  if (!paras.length) return null;
  const bodyPr = first(tx, 'bodyPr');
  const anchor = bodyPr ? (bodyPr.getAttribute('anchor') || 't') : 't';
  const lIns = bodyPr ? num(bodyPr, 'lIns', 91440) : 91440;
  const tIns = bodyPr ? num(bodyPr, 'tIns', 45720) : 45720;
  const rIns = bodyPr ? num(bodyPr, 'rIns', 91440) : 91440;
  const bIns = bodyPr ? num(bodyPr, 'bIns', 45720) : 45720;
  return { paras, anchor, lIns, tIns, rIns, bIns };
}

/**
 * 渲染 pptx 每一页
 * @param {Uint8Array} bytes
 * @param {{ width?: number }} opts
 * @returns {Promise<{ pages: Array, width: number, height: number }>}
 *   pages[i] = { index, title, shapes (dataURL), texts: [{ x,y,w,h (0..1 页面比例), anchor, algn 默认, paras:[{runs:[{t, px, b, color, ...}], algn, bullet}], pad:{l,t,r,b} (0..1 比例) }] }
 */
export async function renderPptxPages(bytes, opts = {}) {
  const files = unzipSync(bytes);
  const getText = (p) => (files[p] ? dec.decode(files[p]) : '');
  const W = Math.max(480, Math.min(1600, Math.round(Number(opts.width) || 1000)));
  const pres = getText('ppt/presentation.xml');
  const szM = /<p:sldSz\b[^>]*?>/.exec(pres);
  const CX = szM ? num({ getAttribute: (k) => (new RegExp(k + '="(\\d+)"').exec(szM[0]) || [])[1] }) : 12192000;
  const CY = szM ? Number((/cy="(\d+)"/.exec(szM[0]) || [])[1]) : 6858000;
  const SLIDE_CX = CX || 12192000, SLIDE_CY = CY || 6858000;
  const H = Math.round(W * SLIDE_CY / SLIDE_CX);
  const theme = parseTheme(getText('ppt/theme/theme1.xml'));
  const prels = parseRels(getText('ppt/_rels/presentation.xml.rels'), 'ppt/_rels/presentation.xml.rels');
  const slidePaths = [];
  for (const m of pres.matchAll(/<p:sldId\b[^>]*?\/>/g)) {
    const rid = (/\br:id="([^"]+)"/.exec(m[0]) || [])[1] || '';
    const rel = prels[rid];
    if (rel && rel.path && files[rel.path]) slidePaths.push(rel.path);
  }
  if (!slidePaths.length) {
    for (const k of Object.keys(files)) if (/^ppt\/slides\/slide\d+\.xml$/.test(k)) slidePaths.push(k);
  }
  const ptPerPx = 1000 / (SLIDE_CX / 12700); // 1pt 在 1000 宽页面上的像素（16:9=1.0417）
  const imgCache = new Map();
  const loadImgByPath = async (path) => {
    if (!path || !files[path]) return null;
    if (imgCache.has(path)) return imgCache.get(path);
    const ext = (path.match(/\.([a-z0-9]+)$/i) || [])[1] ? (path.match(/\.([a-z0-9]+)$/i))[1].toLowerCase() : 'png';
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'svg' ? 'image/svg+xml' : ext === 'webp' ? 'image/webp' : 'image/png';
    const url = URL.createObjectURL(new Blob([files[path]], { type: mime }));
    const img = new Image();
    img.decoding = 'sync';
    await new Promise((res) => { img.onload = res; img.onerror = res; img.src = url; });
    const ok = img.naturalWidth > 0 ? img : null;
    imgCache.set(path, ok);
    return ok;
  };

  const pages = [];
  for (let pi = 0; pi < slidePaths.length; pi++) {
    const spath = slidePaths[pi];
    const sXml = getText(spath);
    const sDoc = parseXml(sXml);
    const sRelsPath = spath.replace(/([^/]+)$/, '_rels/$1.rels');
    const sRels = parseRels(getText(sRelsPath), sRelsPath);
    // 版式 → 母版
    let layoutPath = '', layoutDoc = null, layoutRels = {}, masterDoc = null, masterRels = {};
    for (const id of Object.keys(sRels)) if (/slideLayout$/.test(sRels[id].type) || /slideLayout\d+\.xml$/i.test(sRels[id].target)) { layoutPath = sRels[id].path; break; }
    if (layoutPath) {
      layoutDoc = parseXml(getText(layoutPath));
      const lrp = layoutPath.replace(/([^/]+)$/, '_rels/$1.rels');
      layoutRels = parseRels(getText(lrp), lrp);
      for (const id of Object.keys(layoutRels)) if (/slideMaster$/.test(layoutRels[id].type) || /slideMaster\d+\.xml$/i.test(layoutRels[id].target)) {
        const mp = layoutRels[id].path;
        masterDoc = parseXml(getText(mp));
        const mrp = mp.replace(/([^/]+)$/, '_rels/$1.rels');
        masterRels = parseRels(getText(mrp), mrp);
        break;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) break;
    const k = W / SLIDE_CX;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    const drawBg = (doc, rels) => {
      if (!doc) return false;
      const bg = deep(doc, 'bg');
      if (!bg) return false;
      const bgPr = first(bg, 'bgPr');
      if (!bgPr) return false;
      const fill = parseFill(bgPr, theme);
      if (fill?.type === 'solid') { ctx.fillStyle = css(fill.color); ctx.fillRect(0, 0, W, H); return true; }
      if (fill?.type === 'grad') { ctx.fillStyle = drawGradient(ctx, fill, 0, 0, W, H); ctx.fillRect(0, 0, W, H); return true; }
      return false;
    };

    const texts = [];
    // 元素收集（母版 → 版式 → 本页）
    const collectOps = (doc, rels, kind) => {
      const ops = [];
      if (!doc) return ops;
      const tree = deep(doc, 'spTree');
      if (!tree) return ops;
      const visit = (parent, mapFn) => {
        for (const el of kids(parent)) {
          if (el.localName === 'grpSp') {
            const gx = xfrmOf(first(el, 'grpSpPr'));
            const m = gx && gx.chW && gx.chH ? ((x, y, w, h) => {
              const sx = gx.cx / gx.chW, sy = gx.cy / gx.chH;
              return { x: gx.x + (x - gx.chX) * sx, y: gx.y + (y - gx.chY) * sy, w: w * sx, h: h * sy, rot: gx.rot };
            }) : mapFn;
            visit(el, m);
          } else if (el.localName === 'sp' || el.localName === 'pic' || el.localName === 'cxnSp') {
            if (el.localName === 'sp' && deep(el, 'ph') && kind !== 'slide') continue; // 版式/母版的占位符不直接画
            ops.push({ el, mapFn });
          }
        }
      };
      visit(tree, null);
      return ops;
    };

    // 预载图片
    const ops = [
      ...collectOps(masterDoc, masterRels, 'master'),
      ...collectOps(layoutDoc, layoutRels, 'layout'),
      ...collectOps(sDoc, sRels, 'slide')
    ];
    for (const op of ops) {
      if (op.el.localName !== 'pic') continue;
      const rid = ridOf(deep(op.el, 'blip'), 'embed');
      const rels = op.el.ownerDocument === sDoc ? sRels : (op.el.ownerDocument === layoutDoc ? layoutRels : masterRels);
      const rel = rels[rid];
      if (rel) await loadImgByPath(rel.path);
      // 顺带预载 pic 的填充图
      const blipFillInSp = op.el.localName === 'sp' ? first(first(op.el, 'spPr') || op.el, 'blipFill') : null;
      if (blipFillInSp) {
        const r2 = ridOf(blipFillInSp, 'embed');
        if (rels[r2]) await loadImgByPath(rels[r2].path);
      }
    }
    drawBg(masterDoc, masterRels) || drawBg(layoutDoc, layoutRels) || drawBg(sDoc, sRels);

    for (const op of ops) {
      const el = op.el;
      const rels = el.ownerDocument === sDoc ? sRels : (el.ownerDocument === layoutDoc ? layoutRels : masterRels);
      const spPr = first(el, 'spPr');
      let xf = xfrmOf(spPr);
      if (!xf && el.localName === 'sp') {
        const key = phKey(deep(el, 'ph'));
        xf = findPhXfrm(layoutDoc, key) || findPhXfrm(masterDoc, key);
      }
      if (!xf) continue;
      let box = { x: xf.x, y: xf.y, w: xf.cx, h: xf.cy, rot: xf.rot };
      if (op.mapFn) box = op.mapFn(box.x, box.y, box.w, box.h);
      const px = box.x * k, py = box.y * k, pw = box.w * k, ph = box.h * k;
      ctx.save();
      if (box.rot) {
        ctx.translate(px + pw / 2, py + ph / 2);
        ctx.rotate(box.rot / 60000 * Math.PI / 180);
        ctx.translate(-(px + pw / 2), -(py + ph / 2));
      }
      if (el.localName === 'pic') {
        const rid = ridOf(deep(el, 'blip'), 'embed');
        const rel = rels[rid];
        const img = rel ? await loadImgByPath(rel.path) : null;
        // srcRect 裁剪
        const srcRect = deep(first(el, 'blipFill'), 'srcRect');
        const cL = srcRect ? num(srcRect, 'l', 0) / 100000 : 0, cT = srcRect ? num(srcRect, 't', 0) / 100000 : 0;
        const cR = srcRect ? num(srcRect, 'r', 0) / 100000 : 0, cB = srcRect ? num(srcRect, 'b', 0) / 100000 : 0;
        if (img) {
          try {
            ctx.drawImage(img, img.naturalWidth * cL, img.naturalHeight * cT, img.naturalWidth * (1 - cL - cR), img.naturalHeight * (1 - cT - cB), px, py, pw, ph);
          } catch { /* ignore */ }
        }
        ctx.restore();
        continue;
      }
      const geomEl = first(spPr, 'prstGeom');
      let geom = geomEl ? geomEl.getAttribute('prst') : null;
      if (!geom) geom = first(spPr, 'custGeom') ? 'cust' : 'rect';
      const fill = parseFill(spPr, theme);
      const ln = parseLine(spPr, theme);
      const strokeW = ln ? Math.max(0.6, ln.w * k) : 0;
      if (geom === 'line' || geom === 'cxnSp' || el.localName === 'cxnSp') {
        ctx.strokeStyle = ln ? css(ln.color) : 'rgba(0,0,0,0.6)';
        ctx.lineWidth = strokeW || 1;
        ctx.beginPath();
        ctx.moveTo(xf.flipH ? px + pw : px, xf.flipV ? py + ph : py);
        ctx.lineTo(xf.flipH ? px : px + pw, xf.flipV ? py : py + ph);
        ctx.stroke();
        ctx.restore();
        continue;
      }
      let drawGeom = geom;
      if (geom === 'cust') {
        // 自定义几何（装饰色块/圆点）：按比例近似成椭圆或矩形
        const ratio = pw / Math.max(1, ph);
        drawGeom = (ratio > 0.55 && ratio < 1.8) ? 'ellipse' : 'rect';
      }
      // 填充
      if (fill && fill.type !== 'none' && fill.type !== 'blip') {
        if (fill.type === 'solid') {
          ctx.fillStyle = css(fill.color);
        } else if (fill.type === 'grad') {
          ctx.fillStyle = drawGradient(ctx, fill, px, py, pw, ph);
        }
        drawShapePath(ctx, drawGeom, px, py, pw, ph);
        ctx.fill();
      } else if (fill && fill.type === 'blip') {
        const r2 = ridOf(first(spPr, 'blipFill'), 'embed');
        const rel = rels[r2];
        const img = rel ? await loadImgByPath(rel.path) : null;
        if (img) {
          ctx.save();
          drawShapePath(ctx, drawGeom, px, py, pw, ph);
          ctx.clip();
          try { ctx.drawImage(img, px, py, pw, ph); } catch { /* ignore */ }
          ctx.restore();
        }
      }
      if (ln) {
        ctx.strokeStyle = css(ln.color);
        ctx.lineWidth = strokeW;
        drawShapePath(ctx, drawGeom, px, py, pw, ph);
        ctx.stroke();
      }
      // 文本 → HTML 覆盖层数据
      if (el.localName === 'sp') {
        const tx = textOf(el, theme, ptPerPx);
        if (tx) {
          const paras = tx.paras.map(p => ({
            algn: p.algn,
            bullet: p.bullet,
            runs: p.runs.map(r => {
              let sz = r.sz;
              let colorHex = '';
              if (r.rPr) {
                const clrNode = kids(r.rPr).find(x => /Clr$/.test(x.localName));
                const c = parseColor(clrNode, theme);
                if (c) colorHex = hexOf(c);
              }
              if (!sz) {
                const ph = deep(el, 'ph');
                const t = ph ? ph.getAttribute('type') : '';
                sz = t === 'title' || t === 'ctrTitle' ? 2600 : (t === 'subTitle' ? 1800 : 1400);
              }
              return { t: r.t, px: Math.max(4, Math.round(sz / 100 * ptPerPx * 10) / 10), b: r.b, c: colorHex || (r.br ? '' : '') };
            })
          }));
          const nx = (px + tx.lIns * k) / W, ny = (py + tx.tIns * k) / H;
          const nw = Math.max(0.01, (pw - (tx.lIns + tx.rIns) * k) / W), nh = Math.max(0.01, (ph - (tx.tIns + tx.bIns) * k) / H);
          texts.push({
            id: texts.length, x: px / W, y: py / H, w: pw / W, h: ph / H,
            ix: tx.lIns * k / W, iy: tx.tIns * k / H, iw: nw, ih: nh,
            anchor: tx.anchor, paras,
            color: (paras[0]?.runs[0]?.c) || ''
          });
        }
      }
      ctx.restore();
    }
    let shapes = '';
    try { shapes = canvas.toDataURL('image/jpeg', 0.86); } catch { shapes = ''; }
    const firstText = texts.length ? texts.map(t => t.paras.flatMap(p => p.runs.map(r => r.t)).join('')).join('') : '';
    const title = texts[0] ? texts[0].paras[0]?.runs.map(r => r.t).join('').trim() : '';
    pages.push({ index: pi + 1, title: (title || firstText).slice(0, 40), shapes, texts, width: W, height: H });
    // 释放
    canvas.width = 0; canvas.height = 0;
  }
  for (const [p, img] of imgCache) { /* blobs 释放 */ }
  return { pages, width: W, height: H };
}
