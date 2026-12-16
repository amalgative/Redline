/**
 * Decrypt a password-protected Standard-security PDF in pure TypeScript / WebCrypto
 * (works identically in Browser and Desktop builds).
 *
 * Supports:
 * - ISO 32000-2 V5 / R5 & R6 (AES-256 / AESV3) via WebCrypto AES-CBC + SHA-256/384/512
 * - ISO 32000-1 V1–V4 / R2–R4 (RC4-40/128 and AES-128 / AESV2) via pure-TS MD5/RC4 + WebCrypto AES-CBC
 */
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
} from "pdf-lib";
import { ALL_ALLOWED, permissionsFromP, type Permissions } from "./permissions.ts";
import { aesCbcNoPad, cat, hash2B, hex, sha, utf8, ZERO_IV } from "./encryptPdf.ts";

export class WrongPasswordError extends Error {
  constructor(message = "Incorrect password.") {
    super(message);
    this.name = "WrongPasswordError";
  }
}

export class OwnerPasswordRequiredError extends Error {
  constructor(message = "The owner password is required to remove security restrictions.") {
    super(message);
    this.name = "OwnerPasswordRequiredError";
  }
}

export class UnsupportedEncryptionError extends Error {
  constructor(message = "Unsupported PDF encryption handler or revision.") {
    super(message);
    this.name = "UnsupportedEncryptionError";
  }
}

export interface DecryptOptions {
  /** Reject valid open/user passwords when the owner password is required (e.g. removing permissions). */
  requireOwner?: boolean;
}

export interface DecryptResult {
  bytes: Uint8Array;
  role: "owner" | "user";
  revision: number;
  permissions: Permissions;
  wasEncrypted: boolean;
}

/* ── constant-time compare ────────────────────────────────────────────────── */

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/* ── WebCrypto AES decrypt helpers ────────────────────────────────────────── */

const PAD16 = new Uint8Array(16).fill(16);

