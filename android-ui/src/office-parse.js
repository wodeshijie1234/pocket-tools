// Office / PDF 文档解析（给手机端助手读 Word、Excel、PowerPoint、旧版 doc/xls 与 PDF 用）
// 全部在前端 WebView 内完成，不上传文件：
//  - .docx  → mammoth（转 HTML，再转成干净文本/Markdown；保留标题、表格）
//  - .xlsx/.xlsm/.xlsb/.xls/.ods → SheetJS（逐工作表转成 CSV 样式的文本，带行列坐标）
//  - .pptx  → 解 zip 读 ppt/slides/slideN.xml，抽取文本并保留标题层级
//  - .doc（Word 97-2003 二进制）→ 自带 OLE 复合文档 + Word piece table 解析（纯 JS，无 Node 依赖）
//  - .pdf   → PDF 文本层抽取（FlateDecode 流 + Tj/TJ 文本操作符，纯 JS，够提取可复制文字的 PDF）
// 每个入口都返回 { ok, format, text, meta, warnings }，失败时 error 给出中文原因。

import { inflateSync } from 'fflate';

// ---------------------------------------------------------------------------
// 公共小工具
// ---------------------------------------------------------------------------
function normalizeText(s) {
  return String(s || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function decodeUtf8(bytes) {
  try { return new TextDecoder('utf-8', { fatal: false }).decode(bytes); } catch { return ''; }
}
// 简单 HTML（mammoth 输出）→ 纯文本 + 表格用「|」分隔，标题用 # 前缀
export function htmlToText(html) {
  let s = String(html || '');
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lv, body) => `\n${'#'.repeat(Number(lv))} ${stripTags(body).trim()}\n`);
  s = s.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, table) => {
    const rows = [];
    const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let tr;
    while ((tr = trRe.exec(table))) {
      const cells = [];
      const tdRe = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let td;
      while ((td = tdRe.exec(tr[1]))) cells.push(stripTags(td[1]).replace(/\s+/g, ' ').trim());
      if (cells.length) rows.push('| ' + cells.join(' | ') + ' |');
    }
    return '\n' + rows.join('\n') + '\n';
  });
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, li) => `\n- ${stripTags(li).trim()}`);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n');
  s = stripTags(s);
  s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));
  return normalizeText(s);
}
function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, '');
}
function b64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesFromBase64MaybeDataUrl(v) {
  if (!v) return null;
  if (typeof v === 'string') {
    if (v.startsWith('data:')) { const comma = v.indexOf(','); return b64ToBytes(v.slice(comma + 1)); }
    return b64ToBytes(v);
  }
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return null;
}

// ---------------------------------------------------------------------------
// 带前缀的二进制读取辅助（从 Uint8Array 读各种整数）
// ---------------------------------------------------------------------------
class Bin {
  constructor(buf) { this.u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf); this.dv = new DataView(this.u8.buffer, this.u8.byteOffset, this.u8.byteLength); }
  get length() { return this.u8.length; }
  u16(i) { return this.dv.getUint16(i, true); }
  u32(i) { return this.dv.getUint32(i, true); }
  i32(i) { return this.dv.getInt32(i, true); }
  u8(i) { return this.u8[i]; }
  slice(a, b) { return this.u8.slice(a, b); }
  toStringLatin1(a, b) { let s = ''; for (let i = a; i < Math.min(b, this.u8.length); i++) s += String.fromCharCode(this.u8[i]); return s; }
}

// ===========================================================================
// 1) .doc（Word 97-2003 二进制）解析：OLE 复合文档 + Word FIB/piece table
// ===========================================================================
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ENDOFCHAIN = 0xfffffffe, FREESECT = 0xffffffff;

