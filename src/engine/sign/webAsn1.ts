/**
 * Pure-TypeScript DER / PEM / X.509 primitives using WebCrypto (`SubtleCrypto`).
 * Zero external dependencies — works in both browser builds and Node unit tests.
 */

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function asArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const d = await globalThis.crypto.subtle.digest("SHA-256", asArrayBuffer(bytes));
  return new Uint8Array(d);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return bytesToHex(await sha256(bytes));
}

function encodeLen(len: number): Uint8Array {
  if (len < 0x80) return Uint8Array.of(len);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

export function derTag(tag: number, content: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(tag), encodeLen(content.length), content);
}

export function derSeq(...items: readonly Uint8Array[]): Uint8Array {
  return derTag(0x30, concatBytes(...items));
}

/** X.690 canonical DER SET: elements sorted lexicographically by encoded octets. */
export function derSet(...items: readonly Uint8Array[]): Uint8Array {
  const sorted = [...items].sort((a, b) => {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  });
  return derTag(0x31, concatBytes(...sorted));
}

export function derInt(value: number | bigint): Uint8Array {
  let n = typeof value === "bigint" ? value : BigInt(value);
  if (n === 0n) return derTag(0x02, Uint8Array.of(0));
  if (n > 0n) {
    const out: number[] = [];
    while (n > 0n) {
      out.unshift(Number(n & 0xffn));
      n >>= 8n;
    }
    if (out[0] & 0x80) out.unshift(0);
    return derTag(0x02, Uint8Array.from(out));
  }
  // Negative two's complement
  const out: number[] = [];
  let cur = n;
  while (cur < -1n || out.length === 0 || (out[0] & 0x80) === 0) {
    out.unshift(Number(cur & 0xffn));
    cur >>= 8n;
  }
  return derTag(0x02, Uint8Array.from(out));
}

export function derUnsignedInt(magnitude: Uint8Array): Uint8Array {
  let i = 0;
  while (i < magnitude.length - 1 && magnitude[i] === 0) i++;
  const trimmed = magnitude.subarray(i);
  const content = (trimmed[0] & 0x80) !== 0 ? concatBytes(Uint8Array.of(0), trimmed) : trimmed;
  return derTag(0x02, content);
}

export function derOctetString(bytes: Uint8Array): Uint8Array {
  return derTag(0x04, bytes);
}

export function derBitString(bytes: Uint8Array, unusedBits = 0): Uint8Array {
  return derTag(0x03, concatBytes(Uint8Array.of(unusedBits), bytes));
}

export function derNull(): Uint8Array {
  return Uint8Array.of(0x05, 0x00);
}

