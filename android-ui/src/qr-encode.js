// Self-contained ISO/IEC 18004 QR Code Matrix Encoder (Byte mode UTF-8, Versions 1..20, ECC L & M)

// Total data codewords and ECC codewords per block for ECC Level L (0) and M (1), Versions 1..20
// Format per version: [totalDataBytes, ecBytesPerBlock, numBlocksGroup1, dataPerBlockG1, numBlocksGroup2, dataPerBlockG2]
const VERSION_TABLE_L = [
  null,
  [19, 7, 1, 19, 0, 0],     // v1
  [34, 10, 1, 34, 0, 0],    // v2
  [55, 15, 1, 55, 0, 0],    // v3
  [80, 20, 1, 80, 0, 0],    // v4
  [108, 26, 1, 108, 0, 0],  // v5
  [136, 18, 2, 68, 0, 0],   // v6
  [156, 20, 2, 78, 0, 0],   // v7
  [194, 24, 2, 97, 0, 0],   // v8
  [232, 30, 2, 116, 0, 0],  // v9
  [274, 18, 2, 68, 2, 69],  // v10
  [324, 20, 4, 81, 0, 0],   // v11
  [370, 24, 2, 92, 2, 93],  // v12
  [428, 26, 4, 107, 0, 0],  // v13
  [461, 30, 3, 115, 1, 116],// v14
  [523, 22, 5, 87, 1, 88],  // v15
  [589, 24, 5, 98, 1, 99],  // v16
  [647, 28, 1, 107, 5, 108],// v17
  [721, 30, 5, 120, 1, 121],// v18
  [795, 28, 3, 113, 4, 114],// v19
  [861, 28, 3, 107, 5, 108] // v20
];

const VERSION_TABLE_M = [
  null,
  [16, 10, 1, 16, 0, 0],    // v1
  [28, 16, 1, 28, 0, 0],    // v2
  [44, 26, 1, 44, 0, 0],    // v3
  [64, 18, 2, 32, 0, 0],    // v4
  [86, 24, 2, 43, 0, 0],    // v5
  [108, 16, 4, 27, 0, 0],   // v6
  [124, 18, 4, 31, 0, 0],   // v7
  [154, 22, 2, 38, 2, 39],  // v8
  [182, 22, 3, 36, 2, 37],  // v9
  [216, 26, 4, 43, 1, 44],  // v10
  [254, 30, 1, 50, 4, 51],  // v11
  [290, 22, 6, 36, 2, 37],  // v12
  [334, 22, 8, 37, 1, 38],  // v13
  [365, 24, 4, 40, 5, 41],  // v14
  [415, 24, 5, 41, 5, 42],  // v15
  [453, 28, 7, 45, 3, 46],  // v16
  [507, 28, 10, 46, 1, 47], // v17
  [563, 26, 9, 43, 4, 44],  // v18
  [627, 26, 3, 44, 11, 45], // v19
  [669, 26, 3, 41, 13, 42]  // v20
];

const ALIGNMENT_CENTERS = [
  null,
  [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66],
  [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78],
  [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90]
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly.subarray(1); // omit leading 1
}

function rsRemainder(data, degree) {
  const gen = rsGeneratorPoly(degree);
  const rem = new Uint8Array(degree);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[degree - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < degree; j++) rem[j] ^= gfMul(gen[j], factor);
    }
  }
  return rem;
}

function appendBits(bitArr, val, len) {
  for (let i = len - 1; i >= 0; i--) bitArr.push((val >>> i) & 1);
}

function pickVersion(byteLen, level) {
  const table = level === 'L' ? VERSION_TABLE_L : VERSION_TABLE_M;
  for (let v = 1; v <= 20; v++) {
    const countBits = v <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= table[v][0] * 8) return v;
  }
  return -1;
}