class OleFile {
  constructor(bin) {
    this.bin = bin;
    if (!(bin.u8[0] === 0xd0 && bin.u8[1] === 0xcf && bin.u8[2] === 0x11 && bin.u8[3] === 0xe0)) {
      throw new Error('不是 OLE 复合文档（不是旧版 Word .doc 文件）');
    }
    this.secSize = 1 << bin.u16(0x1e);
    this.shortSecSize = 1 << bin.u16(0x20);
    this.miniCutoff = bin.u32(0x38);
    this.difatStart = bin.i32(0x44);
    this.difatCount = bin.u32(0x48);
    this.satSize = bin.u32(0x2c);
    this.dirStart = bin.i32(0x30);
    // DIFAT: 108 个直接扇区 + 链
    const difat = [];
    for (let i = 0; i < 109; i++) { const s = bin.i32(0x4c + i * 4); if (s >= 0) difat.push(s); }
    let dsec = this.difatStart, guard = 0;
    while (dsec >= 0 && dsec !== ENDOFCHAIN && guard++ < 10000) {
      const base = this.sectorOffset(dsec);
      const n = this.secSize / 4 - 1;
      for (let i = 0; i < n; i++) { const s = bin.i32(base + i * 4); if (s >= 0) difat.push(s); }
      dsec = bin.i32(base + n * 4);
    }
    // FAT
    const fat = [];
    for (const s of difat) {
      if (s < 0) continue;
      const base = this.sectorOffset(s);
      for (let i = 0; i < this.secSize / 4; i++) fat.push(bin.i32(base + i * 4));
    }
    this.fat = fat;
    // 目录项
    this.entries = this.parseDir();
    this.miniStream = this.findStream('Root Entry')?.data || null;
  }
  sectorOffset(s) { return (s + 1) * this.secSize; }
  readSector(s) { return this.bin.slice(this.sectorOffset(s), this.sectorOffset(s) + this.secSize); }
  chain(start) {
    const out = []; let s = start, guard = 0;
    while (s >= 0 && s !== ENDOFCHAIN && s !== FREESECT && guard++ < 200000) { out.push(s); s = this.fat[s]; }
    return out;
  }
  readChain(start) {
    const secs = this.chain(start);
    const out = new Uint8Array(secs.length * this.secSize);
    secs.forEach((s, i) => out.set(this.readSector(s), i * this.secSize));
    return out;
  }
  readMiniChain(start, size) {
    const out = new Uint8Array(size); let got = 0, s = start, guard = 0;
    const ms = this.miniStream;
    while (s >= 0 && s !== ENDOFCHAIN && s !== FREESECT && got < size && guard++ < 200000) {
      const off = s * this.shortSecSize;
      const n = Math.min(this.shortSecSize, size - got, ms.length - off);
      if (n <= 0) break;
      out.set(ms.subarray(off, off + n), got); got += n; s = this.fat[s] === undefined ? ENDOFCHAIN : this.fat[s];
    }
    return out;
  }
  parseDir() {
    const raw = this.readChain(this.dirStart);
    const entries = [];
    for (let off = 0; off + 128 <= raw.length; off += 128) {
      const nameLen = raw[off + 64] | (raw[off + 65] << 8);
      if (nameLen < 2) continue;
      let name = '';
      for (let i = 0; i < nameLen - 2; i += 2) name += String.fromCharCode(raw[off + i] | (raw[off + i + 1] << 8));
      const type = raw[off + 66];
      const startSec = raw[off + 116] | (raw[off + 117] << 8) | (raw[off + 118] << 16) | (raw[off + 119] << 24);
      let size = raw[off + 120] | (raw[off + 121] << 8) | (raw[off + 122] << 16) | (raw[off + 123] << 24);
      if (size < 0) size = size >>> 0;
      if (size === 0) size = raw[off + 124] | (raw[off + 125] << 8) | (raw[off + 126] << 16) | (raw[off + 127] << 24);
      entries.push({ name, type, startSec, size });
    }
    return entries;
  }
  findStream(name) {
    const e = this.entries.find(x => x.type === 2 && x.name === name);
    if (!e) return null;
    let data;
    if (e.size < this.miniCutoff) data = new Bin(this.readMiniChain(e.startSec, Math.max(0, e.size)));
    else data = new Bin(this.readChain(e.startSec).slice(0, e.size));
    return { ...e, data };
  }
}

