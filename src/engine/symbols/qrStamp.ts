/**
 * Zero-dependency QR Code generator (Byte mode, Versions 1–6, EC Level M)
 * for vector title-block & sheet-link stamps.
 *
 * Implements ISO/IEC 18004: GF(256) Reed-Solomon error correction (poly 0x11d),
 * finder/separator/alignment/timing/dark-module placement, 8-mask penalty
 * evaluation, and BCH(15,5) format bits XOR 0x5412.
 */

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

// Capacity (data codewords, EC codewords per block, blocks) for Versions 1–6, EC Level M.
// All six versions at Level M use a single RS block except v5 (2 blocks) and v6 (4 blocks).
interface VersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  blockData: readonly number[];
  alignments: readonly number[];
}

const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, ecPerBlock: 10, blocks: 1, blockData: [16], alignments: [] },
  { version: 2, size: 25, dataCodewords: 28, ecPerBlock: 16, blocks: 1, blockData: [28], alignments: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecPerBlock: 26, blocks: 1, blockData: [44], alignments: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecPerBlock: 18, blocks: 2, blockData: [32, 32], alignments: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecPerBlock: 24, blocks: 2, blockData: [43, 43], alignments: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecPerBlock: 16, blocks: 4, blockData: [27, 27, 27, 27], alignments: [6, 34] },
];

// GF(256) exp/log tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j]! ^ poly[j]!) & 0xff;
      next[j + 1] = (next[j + 1]! ^ gfMul(poly[j]!, root)) & 0xff;
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: readonly number[], ecCount: number): number[] {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = (byte ^ rem[0]!) & 0xff;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      rem[j] = (rem[j]! ^ gfMul(gen[j + 1]!, factor)) & 0xff;
    }
  }
  return Array.from(rem);
}

function selectVersion(byteLength: number): VersionSpec {
  // Byte mode overhead: 4 mode bits + 8 length bits + 4 terminator bits => 2 bytes.
  const neededBytes = byteLength + 2;
  for (const spec of VERSION_SPECS) {
    if (neededBytes <= spec.dataCodewords) return spec;
  }
  throw new Error(
    `QR payload too long (${byteLength} UTF-8 bytes; maximum supported is ${VERSION_SPECS[VERSION_SPECS.length - 1]!.dataCodewords - 2} bytes).`,
  );
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): number[] {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  // Mode indicator 0100 (Byte mode), 8-bit char count for versions 1–9.
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  // Up to 4 terminator bits.
  const maxBits = spec.dataCodewords * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  // Pad to byte boundary.
  while (bits.length % 8 !== 0) bits.push(0);

  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]!;
    data.push(byte);
  }
  // Alternating pad bytes 0xEC, 0x11.
  const pads = [0xec, 0x11];
  let pi = 0;
  while (data.length < spec.dataCodewords) {
    data.push(pads[pi++ & 1]!);
  }

  // Split into RS blocks and interleave data + EC codewords.
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (const len of spec.blockData) {
    const blk = data.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, spec.ecPerBlock));
  }

  const out: number[] = [];
  const maxDataLen = Math.max(...spec.blockData);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]!);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      out.push(blk[i]!);
    }
  }
  return out;
}

function makeEmptyGrid(size: number): { modules: boolean[][]; reserved: boolean[][] } {
  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  return { modules, reserved };
}

function placeFinder(
  modules: boolean[][],
  reserved: boolean[][],
  top: number,
  left: number,
  size: number,
) {
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      const rr = top + r;
      const cc = left + c;
      if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
      const inBox = r >= 0 && r <= 6 && c >= 0 && c <= 6;
      const dark =
        inBox &&
        (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      modules[rr]![cc] = dark;
      reserved[rr]![cc] = true;
    }
  }
}

function placeAlignment(modules: boolean[][], reserved: boolean[][], cr: number, cc: number) {
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      const rr = cr + r;
      const cc2 = cc + c;
      const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
      modules[rr]![cc2] = dark;
      reserved[rr]![cc2] = true;
    }
  }
}

function formatBits(ecLevelM: number, maskId: number): number {
  // Error correction M = 0b00.
  const data = ((ecLevelM & 0b11) << 3) | (maskId & 0b111);
  let bits = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((bits >>> i) & 1) bits ^= poly << (i - 10);
  }
  return ((data << 10) | bits) ^ 0x5412;
}

