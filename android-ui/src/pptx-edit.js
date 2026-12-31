// 在现有 .pptx 上插入新幻灯片（保留原文件的母版/版式/主题/其余页与图片，只追加新页）。
// 纯函数：输入原 pptx 的 Uint8Array + 新页描述，输出新的 pptx 字节；写盘由调用方负责。
// 新页沿用参考页的 slideLayout（版式）与主题色（theme accent1），标题用 layout 的 title 占位符样式。
import { unzipSync, zipSync } from 'fflate';

const dec = new TextDecoder('utf-8');
const enc = new TextEncoder();

const REL_SLIDE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide';
const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const REL_LAYOUT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

const SLIDE_W = 12192000;
const SLIDE_H = 6858000;

function escXml(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function unescXml(s) {
  return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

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

function slidePlainText(files, path) {
  const x = files[path] ? dec.decode(files[path]) : '';
  const out = [];
  for (const m of x.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)) out.push(unescXml(m[1]));
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

function pngSize(b) {
  if (b && b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const w = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
    const h = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    if (w > 0 && h > 0) return { w, h };
  }
  return null;
}
function jpgSize(b) {
  if (!b || b[0] !== 0xFF || b[1] !== 0xD8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xFF) { i++; continue; }
    const mk = b[i + 1];
    if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) {
      const h = (b[i + 5] << 8) | b[i + 6];
      const w = (b[i + 7] << 8) | b[i + 8];
      if (w > 0 && h > 0) return { w, h };
    }
    if (mk === 0xD8 || mk === 0x01 || (mk >= 0xD0 && mk <= 0xD7)) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) break;
    i += 2 + len;
  }
  return null;
}
function gifSize(b) {
  if (b && b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    const w = b[6] | (b[7] << 8);
    const h = b[8] | (b[9] << 8);
    if (w > 0 && h > 0) return { w, h };
  }
  return null;
}
function imgSize(ext, b) {
  try {
    if (ext === 'png') return pngSize(b);
    if (ext === 'jpg' || ext === 'jpeg') return jpgSize(b);
    if (ext === 'gif') return gifSize(b);
  } catch { /* ignore */ }
  return null;
}
function mimeOfImg(ext) {
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'bmp') return 'image/bmp';
  return 'image/png';
}

function paraXml(text, { sz, bold, color, bullet = true, level = 0 }) {
  const marL = level ? 914400 : 285750;
  const indent = level ? -228600 : -228600;
  const pPr = `<a:pPr marL="${marL}" indent="${indent}" algn="l" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">`
    + `<a:spcBef><a:spcPts val="600"/></a:spcBef>`
    + (bullet ? `<a:buFont typeface="Arial"/><a:buChar char="${level ? '–' : '•'}"/>` : '<a:buNone/>')
    + `</a:pPr>`;
  const rPr = `<a:rPr lang="zh-CN" altLang="en-US" sz="${sz}"${bold ? ' b="1"' : ''} dirty="0">`
    + `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`
    + `<a:latin typeface="微软雅黑"/><a:ea typeface="微软雅黑"/>`
    + `</a:rPr>`;
  if (!text) return `<a:p>${pPr}<a:endParaRPr lang="zh-CN" altLang="en-US" sz="${sz}" dirty="0"/></a:p>`;
  return `<a:p>${pPr}<a:r>${rPr}<a:t>${escXml(text)}</a:t></a:r></a:p>`;
}

function spXml(id, box, bodyPr, parasXml) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.w}" cy="${box.h}"/></a:xfrm>`
    + `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
    + `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${bodyPr?.anchor || 't'}">${bodyPr?.autofit === false ? '' : '<a:normAutofit/>'}</a:bodyPr><a:lstStyle/>${parasXml}</p:txBody></p:sp>`;
}