export function parseDocLegacy(bytes) {
  const bin = new Bin(bytes);
  const ole = new OleFile(bin);
  const wd = ole.findStream('WordDocument');
  if (!wd) throw new Error('未找到 WordDocument 流，可能不是 Word 文件');
  const wdBin = wd.data;
  const flags = wdBin.u16(0x0a);
  const tableName = (flags & 0x0200) ? '1Table' : '0Table';
  const tableStream = ole.findStream(tableName);
  if (!tableStream) throw new Error('未找到 Word 表流');
  const tbl = tableStream.data;
  const ccpText = wdBin.u32(0x4c);
  // FIB 里 fcClx / lcbClx 位置随版本不同；Word 97+ 在 0x01a2 / 0x01a6
  let fcClx = wdBin.u32(0x01a2), lcbClx = wdBin.u32(0x01a6);
  if (!lcbClx || fcClx + lcbClx > tbl.length) {
    // 备用：旧偏移（部分文档）
    fcClx = wdBin.u32(0x01a2); lcbClx = wdBin.u32(0x01a6);
  }
  if (!lcbClx || fcClx + lcbClx > tbl.length) return parseDocByHeuristic(wdBin.u8, ccpText);
  // Clx: 可能有 Prc（0x01）前缀；找到 0x02 的 pcdt
  let pos = fcClx; const end = fcClx + lcbClx;
  while (pos < end && tbl.u8[pos] === 0x01) { const cb = tbl.u16(pos + 1); pos += 3 + cb; }
  if (tbl.u8[pos] !== 0x02) return parseDocByHeuristic(wdBin.u8, ccpText);
  const lcb = tbl.u32(pos + 1);
  const pcdt = pos + 5;
  const n = Math.floor((lcb - 4) / 12);
  const pieces = [];
  for (let i = 0; i < n; i++) {
    const cpStart = tbl.u32(pcdt + i * 4);
    const cpEnd = tbl.u32(pcdt + (i + 1) * 4);
    const pcdOff = pcdt + (n + 1) * 4 + i * 8;
    if (pcdOff + 8 > tbl.length) break;
    const fcVal = tbl.u32(pcdOff + 2);
    const compressed = (fcVal & 0x40000000) !== 0;
    const fc = compressed ? (fcVal & 0x3fffffff) / 2 : fcVal;
    pieces.push({ cpStart, cpEnd, fc, compressed });
  }
  let out = '';
  for (const p of pieces) {
    const chars = p.cpEnd - p.cpStart;
    if (chars <= 0) continue;
    if (p.compressed) {
      // CP1252 单字节：按 code page 解码（中文文档走 GBK 的少，这里用 UTF-8 → latin1 兜底）
      const seg = wdBin.u8.subarray(p.fc, p.fc + chars);
      out += decodeCompressedPiece(seg);
    } else {
      const seg = wdBin.u8.subarray(p.fc, p.fc + chars * 2);
      out += decodeUtf16LE(seg);
    }
  }
  // 只取正文范围（到 ccpText 对应字符数）
  if (ccpText && out.length > ccpText) out = out.slice(0, ccpText);
  return cleanWordText(out);
}