function writeFormatInfo(modules: boolean[][], reserved: boolean[][], size: number, maskId: number) {
  const fmt = formatBits(0b00, maskId);
  const bit = (i: number) => Boolean((fmt >>> i) & 1);
  // Top-left copy.
  for (let i = 0; i <= 5; i++) {
    modules[8]![i] = bit(14 - i);
    reserved[8]![i] = true;
  }
  modules[8]![7] = bit(8);
  reserved[8]![7] = true;
  modules[8]![8] = bit(7);
  reserved[8]![8] = true;
  modules[7]![8] = bit(6);
  reserved[7]![8] = true;
  for (let i = 0; i <= 5; i++) {
    modules[5 - i]![8] = bit(5 - i);
    reserved[5 - i]![8] = true;
  }
  // Bottom-left and top-right copies.
  for (let i = 0; i <= 6; i++) {
    modules[size - 1 - i]![8] = bit(14 - i);
    reserved[size - 1 - i]![8] = true;
  }
  for (let i = 0; i <= 7; i++) {
    modules[8]![size - 8 + i] = bit(7 - i);
    reserved[8]![size - 8 + i] = true;
  }
}

function maskBit(maskId: number, r: number, c: number): boolean {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function computePenalty(modules: boolean[][], size: number): number {
  let score = 0;
  // Rule 1: runs of 5+ identical modules in rows and columns.
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r]![c] === modules[r]![c - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r]![c] === modules[r - 1]![c]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks of identical color.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r]![c];
      if (v === modules[r]![c + 1] && v === modules[r + 1]![c] && v === modules[r + 1]![c + 1]) {
        score += 3;
      }
    }
  }
  // Rule 4: dark ratio balance.
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r]![c]) dark++;
    }
  }
  const pct = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

/** Encode a non-empty UTF-8 string into a QR matrix (Versions 1–6, EC Level M). */
export function encodeQrMatrix(text: string): QrMatrix {
  if (!text || !text.trim()) {
    throw new Error("QR payload cannot be empty.");
  }
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  const codewords = buildCodewords(bytes, spec);
  const { size } = spec;

  const { modules: base, reserved } = makeEmptyGrid(size);
  placeFinder(base, reserved, 0, 0, size);
  placeFinder(base, reserved, 0, size - 7, size);
  placeFinder(base, reserved, size - 7, 0, size);

  // Timing patterns.
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    base[6]![i] = dark;
    reserved[6]![i] = true;
    base[i]![6] = dark;
    reserved[i]![6] = true;
  }

  // Alignment patterns (skipping finder corners).
  for (const r of spec.alignments) {
    for (const c of spec.alignments) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      placeAlignment(base, reserved, r, c);
    }
  }

  // Fixed dark module.
  base[size - 8]![8] = true;
  reserved[size - 8]![8] = true;

  // Reserve format info cells so data placement skips them.
  writeFormatInfo(base, reserved, size, 0);

  // Place data + EC bits in upward/downward zigzag 2-column bands.
  const dataBits: boolean[] = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) dataBits.push(Boolean((cw >>> i) & 1));
  }
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = right - dc;
        if (reserved[r]![c]) continue;
        base[r]![c] = bitIdx < dataBits.length ? dataBits[bitIdx++]! : false;
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 mask patterns and choose lowest penalty.
  let bestGrid = base;
  let bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    const grid = base.map((row) => row.slice());
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!reserved[r]![c] && maskBit(m, r, c)) {
          grid[r]![c] = !grid[r]![c];
        }
      }
    }
    writeFormatInfo(grid, reserved, size, m);
    const score = computePenalty(grid, size);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = grid;
    }
  }

  return { version: spec.version, size, modules: bestGrid };
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Build a crisp vector SVG QR Code stamp with optional title-block caption below. */
export function buildQrStampSvg(opts: {
  payload: string;
  caption?: string;
  fgColor?: string;
  bgColor?: string;
}): string {
  const matrix = encodeQrMatrix(opts.payload);
  const fg = opts.fgColor?.trim() || "#111827";
  const bg = opts.bgColor?.trim() || "#ffffff";
  const caption = opts.caption?.trim() ?? "";
  const quiet = 4;
  const modPx = 6;
  const qrPx = (matrix.size + quiet * 2) * modPx;
  const captionH = caption ? 28 : 0;
  const width = qrPx;
  const height = qrPx + captionH;

  let path = "";
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (matrix.modules[r]![c]) {
        const x = (c + quiet) * modPx;
        const y = (r + quiet) * modPx;
        path += `M${x},${y}h${modPx}v${modPx}h-${modPx}z`;
      }
    }
  }

  const captionEl = caption
    ? `<text x="${width / 2}" y="${qrPx + 14}" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="14" font-weight="600" fill="${escapeXml(fg)}">${escapeXml(caption)}</text>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges"><rect width="${width}" height="${height}" fill="${escapeXml(bg)}"/><path d="${path}" fill="${escapeXml(fg)}"/>${captionEl}</svg>`;
}

/** Build a `data:image/svg+xml` URL suitable for `ImageMarkup` and custom stamps. */
export function buildQrStampDataUrl(opts: {
  payload: string;
  caption?: string;
  fgColor?: string;
  bgColor?: string;
}): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildQrStampSvg(opts))}`;
}