export function derOid(oid: string): Uint8Array {
  const parts = oid.split(".").map((s) => Number(s));
  if (parts.length < 2 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
    throw new Error(`Invalid OID: ${oid}`);
  }
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    const stack = [v & 0x7f];
    v >>>= 7;
    while (v > 0) {
      stack.unshift((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(...stack);
  }
  return derTag(0x06, Uint8Array.from(out));
}

export function derUtf8(text: string): Uint8Array {
  return derTag(0x0c, new TextEncoder().encode(text));
}

export function derPrintable(text: string): Uint8Array {
  return derTag(0x13, new TextEncoder().encode(text));
}

export function derIa5(text: string): Uint8Array {
  return derTag(0x16, new TextEncoder().encode(text));
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function derUtcTime(d: Date): Uint8Array {
  const yy = pad2(d.getUTCFullYear() % 100);
  const mm = pad2(d.getUTCMonth() + 1);
  const dd = pad2(d.getUTCDate());
  const hh = pad2(d.getUTCHours());
  const min = pad2(d.getUTCMinutes());
  const sec = pad2(d.getUTCSeconds());
  return derTag(0x17, new TextEncoder().encode(`${yy}${mm}${dd}${hh}${min}${sec}Z`));
}

export function derX509Time(d: Date): Uint8Array {
  const year = d.getUTCFullYear();
  if (year >= 1950 && year <= 2049) return derUtcTime(d);
  const str = `${year}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
  return derTag(0x18, new TextEncoder().encode(str));
}

export function derExplicit(tagNum: number, inner: Uint8Array): Uint8Array {
  return derTag(0xa0 | (tagNum & 0x1f), inner);
}

export function derImplicitSeq(tagNum: number, ...items: readonly Uint8Array[]): Uint8Array {
  return derTag(0xa0 | (tagNum & 0x1f), concatBytes(...items));
}

export interface DerNode {
  tag: number;
  constructed: boolean;
  start: number;
  contentStart: number;
  end: number;
  raw: Uint8Array;
  content: Uint8Array;
  children: DerNode[];
}

export function parseDerNode(bytes: Uint8Array, offset = 0): DerNode {
  if (offset >= bytes.length) throw new Error("Unexpected end of DER input");
  const start = offset;
  const tag = bytes[offset++];
  const constructed = (tag & 0x20) !== 0;
  if ((tag & 0x1f) === 0x1f) {
    throw new Error("High-tag-number DER form is not supported");
  }
  if (offset >= bytes.length) throw new Error("Truncated DER length");
  const lenByte = bytes[offset++];
  let len = 0;
  if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    const count = lenByte & 0x7f;
    if (count === 0) throw new Error("Indefinite-length BER encoding is not supported");
    if (count > 4 || offset + count > bytes.length) throw new Error("Invalid DER length");
    for (let i = 0; i < count; i++) {
      len = (len << 8) | bytes[offset++];
    }
  }
  const contentStart = offset;
  const end = contentStart + len;
  if (end > bytes.length || end < contentStart) throw new Error("Truncated DER content");
  const raw = bytes.subarray(start, end);
  const content = bytes.subarray(contentStart, end);
  const children: DerNode[] = [];
  if (constructed) {
    let cur = contentStart;
    while (cur < end) {
      const child = parseDerNode(bytes, cur);
      children.push(child);
      cur = child.end;
    }
  }
  return { tag, constructed, start, contentStart, end, raw, content, children };
}

export function decodeOid(content: Uint8Array): string {
  if (content.length === 0) return "";
  const first = content[0];
  const arcs = [Math.floor(first / 40), first % 40];
  let v = 0;
  for (let i = 1; i < content.length; i++) {
    const b = content[i];
    v = (v << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      arcs.push(v);
      v = 0;
    }
  }
  return arcs.join(".");
}

export function decodeDerString(node: DerNode): string {
  if (node.tag === 0x1e) {
    // BMPString (UTF-16BE)
    let s = "";
    for (let i = 0; i + 1 < node.content.length; i += 2) {
      s += String.fromCharCode((node.content[i] << 8) | node.content[i + 1]);
    }
    return s;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(node.content);
}

export function decodeDerTime(node: DerNode): number | undefined {
  const s = new TextDecoder().decode(node.content).trim();
  if (node.tag === 0x17) {
    const m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(s);
    if (!m) return undefined;
    const yy = Number(m[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? "0"));
  }
  if (node.tag === 0x18) {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/.exec(s);
    if (!m) return undefined;
    return Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6] ?? "0"),
    );
  }
  return undefined;
}

export function pemEncode(label: string, der: Uint8Array): string {
  const b64 = bytesToBase64(der);
  const lines: string[] = [`-----BEGIN ${label}-----`];
  for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
  lines.push(`-----END ${label}-----`);
  return lines.join("\n") + "\n";
}

export function pemDecode(pem: string): Array<{ label: string; der: Uint8Array }> {
  const out: Array<{ label: string; der: Uint8Array }> = [];
  const re = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
  for (const m of pem.matchAll(re)) {
    const body = m[2].replace(/\s+/g, "");
    if (!body) continue;
    try {
      out.push({ label: m[1].trim(), der: base64ToBytes(body) });
    } catch {
      // Skip corrupt block
    }
  }
  return out;
}

export interface ParsedX509 {
  der: Uint8Array;
  tbsRaw: Uint8Array;
  sigAlgOid: string;
  signatureBytes: Uint8Array;
  serialRaw: Uint8Array;
  issuerRaw: Uint8Array;
  subjectRaw: Uint8Array;
  subjectCn: string;
  subjectDn: string;
  subjectEmail?: string;
  issuerCn: string;
  selfSigned: boolean;
  notBefore: number;
  notAfter: number;
  spkiRaw: Uint8Array;
  spkiAlgOid: string;
  spkiCurveOid?: string;
  ski?: Uint8Array;
  ocspUrls?: string[];
  caIssuerUrls?: string[];
  crlUrls?: string[];
  ekuOids?: string[];
}

const DN_OID_LABELS: Record<string, string> = {
  "2.5.4.6": "C",
  "2.5.4.8": "ST",
  "2.5.4.7": "L",
  "1.2.840.113549.1.9.1": "E",
  "2.5.4.10": "O",
  "2.5.4.11": "OU",
  "2.5.4.3": "CN",
};

function formatDistinguishedName(nameNode: DerNode): { dn: string; email?: string } {
  const parts: string[] = [];
  let email: string | undefined;
  for (const rdn of nameNode.children) {
    for (const atv of rdn.children) {
      if (atv.children.length < 2) continue;
      const oid = decodeOid(atv.children[0].content);
      const val = decodeDerString(atv.children[1]).trim();
      if (!val) continue;
      if (oid === "1.2.840.113549.1.9.1" && !email) email = val;
      const label = DN_OID_LABELS[oid];
      if (label) parts.push(`${label}=${val}`);
    }
  }
  return { dn: parts.join(", "), email };
}

function nameDisplay(nameNode: DerNode): string {
  let org = "";
  let first = "";
  for (const rdn of nameNode.children) {
    for (const atv of rdn.children) {
      if (atv.children.length < 2) continue;
      const oid = decodeOid(atv.children[0].content);
      const val = decodeDerString(atv.children[1]).trim();
      if (!val) continue;
      if (oid === "2.5.4.3") return val; // CommonName
      if (oid === "2.5.4.10" && !org) org = val;
      if (!first) first = val;
    }
  }
  return org || first || "Unknown";
}

export function parseX509Cert(der: Uint8Array): ParsedX509 {
  const root = parseDerNode(der);
  if (root.tag !== 0x30 || root.children.length < 3) {
    throw new Error("Invalid X.509 certificate structure");
  }
  const tbs = root.children[0];
  const sigAlg = root.children[1];
  const sigBits = root.children[2];
  if (tbs.tag !== 0x30 || tbs.children.length < 6) {
    throw new Error("Invalid X.509 TBSCertificate");
  }
  let idx = 0;
  if (tbs.children[0].tag === 0xa0) idx = 1; // Explicit v1/v2/v3 version
  const serialNode = tbs.children[idx++];
  const tbsSigAlg = tbs.children[idx++];
  const issuerNode = tbs.children[idx++];
  const validityNode = tbs.children[idx++];
  const subjectNode = tbs.children[idx++];
  const spkiNode = tbs.children[idx++];
  if (!serialNode || !tbsSigAlg || !issuerNode || !validityNode || !subjectNode || !spkiNode) {
    throw new Error("Incomplete X.509 TBSCertificate fields");
  }

  let ski: Uint8Array | undefined;
  const ocspUrls: string[] = [];
  const caIssuerUrls: string[] = [];
  const crlUrls: string[] = [];
  const ekuOids: string[] = [];
  const pushUnique = (arr: string[], val: string) => {
    const clean = val.trim();
    if (clean && !arr.includes(clean)) arr.push(clean);
  };
  for (; idx < tbs.children.length; idx++) {
    const extWrap = tbs.children[idx];
    if (extWrap.tag !== 0xa3 || extWrap.children.length === 0) continue;
    const extSeq = extWrap.children[0];
    for (const ext of extSeq.children) {
      if (ext.children.length < 2) continue;
      const extOid = decodeOid(ext.children[0].content);
      const oct = ext.children[ext.children.length - 1];
      if (oct.tag !== 0x04) continue;
      try {
        const inner = parseDerNode(oct.content);
        if (extOid === "2.5.29.14") {
          if (inner.tag === 0x04) ski = inner.content;
        } else if (extOid === "1.3.6.1.5.5.7.1.1" && inner.tag === 0x30) {
          // AuthorityInfoAccessSyntax: SEQUENCE OF AccessDescription
          for (const ad of inner.children) {
            if (ad.tag !== 0x30 || ad.children.length < 2) continue;
            const method = decodeOid(ad.children[0].content);
            const loc = ad.children[1];
            if (loc.tag !== 0x86) continue; // uniformResourceIdentifier [6]
            const uri = decodeDerString(loc);
            if (method === "1.3.6.1.5.5.7.48.1") pushUnique(ocspUrls, uri);
            else if (method === "1.3.6.1.5.5.7.48.2") pushUnique(caIssuerUrls, uri);
          }
        } else if (extOid === "2.5.29.31" && inner.tag === 0x30) {
          // CRLDistributionPoints: SEQUENCE OF DistributionPoint
          for (const dp of inner.children) {
            if (dp.tag !== 0x30) continue;
            for (const dpField of dp.children) {
              if (dpField.tag !== 0xa0) continue; // distributionPoint [0]
              for (const dpName of dpField.children) {
                if (dpName.tag === 0xa0) {
                  // fullName [0] GeneralNames
                  for (const gn of dpName.children) {
                    if (gn.tag === 0x86) pushUnique(crlUrls, decodeDerString(gn));
                  }
                }
              }
            }
          }
        } else if (extOid === "2.5.29.37" && inner.tag === 0x30) {
          // ExtKeyUsageSyntax: SEQUENCE OF KeyPurposeId
          for (const oidNode of inner.children) {
            if (oidNode.tag === 0x06) {
              const eku = decodeOid(oidNode.content);
              if (eku && !ekuOids.includes(eku)) ekuOids.push(eku);
            }
          }
        }
      } catch {
        // Ignore malformed optional X.509 extensions
      }
    }
  }

  const notBefore = validityNode.children[0] ? decodeDerTime(validityNode.children[0]) ?? 0 : 0;
  const notAfter = validityNode.children[1] ? decodeDerTime(validityNode.children[1]) ?? 0 : 0;

  const spkiAlg = spkiNode.children[0];
  const spkiAlgOid = spkiAlg?.children[0] ? decodeOid(spkiAlg.children[0].content) : "";
  const spkiCurveOid =
    spkiAlg?.children[1] && spkiAlg.children[1].tag === 0x06
      ? decodeOid(spkiAlg.children[1].content)
      : undefined;

  const sigAlgOid = sigAlg.children[0] ? decodeOid(sigAlg.children[0].content) : "";
  const signatureBytes = sigBits.content.length > 0 ? sigBits.content.subarray(1) : new Uint8Array(0);
  const subjectInfo = formatDistinguishedName(subjectNode);

  return {
    der,
    tbsRaw: tbs.raw,
    sigAlgOid,
    signatureBytes,
    serialRaw: serialNode.raw,
    issuerRaw: issuerNode.raw,
    subjectRaw: subjectNode.raw,
    subjectCn: nameDisplay(subjectNode),
    subjectDn: subjectInfo.dn || nameDisplay(subjectNode),
    subjectEmail: subjectInfo.email,
    issuerCn: nameDisplay(issuerNode),
    selfSigned: bytesEqual(issuerNode.raw, subjectNode.raw),
    notBefore,
    notAfter,
    spkiRaw: spkiNode.raw,
    spkiAlgOid,
    spkiCurveOid,
    ski,
    ocspUrls,
    caIssuerUrls,
    crlUrls,
    ekuOids,
  };
}
