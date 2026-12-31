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
    + `<p:txBody><a:bodyPr wrap="square" lIns="${lIns}" tIns="${tIns}" rIns="${rIns}" bIns="${bIns}" anchor="${anchor}"/><a:lstStyle/>${paras}</p:txBody></p:sp>`;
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

function buildSlideXml(slide, { accent, accents }) {
  const accentList = (Array.isArray(accents) && accents.length) ? accents : [accent];
  const title = String(slide.title || '').trim() || '新幻灯片';
  const sub = String(slide.subtitle || '').trim();
  const cards = normPairs(slide.cards);
  const steps = normPairs(slide.steps);
  const stats = normStats(slide.stats);
  const takeaway = String(slide.takeaway || slide.conclusion || '').trim();
  const rawBullets = Array.isArray(slide.bullets) ? slide.bullets
    : (Array.isArray(slide.paragraphs) ? slide.paragraphs : []);
  const bullets = rawBullets.map(b => String(b == null ? '' : b).replace(/\r\n?/g, '\n').trim()).filter(Boolean);
  const textColor = '262626';
  const items = [];
  let id = 2;

  // 标题：沿用 layout 的 title 占位符（字体/颜色/位置继承母版风格）
  items.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Title ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="627057" y="330802"/><a:ext cx="10937900" cy="420000"/></a:xfrm></p:spPr>`
    + `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" altLang="en-US"/><a:t>${escXml(title)}</a:t></a:r></a:p></p:txBody></p:sp>`);
  id++;

  if (sub) {
    items.push(shapeX(id++, { x: 922855, y: 830000, w: 10330000, h: 340000 },
      { paras: pX(runX(sub, 1350, accent, true), { algn: 'l', sz: 1350 }) }));
  }

  let top = sub ? 1250000 : 980000;
  const takeH = 560000;
  let bottom = takeaway ? (SLIDE_H - takeH - 220000 - 130000) : (SLIDE_H - 260000);

  // 图片（置于标题下方，顶部通栏）
  const img = slide._image;
  if (img && img.rid) {
    const imgH = (cards.length >= 3 || steps.length >= 4) ? 1500000 : 1900000;
    const box = { x: 627057, y: top + 40000, w: 10937886, h: imgH };
    const iw = img.w > 0 ? img.w : 1600;
    const ih = img.h > 0 ? img.h : 900;
    const scale = Math.min(box.w / iw, box.h / ih);
    const cx = Math.max(320000, Math.round(iw * scale));
    const cy = Math.max(180000, Math.round(ih * scale));
    const px = box.x + Math.round((box.w - cx) / 2);
    const py = box.y + Math.round((box.h - cy) / 2);
    items.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`
      + `<p:blipFill><a:blip r:embed="${escXml(img.rid)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>`
      + `<p:spPr><a:xfrm><a:off x="${px}" y="${py}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
    id++;
    top = box.y + box.h + 130000;
  }

  // 大数字指标行
  if (stats.length) {
    const n = stats.length;
    const gap = 140000;
    const w = Math.floor((10937886 - gap * (n - 1)) / n);
    const h = 780000;
    stats.forEach((st, i) => {
      const x = 627057 + i * (w + gap);
      const paras = pX(runX(st.value, 2800, accentList[i % accentList.length] || accent, true), { sz: 2800 })
        + pX(runX(st.label || '', 1050, '4B5563', false), { sz: 1050, spaceBefore: 200 });
      items.push(shapeX(id++, { x, y: top, w, h }, { paras }));
    });
    top += h + 110000;
  }

  const contentW = 10937886;
  const contentLeft = 627057;

  if (cards.length) {
    const n = Math.min(4, cards.length);
    const cols = n <= 2 ? Math.max(1, n) : (n === 3 ? 3 : 2);
    const rows = Math.ceil(n / cols);
    const gap = 150000;
    const cw = Math.floor((contentW - gap * (cols - 1)) / cols);
    const ch = Math.floor((bottom - top - gap * (rows - 1)) / rows);
    cards.slice(0, n).forEach((c, i) => {
      const r = Math.floor(i / cols);
      const col = i % cols;
      const x = contentLeft + col * (cw + gap);
      const y = top + r * (ch + gap);
      const tsz = ch >= 1350000 ? 1500 : (ch >= 900000 ? 1350 : 1200);
      const dsz = ch >= 1350000 ? 1150 : (ch >= 900000 ? 1050 : 950);
      const paras = pX(runX(c.title, tsz, '1F2937', true), { sz: tsz, spaceAfter: c.desc ? 500 : 0 })
        + (c.desc ? pX(runX(c.desc, dsz, '4B5563', false), { sz: dsz }) : '');
      items.push(shapeX(id++, { x, y, w: cw, h: Math.max(420000, ch) },
        { geom: 'roundRect', adj: 5200, fill: mixHex(accentList[i % accentList.length] || accent, 0.92), lIns: 150000, tIns: 115000, rIns: 130000, bIns: 80000, anchor: 't', paras }));
    });
  } else if (steps.length) {
    const n = Math.min(5, steps.length);
    const rowH = Math.min(980000, Math.floor((bottom - top) / Math.max(1, n)));
    const d = 380000;
    for (let i = 0; i < n; i++) {
      const st = steps[i];
      const cy = top + i * rowH;
      const circleY = cy + Math.max(0, Math.floor((Math.min(rowH, 760000) - d) / 2));
      items.push(shapeX(id++, { x: contentLeft, y: circleY, w: d, h: d },
        { geom: 'ellipse', fill: accentList[i % accentList.length] || accent, lIns: 0, tIns: 0, rIns: 0, bIns: 0, anchor: 'ctr',
          paras: pX(runX(String(i + 1), 1300, 'FFFFFF', true), { algn: 'ctr', sz: 1300 }) }));
      const tx = contentLeft + d + 180000;
      const tw = contentW - d - 180000;
      const tsz = st.desc ? 1400 : 1500;
      const paras = pX(runX(st.title, tsz, '1F2937', true), { sz: tsz })
        + (st.desc ? pX(runX(st.desc, 1050, '4B5563', false), { sz: 1050, spaceBefore: 200 }) : '');
      items.push(shapeX(id++, { x: tx, y: cy + 30000, w: tw, h: Math.max(360000, rowH - 60000) },
        { lIns: 0, tIns: 0, rIns: 0, bIns: 0, anchor: 't', paras }));
    }
  } else if (bullets.length) {
    const flatLines = bullets.reduce((n, b) => n + Math.max(1, Math.ceil(b.length / 38)), 0);
    const sz = flatLines > 14 ? 1300 : flatLines > 10 ? 1400 : flatLines > 7 ? 1500 : 1600;
    const paras = [];
    for (const b of bullets) {
      for (const line of String(b).split('\n').map(x => x.trim()).filter(Boolean)) {
        const isSub = /^[-–—•·]\s+/.test(line);
        const text = isSub ? line.replace(/^[-–—•·]\s+/, '') : line;
        paras.push(paraXml(text, { sz, bold: false, color: textColor, bullet: true, level: isSub ? 1 : 0 }));
      }
    }
    items.push(spXml(id++, { x: 922855, y: top, w: 10330000, h: Math.max(460000, bottom - top) }, { anchor: 't' }, paras.join('')));
  }

  if (takeaway) {
    const y = SLIDE_H - takeH - 220000;
    items.push(shapeX(id++, { x: contentLeft, y, w: contentW, h: takeH },
      { geom: 'roundRect', adj: 8000, fill: mixHex(accent, 0.90), lIns: 240000, tIns: 0, rIns: 150000, bIns: 0, anchor: 'ctr',
        paras: pX(runX(takeaway, 1250, '1E3A8A', true), { sz: 1250 }) }));
    items.push(shapeX(id++, { x: contentLeft + 50000, y: y + 90000, w: 70000, h: takeH - 180000 }, { fill: accent }));
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">`
    + `<p:cSld><p:spTree>`
    + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
    + `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`
    + items.join('')
    + `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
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
        ct = ct.replace('</Types>', `<Default Extension="${ext}" ContentType="${mimeOfImg(ext)}"/></Types>`);
      }
    } else {
      slide._image = null;
    }
    files[slidePath] = enc.encode(buildSlideXml(slide, { accent, accents }));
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
