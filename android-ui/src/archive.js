// 压缩包解压：支持 .rar（RAR4/RAR5，node-unrar-js WASM，按需加载）与 .zip（普通 zip 用 fflate，加密 zip 用 @zip.js/zip.js，支持 ZipCrypto 与 AES 密码）。
// 解压结果以 base64 返回（供 DevTools.writeBinary 写回工作区/项目目录），不在这里写盘。
// 安全与限额：拒绝 ../ 越界路径、单文件 ≤ 8MB（写入上限）、总量 ≤ 96MB、条目 ≤ 300。

const MAX_ENTRIES = 300;
const MAX_SINGLE_BYTES = 8 * 1024 * 1024 - 1024;
const MAX_TOTAL_BYTES = 96 * 1024 * 1024;

export function base64ToBytes(b64) {
  const bin = atob(String(b64 || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function detectArchiveFormat(bytes) {
  if (!bytes || bytes.length < 4) return '';
  if (bytes[0] === 0x50 && bytes[1] === 0x4B && (bytes[2] === 3 || bytes[2] === 5 || bytes[2] === 7)) return 'zip';
  if (bytes.length >= 7 && bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21 && bytes[4] === 0x1A && bytes[5] === 0x07) return 'rar';
  if (bytes.length >= 6 && bytes[0] === 0x37 && bytes[1] === 0x7A && bytes[2] === 0xBC && bytes[3] === 0xAF && bytes[4] === 0x27 && bytes[5] === 0x1C) return '7z';
  return '';
}

export function safeRelName(raw) {
  let n = String(raw || '').replace(/\\/g, '/').trim();
  n = n.replace(/^\.?\/+/, '');
  const parts = [];
  for (const seg of n.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return '';
    parts.push(seg);
  }
  return parts.join('/');
}

async function extractZipWithZipJs(bytes, password) {
  const { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } = await import('@zip.js/zip.js');
  const reader = new ZipReader(new Uint8ArrayReader(bytes), password ? { password } : undefined);
  try {
    const list = await reader.getEntries();
    const entries = [];
    for (const e of list) {
      const nm = e.filename || '';
      const isDir = Boolean(e.directory) || /\/$/.test(nm);
      if (isDir) { entries.push({ name: nm, dir: true, bytes: null }); continue; }
      if (e.encrypted && !password) {
        throw new Error('这个压缩包有密码保护，请先向用户确认解压密码，再带上 password 重新解压');
      }
      let data;
      try {
        data = await e.getData(new Uint8ArrayWriter());
      } catch (err) {
        if (e.encrypted) throw new Error('解压密码不正确，或加密压缩包已损坏');
        throw err;
      }
      entries.push({ name: nm, dir: false, bytes: data instanceof Uint8Array ? data : new Uint8Array(data || []) });
    }
    return entries;
  } finally {
    try { await reader.close(); } catch { /* ignore */ }
  }
}

async function extractZip(bytes, password) {
  // 带密码的 zip 直接交给 zip.js（支持 ZipCrypto / AES 加密）
  if (password) return extractZipWithZipJs(bytes, password);
  try {
    const { unzipSync } = await import('fflate');
    const map = unzipSync(bytes);
    const entries = [];
    for (const [rawName, data] of Object.entries(map)) {
      let nm = rawName;
      // Windows 打包的 zip 可能用 GBK 文件名：UTF-8 解码失败会出现 U+FFFD，用 GBK 重解
      if (nm.includes('\uFFFD')) {
        try {
          const raw = Uint8Array.from(nm, ch => ch.charCodeAt(0) & 0xff);
          nm = new TextDecoder('gbk').decode(raw);
        } catch { /* keep */ }
      }
      const isDir = /\/$/.test(rawName);
      entries.push({ name: nm, dir: isDir, bytes: isDir ? null : data });
    }
    return entries;
  } catch (err) {
    // 无密码读不了（多半是加密 zip）：交给 zip.js 识别并给出明确提示
    try {
      return await extractZipWithZipJs(bytes, '');
    } catch (zipErr) {
      throw zipErr instanceof Error && /密码保护|密码不正确/.test(zipErr.message) ? zipErr : err;
    }
  }
}

let rarKitPromise = null;
async function getRarKit() {
  if (!rarKitPromise) {
    rarKitPromise = (async () => {
      const mod = await import('node-unrar-js/esm/index.esm.js');
      const wasmMod = await import('node-unrar-js/esm/js/unrar.wasm?url');
      const wasmUrl = wasmMod.default || wasmMod;
      const wasmBinary = await (await fetch(wasmUrl)).arrayBuffer();
      return { createExtractorFromData: mod.createExtractorFromData, wasmBinary };
    })();
  }
  return rarKitPromise;
}

function toU8(v) {
  if (!v) return null;
  if (v instanceof Uint8Array) return v;
  if (v.buffer instanceof ArrayBuffer) return new Uint8Array(v.buffer, v.byteOffset || 0, v.byteLength);
  if (Array.isArray(v)) return Uint8Array.from(v);
  if (typeof v === 'string') {
    const u = new Uint8Array(v.length);
    for (let i = 0; i < v.length; i++) u[i] = v.charCodeAt(i) & 255;
    return u;
  }
  return new Uint8Array(v);
}

async function extractRar(bytes, password) {
  const kit = await getRarKit();
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const mk = () => kit.createExtractorFromData({ wasmBinary: kit.wasmBinary, data: ab.slice(0), password: password || '' });
  const lister = await mk();
  const list = lister.getFileList();
  const headers = [...list.fileHeaders];
  const entries = headers.map(h => ({
    name: h.name || '',
    dir: Boolean(h.flags && h.flags.directory),
    bytes: null
  }));
  const need = entries.filter(e => !e.dir).map(e => e.name);
  if (need.length) {
    const ex = await mk();
    const res = ex.extract({ files: need });
    const byName = new Map(entries.map(e => [e.name, e]));
    for (const f of res.files) {
      const nm = (f.fileHeader && f.fileHeader.name) || '';
      const target = byName.get(nm);
      if (target && f.extraction) target.bytes = toU8(f.extraction);
    }
  }
  return entries;
}

/**
 * 解压压缩包（bytes 输入），返回过滤后的条目（base64）。
 * @param {Uint8Array} bytes
 * @param {string} name 原文件名（用于报错提示）
 * @param {{password?:string}} [opts]
 */
export async function extractArchiveBytes(bytes, name, opts = {}) {
  const fmt = detectArchiveFormat(bytes);
  if (!fmt) {
    if (/\.7z$/i.test(String(name || ''))) throw new Error('暂不支持 .7z 压缩包，请先在电脑上转成 .zip 或 .rar，或解压后直接放进项目');
    throw new Error('不是受支持的压缩包（仅支持 .rar / .zip）');
  }
  const raw = fmt === 'zip' ? await extractZip(bytes, opts.password || '') : await extractRar(bytes, opts.password || '');
  const entries = [];
  const skipped = [];
  let total = 0;
  for (const e of raw) {
    if (entries.length + skipped.length >= MAX_ENTRIES) {
      skipped.push({ name: e.name, reason: `条目过多（上限 ${MAX_ENTRIES}）` });
      continue;
    }
    const rel = safeRelName(e.name);
    if (!rel) {
      skipped.push({ name: e.name, reason: '路径不合法（含 ..）' });
      continue;
    }
    if (e.dir) { entries.push({ name: rel, dir: true, bytes: 0, base64: '' }); continue; }
    const data = e.bytes;
    if (!data || !data.length) {
      skipped.push({ name: rel, reason: '空文件' });
      continue;
    }
    if (data.length > MAX_SINGLE_BYTES) {
      skipped.push({ name: rel, reason: `单文件过大（${(data.length / 1048576).toFixed(1)}MB，单文件上限约 8MB）` });
      continue;
    }
    if (total + data.length > MAX_TOTAL_BYTES) {
      skipped.push({ name: rel, reason: '压缩包总解压体积超限（96MB）' });
      continue;
    }
    total += data.length;
    entries.push({ name: rel, dir: false, bytes: data.length, base64: bytesToBase64(data) });
  }
  return { format: fmt, entries, skipped, totalBytes: total };
}

/** 供 Agent 工具使用：入参 base64，出参带 base64 的条目。 */
export async function extractArchiveBase64(base64, name, opts = {}) {
  const bytes = base64ToBytes(base64);
  return extractArchiveBytes(bytes, name, opts);
}