function decodeUtf16LE(u8) {
  let s = '';
  for (let i = 0; i + 1 < u8.length; i += 2) s += String.fromCharCode(u8[i] | (u8[i + 1] << 8));
  return s;
}
function decodeCompressedPiece(u8) {
  // Word 的压缩片段实为 CP1252（Unicode 低半字节）。用 TextDecoder windows-1252 若可用，否则 latin1。
  try { return new TextDecoder('windows-1252').decode(u8); } catch { /* fallthrough */ }
  let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return s;
}
function cleanWordText(raw) {
  // Word 控制字符：\r 段落、\x07 单元格结束、\x0c 分页、\x0b 换行、\x13..\x15 域
  let s = String(raw || '');
  s = s.replace(/[\x13\x14\x15]/g, '').replace(/\x07\x07/g, '\n').replace(/\x07/g, ' | ').replace(/\x0b/g, '\n').replace(/\x0c/g, '\n\n');
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/[\x00-\x08\x0e-\x1f]/g, '');
  // 去掉 Word 域（TOC/PAGEREF/HYPERLINK 等）残留
  s = s.replace(/\b(TOC|PAGEREF|HYPERLINK|REF|SEQ|PAGE|NUMPAGES)\b[^\n]*/g, '');
  return normalizeText(s);
}
function parseDocByHeuristic(u8, ccpText) {
  // 兜底：直接在 WordDocument 流里扫 UTF-16LE 可读文本（仅当 piece table 解析不出时）
  const txt = decodeUtf16LE(u8);
  const cleaned = txt.replace(/[^\u4e00-\u9fff\u3000-\u303fa-zA-Z0-9，。；：！？、（）()（）：\[\]【】《》“”‘’%.\-—/ \r\n\t]/g, '\n');
  return cleanWordText(cleaned);
}

// ===========================================================================
// 2) .docx / .pptx / .xlsx 入口
// ===========================================================================
let _mammoth = null;
async function getMammoth() {
  if (!_mammoth) _mammoth = (await import('mammoth')).default;
  return _mammoth;
}

export async function parseDocx(bytes) {
  const mammoth = await getMammoth();
  // mammoth 在浏览器构建里认 arrayBuffer，在 Node 里认 Buffer/buffer；Node 的 Buffer 是 Uint8Array 子类，可直接传
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const nodeBuf = (typeof Buffer !== 'undefined' && typeof process !== 'undefined' && process.versions?.node) ? Buffer.from(bytes) : null;
  const res = await mammoth.convertToHtml(nodeBuf ? { buffer: nodeBuf } : { arrayBuffer: ab });
  const text = htmlToText(res.value);
  // html 字段给 App 内查看器用（read_office 只用 text，不受影响）
  return { ok: true, format: 'docx', text, html: res.value, meta: { chars: text.length, images: (res.value.match(/<img/g) || []).length }, warnings: (res.messages || []).map(m => m.message).slice(0, 5) };
}

let _xlsx = null;
async function getXlsx() {
  if (!_xlsx) _xlsx = await import('xlsx');
  return _xlsx;
}

export async function parseXlsx(bytes, opts = {}) {
  const XLSX = await getXlsx();
  const wb = XLSX.read(bytes, { type: 'array', cellDates: true, cellText: true, dense: false });
  const sheets = [];
  const maxRows = opts.maxRows || 500, maxCols = opts.maxCols || 60;
  const want = String(opts.sheet || '').trim();
  for (const name of wb.SheetNames) {
    if (want && !(name === want || name.includes(want))) continue;
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const ref = ws['!ref'] || '';
    const range = ref ? XLSX.utils.decode_range(ref) : null;
    const rows = range ? XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: false }) : [];
    const clippedRows = rows.slice(0, maxRows).map(r => r.slice(0, maxCols));
    // 转成 CSV 行（TTL 风格），给每行标行号便于模型定位
    const lines = clippedRows.map((r, i) => `${i + 1}\t${r.map(c => String(c ?? '').replace(/\t/g, ' ').replace(/\r?\n/g, ' ')).join('\t')}`).join('\n');
    sheets.push({ name, rows: rows.length, cols: range ? (range.e.c - range.s.c + 1) : 0, truncated: rows.length > maxRows || (range && (range.e.c - range.s.c + 1) > maxCols), text: lines });
  }
  return { ok: true, format: 'xlsx', sheets, meta: { sheetCount: sheets.length, sheetNames: wb.SheetNames } };
}

