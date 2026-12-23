/**
 * Zero-dependency pure-TS QR Code encoder (ISO/IEC 18004, Byte mode, ECC Level L,
 * Versions 1–10, up to 271 UTF-8 bytes) for Huddle / Plan Room invite cards.
 *
 * Only exports production-wired helpers (`encodeQrMatrix`, `qrToSvgPath`).
 */

export interface QrMatrix {
  size: number;
  modules: boolean[];
}

interface VersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: readonly number[]; // data codewords per block
  align: readonly number[];
  remBits: number;
}

const VERSIONS: readonly VersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecPerBlock: 7, blocks: [19], align: [], remBits: 0 },
  { version: 2, size: 25, dataCodewords: 34, ecPerBlock: 10, blocks: [34], align: [6, 18], remBits: 7 },
  { version: 3, size: 29, dataCodewords: 55, ecPerBlock: 15, blocks: [55], align: [6, 22], remBits: 7 },
  { version: 4, size: 33, dataCodewords: 80, ecPerBlock: 20, blocks: [80], align: [6, 26], remBits: 7 },
  { version: 5, size: 37, dataCodewords: 108, ecPerBlock: 26, blocks: [108], align: [6, 30], remBits: 7 },
  { version: 6, size: 41, dataCodewords: 136, ecPerBlock: 18, blocks: [68, 68], align: [6, 34], remBits: 7 },
  { version: 7, size: 45, dataCodewords: 156, ecPerBlock: 20, blocks: [78, 78], align: [6, 22, 38], remBits: 0 },
  { version: 8, size: 49, dataCodewords: 194, ecPerBlock: 24, blocks: [97, 97], align: [6, 24, 42], remBits: 0 },
  { version: 9, size: 53, dataCodewords: 232, ecPerBlock: 30, blocks: [116, 116], align: [6, 26, 46], remBits: 0 },
  { version: 10, size: 57, dataCodewords: 274, ecPerBlock: 18, blocks: [68, 68, 69, 69], align: [6, 28, 50], remBits: 0 },
];

// GF(256) log/exp tables with primitive polynomial 0x11D.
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
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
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

function rsEncode(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ res[0]!;
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      res[j] = (res[j]! ^ gfMul(gen[j + 1]!, factor)) & 0xff;
    }
  }
  return res;
}

function pushBits(bits: number[], value: number, count: number): void {
  for (let i = count - 1; i >= 0; i--) {
    bits.push((value >>> i) & 1);
  }
}

function selectVersion(byteLen: number): VersionSpec | null {
  for (const spec of VERSIONS) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const totalBits = 4 + countBits + byteLen * 8;
    if (totalBits <= spec.dataCodewords * 8) return spec;
  }
  return null;
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const countBits = spec.version <= 9 ? 8 : 16;
  pushBits(bits, 0b0100, 4); // Byte mode
  pushBits(bits, bytes.length, countBits);
  for (let i = 0; i < bytes.length; i++) pushBits(bits, bytes[i]!, 8);

  const capacityBits = spec.dataCodewords * 8;
  const term = Math.min(4, capacityBits - bits.length);
  pushBits(bits, 0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j]!;
    data[i] = b;
  }
  let padIdx = bits.length / 8;
  let padToggle = 0;
  while (padIdx < spec.dataCodewords) {
    data[padIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const len of spec.blocks) {
    const blk = data.slice(offset, offset + len);
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, spec.ecPerBlock));
    offset += len;
  }

  const maxDataLen = Math.max(...spec.blocks);
  const out: number[] = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]!);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) out.push(blk[i]!);
  }
  return new Uint8Array(out);
}

function formatBits(mask: number): number {
  // ECC Level L = 0b01
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let i = 0; i < 5; i++) {
    if (rem & (1 << (14 - i))) rem ^= 0x537 << (4 - i);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version: number): number {
  let rem = version << 12;
  for (let i = 0; i < 6; i++) {
    if (rem & (1 << (17 - i))) rem ^= 0x1f25 << (5 - i);
  }
  return (version << 12) | rem;
}