function mixHex(hex, ratio) {
  // ratio: 0 = 原色，1 = 白色
  const h = String(hex || '4472C4').replace(/^#/, '');
  const n = /^[0-9a-fA-F]{6}$/.test(h) ? h : '4472C4';
  const mix = [0, 2, 4].map(i => {
    const v = parseInt(n.slice(i, i + 2), 16);
    const t = Math.max(0, Math.min(1, ratio));
    return Math.round(v + (255 - v) * t);
  });
  return mix.map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function runX(text, sz, color, bold) {
  return `<a:r><a:rPr lang="zh-CN" altLang="en-US" sz="${sz}"${bold ? ' b="1"' : ''} dirty="0">`
    + `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`
    + `<a:latin typeface="微软雅黑"/><a:ea typeface="微软雅黑"/></a:rPr><a:t>${escXml(text)}</a:t></a:r>`;
}

function pX(runs, opts = {}) {
  const { algn = 'l', sz = 1200, spaceAfter = 0, spaceBefore = 0 } = opts;
  let pPr = `<a:pPr${algn !== 'l' ? ` algn="${algn}"` : ''}>`;
  if (spaceBefore) pPr += `<a:spcBef><a:spcPts val="${spaceBefore}"/></a:spcBef>`;
  if (spaceAfter) pPr += `<a:spcAft><a:spcPts val="${spaceAfter}"/></a:spcAft>`;
  pPr += '</a:pPr>';
  const inner = (Array.isArray(runs) ? runs : [runs]).filter(Boolean).join('');
  return `<a:p>${pPr}${inner || `<a:endParaRPr lang="zh-CN" altLang="en-US" sz="${sz}" dirty="0"/>`}</a:p>`;
}

function shapeX(id, box, { geom = 'rect', fill = '', adj = null, lIns = 0, tIns = 0, rIns = 0, bIns = 0, anchor = 't', paras = '' } = {}) {
  let prst;
  if (geom === 'roundRect' && adj != null) prst = `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`;
  else if (geom === 'roundRect') prst = `<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>`;
  else if (geom === 'ellipse') prst = `<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>`;
  else prst = `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
  const fillXml = fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : '<a:noFill/>';
  const boxPr = `<a:xfrm><a:off x="${Math.round(box.x)}" y="${Math.round(box.y)}"/><a:ext cx="${Math.round(box.w)}" cy="${Math.round(box.h)}"/></a:xfrm>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr>${boxPr}${prst}${fillXml}</p:spPr>`
    + `<p:txBody><a:bodyPr wrap="square" lIns="${lIns}" tIns="${tIns}" rIns="${rIns}" bIns="${bIns}" anchor="${anchor}"/><a:lstStyle/>${paras || '<a:p><a:endParaRPr lang="zh-CN" altLang="en-US"/></a:p>'}</p:txBody></p:sp>`;
}

function normPairs(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map(c => {
    if (c == null) return null;
    if (typeof c === 'string') {
      const t = c.trim();
      return t ? { title: t, desc: '' } : null;
    }
    if (typeof c !== 'object') return null;
    const title = String(c.title || c.name || c.head || '').trim();
    const desc = String(c.desc || c.description || c.text || '').trim();
    return (title || desc) ? { title: title || desc, desc: title ? desc : '' } : null;
  }).filter(Boolean);
}

function normStats(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map(c => {
    if (!c || typeof c !== 'object') return null;
    const value = String(c.value ?? c.num ?? c.number ?? '').trim();
    const label = String(c.label || c.desc || c.name || '').trim();
    return value ? { value, label } : null;
  }).filter(Boolean).slice(0, 4);
}

function isWideChar(ch) {
  const c = ch.codePointAt(0);
  return (c >= 0x1100 && c <= 0x115F) || (c >= 0x2E80 && c <= 0xA4CF) || (c >= 0xAC00 && c <= 0xD7A3) ||
    (c >= 0xF900 && c <= 0xFAFF) || (c >= 0xFE30 && c <= 0xFE6F) || (c >= 0xFF00 && c <= 0xFF60) ||
    (c >= 0xFFE0 && c <= 0xFFE6) || (c >= 0x3000 && c <= 0x303E);
}

// 估算文本在给定宽度（EMU）与字号（1/100 pt）下折成几行
function wrapLineCount(text, widthEmu, sz) {
  const usable = Math.max(1, widthEmu / 12700 * (100 / Math.max(1, sz)));
  let lines = 0;
  for (const seg of String(text == null ? '' : text).split('\n')) {
    let w = 0, n = 1;
    for (const ch of seg) {
      const cw = isWideChar(ch) ? 1 : 0.56;
      if (w + cw > usable + 0.01) { n++; w = cw; } else w += cw;
    }
    lines += n;
  }
  return Math.max(1, lines);
}

/**
 * 页面布局（统一算一次：OOXML 与 canvas 预览都用同一份几何，保证「预览 = 实际版式」）。
 * 关键改进：卡片按内容自适应高度并垂直居中、字随卡片宽度放大；图片尽量放大；步骤/统计同样自适应。
 */
function computeLayout(slide, theme) {
  const accent = theme.accent || '4472C4';
  const accentList = (Array.isArray(theme.accents) && theme.accents.length) ? theme.accents : [accent];
  const items = [];
  const title = String(slide.title || '').trim() || '新幻灯片';
  const sub = String(slide.subtitle || '').trim();
  const cards = normPairs(slide.cards).slice(0, 4);
  const steps = normPairs(slide.steps).slice(0, 5);
  const stats = normStats(slide.stats).slice(0, 4);
  const takeaway = String(slide.takeaway || slide.conclusion || '').trim();
  const rawBullets = Array.isArray(slide.bullets) ? slide.bullets : (Array.isArray(slide.paragraphs) ? slide.paragraphs : []);
  const bullets = rawBullets.map(b => String(b == null ? '' : b).replace(/\r\n?/g, '\n').trim()).filter(Boolean);

  items.push({ t: 'title', text: title });
  if (sub) items.push({ t: 'sub', text: sub, box: { x: 922855, y: 840000, w: 10330000, h: 360000 } });

  let top = sub ? 1280000 : 1000000;
  const takeH = 560000;
  const takeY = SLIDE_H - takeH - 220000;
  const bottom = takeaway ? (takeY - 130000) : (SLIDE_H - 260000);

  // 图片：优先尽量放大（宽 100%），剩余高度给卡片/步骤
  const img = slide._image;
  if (img && (img.rid || img.bytes)) {
    const hasText = cards.length || steps.length || bullets.length;
    const iw = img.w > 0 ? img.w : (img.nw || 1600);
    const ih = img.h > 0 ? img.h : (img.nh || 900);
    const availH = bottom - top;
    const maxH = hasText ? Math.max(1100000, Math.floor(availH * 0.50)) : (availH - 80000);
    const boxW = 10937886;
    const scale = Math.min(boxW / iw, maxH / ih);
    const cx = Math.max(400000, Math.round(iw * scale));
    const cy = Math.max(220000, Math.round(ih * scale));
    const px = 627057 + Math.round((boxW - cx) / 2);
    const py = top + 20000;
    items.push({ t: 'img', box: { x: px, y: py, w: cx, h: cy }, img });
    top = py + cy + 110000;
  }

  // 大数字
  if (stats.length) {
    const n = stats.length, gap = 140000;
    const w = Math.floor((10937886 - gap * (n - 1)) / n);
    const h = 780000;
    stats.forEach((st, i) => items.push({ t: 'stat', box: { x: 627057 + i * (w + gap), y: top, w, h }, value: st.value, label: st.label, color: accentList[i % accentList.length] || accent }));
    top += h + 110000;
  }

  const left = 627057, cwAll = 10937886;
  const avail = Math.max(300000, bottom - top);

  if (cards.length) {
    const n = cards.length;
    const cols = n <= 2 ? n : (n === 3 ? 3 : 2);
    const rows = Math.ceil(n / cols);
    const gap = 150000;
    const cw = Math.floor((cwAll - gap * (cols - 1)) / cols);
    const tSize = cols <= 2 ? 1900 : 1600;
    const dSize = cols <= 2 ? 1300 : 1100;
    const padL = 150000, padR = 140000, padT = 115000, padB = 95000;
    const textW = cw - padL - padR;
    const lineT = Math.round(tSize * 1.5 * 127), lineD = Math.round(dSize * 1.5 * 127), gapTD = Math.round(400 * 127);
    const rowH = [];
    let totalH = gap * (rows - 1);
    for (let r = 0; r < rows; r++) {
      let need = 560000;
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c; if (idx >= n) break;
        const cd = cards[idx];
        const tl = wrapLineCount(cd.title, textW, tSize);
        const dl = cd.desc ? wrapLineCount(cd.desc, textW, dSize) : 0;
        const h = padT + padB + tl * lineT + (dl ? gapTD + dl * lineD : 0);
        if (h > need) need = h;
      }
      rowH.push(need);
      totalH += need;
    }
    if (totalH > avail) {
      const k = avail / totalH;
      for (let r = 0; r < rows; r++) rowH[r] = Math.max(400000, Math.floor(rowH[r] * k));
      totalH = rowH.reduce((a, b) => a + b, 0) + gap * (rows - 1);
    }
    const y0 = top + Math.max(0, Math.floor((avail - totalH) / 2));
    cards.forEach((cd, i) => {
      const r = Math.floor(i / cols), c = i % cols;
      const x = left + c * (cw + gap);
      let y = y0;
      for (let j = 0; j < r; j++) y += rowH[j] + gap;
      items.push({ t: 'card', box: { x, y, w: cw, h: rowH[r] }, fill: mixHex(accentList[i % accentList.length] || accent, 0.92),
        title: cd.title, desc: cd.desc, tSize, dSize, padL, padR, padT, padB, textW });
    });
  } else if (steps.length) {
    const n = steps.length;
    const rowH = Math.min(1050000, Math.floor(avail / n));
    const startY = top + Math.max(0, Math.floor((avail - rowH * n) / 2));
    const d = 420000;
    const tSize = 1700, dSize = 1200;
    steps.forEach((st, i) => {
      const rowTop = startY + i * rowH;
      const cir = { x: left + 40000, y: rowTop + Math.floor((rowH - d) / 2), w: d, h: d };
      const tx = left + 40000 + d + 180000;
      items.push({ t: 'step', circle: cir, fill: accentList[i % accentList.length] || accent, num: String(i + 1),
        box: { x: tx, y: rowTop + 20000, w: left + cwAll - tx, h: rowH - 40000 }, title: st.title, desc: st.desc, tSize, dSize });
    });
  } else if (bullets.length) {
    const flat = bullets.reduce((n, b) => n + Math.max(1, Math.ceil(b.length / 38)), 0);
    const size = flat > 14 ? 1300 : flat > 10 ? 1400 : flat > 7 ? 1500 : 1600;
    items.push({ t: 'bul', box: { x: 922855, y: top, w: 10330000, h: Math.max(400000, avail) }, bullets, size });
  }

  if (takeaway) {
    items.push({ t: 'take', box: { x: left, y: takeY, w: cwAll, h: takeH }, text: takeaway,
      fill: mixHex(accent, 0.90), bar: { x: left + 50000, y: takeY + 90000, w: 70000, h: takeH - 180000 }, barColor: accent });
  }
  return { accent, accentList, bg: theme.bg || 'FFFFFF', items };
}

function xmlFromLayout(layout) {
  const items = [];
  let id = 2;
  for (const it of layout.items) {
    if (it.t === 'title') {
      items.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Title ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>`
        + `<p:spPr><a:xfrm><a:off x="627057" y="330802"/><a:ext cx="10937900" cy="420000"/></a:xfrm></p:spPr>`
        + `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" altLang="en-US"/><a:t>${escXml(it.text)}</a:t></a:r></a:p></p:txBody></p:sp>`);
      id++;
    } else if (it.t === 'sub') {
      items.push(shapeX(id++, it.box, { paras: pX(runX(it.text, 1350, layout.accent, true), { sz: 1350 }) }));
    } else if (it.t === 'img') {
      const img = it.img;
      items.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`
        + `<p:blipFill><a:blip r:embed="${escXml(img.rid)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>`
        + `<p:spPr><a:xfrm><a:off x="${it.box.x}" y="${it.box.y}"/><a:ext cx="${it.box.w}" cy="${it.box.h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
      id++;
    } else if (it.t === 'stat') {
      const paras = pX(runX(it.value, 2800, it.color, true), { sz: 2800 })
        + (it.label ? pX(runX(it.label, 1050, '4B5563', false), { sz: 1050, spaceBefore: 200 }) : '');
      items.push(shapeX(id++, it.box, { paras }));
    } else if (it.t === 'card') {
      const paras = pX(runX(it.title, it.tSize, '1F2937', true), { sz: it.tSize, spaceAfter: it.desc ? 400 : 0 })
        + (it.desc ? pX(runX(it.desc, it.dSize, '4B5563', false), { sz: it.dSize }) : '');
      items.push(shapeX(id++, it.box, { geom: 'roundRect', adj: 5200, fill: it.fill, lIns: it.padL, tIns: it.padT, rIns: it.padR, bIns: it.padB, anchor: 'ctr', paras }));
    } else if (it.t === 'step') {
      items.push(shapeX(id++, it.circle, { geom: 'ellipse', fill: it.fill, anchor: 'ctr', paras: pX(runX(it.num, 1400, 'FFFFFF', true), { algn: 'ctr', sz: 1400 }) }));
      const paras = pX(runX(it.title, it.tSize, '1F2937', true), { sz: it.tSize })
        + (it.desc ? pX(runX(it.desc, it.dSize, '4B5563', false), { sz: it.dSize, spaceBefore: 200 }) : '');
      items.push(shapeX(id++, it.box, { anchor: 'ctr', paras }));
    } else if (it.t === 'bul') {
      const paras = [];
      for (const b of it.bullets) {
        for (const line of String(b).split('\n').map(x => x.trim()).filter(Boolean)) {
          const isSub = /^[-–—•·]\s+/.test(line);
          const text = isSub ? line.replace(/^[-–—•·]\s+/, '') : line;
          paras.push(paraXml(text, { sz: it.size, bold: false, color: '262626', bullet: true, level: isSub ? 1 : 0 }));
        }
      }
      items.push(spXml(id++, it.box, { anchor: 't' }, paras.join('')));
    } else if (it.t === 'take') {
      items.push(shapeX(id++, it.box, { geom: 'roundRect', adj: 8000, fill: it.fill, lIns: 240000, tIns: 0, rIns: 150000, bIns: 0, anchor: 'ctr',
        paras: pX(runX(it.text, 1250, '1E3A8A', true), { sz: 1250 }) }));
      items.push(shapeX(id++, it.bar, { fill: it.barColor }));
    }
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
    + `<p:cSld><p:spTree>`
    + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
    + `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
    + items.join('')
    + `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function buildSlideXml(slide, theme) {
  return xmlFromLayout(computeLayout(slide, theme));
}

/**
 * 在原 pptx 里插入新幻灯片。
 * @param {Uint8Array} bytes 原 pptx 字节
 * @param {{ after?: number|string, slides?: Array<{title:string, subtitle?:string, bullets?:string[], _image?:{bytes?:Uint8Array, ext?:string}}> }} opts
 *   after: 页码（1 起，插到该页之后）/ 页面上出现的文字片段 / 省略或 'end' 表示追加到末尾
 * @returns {{ bytes: Uint8Array, inserted: number, total: number, insertAt: number, matched: string, accent: string }}
 */
function parseThemeXml(xml) {
  const colors = {};
  const src = String(xml || '');
  for (const key of ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6']) {
    const m = new RegExp('<a:' + key + '>([\\s\\S]*?)</a:' + key + '>').exec(src);
    if (!m) continue;
    const c = /(?:srgbClr\s+val|lastClr)="([0-9A-Fa-f]{6})"/.exec(m[1]);
    if (c) colors[key] = c[1].toUpperCase();
  }
  const accents = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'].map(k => colors[k]).filter(Boolean);
  const accent = colors.accent1 || '4472C4';
  return { colors, accent, accents: accents.length ? accents : [accent], bg: colors.lt1 || 'FFFFFF', dark: colors.dk2 || '1F2937' };
}

/** 读取 pptx 的主题样式（配色/强调色/背景/深色），供渲染配色与外部工具使用。 */
export function readPptxTheme(bytes) {
  try {
    const files = unzipSync(bytes);
    const xml = files['ppt/theme/theme1.xml'] ? dec.decode(files['ppt/theme/theme1.xml']) : '';
    return parseThemeXml(xml);
  } catch { return parseThemeXml(''); }
}

export function insertPptxSlides(bytes, opts = {}) {
  const files = unzipSync(bytes);
  const presPath = 'ppt/presentation.xml';
  if (!files[presPath]) throw new Error('不是有效的 .pptx（缺少 ppt/presentation.xml）');
  let pres = dec.decode(files[presPath]);
  const prelsPath = 'ppt/_rels/presentation.xml.rels';
  let prels = files[prelsPath] ? dec.decode(files[prelsPath])
    : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"></Relationships>`;
  const prelMap = parseRels(prels, prelsPath);

  const order = [];
  for (const m of pres.matchAll(/<p:sldId\b[^>]*?\/>/g)) {
    const tag = m[0];
    const id = Number((/\bid="(\d+)"/.exec(tag) || [])[1] || 0);
    const rid = (/\br:id="(rId\d+)"/.exec(tag) || [])[1] || '';
    const rel = prelMap[rid];
    if (rel && rel.path) order.push({ id, rid, path: rel.path });
  }
  if (!order.length) throw new Error('原 pptx 里没有识别到幻灯片列表');

  const slidesIn = Array.isArray(opts.slides) ? opts.slides.filter(s => s && typeof s === 'object') : [];
  if (!slidesIn.length) throw new Error('没有要插入的幻灯片');

  // 插入位置
  let insertAt = order.length;
  let matched = '末尾';
  const after = opts.after;
  if (after != null && after !== '' && String(after).trim().toLowerCase() !== 'end') {
    const n = Number(after);
    if (Number.isFinite(n) && n >= 1) {
      insertAt = Math.min(order.length, Math.floor(n));
      matched = `第 ${Math.floor(n)} 页之后`;
    } else {
      const key = String(after).replace(/\s+/g, '');
      const idx = key ? order.findIndex(o => slidePlainText(files, o.path).replace(/\s+/g, '').includes(key)) : -1;
      if (idx >= 0) { insertAt = idx + 1; matched = `第 ${idx + 1} 页之后（命中「${after}」）`; }
      else matched = `未找到「${after}」，已追加到末尾`;
    }
  }

  // 编号
  let maxSlideNum = 0;
  for (const k of Object.keys(files)) {
    const mm = /^ppt\/slides\/slide(\d+)\.xml$/.exec(k);
    if (mm) maxSlideNum = Math.max(maxSlideNum, Number(mm[1]));
  }
  let maxRid = 0;
  for (const id of Object.keys(prelMap)) {
    const mm = /^rId(\d+)$/.exec(id);
    if (mm) maxRid = Math.max(maxRid, Number(mm[1]));
  }
  let maxSldId = 0;
  for (const o of order) if (Number.isFinite(o.id)) maxSldId = Math.max(maxSldId, o.id);

  // 参考页的 slideLayout（尽量与前后页同一版式）
  const refPage = order[Math.max(0, Math.min(order.length - 1, insertAt - 1))] || order[0];
  const refRelsPath = refPage.path.replace(/([^/]+)$/, '_rels/$1.rels');
  let layoutTarget = '';
  if (files[refRelsPath]) {
    const rr = parseRels(dec.decode(files[refRelsPath]), refRelsPath);
    for (const k of Object.keys(rr)) {
      if (/\/slideLayout$/.test(rr[k].type) || /slideLayout\d+\.xml$/i.test(rr[k].target)) { layoutTarget = rr[k].target; break; }
    }
  }
  // 若参考页 rels 里是相对路径（如 ../slideLayouts/slideLayout48.xml），保持同形式
  if (!layoutTarget) layoutTarget = '../slideLayouts/slideLayout1.xml';

  // 主题配色（accent1..6 / 背景 / 深色）：先定位原 PPT 的样式，新页颜色全部跟随原主题
  const themeInfo = parseThemeXml(files['ppt/theme/theme1.xml'] ? dec.decode(files['ppt/theme/theme1.xml']) : '');
  const accent = themeInfo.accent;
  const accents = themeInfo.accents;

  const ctPath = '[Content_Types].xml';
  let ct = files[ctPath] ? dec.decode(files[ctPath]) : '';
  const hasDefaultExt = (ext) => new RegExp(`Extension="${ext}"`, 'i').test(ct);

  const newRefs = [];
  let mediaSeq = 0;
  for (let i = 0; i < slidesIn.length; i++) {
    const slide = { ...slidesIn[i] };
    const num = maxSlideNum + 1 + i;
    const slidePath = `ppt/slides/slide${num}.xml`;
    const sRelsPath = `ppt/slides/_rels/slide${num}.xml.rels`;
    let sRels = `<Relationship Id="rId1" Type="${REL_LAYOUT}" Target="${escXml(layoutTarget)}"/>`;
    if (slide._image && slide._image.bytes && slide._image.bytes.length) {
      mediaSeq++;
      let ext = String(slide._image.ext || 'png').toLowerCase();
      if (ext === 'jpeg') ext = 'jpg';
      const mediaName = `image_ext_${Date.now().toString(36)}_${mediaSeq}.${ext}`;
      files[`ppt/media/${mediaName}`] = slide._image.bytes;
      const rid = 'rId2';
      sRels += `<Relationship Id="${rid}" Type="${REL_IMAGE}" Target="../media/${mediaName}"/>`;
      const sz = imgSize(ext, slide._image.bytes);
      slide._image = { rid, w: sz?.w || 0, h: sz?.h || 0 };
      if (ct && !hasDefaultExt(ext)) {
        // OOXML 要求所有 <Default> 必须在 <Override> 之前（插在 </Types> 前会被 PowerPoint 判为损坏）
        const def = `<Default Extension="${ext}" ContentType="${mimeOfImg(ext)}"/>`;
        const ovAt = ct.search(/<Override\b/);
        ct = ovAt >= 0 ? ct.slice(0, ovAt) + def + ct.slice(ovAt) : ct.replace('</Types>', def + '</Types>');
      }
    } else {
      slide._image = null;
    }
    files[slidePath] = enc.encode(buildSlideXml(slide, themeInfo));
    files[sRelsPath] = enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}">${sRels}</Relationships>`);
    if (ct && !ct.includes(`/ppt/slides/slide${num}.xml`)) {
      ct = ct.replace('</Types>', `<Override PartName="/ppt/slides/slide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`);
    }
    const rid = `rId${++maxRid}`;
    prels = prels.replace('</Relationships>', `<Relationship Id="${rid}" Type="${REL_SLIDE}" Target="slides/slide${num}.xml"/></Relationships>`);
    newRefs.push({ sldId: ++maxSldId, rid });
  }

  // presentation.xml 的 sldIdLst 按插入点插入
  const beforePres = pres;
  if (/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/.test(pres)) {
    pres = pres.replace(/(<p:sldIdLst>)([\s\S]*?)(<\/p:sldIdLst>)/, (m, a, body, b) => {
      const ids = body.match(/<p:sldId\b[^>]*?\/>/g) || [];
      const pos = Math.min(insertAt, ids.length);
      ids.splice(pos, 0, ...newRefs.map(r => `<p:sldId id="${r.sldId}" r:id="${r.rid}"/>`));
      return a + ids.join('') + b;
    });
  } else {
    throw new Error('presentation.xml 缺少 sldIdLst，无法插入');
  }
  if (pres === beforePres) throw new Error('插入幻灯片列表失败');
  files[presPath] = enc.encode(pres);
  if (files[prelsPath] || prels) files[prelsPath] = enc.encode(prels);
  if (ct && files[ctPath]) files[ctPath] = enc.encode(ct);

  // 重打包：图片等已压缩内容不再压缩
  const out = {};
  for (const k of Object.keys(files)) {
    const noCompress = /\.(png|jpe?g|gif|webp|bmp|svg|mp3|mp4|zip|bin)$/i.test(k);
    out[k] = [files[k], { level: noCompress ? 0 : 6 }];
  }
  const packed = zipSync(out);
  return { bytes: packed, inserted: slidesIn.length, total: order.length + slidesIn.length, insertAt, matched, accent, theme: themeInfo };
}


