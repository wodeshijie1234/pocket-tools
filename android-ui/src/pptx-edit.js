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

function shapeX(id, box, { geom = 'rect', fill = '', adj = null, line = '', lIns = 0, tIns = 0, rIns = 0, bIns = 0, anchor = 't', paras = '' } = {}) {
  let prst;
  if (geom === 'roundRect' && adj != null) prst = `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`;
  else if (geom === 'roundRect') prst = `<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>`;
  else if (geom === 'ellipse') prst = `<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>`;
  else prst = `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
  const fillXml = fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : '<a:noFill/>';
  const lineXml = line ? `<a:ln w="9525"><a:solidFill><a:srgbClr val="${line}"/></a:solidFill></a:ln>` : '';
  const boxPr = `<a:xfrm><a:off x="${Math.round(box.x)}" y="${Math.round(box.y)}"/><a:ext cx="${Math.round(box.w)}" cy="${Math.round(box.h)}"/></a:xfrm>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr>${boxPr}${prst}${fillXml}${lineXml}</p:spPr>`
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
// ===== 版式网格（EMU）=====
// 标题沿用原版式占位符；副标题/图片/卡片/数字/要点/结论条共用同一条左线与同一套垂直节奏。
const GRID_LEFT = 627057;
const GRID_W = 10937886;          // SLIDE_W - 2 * GRID_LEFT
const SUB_Y = 828000;
const ZONE_TOP = 1265000;         // 有副标题时的内容区上沿
const ZONE_TOP_NOSUB = 980000;    // 无副标题
const TAKE_H = 540000;
const TAKE_Y = 5540000;           // 结论条上沿（离底 0.86"，不压背景装饰）
const TAKE_GAP = 195000;          // 内容区与结论条间距
const ZONE_BOTTOM_NOTK = 5900000; // 无结论条时内容区下沿
const STACK_GAP = 235000;         // 内容块之间的固定间距

function roundAdj(box, radius) {
  const m = Math.max(1, Math.min(box.w || 1, box.h || 1));
  return Math.max(0, Math.min(50000, Math.round((radius / m) * 100000)));
}

function shiftItem(it, dy) {
  if (!dy) return it;
  if (it.box) it.box = { ...it.box, y: it.box.y + dy };
  if (it.circle) it.circle = { ...it.circle, y: it.circle.y + dy };
  if (it.chip) it.chip = { ...it.chip, y: it.chip.y + dy };
  if (it.txt) it.txt = { ...it.txt, y: it.txt.y + dy };
  return it;
}

/**
 * 页面布局（OOXML 与 canvas 预览共用同一份几何，保证「预览 = 实际版式」）。
 * 2.0：统一网格左线；所有内容块先按自然高度排成一个整体栈，再整体垂直居中（块间固定间距）；
 *      卡片/步骤/要点按可用空间自适应字号与高度，不再出现「图片钉顶、卡片钉底」的两头空。
 */
function computeLayout(slide, theme) {
  const accent = theme.accent || '4472C4';
  const accentList = (Array.isArray(theme.accents) && theme.accents.length) ? theme.accents : [accent];
  const accentAt = (i) => accentList[i % accentList.length] || accent;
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
  if (sub) items.push({ t: 'sub', text: sub, box: { x: GRID_LEFT, y: SUB_Y, w: GRID_W, h: 380000 } });

  const zoneTop = sub ? ZONE_TOP : ZONE_TOP_NOSUB;
  const zoneBottom = takeaway ? (TAKE_Y - TAKE_GAP) : ZONE_BOTTOM_NOTK;
  const zoneH = Math.max(1200000, zoneBottom - zoneTop);
  const blocks = [];

  // 图片：宽幅示意图放浅色画框（流程图/时间轴不再「一条细图飘着」）；有文字时让出高度给文字块
  const img = slide._image;
  if (img && (img.rid || img.bytes)) {
    const iw0 = img.w > 0 ? img.w : (img.nw || 1600);
    const ih0 = img.h > 0 ? img.h : (img.nh || 900);
    const aspect = Math.max(0.15, iw0 / ih0);
    const hasText = Boolean(cards.length || steps.length || stats.length || bullets.length);
    if (!hasText && aspect >= 2.2) {
      const padX = 300000, padY = 250000;
      const ih = Math.max(300000, Math.min(Math.round((GRID_W - padX * 2) / aspect), Math.round(zoneH * 0.8) - padY * 2));
      const iw = Math.round(ih * aspect);
      const panelH = ih + padY * 2;
      blocks.push({ h: panelH, items: [
        { t: 'panel', box: { x: GRID_LEFT, y: 0, w: GRID_W, h: panelH }, fill: mixHex(accent, 0.955), line: mixHex(accent, 0.865), adj: roundAdj({ w: GRID_W, h: panelH }, 130000) },
        { t: 'img', box: { x: GRID_LEFT + Math.round((GRID_W - iw) / 2), y: padY, w: iw, h: ih }, img }
      ] });
    } else {
      const cap = hasText ? Math.floor(zoneH * 0.5) : Math.floor(zoneH * 0.96);
      const ih = Math.max(250000, Math.min(cap, Math.round(GRID_W / aspect)));
      const iw = Math.round(ih * aspect);
      const box = { x: GRID_LEFT + Math.round((GRID_W - iw) / 2), y: 0, w: iw, h: ih };
      if (hasText && iw < GRID_W * 0.62) {
        // 图文混排时小图（如 16:9 照片）加浅色画框，避免孤零零飘着
        const pw = iw + 560000, ph = ih + 460000;
        blocks.push({ h: ph, items: [
          { t: 'panel', box: { x: GRID_LEFT + Math.round((GRID_W - pw) / 2), y: 0, w: pw, h: ph }, fill: mixHex(accent, 0.955), line: mixHex(accent, 0.865), adj: roundAdj({ w: pw, h: ph }, 120000) },
          { t: 'img', box: { x: box.x, y: 230000, w: iw, h: ih }, img }
        ] });
      } else {
        blocks.push({ h: ih, items: [{ t: 'img', box, img }] });
      }
    }
  }

  // 大数字：KPI 条（数字同色、列间细分割线），不再蓝/橙/黄各一色
  if (stats.length) {
    const n = stats.length, gapS = 220000;
    const w = Math.floor((GRID_W - gapS * (n - 1)) / n);
    const h = 980000;
    const arr = [];
    stats.forEach((st, i) => {
      arr.push({ t: 'stat', box: { x: GRID_LEFT + i * (w + gapS), y: 0, w, h }, value: st.value, label: st.label, color: accent });
      if (i < n - 1) arr.push({ t: 'sep', box: { x: GRID_LEFT + (i + 1) * (w + gapS) - 6350, y: 170000, w: 12700, h: h - 340000 }, color: 'E3E9F2' });
    });
    blocks.push({ h, items: arr });
  }

  // 图片/数字块占掉的高度先扣掉，剩下的才是给卡片/步骤/要点用的（防止内容叠到结论条上）
  const priorH = blocks.reduce((n, b) => n + b.h, 0);
  const remain = Math.max(1100000, zoneH - priorH - STACK_GAP * blocks.length);

  if (cards.length) {
    // 2 张=一行两列；3 张=一行三列；4 张=2×2（统一浅底卡 + 左侧主题色竖条 + 01/02 序号圆牌）
    const n = cards.length;
    const cols = n <= 2 ? n : (n === 3 ? 3 : 2);
    const rows = Math.ceil(n / cols);
    const gap = cols <= 1 ? 0 : 175000;
    const cw = Math.floor((GRID_W - gap * (cols - 1)) / cols);
    const tSize = cols <= 2 ? 2200 : (cols === 3 ? 1900 : 1700);
    const dSize = cols <= 2 ? 1500 : (cols === 3 ? 1350 : 1250);
    const padL = 205000, padR = 165000, padT = 130000;
    const textW = cw - padL - padR;
    const lineT = Math.round(tSize * 1.42 * 127), lineD = Math.round(dSize * 1.5 * 127);
    const badgeD = 350000, gapBT = 140000, gapTD = 60000;
    let maxNat = 560000;
    for (const cd of cards) {
      const tl = wrapLineCount(cd.title, textW, tSize);
      const dl = cd.desc ? wrapLineCount(cd.desc, textW, dSize) : 0;
      const h = padT * 2 + badgeD + gapBT + tl * lineT + (dl ? gapTD + dl * lineD : 0);
      if (h > maxNat) maxNat = h;
    }
    const gapV = 175000;
    const perRow = Math.floor((remain - gapV * (rows - 1)) / rows);
    let rowH;
    if (rows === 1) rowH = Math.min(Math.max(maxNat, Math.floor(remain * 0.42)), Math.floor(maxNat * 1.45), Math.floor(remain * 0.70));
    else rowH = Math.min(Math.max(maxNat, Math.floor(remain * 0.44)), Math.floor(maxNat * 1.55));
    rowH = Math.max(560000, Math.min(rowH, perRow));
    // 卡片高度永远容得下内容（宁可通过整体居中吸收余量，也不让文字压出卡片）
    rowH = Math.max(rowH, Math.min(maxNat, perRow));
    const totalH = rowH * rows + gapV * (rows - 1);
    const arr = [];
    cards.forEach((cd, i) => {
      const r = Math.floor(i / cols), c = i % cols;
      const box = { x: GRID_LEFT + c * (cw + gap), y: r * (rowH + gapV), w: cw, h: rowH };
      arr.push({ t: 'cardbg', box, fill: mixHex(accent, 0.958), line: mixHex(accent, 0.87), adj: roundAdj(box, 115000) });
      arr.push({ t: 'spine', box: { x: box.x + 86000, y: box.y + 150000, w: 56000, h: Math.max(140000, rowH - 300000) }, color: accentAt(i) });
      const tl = wrapLineCount(cd.title, textW, tSize);
      const dl = cd.desc ? wrapLineCount(cd.desc, textW, dSize) : 0;
      const titleH = tl * lineT;
      const descH = dl ? gapTD + dl * lineD : 0;
      const contentH2 = badgeD + gapBT + titleH + descH;
      const topPad = Math.max(padT, Math.round((rowH - contentH2) * 0.5));
      const bx = box.x + padL, by = box.y + topPad;
      arr.push({ t: 'badge', box: { x: bx, y: by, w: badgeD, h: badgeD }, fill: accentAt(i), num: String(i + 1).padStart(2, '0') });
      arr.push({ t: 'ctext', box: { x: bx, y: by + badgeD + gapBT, w: textW, h: titleH + descH + 80000 },
        title: cd.title, desc: cd.desc, tSize, dSize, lineT, lineD, gapTD });
    });
    blocks.push({ h: totalH, items: arr });
  } else if (steps.length) {
    const n = steps.length;
    const d = 440000;
    const tSize = 1800, dSize = 1300;
    const lineT = Math.round(tSize * 1.4 * 127), lineD = Math.round(dSize * 1.5 * 127);
    const textX0 = GRID_LEFT + 40000 + d + 190000;
    const textW = GRID_LEFT + GRID_W - textX0;
    let natRow = 560000;
    for (const st of steps) {
      const tl = wrapLineCount(st.title, textW, tSize);
      const dl = st.desc ? wrapLineCount(st.desc, textW, dSize) : 0;
      const h = 140000 + tl * lineT + (dl ? 70000 + dl * lineD : 0);
      if (h > natRow) natRow = h;
    }
    let rowH = Math.min(Math.max(natRow, Math.floor(remain / n)), 1120000);
    if (rowH * n > remain) rowH = Math.max(420000, Math.floor(remain / n));
    const totalH = rowH * n;
    const arr = [];
    if (n > 1) arr.push({ t: 'vline', box: { x: Math.round(GRID_LEFT + 40000 + d / 2 - 18000), y: Math.round(rowH / 2), w: 36000, h: Math.round(rowH * (n - 1)) }, color: mixHex(accent, 0.74) });
    steps.forEach((st, i) => {
      const cy = i * rowH;
      arr.push({ t: 'step', circle: { x: GRID_LEFT + 40000, y: Math.round(cy + (rowH - d) / 2), w: d, h: d }, fill: accentAt(i), num: String(i + 1),
        box: { x: textX0, y: cy, w: textW, h: rowH }, title: st.title, desc: st.desc, tSize, dSize });
    });
    blocks.push({ h: totalH, items: arr });
  } else if (bullets.length) {
    // 要点：清单行（主题色圆点 + 大字 + 行间均匀分布），不再整页左上角小字
    const dotX = GRID_LEFT + 45000;
    const textX = GRID_LEFT + 295000;
    const textW0 = GRID_LEFT + GRID_W - textX;
    const sizes = [1900, 1800, 1700, 1600, 1500, 1400, 1300, 1200];
    const build = (sz) => {
      const rows = [];
      for (const b of bullets) {
        for (const raw of String(b).split('\n')) {
          const t = raw.trim();
          if (!t) continue;
          const isSub = /^[-–—•·]\s+/.test(t);
          const txt = isSub ? t.replace(/^[-–—•·]\s+/, '') : t;
          const size = isSub ? Math.max(1200, sz - 200) : sz;
          const indent = isSub ? 320000 : 0;
          const lines = wrapLineCount(txt, textW0 - indent - 80000, size);
          const h = Math.round(lines * size * 1.5 * 127 + 80000);
          rows.push({ txt, sub: isSub, size, indent, lines, h });
        }
      }
      let h = 0;
      for (const r of rows) h += r.h;
      return { rows, h };
    };
    let pick = null;
    for (const sz of sizes) {
      const b = build(sz);
      if (b.h <= remain * 0.92) { pick = b; break; }
    }
    if (!pick) pick = build(sizes[sizes.length - 1]);
    const nRows = Math.max(1, pick.rows.length);
    const extra = Math.max(0, Math.min(420000, Math.floor((remain * 0.94 - pick.h) / nRows)));
    const totalH = pick.h + extra * (nRows - 1);
    const arr = [];
    let y = 0;
    for (const r of pick.rows) {
      const lineH = Math.round(r.size * 1.5 * 127);
      const ds = r.sub ? 76000 : 112000;
      arr.push({ t: 'dot', box: { x: dotX + 22000 + r.indent, y: Math.round(y + (lineH - ds) / 2), w: ds, h: ds }, color: r.sub ? mixHex(accent, 0.42) : accent });
      arr.push({ t: 'btext', box: { x: textX + r.indent, y, w: textW0 - r.indent - 40000, h: r.h - 20000 }, text: r.txt, size: r.size, color: r.sub ? '4B5563' : '1F2937' });
      y += r.h + extra;
    }
    blocks.push({ h: totalH, items: arr });
  }

  // 所有内容块作为整体垂直居中（略偏上，视觉重心更稳）
  let contentH = 0;
  blocks.forEach((b, i) => { contentH += b.h + (i ? STACK_GAP : 0); });
  let y0 = zoneTop + Math.round((zoneH - contentH) * (blocks.length > 1 ? 0.5 : 0.46));
  if (contentH > zoneH) y0 = zoneTop;
  let y = y0;
  for (const b of blocks) {
    for (const it of b.items) items.push(shiftItem(it, y));
    y += b.h + STACK_GAP;
  }

  // 结论条：浅底圆角 + 实心「结论」胶囊 + 深蓝加粗文字
  if (takeaway) {
    const chipW = 780000, chipH = 340000;
    const chip = { x: GRID_LEFT + 105000, y: TAKE_Y + Math.round((TAKE_H - chipH) / 2), w: chipW, h: chipH };
    const tx = chip.x + chipW + 150000;
    items.push({
      t: 'take', text: takeaway, box: { x: GRID_LEFT, y: TAKE_Y, w: GRID_W, h: TAKE_H },
      fill: mixHex(accent, 0.905), line: mixHex(accent, 0.815), adj: roundAdj({ w: GRID_W, h: TAKE_H }, 120000),
      chip, chipFill: accent, chipLabel: '结论',
      txt: { x: tx, y: TAKE_Y, w: GRID_LEFT + GRID_W - tx - 110000, h: TAKE_H }
    });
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
      items.push(shapeX(id++, it.box, { paras: pX(runX(it.text, 1400, layout.accent, true), { sz: 1400 }) }));
    } else if (it.t === 'panel') {
      items.push(shapeX(id++, it.box, { geom: 'roundRect', adj: it.adj, fill: it.fill, line: it.line }));
    } else if (it.t === 'img') {
      const img = it.img;
      items.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`
        + `<p:blipFill><a:blip r:embed="${escXml(img.rid)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>`
        + `<p:spPr><a:xfrm><a:off x="${Math.round(it.box.x)}" y="${Math.round(it.box.y)}"/><a:ext cx="${Math.round(it.box.w)}" cy="${Math.round(it.box.h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
      id++;
    } else if (it.t === 'stat') {
      const paras = pX(runX(it.value, 3400, it.color, true), { sz: 3400 })
        + (it.label ? pX(runX(it.label, 1150, '6B7280', false), { sz: 1150, spaceBefore: 100 }) : '');
      items.push(shapeX(id++, it.box, { paras }));
    } else if (it.t === 'sep') {
      items.push(shapeX(id++, it.box, { fill: it.color }));
    } else if (it.t === 'cardbg') {
      items.push(shapeX(id++, it.box, { geom: 'roundRect', adj: it.adj, fill: it.fill, line: it.line }));
    } else if (it.t === 'spine') {
      items.push(shapeX(id++, it.box, { geom: 'roundRect', adj: 50000, fill: it.color }));
    } else if (it.t === 'badge') {
      items.push(shapeX(id++, it.box, { geom: 'ellipse', fill: it.fill, anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0, paras: pX(runX(it.num, 1150, 'FFFFFF', true), { algn: 'ctr', sz: 1150 }) }));
    } else if (it.t === 'ctext') {
      const paras = pX(runX(it.title, it.tSize, '111827', true), { sz: it.tSize, spaceAfter: it.desc ? 300 : 0 })
        + (it.desc ? pX(runX(it.desc, it.dSize, '4B5563', false), { sz: it.dSize }) : '');
      items.push(shapeX(id++, it.box, { anchor: 't', paras }));
    } else if (it.t === 'vline') {
      items.push(shapeX(id++, it.box, { fill: it.color }));
    } else if (it.t === 'step') {
      items.push(shapeX(id++, it.circle, { geom: 'ellipse', fill: it.fill, anchor: 'ctr', paras: pX(runX(it.num, 1500, 'FFFFFF', true), { algn: 'ctr', sz: 1500 }) }));
      const paras = pX(runX(it.title, it.tSize, '111827', true), { sz: it.tSize })
        + (it.desc ? pX(runX(it.desc, it.dSize, '4B5563', false), { sz: it.dSize, spaceBefore: 150 }) : '');
      items.push(shapeX(id++, it.box, { anchor: 'ctr', paras }));
    } else if (it.t === 'dot') {
      items.push(shapeX(id++, it.box, { geom: 'ellipse', fill: it.color }));
    } else if (it.t === 'btext') {
      items.push(shapeX(id++, it.box, { anchor: 't', paras: pX(runX(it.text, it.size, it.color, false), { sz: it.size }) }));
    } else if (it.t === 'take') {
      items.push(shapeX(id++, it.box, { geom: 'roundRect', adj: it.adj, fill: it.fill, line: it.line }));
      items.push(shapeX(id++, it.chip, { geom: 'roundRect', adj: roundAdj(it.chip, 90000), fill: it.chipFill, anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0, paras: pX(runX(it.chipLabel, 1100, 'FFFFFF', true), { algn: 'ctr', sz: 1100 }) }));
      items.push(shapeX(id++, it.txt, { anchor: 'ctr', paras: pX(runX(it.text, 1300, '1E3A8A', true), { sz: 1300 }) }));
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


/**
 * 只替换指定页：把 page（1 起，放映顺序）指定的旧页删掉，在原位置插入按 slides 结构化版式新建的一页。
 * 其余页保持原样（母版/版式/主题/其他页字节不动）；被替换页自己的 slideLayout 会沿用，旧媒体文件可能被其他页共用故保留。
 * @param {Uint8Array} bytes 原 pptx 字节
 * @param {{ replaces?: Array<{ page:number, slide:object }> }} opts
 * @returns {{ bytes:Uint8Array, replaced:number, total:number, pages:number[], theme:object }}
 */
export function replacePptxSlides(bytes, opts = {}) {
  const files = unzipSync(bytes);
  const presPath = 'ppt/presentation.xml';
  if (!files[presPath]) throw new Error('不是有效的 .pptx（缺少 ppt/presentation.xml）');
  let pres = dec.decode(files[presPath]);
  const prelsPath = 'ppt/_rels/presentation.xml.rels';
  let prels = files[prelsPath] ? dec.decode(files[prelsPath])
    : `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="${REL_NS}"></Relationships>`;
  const prelMap = parseRels(prels, prelsPath);
  const order = [];
  for (const m of pres.matchAll(/<p:sldId\b[^>]*?\/>/g)) {
    const id = Number((/\bid="(\d+)"/.exec(m[0]) || [])[1] || 0);
    const rid = (/\br:id="(rId\d+)"/.exec(m[0]) || [])[1] || '';
    const rel = prelMap[rid];
    if (rel && rel.path) order.push({ id, rid, path: rel.path });
  }
  if (!order.length) throw new Error('原 pptx 里没有识别到幻灯片列表');

  // 校验替换请求：页码有效、slide 有 title；同一页多次标记只保留最后一次
  const byPage = new Map();
  for (const r of (Array.isArray(opts.replaces) ? opts.replaces : [])) {
    const page = Math.floor(Number(r?.page));
    if (!Number.isFinite(page) || page < 1 || page > order.length) continue;
    const slide = r?.slide;
    if (!slide || typeof slide !== 'object' || !String(slide.title || '').trim()) continue;
    byPage.set(page, slide);
  }
  if (!byPage.size) throw new Error(`没有有效的替换页（replaces[].page 需在 1-${order.length}，且每项要有 title）`);

  const themeInfo = parseThemeXml(files['ppt/theme/theme1.xml'] ? dec.decode(files['ppt/theme/theme1.xml']) : '');
  const ctPath = '[Content_Types].xml';
  let ct = files[ctPath] ? dec.decode(files[ctPath]) : '';
  const hasDefaultExt = (ext) => new RegExp(`Extension="${ext}"`, 'i').test(ct);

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

  const pages = [...byPage.keys()].sort((a, b) => a - b);
  const newParts = [];
  let mediaN = 0;
  for (const page of pages) {
    const oldEntry = order[page - 1];
    const slide = { ...byPage.get(page) };
    const num = ++maxSlideNum;
    const slidePath = `ppt/slides/slide${num}.xml`;
    const sRelsPath = `ppt/slides/_rels/slide${num}.xml.rels`;
    // 版式沿用被替换页自己的 slideLayout（风格延续）；rels 缺失时退回 layout1
    const oldRelsPath = oldEntry.path.replace(/([^/]+)$/, '_rels/$1.rels');
    let layoutTarget = '';
    if (files[oldRelsPath]) {
      const rr = parseRels(dec.decode(files[oldRelsPath]), oldRelsPath);
      for (const k of Object.keys(rr)) {
        if (/\/slideLayout$/.test(rr[k].type) || /slideLayout\d+\.xml$/i.test(rr[k].target)) { layoutTarget = rr[k].target; break; }
      }
    }
    if (!layoutTarget) layoutTarget = '../slideLayouts/slideLayout1.xml';
    let sRels = `<Relationship Id="rId1" Type="${REL_LAYOUT}" Target="${escXml(layoutTarget)}"/>`;
    if (slide._image && slide._image.bytes && slide._image.bytes.length) {
      mediaN++;
      let ext = String(slide._image.ext || 'png').toLowerCase();
      if (ext === 'jpeg') ext = 'jpg';
      const mediaName = `image_repl_${Date.now().toString(36)}_${mediaN}.${ext}`;
      files[`ppt/media/${mediaName}`] = slide._image.bytes;
      sRels += `<Relationship Id="rId2" Type="${REL_IMAGE}" Target="../media/${mediaName}"/>`;
      const sz = imgSize(ext, slide._image.bytes);
      slide._image = { rid: 'rId2', w: sz?.w || 0, h: sz?.h || 0 };
      if (ct && !hasDefaultExt(ext)) {
        // OOXML 要求所有 <Default> 必须在 <Override> 之前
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
    newParts.push({ page, slidePath, sRelsPath, sldId: ++maxSldId, rid, oldPath: oldEntry.path, oldRelsPath, oldRid: oldEntry.rid });
  }

  // sldIdLst：原位替换（其余页的 sldId 原样保留）
  const beforePres = pres;
  pres = pres.replace(/(<p:sldIdLst>)([\s\S]*?)(<\/p:sldIdLst>)/, (m0, a, body, b) => {
    const ids = body.match(/<p:sldId\b[^>]*?\/>/g) || [];
    for (const np of newParts) {
      if (np.page - 1 < ids.length) ids[np.page - 1] = `<p:sldId id="${np.sldId}" r:id="${np.rid}"/>`;
    }
    return a + ids.join('') + b;
  });
  if (pres === beforePres) throw new Error('替换幻灯片列表失败');
  // 清理旧页：slide xml、rels、presentation rels、Content_Types Override（媒体可能共用，保留）
  for (const np of newParts) {
    delete files[np.oldPath];
    if (files[np.oldRelsPath]) delete files[np.oldRelsPath];
    prels = prels.replace(new RegExp(`<Relationship\\b[^>]*\\bId="${np.oldRid}"[^>]*/>`), '');
    const esc = np.oldPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    ct = ct.replace(new RegExp(`<Override\\b[^>]*PartName="/${esc}"[^>]*/>`), '');
  }
  files[presPath] = enc.encode(pres);
  if (files[prelsPath] || prels) files[prelsPath] = enc.encode(prels);
  if (ct && files[ctPath]) files[ctPath] = enc.encode(ct);

  const out = {};
  for (const k of Object.keys(files)) {
    const noCompress = /\.(png|jpe?g|gif|webp|bmp|svg|mp3|mp4|zip|bin)$/i.test(k);
    out[k] = [files[k], { level: noCompress ? 0 : 6 }];
  }
  const packed = zipSync(out);
  return { bytes: packed, replaced: newParts.length, total: order.length, pages, theme: themeInfo };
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
    ctx.textAlign = 'left';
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
    const rrPath = (x, y, w, h, r) => {
      const rad = Math.max(0, Math.min(r, w / 2, h / 2));
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.arcTo(x + w, y, x + w, y + h, rad);
      ctx.arcTo(x + w, y + h, x, y + h, rad);
      ctx.arcTo(x, y + h, x, y, rad);
      ctx.arcTo(x, y, x + w, y, rad);
      ctx.closePath();
    };
    const rrFill = (x, y, w, h, rad, fill, stroke) => {
      rrPath(x, y, w, h, rad);
      if (fill) { ctx.fillStyle = '#' + fill; ctx.fill(); }
      if (stroke) { ctx.lineWidth = 1; ctx.strokeStyle = '#' + stroke; ctx.stroke(); }
    };
    for (const it of layout.items) {
      if (it.t === 'title') {
        ctx.fillStyle = '#1F2937'; ctx.font = fontOf(2600, true);
        const lines = wrap(it.text, 10200000 * k, 2600, true).slice(0, 2);
        let ty = (330802 + 330000) * k;
        for (const ln of lines) { ctx.fillText(ln, 627057 * k, ty); ty += fpx(2600) * 1.25; }
      } else if (it.t === 'sub') {
        ctx.fillStyle = '#' + layout.accent; ctx.font = fontOf(1400, true);
        const lines = wrap(it.text, it.box.w * k, 1400, true);
        let ty = it.box.y * k + fpx(1400) * 0.95;
        for (const ln of lines) { ctx.fillText(ln, it.box.x * k, ty); ty += fpx(1400) * 1.3; }
      } else if (it.t === 'panel') {
        rrFill(it.box.x * k, it.box.y * k, it.box.w * k, it.box.h * k, it.adj / 100000 * it.box.h * k, it.fill, it.line);
      } else if (it.t === 'img') {
        const im = await loadImg(it.img);
        if (im) { try { ctx.drawImage(im, it.box.x * k, it.box.y * k, it.box.w * k, it.box.h * k); } catch { /* ignore */ } }
      } else if (it.t === 'stat') {
        const x = it.box.x * k, y = it.box.y * k;
        ctx.fillStyle = '#' + it.color; ctx.font = fontOf(3400, true);
        ctx.fillText(it.value, x, y + fpx(3400) * 0.86);
        if (it.label) {
          ctx.fillStyle = '#6B7280'; ctx.font = fontOf(1150, false);
          ctx.fillText(it.label, x, y + fpx(3400) * 1.18 + fpx(100) + fpx(1150) * 0.86);
        }
      } else if (it.t === 'sep') {
        ctx.fillStyle = '#' + it.color; ctx.fillRect(it.box.x * k, it.box.y * k, Math.max(1, it.box.w * k), it.box.h * k);
      } else if (it.t === 'cardbg') {
        rrFill(it.box.x * k, it.box.y * k, it.box.w * k, it.box.h * k, it.adj / 100000 * Math.min(it.box.w, it.box.h) * k, it.fill, it.line);
      } else if (it.t === 'spine') {
        rrFill(it.box.x * k, it.box.y * k, it.box.w * k, it.box.h * k, it.box.w * k / 2, it.color, null);
      } else if (it.t === 'badge') {
        const bx = it.box.x * k, by = it.box.y * k, bd = it.box.w * k;
        ctx.fillStyle = '#' + it.fill;
        ctx.beginPath(); ctx.arc(bx + bd / 2, by + bd / 2, bd / 2, 0, 6.2832); ctx.fill();
        ctx.fillStyle = '#FFFFFF'; ctx.font = fontOf(1150, true); ctx.textAlign = 'center';
        ctx.fillText(it.num, bx + bd / 2, by + bd / 2 + fpx(1150) * 0.36);
        ctx.textAlign = 'left';
      } else if (it.t === 'ctext') {
        const x = it.box.x * k, tw = it.box.w * k;
        const tl = wrap(it.title, tw, it.tSize, true);
        const dl = it.desc ? wrap(it.desc, tw, it.dSize, false) : [];
        const lhT = it.lineT * k, lhD = it.lineD * k, gTD = it.gapTD * k;
        let ty = it.box.y * k + fpx(it.tSize) * 0.9;
        ctx.fillStyle = '#111827'; ctx.font = fontOf(it.tSize, true);
        for (const ln of tl) { ctx.fillText(ln, x, ty); ty += lhT; }
        if (dl.length) {
          ty = it.box.y * k + tl.length * lhT + gTD + fpx(it.dSize) * 0.9;
          ctx.fillStyle = '#4B5563'; ctx.font = fontOf(it.dSize, false);
          for (const ln of dl) { ctx.fillText(ln, x, ty); ty += lhD; }
        }
      } else if (it.t === 'vline') {
        ctx.fillStyle = '#' + it.color; ctx.fillRect(it.box.x * k, it.box.y * k, Math.max(1, it.box.w * k), it.box.h * k);
      } else if (it.t === 'step') {
        const c = it.circle;
        const cx = (c.x + c.w / 2) * k, cy = (c.y + c.h / 2) * k;
        ctx.fillStyle = '#' + it.fill;
        ctx.beginPath(); ctx.arc(cx, cy, (c.w / 2) * k, 0, 6.2832); ctx.fill();
        ctx.fillStyle = '#FFFFFF'; ctx.font = fontOf(1500, true); ctx.textAlign = 'center';
        ctx.fillText(it.num, cx, cy + fpx(1500) * 0.36);
        ctx.textAlign = 'left';
        const x = it.box.x * k, w = it.box.w * k;
        const tl = wrap(it.title, w, it.tSize, true);
        const dl = it.desc ? wrap(it.desc, w, it.dSize, false) : [];
        const lhT = fpx(it.tSize) * 1.42, lhD = fpx(it.dSize) * 1.45, gTD = dl.length ? fpx(150) * 1.2 + fpx(150) : 0;
        const total = tl.length * lhT + gTD + dl.length * lhD;
        let ty = it.box.y * k + (it.box.h * k - total) / 2 + fpx(it.tSize) * 0.9;
        ctx.fillStyle = '#111827'; ctx.font = fontOf(it.tSize, true);
        for (const ln of tl) { ctx.fillText(ln, x, ty); ty += lhT; }
        if (dl.length) {
          ty = it.box.y * k + (it.box.h * k - total) / 2 + tl.length * lhT + gTD + fpx(it.dSize) * 0.9;
          ctx.fillStyle = '#4B5563'; ctx.font = fontOf(it.dSize, false);
          for (const ln of dl) { ctx.fillText(ln, x, ty); ty += lhD; }
        }
      } else if (it.t === 'dot') {
        ctx.fillStyle = '#' + it.color;
        ctx.beginPath(); ctx.arc((it.box.x + it.box.w / 2) * k, (it.box.y + it.box.h / 2) * k, (it.box.w / 2) * k, 0, 6.2832); ctx.fill();
      } else if (it.t === 'btext') {
        ctx.fillStyle = '#' + it.color; ctx.font = fontOf(it.size, false);
        const x = it.box.x * k, w = it.box.w * k;
        const lines = wrap(it.text, w, it.size, false);
        const lh = fpx(it.size) * 1.5;
        let ty = it.box.y * k + fpx(it.size) * 1.02;
        for (const ln of lines) { ctx.fillText(ln, x, ty); ty += lh; }
      } else if (it.t === 'take') {
        const x = it.box.x * k, y = it.box.y * k, w = it.box.w * k, h = it.box.h * k;
        rrFill(x, y, w, h, it.adj / 100000 * it.box.h * k, it.fill, it.line);
        const cx = it.chip.x * k, cy = it.chip.y * k, cw = it.chip.w * k, ch = it.chip.h * k;
        rrFill(cx, cy, cw, ch, 90000 / Math.min(it.chip.w, it.chip.h) * ch, it.chipFill, null);
        ctx.fillStyle = '#FFFFFF'; ctx.font = fontOf(1100, true); ctx.textAlign = 'center';
        ctx.fillText(it.chipLabel, cx + cw / 2, cy + ch / 2 + fpx(1100) * 0.36);
        ctx.textAlign = 'left';
        const tw = it.txt.w * k;
        const lines = wrap(it.text, tw, 1300, true);
        const lh = fpx(1300) * 1.32;
        let ty = it.txt.y * k + (it.txt.h * k - lines.length * lh) / 2 + fpx(1300) * 0.9;
        ctx.fillStyle = '#1E3A8A'; ctx.font = fontOf(1300, true);
        for (const ln of lines) { ctx.fillText(ln, it.txt.x * k, ty); ty += lh; }
      }
    }
    let dataUrl = '';
    try { dataUrl = canvas.toDataURL('image/jpeg', 0.82); } catch { dataUrl = ''; }
    out.push({ index: out.length, dataUrl });
  }
  return out;
}