function maskMatches(mask: number, r: number, c: number): boolean {
  switch (mask) {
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

function buildBaseMatrix(spec: VersionSpec): { modules: boolean[]; isFunc: boolean[] } {
  const n = spec.size;
  const modules = new Array<boolean>(n * n).fill(false);
  const isFunc = new Array<boolean>(n * n).fill(false);

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    modules[r * n + c] = dark;
    isFunc[r * n + c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const inBox = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
        const onBorder = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const inCenter = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        setFunc(top + dy, left + dx, inBox && (onBorder || inCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const pts = spec.align;
  for (let i = 0; i < pts.length; i++) {
    for (let j = 0; j < pts.length; j++) {
      const cy = pts[i]!;
      const cx = pts[j]!;
      if (isFunc[cy * n + cx]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFunc(cy + dy, cx + dx, dist !== 1);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8 * n + i]) setFunc(8, i, false);
    if (!isFunc[i * n + 8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, n - 1 - i, false);
    if (i < 7) setFunc(n - 1 - i, 8, false);
  }
  setFunc(n - 8, 8, true);

  // Reserve version info for v >= 7
  if (spec.version >= 7) {
    const vb = versionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vb >>> i) & 1) === 1;
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(b, a, bit);
      setFunc(a, b, bit);
    }
  }

  return { modules, isFunc };
}

function writeFormat(modules: boolean[], n: number, mask: number): void {
  const bits = formatBits(mask);
  for (let i = 0; i <= 5; i++) modules[8 * n + i] = ((bits >>> i) & 1) === 1;
  modules[8 * n + 7] = ((bits >>> 6) & 1) === 1;
  modules[8 * n + 8] = ((bits >>> 7) & 1) === 1;
  modules[7 * n + 8] = ((bits >>> 8) & 1) === 1;
  for (let i = 9; i < 15; i++) modules[(14 - i) * n + 8] = ((bits >>> i) & 1) === 1;

  for (let i = 0; i < 8; i++) modules[8 * n + (n - 1 - i)] = ((bits >>> i) & 1) === 1;
  for (let i = 8; i < 15; i++) modules[(n - 15 + i) * n + 8] = ((bits >>> i) & 1) === 1;
}

function penaltyScore(modules: boolean[], n: number): number {
  let score = 0;
  // Rule 1: runs of >=5
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (modules[r * n + c] === modules[r * n + c - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (modules[r * n + c] === modules[(r - 1) * n + c]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r * n + c];
      if (
        v === modules[r * n + c + 1] &&
        v === modules[(r + 1) * n + c] &&
        v === modules[(r + 1) * n + c + 1]
      ) {
        score += 3;
      }
    }
  }
  // Rule 4: dark ratio
  let dark = 0;
  for (let i = 0; i < modules.length; i++) if (modules[i]) dark++;
  const pct = (dark * 100) / modules.length;
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

/**
 * Encode a UTF-8 string into a QR Code matrix (ECC Level L, Versions 1–10).
 * Returns `null` when the payload exceeds Version 10 capacity (~271 UTF-8 bytes).
 */
export function encodeQrMatrix(text: string): QrMatrix | null {
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  if (!spec) return null;

  const codewords = buildCodewords(bytes, spec);
  const { modules: base, isFunc } = buildBaseMatrix(spec);
  const n = spec.size;

  // Place data bits in upward/downward zig-zag columns.
  let bitIdx = 0;
  const totalDataBits = codewords.length * 8;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        const idx = r * n + c;
        if (isFunc[idx]) continue;
        let dark = false;
        if (bitIdx < totalDataBits) {
          const byte = codewords[bitIdx >>> 3]!;
          dark = ((byte >>> (7 - (bitIdx & 7))) & 1) === 1;
        }
        bitIdx++;
        base[idx] = dark;
      }
    }
    upward = !upward;
  }

  let bestModules = base;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.slice();
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const idx = r * n + c;
        if (!isFunc[idx] && maskMatches(mask, r, c)) candidate[idx] = !candidate[idx];
      }
    }
    writeFormat(candidate, n, mask);
    const sc = penaltyScore(candidate, n);
    if (sc < bestScore) {
      bestScore = sc;
      bestModules = candidate;
    }
  }

  return { size: n, modules: bestModules };
}

/** Convert a QR matrix to a single compact SVG `<path>` `d` attribute. */
export function qrToSvgPath(matrix: QrMatrix): string {
  const { size, modules } = matrix;
  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r * size + c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < size && modules[r * size + c]) c++;
      parts.push(`M${start},${r}h${c - start}v1h-${c - start}z`);
    }
  }
  return parts.join("");
}

const SENSITIVE_QR_PARAM_RX = /^(password|pass|pwd|token|secret|key|auth|apikey|api_key)$/i;
const SENSITIVE_QR_VALUE_RX = /\b(?:ams|amw|adm)_[A-Za-z0-9_-]{4,}/i;

/**
 * Guard against embedding credentials, session tokens, or API keys in QR invite URLs
 * (parity with Sequence 0.9.40 `validateQrInviteUrl`).
 */
export function validateQrInviteUrl(url: string): { ok: true } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return { ok: false, reason: "Invalid invite URL." };
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== "https:" && proto !== "http:" && proto !== "amalgative:" && proto !== "amalgative-redline:") {
    return { ok: false, reason: `Unsupported invite URL scheme: ${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "Invite URL must not embed credentials." };
  }
  for (const [k, v] of parsed.searchParams.entries()) {
    if (SENSITIVE_QR_PARAM_RX.test(k)) {
      return { ok: false, reason: `Invite URL must not include sensitive parameter "${k}".` };
    }
    if (SENSITIVE_QR_VALUE_RX.test(v)) {
      return { ok: false, reason: `Invite URL must not include session/API tokens.` };
    }
  }
  const hash = parsed.hash.replace(/^#/, "");
  if (hash) {
    const hashParams = new URLSearchParams(hash);
    for (const [k, v] of hashParams.entries()) {
      if (SENSITIVE_QR_PARAM_RX.test(k) || SENSITIVE_QR_VALUE_RX.test(v)) {
        return { ok: false, reason: "Invite URL fragment must not include credentials or tokens." };
      }
    }
    if (SENSITIVE_QR_VALUE_RX.test(hash)) {
      return { ok: false, reason: "Invite URL fragment must not include session/API tokens." };
    }
  }
  return { ok: true };
}