const NL = String.fromCharCode(10);

/**
 * 把 slides 用 canvas 近似渲染成 JPEG 预览图（与 computeLayout 同一套几何/字号/配色），
 * 供模型视觉自查版式（是否溢出/空白过多/图片太小）以及给用户展示。
 * 仅浏览器可用（依赖 canvas / Image）。
 */
export async function renderSlidePreviews(slideSpecs, theme, opts = {}) {
  const list = Array.isArray(slideSpecs) ? slideSpecs : [];
  const W = Math.max(480, Math.min(1280, Number(opts.width) || 800));
  const H = Math.round(W * 9 / 16);
  const k = W / SLIDE_W;
  const fpx = h => (h / 100) * (W / 960);
  const out = [];
  const imgCache = new Map();
  const loadImg = (spec) => new Promise((resolve) => {
    if (!spec || !spec.bytes) return resolve(null);
    if (imgCache.has(spec)) return resolve(imgCache.get(spec));
    try {
      const mime = spec.ext === 'gif' ? 'image/gif' : (spec.ext === 'jpg' || spec.ext === 'jpeg') ? 'image/jpeg' : 'image/png';
      const url = URL.createObjectURL(new Blob([spec.bytes], { type: mime }));
      const im = new Image();
      im.onload = () => { imgCache.set(spec, im); resolve(im); };
      im.onerror = () => resolve(null);
      im.src = url;
    } catch { resolve(null); }
  });
  for (const rawSpec of list) {
    let spec = rawSpec;
    if (spec && spec._image && spec._image.bytes && !(spec._image.w > 0)) {
      const im0 = spec._image;
      const ext0 = String(im0.ext || 'png').toLowerCase();
      const sz0 = imgSize(ext0, im0.bytes) || {};
      spec = { ...spec, _image: { ...im0, w: sz0.w || 1600, h: sz0.h || 900 } };
    }
    let layout;
    try { layout = computeLayout(spec, theme); } catch { continue; }
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) break;
    ctx.fillStyle = '#' + (layout.bg || 'FFFFFF');
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';
    const fontOf = (sz, bold) => (bold ? '700 ' : '400 ') + fpx(sz) + 'px "Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif';
    const wrap = (text, maxPx, sz, bold) => {
      ctx.font = fontOf(sz, bold);
      const lines = [];
      for (const seg of String(text == null ? '' : text).split(NL)) {
        let cur = '';
        for (const ch of seg) {
          const test = cur + ch;
          if (cur && ctx.measureText(test).width > maxPx) { lines.push(cur); cur = ch; } else cur = test;
        }
        lines.push(cur);
      }
      return lines.length ? lines : [''];
    };
    const rr = (x, y, w, h, r) => {
      const rad = Math.max(0, Math.min(r, w / 2, h / 2));
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.arcTo(x + w, y, x + w, y + h, rad);
      ctx.arcTo(x + w, y + h, x, y + h, rad);
      ctx.arcTo(x, y + h, x, y, rad);
      ctx.arcTo(x, y, x + w, y, rad);
      ctx.closePath();
    };
    for (const it of layout.items) {
      if (it.t === 'title') {
        ctx.fillStyle = '#1F2937'; ctx.font = fontOf(2600, true);
        const lines = wrap(it.text, 10200000 * k, 2600, true).slice(0, 2);
        let ty = (330802 + 330000) * k;
        for (const ln of lines) { ctx.fillText(ln, 627057 * k, ty); ty += fpx(2600) * 1.25; }
      } else if (it.t === 'sub') {
        ctx.fillStyle = '#' + layout.accent; ctx.font = fontOf(1350, true);
        const lines = wrap(it.text, it.box.w * k, 1350, true);
        let ty = it.box.y * k + fpx(1350) * 0.9;
        for (const ln of lines) { ctx.fillText(ln, it.box.x * k, ty); ty += fpx(1350) * 1.3; }
      } else if (it.t === 'img') {
        const im = await loadImg(it.img);
        if (im) { try { ctx.drawImage(im, it.box.x * k, it.box.y * k, it.box.w * k, it.box.h * k); } catch { /* ignore */ } }
      } else if (it.t === 'stat') {
        ctx.fillStyle = '#' + it.color; ctx.font = fontOf(2800, true);
        ctx.fillText(it.value, it.box.x * k, it.box.y * k + fpx(2800) * 0.95);
        if (it.label) { ctx.fillStyle = '#4B5563'; ctx.font = fontOf(1050, false); ctx.fillText(it.label, it.box.x * k, it.box.y * k + fpx(2800) * 1.3 + fpx(1050) * 0.9); }
      } else if (it.t === 'card') {
        const x = it.box.x * k, y = it.box.y * k, w = it.box.w * k, h = it.box.h * k;
        ctx.fillStyle = '#' + it.fill; rr(x, y, w, h, 10); ctx.fill();
        const padL = it.padL * k, tw = it.textW * k;
        const tl = wrap(it.title, tw, it.tSize, true);
        const dl = it.desc ? wrap(it.desc, tw, it.dSize, false) : [];
        const lhT = fpx(it.tSize) * 1.42, lhD = fpx(it.dSize) * 1.42;
        const gapTD = dl.length ? fpx(400) * 1.2 : 0;
        const total = tl.length * lhT + gapTD + dl.length * lhD;
        let ty = y + (h - total) / 2 + fpx(it.tSize) * 0.88;
        ctx.fillStyle = '#1F2937'; ctx.font = fontOf(it.tSize, true);
        for (const ln of tl) { ctx.fillText(ln, x + padL, ty); ty += lhT; }
        if (dl.length) {
          ty += gapTD - lhT * 0.12;
          ctx.fillStyle = '#4B5563'; ctx.font = fontOf(it.dSize, false);
          for (const ln of dl) { ctx.fillText(ln, x + padL, ty); ty += lhD; }
        }
      } else if (it.t === 'step') {
        const c = it.circle;
        ctx.fillStyle = '#' + it.fill;
        ctx.beginPath(); ctx.arc((c.x + c.w / 2) * k, (c.y + c.h / 2) * k, (c.w / 2) * k, 0, 6.2832); ctx.fill();
        ctx.fillStyle = '#FFFFFF'; ctx.font = fontOf(1400, true); ctx.textAlign = 'center';
        ctx.fillText(it.num, (c.x + c.w / 2) * k, (c.y + c.h / 2) * k + fpx(1400) * 0.34);
        ctx.textAlign = 'left';
        const x = it.box.x * k, w = it.box.w * k;
        const tl = wrap(it.title, w, it.tSize, true);
        const dl = it.desc ? wrap(it.desc, w, it.dSize, false) : [];
        const lhT = fpx(it.tSize) * 1.42, lhD = fpx(it.dSize) * 1.42, gapTD = dl.length ? fpx(200) * 1.2 : 0;
        const total = tl.length * lhT + gapTD + dl.length * lhD;
        let ty = it.box.y * k + (it.box.h * k - total) / 2 + fpx(it.tSize) * 0.88;
        ctx.fillStyle = '#1F2937'; ctx.font = fontOf(it.tSize, true);
        for (const ln of tl) { ctx.fillText(ln, x, ty); ty += lhT; }
        if (dl.length) {
          ty += gapTD - lhT * 0.12;
          ctx.fillStyle = '#4B5563'; ctx.font = fontOf(it.dSize, false);
          for (const ln of dl) { ctx.fillText(ln, x, ty); ty += lhD; }
        }
      } else if (it.t === 'bul') {
        ctx.fillStyle = '#262626'; ctx.font = fontOf(it.size, false);
        const x = it.box.x * k, w = it.box.w * k;
        let ty = it.box.y * k + fpx(it.size) * 0.95;
        for (const b of it.bullets) {
          for (const raw of String(b).split(NL)) {
            const isSub = /^[-–—•·][ \t]+/.test(raw.trim());
            const txt = raw.trim().replace(/^[-–—•·][ \t]+/, '');
            const mark = isSub ? '    – ' : '• ';
            const lines = wrap(mark + txt, w, it.size, false);
            for (const ln of lines) { ctx.fillText(ln, x, ty); ty += fpx(it.size) * 1.42; }
          }
        }
      } else if (it.t === 'take') {
        const x = it.box.x * k, y = it.box.y * k, w = it.box.w * k, h = it.box.h * k;
        ctx.fillStyle = '#' + it.fill; rr(x, y, w, h, 8); ctx.fill();
        ctx.fillStyle = '#' + it.barColor; ctx.fillRect(it.bar.x * k, it.bar.y * k, it.bar.w * k, it.bar.h * k);
        const lines = wrap(it.text, w - 390000 * k, 1250, true);
        const lh = fpx(1250) * 1.35;
        let ty = y + (h - lines.length * lh) / 2 + fpx(1250) * 0.9;
        ctx.fillStyle = '#1E3A8A'; ctx.font = fontOf(1250, true);
        for (const ln of lines) { ctx.fillText(ln, x + 240000 * k, ty); ty += lh; }
      }
    }
    let dataUrl = '';
    try { dataUrl = canvas.toDataURL('image/jpeg', 0.82); } catch { dataUrl = ''; }
    out.push({ index: out.length, dataUrl });
  }
  return out;
}