export function encodeQrMatrix(text, preferredLevel = 'M') {
  const bytes = new TextEncoder().encode(String(text || ''));
  let level = preferredLevel;
  let version = pickVersion(bytes.length, level);
  if (version === -1 && level !== 'L') {
    level = 'L';
    version = pickVersion(bytes.length, 'L');
  }
  if (version === -1) {
    throw new Error('单张二维码文本超长，请开启分片二维码流模式');
  }

  const spec = (level === 'L' ? VERSION_TABLE_L : VERSION_TABLE_M)[version];
  const [totalDataBytes, ecBytes, g1Blocks, g1Data, g2Blocks, g2Data] = spec;

  const bits = [];
  appendBits(bits, 0b0100, 4); // Byte mode
  appendBits(bits, bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) appendBits(bits, b, 8);

  const capacityBits = totalDataBytes * 8;
  appendBits(bits, 0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(totalDataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let w = 0;
    for (let b = 0; b < 8; b++) w = (w << 1) | bits[i * 8 + b];
    dataWords[i] = w;
  }
  const pads = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < totalDataBytes; i++, p ^= 1) {
    dataWords[i] = pads[p];
  }

  // Split into blocks & compute ECC
  const blocks = [];
  const eccBlocks = [];
  let offset = 0;
  for (let i = 0; i < g1Blocks; i++) {
    const slice = dataWords.subarray(offset, offset + g1Data);
    offset += g1Data;
    blocks.push(slice);
    eccBlocks.push(rsRemainder(slice, ecBytes));
  }
  for (let i = 0; i < g2Blocks; i++) {
    const slice = dataWords.subarray(offset, offset + g2Data);
    offset += g2Data;
    blocks.push(slice);
    eccBlocks.push(rsRemainder(slice, ecBytes));
  }

  const codewords = [];
  const maxBlockLen = Math.max(g1Data, g2Data);
  for (let i = 0; i < maxBlockLen; i++) {
    for (const blk of blocks) if (i < blk.length) codewords.push(blk[i]);
  }
  for (let i = 0; i < ecBytes; i++) {
    for (const eblk of eccBlocks) codewords.push(eblk[i]);
  }

  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y][x] = dark ? 1 : 0;
    isFunc[y][x] = 1;
  };

  const drawFinder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFunc(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
  };

  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  for (let i = 0; i < size; i++) {
    if (!isFunc[6][i]) setFunc(i, 6, i % 2 === 0);
    if (!isFunc[i][6]) setFunc(6, i, i % 2 === 0);
  }

  const centers = ALIGNMENT_CENTERS[version];
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) continue;
      const cx = centers[i], cy = centers[j];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunc(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // Reserve format bits & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      if (!isFunc[8][i]) setFunc(i, 8, false);
      if (!isFunc[i][8]) setFunc(8, i, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(size - 1 - i, 8, false);
    if (i < 7) setFunc(8, size - 1 - i, false);
  }
  setFunc(8, size - 8, true);

  // Version bits for version >= 7
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const vBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Zigzag data placement
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunc[y][x] && bitIdx < totalBits) {
          const byte = codewords[bitIdx >>> 3];
          const bit = (byte >>> (7 - (bitIdx & 7))) & 1;
          modules[y][x] = bit;
          bitIdx++;
        }
      }
    }
  }

  const drawFormatBits = (grid, mask) => {
    const ecFormat = level === 'L' ? 0b01 : 0b00; // L=01, M=00
    const data = (ecFormat << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits15 = ((data << 10) | rem) ^ 0x5412;
    const bit = i => ((bits15 >>> i) & 1);

    for (let i = 0; i <= 5; i++) grid[i][8] = bit(i);
    grid[7][8] = bit(6);
    grid[8][8] = bit(7);
    grid[8][7] = bit(8);
    for (let i = 9; i < 15; i++) grid[8][14 - i] = bit(i);

    for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = bit(i);
    for (let i = 8; i < 15; i++) grid[size - 15 + i][8] = bit(i);
    grid[size - 8][8] = 1;
  };

  const maskFn = (mask, x, y) => {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
      case 5: return ((x * y) % 2 + (x * y) % 3) === 0;
      case 6: return (((x * y) % 2 + (x * y) % 3) % 2) === 0;
      default: return (((x + y) % 2 + (x * y) % 3) % 2) === 0;
    }
  };

  const scoreGrid = g => {
    let penalty = 0;
    // Rule 1: runs
    for (let y = 0; y < size; y++) {
      let runColor = g[y][0], runLen = 1;
      for (let x = 1; x < size; x++) {
        if (g[y][x] === runColor) {
          runLen++;
          if (runLen === 5) penalty += 3;
          else if (runLen > 5) penalty += 1;
        } else { runColor = g[y][x]; runLen = 1; }
      }
    }
    for (let x = 0; x < size; x++) {
      let runColor = g[0][x], runLen = 1;
      for (let y = 1; y < size; y++) {
        if (g[y][x] === runColor) {
          runLen++;
          if (runLen === 5) penalty += 3;
          else if (runLen > 5) penalty += 1;
        } else { runColor = g[y][x]; runLen = 1; }
      }
    }
    // Rule 2: 2x2 blocks
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const c = g[y][x];
        if (c === g[y][x + 1] && c === g[y + 1][x] && c === g[y + 1][x + 1]) penalty += 3;
      }
    }
    return penalty;
  };

  let bestGrid = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map(row => new Uint8Array(row));
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!isFunc[y][x] && maskFn(mask, x, y)) candidate[y][x] ^= 1;
      }
    }
    drawFormatBits(candidate, mask);
    const s = scoreGrid(candidate);
    if (s < bestScore) { bestScore = s; bestGrid = candidate; }
  }

  return { size, version, level, modules: bestGrid };
}

export function splitTextForQrStream(text, maxBytesPerChunk = 340) {
  const raw = String(text || '');
  const encoder = new TextEncoder();
  if (encoder.encode(raw).length <= 580) return [raw];

  const chunks = [];
  let current = '';
  let currentBytes = 0;
  for (const ch of raw) {
    const bLen = encoder.encode(ch).length;
    if (currentBytes + bLen > maxBytesPerChunk && current) {
      chunks.push(current);
      current = ch;
      currentBytes = bLen;
    } else {
      current += ch;
      currentBytes += bLen;
    }
  }
  if (current) chunks.push(current);
  const total = chunks.length;
  return chunks.map((part, idx) => `[${idx + 1}/${total}]\n${part}`);
}

export function renderQrToCanvas(canvas, matrixObj, { theme = 'light', pixelSize = 560 } = {}) {
  const { size, modules } = matrixObj;
  const quiet = 4;
  const totalCells = size + quiet * 2;
  const cell = Math.max(4, Math.floor(pixelSize / totalCells));
  const dim = totalCells * cell;
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');

  if (theme === 'obsidian') {
    ctx.fillStyle = '#0e1019';
    ctx.fillRect(0, 0, dim, dim);
    const grad = ctx.createLinearGradient(0, 0, dim, dim);
    grad.addColorStop(0, '#fff2df');
    grad.addColorStop(0.55, '#ffc896');
    grad.addColorStop(1, '#f38264');
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = '#0d0f18';
  }

  const r = Math.max(1, cell * 0.24);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!modules[y][x]) continue;
      const px = (x + quiet) * cell;
      const py = (y + quiet) * cell;
      if (ctx.roundRect) {
        ctx.beginPath();
        ctx.roundRect(px, py, cell, cell, r * 0.55);
        ctx.fill();
      } else {
        ctx.fillRect(px, py, cell, cell);
      }
    }
  }
}