// Excel 网格数据（原生预览 / 单元格标记用）：行列表 + 合并单元格 + 列宽 + 行列数
export async function parseXlsxGrid(bytes, opts = {}) {
  const XLSX = await getXlsx();
  const wb = XLSX.read(bytes, { type: 'array', cellDates: true, cellText: true });
  const maxRows = Math.max(1, opts.maxRows || 200);
  const maxCols = Math.max(1, opts.maxCols || 30);
  const sheets = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const ref = ws['!ref'] || '';
    const range = ref ? XLSX.utils.decode_range(ref) : null;
    if (!range) { sheets.push({ name, rowCount: 0, colCount: 0, rows: [], merges: [], cols: [], truncated: false }); continue; }
    const rowCount = range.e.r - range.s.r + 1;
    const colCount = range.e.c - range.s.c + 1;
    const rowsN = Math.min(rowCount, maxRows), colsN = Math.min(colCount, maxCols);
    const rows = [];
    for (let r = 0; r < rowsN; r++) {
      const arr = [];
      for (let c = 0; c < colsN; c++) {
        const addr = XLSX.utils.encode_cell({ r: r + range.s.r, c: c + range.s.c });
        const cell = ws[addr];
        let v = cell ? (cell.w != null ? cell.w : (cell.v != null ? String(cell.v) : '')) : '';
        arr.push(String(v));
      }
      rows.push(arr);
    }
    const merges = (ws['!merges'] || [])
      .map(m => ({ r: m.s.r - range.s.r, c: m.s.c - range.s.c, rs: m.e.r - m.s.r + 1, cs: m.e.c - m.s.c + 1 }))
      .filter(m => m.r >= 0 && m.c >= 0 && m.r < rowsN && m.c < colsN);
    const cols = (ws['!cols'] || []).map(c => (c && (c.wch || c.width ? (c.wch || Math.round(c.width)) : 0)) || 0);
    sheets.push({ name, rowCount, colCount, rows, merges, cols, truncated: rowCount > rowsN || colCount > colsN });
  }
  return { ok: true, format: 'xlsx', sheets, sheetNames: wb.SheetNames };
}

export function parsePptx(bytes) {
  // pptx 是 zip：读 ppt/slides/slideN.xml，抽取 <a:t> 文本。
  // 页序必须按 presentation.xml 的 sldIdLst（放映顺序），不能按 slideN.xml 的文件编号——插入新页后编号会乱。
  const entries = unzipEntries(bytes);
  const slides = [];
  const readEntry = (name) => { try { return entries[name] ? decodeUtf8(inflateOrRaw(entries[name])) : ''; } catch { return ''; } };
  const normPath = (p) => { const out = []; for (const seg of String(p || '').split('/')) { if (!seg || seg === '.') continue; if (seg === '..') out.pop(); else out.push(seg); } return out.join('/'); };
  let slideNames = [];
  try {
    const pres = readEntry('ppt/presentation.xml');
    const rels = readEntry('ppt/_rels/presentation.xml.rels');
    const relMap = {};
    for (const mm of rels.matchAll(/<Relationship\b[^>]*?\/>/g)) {
      const tag = mm[0];
      const id = (/\bId="([^"]+)"/.exec(tag) || [])[1] || '';
      const target = (/\bTarget="([^"]+)"/.exec(tag) || [])[1] || '';
      if (id && target) relMap[id] = target.startsWith('/') ? normPath(target) : normPath('ppt/' + target);
    }
    for (const mm of pres.matchAll(/<p:sldId\b[^>]*?\/>/g)) {
      const rid = (/\br:id="([^"]+)"/.exec(mm[0]) || [])[1] || '';
      const path = relMap[rid] || '';
      if (path && entries[path]) slideNames.push(path);
    }
  } catch { /* fallback to numeric sort */ }
  if (!slideNames.length) {
    slideNames = Object.keys(entries).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => (Number(a.match(/slide(\d+)\.xml/)[1]) - Number(b.match(/slide(\d+)\.xml/)[1])));
  }
  for (const n of slideNames) {
    const xml = decodeUtf8(inflateOrRaw(entries[n]));
    const texts = [];
    const re = /<a:t>([\s\S]*?)<\/a:t>/g; let m;
    while ((m = re.exec(xml))) {
      let t = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
      if (t.trim()) texts.push(t.trim());
    }
    slides.push({ index: slides.length + 1, title: texts[0] || '', text: texts.join('\n') });
  }
  if (!slides.length) return { ok: true, format: 'pptx', text: '（未在 pptx 中解析到幻灯片文本）', slides: [], meta: { slideCount: 0 } };
  const text = slides.map(s => `## 第 ${s.index} 张幻灯片\n${s.text}`).join('\n\n');
  return { ok: true, format: 'pptx', text, slides, meta: { slideCount: slides.length } };
}

