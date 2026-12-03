// 零依赖纯 JS QR Code 编码器（ISO/IEC 18004，Byte 模式，纠错等级 M，支持版本 1–10，最多 213 字节）。
// 供 Cloudflare Pages Functions 与 Node 直接生成内联矢量 SVG 二维码，不依赖任何第三方服务或原生库。

import { esc } from './util.js';

// 版本 1–10 在 EC Level M 下的码字参数：[ecPerBlock, blocksG1, dataG1, blocksG2, dataG2]
const VERSION_M = [
  null,
  [10, 1, 16, 0, 0],  // V1:  21x21, 16 bytes
  [16, 1, 28, 0, 0],  // V2:  25x25, 28 bytes
  [26, 1, 44, 0, 0],  // V3:  29x29, 44 bytes
  [18, 2, 32, 0, 0],  // V4:  33x33, 64 bytes
  [24, 2, 43, 0, 0],  // V5:  37x37, 86 bytes
  [16, 4, 27, 0, 0],  // V6:  41x41, 108 bytes
  [18, 4, 31, 0, 0],  // V7:  45x45, 124 bytes
  [22, 2, 38, 2, 39], // V8:  49x49, 154 bytes
  [22, 3, 36, 2, 37], // V9:  53x53, 182 bytes
  [26, 4, 43, 1, 44], // V10: 57x57, 216 bytes
];

const ALIGN_POS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// GF(256) 指数/对数表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11D）
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
for (let i = 0, v = 1; i < 255; i++) {
  GF_EXP[i] = v;
  GF_EXP[i + 255] = v;
  GF_LOG[v] = i;
  v <<= 1;
  if (v & 0x100) v ^= 0x11d;
}

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

const polyCache = new Map();
function rsGenerator(degree) {
  let g = polyCache.get(degree);
  if (g) return g;
  g = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(g.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= gfMul(g[j], root);
    }
    g = next;
  }
  polyCache.set(degree, g);
  return g;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function pickVersion(byteLen) {
  for (let v = 1; v < VERSION_M.length; v++) {
    const [, b1, d1, b2, d2] = VERSION_M[v];
    const capacity = b1 * d1 + b2 * d2;
    const headerBits = 4 + (v >= 10 ? 16 : 8);
    if (Math.ceil((headerBits + byteLen * 8) / 8) <= capacity) return v;
  }
  throw new RangeError(`QR payload too long (${byteLen} bytes, max 213)`);
}

function encodeCodewords(bytes, version) {
  const [ecLen, b1, d1, b2, d2] = VERSION_M[version];
  const dataCapacity = b1 * d1 + b2 * d2;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = dataCapacity * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(dataCapacity);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data[byteIdx++] = v;
  }
  for (let pad = 0; byteIdx < dataCapacity; pad++) {
    data[byteIdx++] = pad % 2 === 0 ? 0xec : 0x11;
  }

  // 分块计算 RS 纠错码并交织
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  const groups = [[b1, d1], [b2, d2]];
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const slice = data.subarray(offset, offset + size);
      offset += size;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, ecLen));
    }
  }

  const out = [];
  const maxDataLen = Math.max(d1, d2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < ecLen; i++) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return out;
}