/** AES-CBC decrypt WITHOUT padding via WebCrypto by appending an encrypted PKCS#7 tail block. */
async function aesCbcDecryptNoPad(key: Uint8Array, iv: Uint8Array, cipher: Uint8Array): Promise<Uint8Array> {
  if (cipher.length === 0) return new Uint8Array(0);
  if (cipher.length % 16 !== 0) {
    throw new Error(`aesCbcDecryptNoPad: expected multiple of 16 bytes, got ${cipher.length}`);
  }
  const tail = await aesCbcNoPad(key, cipher.slice(-16), PAD16);
  const k = await crypto.subtle.importKey("raw", key as BufferSource, "AES-CBC", false, ["decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: iv as BufferSource }, k, cat(cipher, tail) as BufferSource));
}

/** AES-CBC decrypt WITH leading 16-byte IV and PKCS#7 padding. */
async function aesCbcDecryptWithIv(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (data.length < 16) return data;
  if (data.length === 16) return new Uint8Array(0);
  const rem = (data.length - 16) % 16;
  const ct = rem === 0 ? data.slice(16) : data.slice(16, data.length - rem);
  if (ct.length === 0) return new Uint8Array(0);
  const k = await crypto.subtle.importKey("raw", key as BufferSource, "AES-CBC", false, ["decrypt"]);
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-CBC", iv: data.slice(0, 16) as BufferSource }, k, ct as BufferSource),
  );
}

/* ── RFC 1321 MD5 & RC4 (for legacy ISO 32000-1 V1–V4 PDFs) ──────────────── */

const MD5_K = new Uint32Array(64);
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

export function md5(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const padLen = ((56 - ((input.length + 1) % 64)) + 64) % 64;
  const msg = new Uint8Array(input.length + 1 + padLen + 8);
  msg.set(input);
  msg[input.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(msg.length - 8, bitLen >>> 0, true);
  dv.setUint32(msg.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const m = new Uint32Array(16);

  for (let off = 0; off < msg.length; off += 64) {
    for (let j = 0; j < 16; j++) m[j] = dv.getUint32(off + j * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f = 0, g = 0;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const temp = d;
      d = c;
      c = b;
      const sum = (a + f + MD5_K[i] + m[g]) | 0;
      const s = MD5_S[i];
      b = (b + ((sum << s) | (sum >>> (32 - s)))) | 0;
      a = temp;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }

  const out = new Uint8Array(16);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, a0 >>> 0, true);
  outDv.setUint32(4, b0 >>> 0, true);
  outDv.setUint32(8, c0 >>> 0, true);
  outDv.setUint32(12, d0 >>> 0, true);
  return out;
}

export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
    out[k] = data[k] ^ s[(s[i] + s[j]) & 0xff];
  }
  return out;
}

const PDF_PADDING = new Uint8Array([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function padPassword32(pw: Uint8Array): Uint8Array {
  const out = new Uint8Array(32);
  const take = Math.min(32, pw.length);
  out.set(pw.subarray(0, take));
  if (take < 32) out.set(PDF_PADDING.subarray(0, 32 - take), take);
  return out;
}

function deriveFileKeyV1to4(
  paddedUserPw: Uint8Array,
  oEntry: Uint8Array,
  pValue: number,
  id0: Uint8Array,
  keyLenBytes: number,
  revision: number,
  encryptMetadata: boolean,
): Uint8Array {
  const pBytes = new Uint8Array(4);
  new DataView(pBytes.buffer).setInt32(0, pValue, true);
  const parts = [paddedUserPw, oEntry, pBytes, id0];
  if (revision >= 4 && !encryptMetadata) parts.push(new Uint8Array([0xff, 0xff, 0xff, 0xff]));
  let digest = md5(cat(...parts));
  if (revision >= 3) {
    for (let i = 0; i < 50; i++) digest = md5(digest.subarray(0, keyLenBytes));
  }
  return digest.slice(0, keyLenBytes);
}

function ownerKeyV1to4(ownerPw: Uint8Array, revision: number, keyLenBytes: number): Uint8Array {
  let d = md5(padPassword32(ownerPw));
  if (revision >= 3) {
    for (let i = 0; i < 50; i++) d = md5(d);
  }
  return d.slice(0, keyLenBytes);
}

function verifyUserKeyV1to4(fileKey: Uint8Array, uEntry: Uint8Array, id0: Uint8Array, revision: number): boolean {
  if (revision === 2) {
    return bytesEqual(rc4(fileKey, PDF_PADDING), uEntry.subarray(0, 32));
  }
  const expectedPrefix = md5(cat(PDF_PADDING, id0));
  let cur = rc4(fileKey, expectedPrefix);
  for (let i = 1; i <= 19; i++) {
    const k = new Uint8Array(fileKey.length);
    for (let j = 0; j < fileKey.length; j++) k[j] = fileKey[j] ^ i;
    cur = rc4(k, cur);
  }
  return bytesEqual(cur, uEntry.subarray(0, 16));
}

function recoverUserPwFromOwnerV1to4(
  ownerPw: Uint8Array,
  oEntry: Uint8Array,
  revision: number,
  keyLenBytes: number,
): Uint8Array {
  const baseKey = ownerKeyV1to4(ownerPw, revision, keyLenBytes);
  if (revision === 2) return rc4(baseKey, oEntry.subarray(0, 32));
  let cur = oEntry.subarray(0, 32);
  for (let i = 19; i >= 0; i--) {
    const k = new Uint8Array(keyLenBytes);
    for (let j = 0; j < keyLenBytes; j++) k[j] = baseKey[j] ^ i;
    cur = rc4(k, cur);
  }
  return cur;
}

function objectKeyV1to4(fileKey: Uint8Array, objNum: number, genNum: number, isAes: boolean): Uint8Array {
  const suffix = new Uint8Array(5);
  suffix[0] = objNum & 0xff;
  suffix[1] = (objNum >> 8) & 0xff;
  suffix[2] = (objNum >> 16) & 0xff;
  suffix[3] = genNum & 0xff;
  suffix[4] = (genNum >> 8) & 0xff;
  const input = isAes ? cat(fileKey, suffix, new Uint8Array([0x73, 0x41, 0x6c, 0x54])) : cat(fileKey, suffix);
  return md5(input).slice(0, Math.min(fileKey.length + 5, 16));
}

/* ── PDF helpers ──────────────────────────────────────────────────────────── */

function readByteEntry(dict: PDFDict, name: string): Uint8Array | null {
  const val = dict.get(PDFName.of(name));
  if (val instanceof PDFString || val instanceof PDFHexString) return val.asBytes();
  return null;
}

function readNum(dict: PDFDict, name: string, fallback: number): number {
  const val = dict.get(PDFName.of(name));
  return val instanceof PDFNumber ? val.asNumber() : fallback;
}

function readName(dict: PDFDict, name: string): string | null {
  const val = dict.get(PDFName.of(name));
  return val instanceof PDFName ? val.asString() : null;
}

type CipherMode = "none" | "rc4" | "aes128" | "aes256";

function resolveCfMode(encryptDict: PDFDict, filterName: string | null, revision: number): CipherMode {
  if (!filterName || filterName === "/Identity") return filterName === "/Identity" ? "none" : (revision >= 5 ? "aes256" : "rc4");
  const cf = encryptDict.lookupMaybe(PDFName.of("CF"), PDFDict);
  const entry = cf?.lookupMaybe(PDFName.of(filterName.replace(/^\//, "")), PDFDict);
  const cfm = entry ? readName(entry, "CFM") : null;
  if (cfm === "/AESV3") return "aes256";
  if (cfm === "/AESV2") return "aes128";
  if (cfm === "/V2") return "rc4";
  if (cfm === "/None") return "none";
  return revision >= 5 ? "aes256" : "rc4";
}

function streamIsIdentity(stream: PDFStream): boolean {
  const filter = stream.dict.get(PDFName.of("Filter"));
  const decodeParms = stream.dict.get(PDFName.of("DecodeParms"));
  const checkCrypt = (f: unknown, dp: unknown): boolean =>
    f instanceof PDFName &&
    f === PDFName.of("Crypt") &&
    (!(dp instanceof PDFDict) || !dp.get(PDFName.of("Name")) || dp.get(PDFName.of("Name")) === PDFName.of("Identity"));
  if (checkCrypt(filter, decodeParms)) return true;
  if (filter instanceof PDFArray && filter.size() > 0 && filter.get(0) === PDFName.of("Crypt")) {
    const dp0 = decodeParms instanceof PDFArray && decodeParms.size() > 0 ? decodeParms.get(0) : decodeParms;
    return checkCrypt(filter.get(0), dp0);
  }
  return false;
}

/**
 * Decrypt a PDF in memory and strip its `/Encrypt` security dictionary so the
 * returned bytes can be opened, edited, saved, or batch-processed freely.
 */
export async function decryptPdfBytes(
  bytes: ArrayBuffer | Uint8Array,
  password: string,
  opts: DecryptOptions = {},
): Promise<DecryptResult> {
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const doc = await PDFDocument.load(raw as unknown as ArrayBuffer, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const ctx = doc.context;
  const encryptVal = ctx.trailerInfo.Encrypt;
  if (!encryptVal) {
    return {
      bytes: raw.slice(),
      role: "owner",
      revision: 0,
      permissions: { ...ALL_ALLOWED },
      wasEncrypted: false,
    };
  }

  const encryptRef = encryptVal instanceof PDFRef ? encryptVal : null;
  const encryptDict = ctx.lookup(encryptVal, PDFDict);
  const filter = readName(encryptDict, "Filter");
  if (filter !== "/Standard") {
    throw new UnsupportedEncryptionError(`Unsupported security handler: ${filter ?? "unknown"}.`);
  }

  const V = readNum(encryptDict, "V", 0);
  const R = readNum(encryptDict, "R", 0);
  const p = readNum(encryptDict, "P", -4);
  const encryptMetadataVal = encryptDict.get(PDFName.of("EncryptMetadata"));
  const encryptMetadata = encryptMetadataVal instanceof PDFBool ? encryptMetadataVal.asBoolean() : true;
  const permissions = permissionsFromP(p);

  const oEntry = readByteEntry(encryptDict, "O");
  const uEntry = readByteEntry(encryptDict, "U");
  if (!oEntry || !uEntry) {
    throw new UnsupportedEncryptionError("Encrypted PDF is missing /O or /U entries.");
  }

  let fileKey: Uint8Array;
  let role: "owner" | "user";
  let strMode: CipherMode;
  let stmMode: CipherMode;

  if (R === 5 || R === 6) {
    const oeEntry = readByteEntry(encryptDict, "OE");
    const ueEntry = readByteEntry(encryptDict, "UE");
    if (!oeEntry || !ueEntry || oEntry.length < 48 || uEntry.length < 48 || oeEntry.length < 32 || ueEntry.length < 32) {
      throw new UnsupportedEncryptionError("Malformed V5/R6 encryption dictionary.");
    }
    const pwBytes = utf8(password).subarray(0, 127);
    const hashFn = async (pw: Uint8Array, salt: Uint8Array, udata: Uint8Array) =>
      R === 6 ? hash2B(pw, salt, udata) : sha(256, cat(pw, salt, udata));

    const u48 = uEntry.subarray(0, 48);
    const oHash = await hashFn(pwBytes, oEntry.subarray(32, 40), u48);
    if (bytesEqual(oHash, oEntry.subarray(0, 32))) {
      const oKey = await hashFn(pwBytes, oEntry.subarray(40, 48), u48);
      fileKey = await aesCbcDecryptNoPad(oKey, ZERO_IV, oeEntry.subarray(0, 32));
      role = "owner";
    } else {
      const uHash = await hashFn(pwBytes, uEntry.subarray(32, 40), new Uint8Array(0));
      if (!bytesEqual(uHash, uEntry.subarray(0, 32))) {
        throw new WrongPasswordError();
      }
      const uKey = await hashFn(pwBytes, uEntry.subarray(40, 48), new Uint8Array(0));
      fileKey = await aesCbcDecryptNoPad(uKey, ZERO_IV, ueEntry.subarray(0, 32));
      role = "user";
    }
    strMode = resolveCfMode(encryptDict, readName(encryptDict, "StrF"), R);
    stmMode = resolveCfMode(encryptDict, readName(encryptDict, "StmF"), R);
  } else if (R >= 2 && R <= 4) {
    const lengthBits = V === 1 ? 40 : readNum(encryptDict, "Length", V === 4 ? 128 : 128);
    const keyLenBytes = Math.max(5, Math.min(16, Math.floor(lengthBits / 8)));
    const idArr = ctx.trailerInfo.ID instanceof PDFArray ? ctx.trailerInfo.ID : null;
    const id0Obj = idArr && idArr.size() > 0 ? idArr.get(0) : null;
    const id0 = id0Obj instanceof PDFString || id0Obj instanceof PDFHexString ? id0Obj.asBytes() : new Uint8Array(0);

    const pwRaw = utf8(password);
    const ownerCandidateUser = recoverUserPwFromOwnerV1to4(pwRaw, oEntry, R, keyLenBytes);
    const ownerKeyAttempt = deriveFileKeyV1to4(ownerCandidateUser, oEntry, p, id0, keyLenBytes, R, encryptMetadata);
    if (verifyUserKeyV1to4(ownerKeyAttempt, uEntry, id0, R)) {
      fileKey = ownerKeyAttempt;
      role = "owner";
    } else {
      const userKeyAttempt = deriveFileKeyV1to4(padPassword32(pwRaw), oEntry, p, id0, keyLenBytes, R, encryptMetadata);
      if (!verifyUserKeyV1to4(userKeyAttempt, uEntry, id0, R)) {
        throw new WrongPasswordError();
      }
      fileKey = userKeyAttempt;
      role = "user";
    }
    if (V === 4) {
      strMode = resolveCfMode(encryptDict, readName(encryptDict, "StrF"), R);
      stmMode = resolveCfMode(encryptDict, readName(encryptDict, "StmF"), R);
    } else {
      strMode = "rc4";
      stmMode = "rc4";
    }
  } else {
    throw new UnsupportedEncryptionError(`Unsupported Standard security revision R=${R}, V=${V}.`);
  }

  if (opts.requireOwner && role !== "owner") {
    throw new OwnerPasswordRequiredError();
  }

  const decryptData = async (mode: CipherMode, cipher: Uint8Array, objNum: number, genNum: number): Promise<Uint8Array> => {
    if (mode === "none" || cipher.length === 0) return cipher;
    if (mode === "aes256") return aesCbcDecryptWithIv(fileKey, cipher);
    if (mode === "aes128") {
      const objKey = objectKeyV1to4(fileKey, objNum, genNum, true);
      return aesCbcDecryptWithIv(objKey, cipher);
    }
    const objKey = objectKeyV1to4(fileKey, objNum, genNum, false);
    return rc4(objKey, cipher);
  };

  const visited = new WeakSet<object>();
  const decryptValue = async (val: unknown, objNum: number, genNum: number): Promise<void> => {
    if (!val || typeof val !== "object" || visited.has(val)) return;
    visited.add(val);
    if (val instanceof PDFDict) {
      for (const [key, entry] of val.entries()) {
        if (entry instanceof PDFString || entry instanceof PDFHexString) {
          const plain = await decryptData(strMode, entry.asBytes(), objNum, genNum);
          val.set(key, PDFHexString.of(hex(plain)));
        } else {
          await decryptValue(entry, objNum, genNum);
        }
      }
    } else if (val instanceof PDFArray) {
      for (let i = 0; i < val.size(); i++) {
        const entry = val.get(i);
        if (entry instanceof PDFString || entry instanceof PDFHexString) {
          const plain = await decryptData(strMode, entry.asBytes(), objNum, genNum);
          val.set(i, PDFHexString.of(hex(plain)));
        } else {
          await decryptValue(entry, objNum, genNum);
        }
      }
    }
  };

  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (encryptRef && ref.objectNumber === encryptRef.objectNumber && ref.generationNumber === encryptRef.generationNumber) {
      continue;
    }
    const objNum = ref.objectNumber;
    const genNum = ref.generationNumber;
    if (obj instanceof PDFStream) {
      const isMeta = obj.dict.get(PDFName.of("Type")) === PDFName.of("Metadata");
      if ((encryptMetadata || !isMeta) && !streamIsIdentity(obj)) {
        const plain = await decryptData(stmMode, obj.getContents(), objNum, genNum);
        obj.dict.set(PDFName.of("Length"), PDFNumber.of(plain.length));
        ctx.assign(ref, PDFRawStream.of(obj.dict, plain));
      }
      await decryptValue(obj.dict, objNum, genNum);
    } else if (obj instanceof PDFString || obj instanceof PDFHexString) {
      const plain = await decryptData(strMode, obj.asBytes(), objNum, genNum);
      ctx.assign(ref, PDFHexString.of(hex(plain)));
    } else {
      await decryptValue(obj, objNum, genNum);
    }
  }

  delete ctx.trailerInfo.Encrypt;
  if (encryptRef) ctx.delete(encryptRef);

  const unlocked = await doc.save({ useObjectStreams: false });
  return {
    bytes: unlocked,
    role,
    revision: R,
    permissions,
    wasEncrypted: true,
  };
}