// 极简 zip 解析：返回 { [entryName]: {method, data(压缩后的原始bytes)} }
function unzipEntries(bytes) {
  const bin = new Bin(bytes); const out = {};
  // 找 EOCD（0x06054b50）从尾部
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 文件');
  const total = bin.u16(eocd + 10);
  let cd = bin.u32(eocd + 16);
  for (let k = 0; k < total; k++) {
    if (bin.u32(cd) !== 0x02014b50) break;
    const method = bin.u16(cd + 10);
    const compSize = bin.u32(cd + 20);
    const nameLen = bin.u16(cd + 28), extraLen = bin.u16(cd + 30), commentLen = bin.u16(cd + 32);
    const localOff = bin.u32(cd + 42);
    const name = bin.toStringLatin1(cd + 46, cd + 46 + nameLen);
    // local 头数据偏移
    const lNameLen = bin.u16(localOff + 26), lExtraLen = bin.u16(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    out[name] = { method, data: bytes.subarray(dataStart, dataStart + compSize) };
    cd += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
function inflateOrRaw(entry) {
  if (!entry) return new Uint8Array(0);
  if (entry.method === 0) return entry.data;
  return inflateSync(entry.data);
}

// ===========================================================================
// 3) .pdf —— 用 pdf.js（pdfjs-dist）抽文本层；扫描件没有文字层会如实提示
// ===========================================================================
let _pdfjs = null;
async function loadPdfjs() {
  if (_pdfjs) return _pdfjs;
  const lib = await import('pdfjs-dist/build/pdf.mjs');
  try {
    const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
    lib.GlobalWorkerOptions.workerSrc = workerUrl;
  } catch { /* 没有 worker 时 pdf.js 会退回主线程解析 */ }
  _pdfjs = lib;
  return lib;
}

export async function parsePdf(bytes, opts = {}) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: bytes.slice(),
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    isEvalSupported: false,
  }).promise;
  const total = doc.numPages || 0;
  const maxPages = Math.min(total, opts.maxPages || 80);
  const parts = [];
  let chars = 0;
  for (let i = 1; i <= maxPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let line = '';
    const lines = [];
    for (const it of tc.items || []) {
      if (typeof it.str === 'string') line += it.str;
      if (it.hasEOL) { lines.push(line); line = ''; }
    }
    if (line) lines.push(line);
    const pageText = lines.join('\n').replace(/[ \t]+\n/g, '\n').trim();
    if (pageText) { parts.push(pageText); chars += pageText.length; }
  }
  try { await doc.destroy(); } catch { /* ignore */ }
  const text = normalizeText(parts.join('\n\n'));
  if (!text) {
    return { ok: true, format: 'pdf', text: '', meta: { scanned: true, pages: total }, warnings: ['PDF 没有可提取的文字层（可能是扫描件/图片型 PDF）'] };
  }
  const warnings = [];
  if (chars < 60 && total >= 1) warnings.push('PDF 文字层内容很少，可能是扫描件或图文混排版');
  if (total > maxPages) warnings.push(`PDF 共 ${total} 页，本次只读了前 ${maxPages} 页`);
  return { ok: true, format: 'pdf', text, meta: { chars: text.length, pages: total, readPages: maxPages }, warnings };
}