function formatBits(mask) {
  // EC Level M = 0b00
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function penaltyScore(grid, size) {
  let score = 0;
  // Rule 1: 连续 >=5 个同色模块
  for (let r = 0; r < size; r++) {
    let runColor = grid[r * size];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      const v = grid[r * size + c];
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = grid[c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const v = grid[r * size + c];
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  // Rule 2: 2x2 同色块
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r * size + c];
      if (v === grid[r * size + c + 1] && v === grid[(r + 1) * size + c] && v === grid[(r + 1) * size + c + 1]) {
        score += 3;
      }
    }
  }
  // Rule 3: 1:1:3:1:1 伪定位符模式
  const matchFinder = (line) => {
    let hits = 0;
    for (let i = 0; i <= line.length - 11; i++) {
      const a = line[i] === 1 && line[i + 1] === 0 && line[i + 2] === 1 && line[i + 3] === 1
        && line[i + 4] === 1 && line[i + 5] === 0 && line[i + 6] === 1
        && line[i + 7] === 0 && line[i + 8] === 0 && line[i + 9] === 0 && line[i + 10] === 0;
      const b = line[i] === 0 && line[i + 1] === 0 && line[i + 2] === 0 && line[i + 3] === 0
        && line[i + 4] === 1 && line[i + 5] === 0 && line[i + 6] === 1 && line[i + 7] === 1
        && line[i + 8] === 1 && line[i + 9] === 0 && line[i + 10] === 1;
      if (a || b) hits++;
    }
    return hits * 40;
  };
  const colBuf = new Uint8Array(size);
  for (let r = 0; r < size; r++) score += matchFinder(grid.subarray(r * size, (r + 1) * size));
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colBuf[r] = grid[r * size + c];
    score += matchFinder(colBuf);
  }
  // Rule 4: 暗块占比偏离 50%
  let dark = 0;
  for (let i = 0; i < grid.length; i++) dark += grid[i];
  const pct = (dark * 100) / grid.length;
  const dev = Math.min(Math.floor(Math.abs(pct - 50) / 5), 10);
  score += dev * 10;
  return score;
}

/**
 * 将字符串编码为 QR 矩阵。
 * @returns {{ version: number, size: number, modules: Uint8Array }}
 */
export function encodeQr(text) {
  const bytes = new TextEncoder().encode(String(text));
  const version = pickVersion(bytes.length);
  const size = version * 4 + 17;
  const base = new Uint8Array(size * size);
  const isFunc = new Uint8Array(size * size);

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    const idx = r * size + c;
    base[idx] = dark ? 1 : 0;
    isFunc[idx] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dark = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
          && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(top + dr, left + dc, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const pos = ALIGN_POS[version];
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      const cr = pos[i];
      const cc = pos[j];
      if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Format info 占位 + Dark module
  for (let i = 0; i <= 8; i++) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, false);
  for (let i = 0; i < 7; i++) setFunc(size - 1 - i, 8, false);
  setFunc(size - 8, 8, true);

  // Version info（V7+）
  if (version >= 7) {
    const vb = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vb >>> i) & 1);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // 数据填充（右下起之字形）
  const codewords = encodeCodewords(bytes, version);
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        const idx = r * size + c;
        if (isFunc[idx]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        base[idx] = bit;
      }
    }
    upward = !upward;
  }

  // 评估全部 8 种掩码并择优
  const writeFormat = (grid, mask) => {
    const fb = formatBits(mask);
    // 左上
    const tl = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (let i = 0; i < 15; i++) {
      const bit = (fb >>> (14 - i)) & 1;
      grid[tl[i][0] * size + tl[i][1]] = bit;
    }
    // 左下（bit 14..8）+ 右上（bit 7..0）
    for (let i = 0; i < 7; i++) grid[(size - 1 - i) * size + 8] = (fb >>> (14 - i)) & 1;
    for (let i = 0; i < 8; i++) grid[8 * size + (size - 8 + i)] = (fb >>> (7 - i)) & 1;
  };

  let bestGrid = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.slice();
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const idx = r * size + c;
        if (!isFunc[idx] && maskBit(mask, r, c)) candidate[idx] ^= 1;
      }
    }
    writeFormat(candidate, mask);
    const score = penaltyScore(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return { version, size, modules: bestGrid };
}

/**
 * 生成带静区（quiet zone）的纯矢量 SVG 字符串，横向合并连续黑块以减小体积。
 */
export function renderQrSvg(text, { quiet = 4, fg = '#17171C', bg = '#FFFFFF', label = '名片二维码', className = 'qr-svg' } = {}) {
  const { size, modules } = encodeQr(text);
  const full = size + quiet * 2;
  const parts = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r * size + c]) { c++; continue; }
      const start = c;
      while (c < size && modules[r * size + c]) c++;
      const w = c - start;
      parts.push(`M${start + quiet} ${r + quiet}h${w}v1h-${w}Z`);
    }
  }
  return `<svg class="${esc(className)}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" role="img" aria-label="${esc(label)}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="${esc(bg)}"/><path fill="${esc(fg)}" d="${parts.join('')}"/></svg>`;
}