// 把 PDF 若干页渲染成 JPEG 图片（dataURL），用于扫描件/图片型 PDF 走大模型识图
export async function renderPdfPages(bytes, opts = {}) {
  const pdfjs = await loadPdfjs();
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // pdf.js 会“占用”传入的 buffer，复制一份避免影响后续复用
  const doc = await pdfjs.getDocument({
    data: data.slice(),
    cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', isEvalSupported: false,
  }).promise;
  const total = doc.numPages || 0;
  const maxPages = Math.min(total, Math.max(1, opts.maxPages || 4));
  const targetW = Math.min(1600, Math.max(600, opts.width || 1240));
  const quality = opts.quality || 0.82;
  const pages = [];
  for (let i = 1; i <= maxPages; i++) {
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const scale = targetW / Math.max(1, base.width);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    const url = canvas.toDataURL('image/jpeg', quality);
    pages.push(url);
    // 释放画布内存
    canvas.width = 0; canvas.height = 0;
  }
  try { await doc.destroy(); } catch { /* ignore */ }
  return { pages, totalPages: total, renderedPages: pages.length };
}

// ===========================================================================
// 4) 统一入口
// ===========================================================================
export function detectOfficeKind(path, bytes) {
  const ext = String(path || '').toLowerCase().split('.').pop();
  if (ext === 'docx' || ext === 'docm') return 'docx';
  if (ext === 'xlsx' || ext === 'xlsm' || ext === 'xlsb' || ext === 'xls' || ext === 'ods') return 'xlsx';
  if (ext === 'pptx' || ext === 'pptm') return 'pptx';
  if (ext === 'doc' || ext === 'dot') return 'doc';
  if (ext === 'pdf') return 'pdf';
  // 按文件头猜
  if (bytes && bytes.length > 8) {
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return 'doc';
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      // zip：看内容里有 word/ ppt/ xl/
      const entries = Object.keys(unzipEntries(bytes));
      if (entries.some(n => n.startsWith('word/'))) return 'docx';
      if (entries.some(n => n.startsWith('ppt/'))) return 'pptx';
      if (entries.some(n => n.startsWith('xl/'))) return 'xlsx';
    }
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'pdf';
  }
  return '';
}

export const OFFICE_EXT_RE = /\.(docx|docm|doc|dot|xlsx|xlsm|xlsb|xls|ods|pptx|pptm|pdf)$/i;

export async function parseOfficeFile(path, input, opts = {}) {
  let bytes = bytesFromBase64MaybeDataUrl(input);
  if (!bytes || !bytes.length) return { ok: false, error: '文件为空或读取失败' };
  // pdf.js 解析时会转移（detach）传入的底层 ArrayBuffer；这里先复制一份，避免后续识图渲染/二次解析拿到的 buffer 失效
  bytes = bytes.slice();
  const kind = detectOfficeKind(path, bytes);
  try {
    if (kind === 'docx') return await parseDocx(bytes);
    if (kind === 'xlsx') return await parseXlsx(bytes, opts);
    if (kind === 'pptx') return parsePptx(bytes);
    if (kind === 'doc') {
      const text = parseDocLegacy(bytes);
      return { ok: true, format: 'doc', text, meta: { chars: text.length }, warnings: [] };
    }
    if (kind === 'pdf') return parsePdf(bytes);
    return { ok: false, error: '不支持的文件类型（仅支持 Word/Excel/PowerPoint/PDF）' };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
