/**
 * Writing the standard security handler — AES-256, V5/R6 (§H7.3).
 *
 * The counterpart to `permissions.ts`, which READS `/P`. This writes the whole
 * `/Encrypt` dictionary, encrypts every string and stream, and leaves a document
 * that a conforming reader opens with a password — or, with an empty user
 * password, opens with no prompt while still carrying enforceable `/P`.
 *
 * ⚠⚠ **R6 IS THE BROWSER-FRIENDLY REVISION, AND THAT IS COUNTERINTUITIVE.**
 * Measured in this runtime (2026-09-07): `crypto.subtle` has **no MD5 and no
 * RC4**, so R2/R3/R4 — the *older, weaker* revisions — cannot be built on Web
 * Crypto at all and would need both primitives hand-rolled. R6 needs only
 * SHA-256/384/512 and AES-CBC, all of which are present. Anyone reaching for
 * "RC4-128, it is simpler" gets the harder job and a broken cipher.
 *
 * ⚠⚠ **`/P` COMES FROM `pFromPermissions`, NOT FROM A SECOND BIT-PACKER.**
 * That function already encodes the reserved bits, the `-4`-not-`-1` case and
 * the load-bearing `| 0` pair, with 13 tests behind it. A second implementation
 * here would be a second chance to disagree about what "allow printing" means.
 *
 * ⚠ **This is real cryptography and getting it wrong produces a file that LOOKS
 * protected and is not** — the "non-empty, plausible size, wrong" shape
 * `encryption.ts` calls this codebase's worst failure. The tests therefore check
 * the ciphertext against FIPS-197 known-answer vectors and round-trip through
 * pdf.js, and every absence assertion is CALIBRATED on a known-plaintext case
 * first. See `encryptPdf.test.ts`.
 *
 * ⚠⚠ **ONCE WE WRITE ENCRYPTION WE OWN A FILE OUR OWN WRITE PATHS CANNOT
 * RE-OPEN.** `encryption.ts` documents that every write path goes through
 * pdf-lib, which refuses an encrypted file outright. Encrypting is therefore a
 * TERMINAL operation on a document: export, batch, optimize and repair cannot
 * consume the result. That is a product consequence, not a bug in this file, and
 * it is why encryption is applied last.
 */
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFStream, PDFString } from "pdf-lib";
import { ALL_ALLOWED, pFromPermissions, type Permissions } from "./permissions.ts";

/* ── bytes ────────────────────────────────────────────────────────────────── */

export const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

export const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** A 16-byte all-zero IV — used where the spec asks for ECB or a null IV. */
export const ZERO_IV = new Uint8Array(16);

/* ── AES, and the three no-padding modes R6 needs ─────────────────────────── */

/**
 * AES-CBC with **no padding**.
 *
 * ⚠⚠ `crypto.subtle` has no no-padding mode and no ECB mode at all: it always
 * appends a PKCS#7 block on encrypt. For input that is already a multiple of 16
 * that extra block is *entirely* padding, so dropping it yields exactly the
 * no-padding ciphertext. **Verified against FIPS-197 C.1 and C.3 known-answer
 * vectors, not against this file's own output** — an implementation checked only
 * against itself would agree with its own mistakes.
 *
 * ⚠ And this covers `/Perms`, which the spec specifies as **ECB**: a single-block
 * ECB encryption is identical to CBC with a zero IV, so no ECB mode is needed.
 */
export async function aesCbcNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (data.length % 16 !== 0) {
    throw new Error(`aesCbcNoPad: input must be a multiple of 16 bytes, got ${data.length}`);
  }
  const k = await crypto.subtle.importKey("raw", key as BufferSource, "AES-CBC", false, ["encrypt"]);
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: iv as BufferSource }, k, data as BufferSource));
  return out.slice(0, data.length);
}

/** AES-256-CBC **with** PKCS#7 — what strings and streams use, after their IV. */
export async function aesCbcPadded(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, "AES-CBC", false, ["encrypt"]);
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: iv as BufferSource }, k, data as BufferSource));
}

export const sha = async (bits: 256 | 384 | 512, data: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest(`SHA-${bits}`, data as BufferSource));

/**
 * ISO 32000-2 **Algorithm 2.B** — the R6 password hash.
 *
 * ⚠ Step (c) asks for "the first 16 bytes of E as an unsigned big-endian integer,
 * modulo 3". Summing the 16 bytes gives the same answer and needs no bignum,
 * because 256 ≡ 1 (mod 3) — so every byte contributes its own value regardless
 * of position. That is an identity, not an approximation.
 *
 * ⚠⚠ The loop runs **at least 64 times**, then continues while the last byte of
 * E exceeds `round - 32`. Stopping at 64 unconditionally produces a hash that is
 * wrong for a minority of passwords only — so it would pass most round-trips and
 * fail in the field. The condition is evaluated with E from the PREVIOUS round,
 * which is why `e` is declared outside the loop.
 */
export async function hash2B(password: Uint8Array, salt: Uint8Array, udata: Uint8Array): Promise<Uint8Array> {
  let k = await sha(256, cat(password, salt, udata));
  let e = new Uint8Array(0);
  for (let round = 0; round < 64 || e[e.length - 1] > round - 32; round++) {
    const block = cat(password, k, udata);
    const k1 = new Uint8Array(block.length * 64);
    for (let i = 0; i < 64; i++) k1.set(block, i * block.length);
    e = await aesCbcNoPad(k.slice(0, 16), k.slice(16, 32), k1);
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += e[i];
    k = await sha((["256", "384", "512"] as const).map(Number)[sum % 3] as 256 | 384 | 512, e);
  }
  return k.slice(0, 32);
}

/* ── the /Encrypt dictionary's fields ─────────────────────────────────────── */

/** ISO 32000-2 Algorithm 8 (`/U`, `/UE`) and Algorithm 9 (`/O`, `/OE`). */
async function passwordEntries(
  password: Uint8Array,
  fileKey: Uint8Array,
  udata: Uint8Array,
  salts: Uint8Array,
): Promise<{ entry: Uint8Array; encrypted: Uint8Array }> {
  const validationSalt = salts.slice(0, 8);
  const keySalt = salts.slice(8, 16);
  const entry = cat(await hash2B(password, validationSalt, udata), validationSalt, keySalt);
  const intermediate = await hash2B(password, keySalt, udata);
  return { entry, encrypted: await aesCbcNoPad(intermediate, ZERO_IV, fileKey) };
}

/**
 * ISO 32000-2 Algorithm 10 — `/Perms`.
 *
 * ⚠ A 16-byte block carrying `/P` again, encrypted with the FILE key, so a
 * reader that has the key can detect a `/P` tampered with in the clear. Bytes
 * 9-11 are the literal `a`, `d`, `b`; byte 8 is `T`/`F` for `/EncryptMetadata`.
 */
async function permsEntry(fileKey: Uint8Array, p: number, encryptMetadata: boolean, filler: Uint8Array): Promise<Uint8Array> {
  const block = new Uint8Array(16);
  new DataView(block.buffer).setInt32(0, p, true); // ⚠ LITTLE-endian, unlike most of PDF
  block.set([0xff, 0xff, 0xff, 0xff], 4);
  block[8] = encryptMetadata ? 0x54 /* T */ : 0x46 /* F */;
  block.set([0x61, 0x64, 0x62], 9); // "adb"
  block.set(filler.slice(0, 4), 12);
  return aesCbcNoPad(fileKey, ZERO_IV, block);
}

/* ── the public surface ───────────────────────────────────────────────────── */

export interface EncryptOptions {
  /**
   * The password that grants FULL rights. Required — a document with no owner
   * password has nothing protecting its permissions.
   */
  ownerPassword: string;
  /**
   * The password needed to OPEN the file. Defaults to `""`.
   *
   * ⚠⚠ **Empty is not "no encryption" — it is the permissions-only case**, and
   * it is the common one: the file is genuinely encrypted, opens with no prompt,
   * and its `/P` is enforceable. Password protection and permissions-only are
   * one feature with a different argument, not two features.
   */
  userPassword?: string;
  /** Defaults to `ALL_ALLOWED` — encrypted, but nothing forbidden. */
  permissions?: Permissions;
  /** Defaults to `true`. When false the `/Metadata` stream is left in the clear. */
  encryptMetadata?: boolean;
  /**
   * Randomness source, injectable **so tests can be deterministic**.
   *
   * ⚠ Defaults to `crypto.getRandomValues`. A test that pins this is testing the
   * algorithms; it is NOT evidence that the default is random, which is why
   * `encryptPdf.test.ts` also asserts two default-random encryptions differ.
   */
  randomBytes?: (n: number) => Uint8Array;
}

const defaultRandom = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));

/**
 * Encrypt every string and stream in `doc`, and install the `/Encrypt` dict.
 *
 * ⚠⚠ **CALL THIS LAST, AND SAVE WITH `useObjectStreams: false`.** Anything that
 * mutates the document afterwards adds plaintext to a file that claims to be
 * encrypted, and a reader will decrypt the addition into noise. Object streams
 * are worse: objects inside an `ObjStm` must not be individually encrypted —
 * the container is — so the combination this function produces would be invalid.
 * `encryptPdfBytes` is the blessed path and gets both right; prefer it.
 */
export async function encryptDocument(doc: PDFDocument, opts: EncryptOptions): Promise<void> {
  const random = opts.randomBytes ?? defaultRandom;
  const encryptMetadata = opts.encryptMetadata ?? true;
  const p = pFromPermissions(opts.permissions ?? { ...ALL_ALLOWED });
  const userPw = utf8(opts.userPassword ?? "");
  const ownerPw = utf8(opts.ownerPassword);
  if (ownerPw.length === 0) throw new Error("encryptDocument: an owner password is required");

  const fileKey = random(32);
  const user = await passwordEntries(userPw, fileKey, new Uint8Array(0), random(16));
  // ⚠ The owner entries hash over `/U` — 48 bytes — which is why /U is computed first.
  const owner = await passwordEntries(ownerPw, fileKey, user.entry, random(16));
  const perms = await permsEntry(fileKey, p, encryptMetadata, random(4));

  const ctx = doc.context;

  /**
   * ⚠ AESV3 uses the FILE key directly — there is **no per-object key
   * derivation**, unlike RC4 and AES-128 where the object and generation
   * numbers are mixed in. Deriving one here would produce a file no reader can
   * open, and it is the natural thing to carry over from an R2 implementation.
   */
  const encryptBytes = async (plain: Uint8Array): Promise<Uint8Array> => {
    const iv = random(16);
    return cat(iv, await aesCbcPadded(fileKey, iv, plain));
  };

  const isMetadataStream = (s: PDFStream): boolean => s.dict.get(PDFName.of("Type")) === PDFName.of("Metadata");
  const visited = new WeakSet<object>();

  /** Recursively encrypt direct strings inside dicts/arrays; indirect refs are handled by the top loop. */
  const encryptValue = async (val: unknown): Promise<void> => {
    if (!val || typeof val !== "object" || visited.has(val)) return;
    visited.add(val);
    if (val instanceof PDFDict) {
      for (const [key, entry] of val.entries()) {
        if (entry instanceof PDFString || entry instanceof PDFHexString) {
          /* ⚠⚠ `asBytes()` for BOTH kinds. A literal was read with `asString()` and re-encoded
             as UTF-8 — which encrypts the RAW literal and corrupts bytes above 0x7f. */
          val.set(key, PDFHexString.of(hex(await encryptBytes(entry.asBytes()))));
        } else {
          await encryptValue(entry);
        }
      }
    } else if (val instanceof PDFArray) {
      for (let i = 0; i < val.size(); i++) {
        const entry = val.get(i);
        if (entry instanceof PDFString || entry instanceof PDFHexString) {
          val.set(i, PDFHexString.of(hex(await encryptBytes(entry.asBytes()))));
        } else {
          await encryptValue(entry);
        }
      }
    }
  };

  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    /**
     * ⚠⚠ Streams are REPLACED, not mutated. `drawText` and friends produce a
     * `PDFContentStream` whose bytes are generated at serialise time, so
     * assigning `.contents` on one silently does nothing.
     * When `encryptMetadata` is false, `/Type /Metadata` streams stay in the clear.
     */
    if (obj instanceof PDFStream) {
      if (encryptMetadata || !isMetadataStream(obj)) {
        const enc = await encryptBytes(obj.getContents());
        obj.dict.set(PDFName.of("Length"), PDFNumber.of(enc.length));
        ctx.assign(ref, PDFRawStream.of(obj.dict, enc));
      }
      await encryptValue(obj.dict);
    } else if (obj instanceof PDFString || obj instanceof PDFHexString) {
      ctx.assign(ref, PDFHexString.of(hex(await encryptBytes(obj.asBytes()))));
    } else {
      await encryptValue(obj);
    }
  }

  /**
   * ⚠ Registered AFTER the loop on purpose: the `/Encrypt` dictionary's own
   * strings must stay in the clear, and a reader that had to decrypt them to
   * find the key could never start.
   */
  const encryptRef = ctx.register(
    ctx.obj({
      Filter: "Standard",
      V: 5,
      R: 6,
      Length: 256, // ⚠ BITS here; the /Length inside /CF below is BYTES.
      CF: { StdCF: { CFM: "AESV3", AuthEvent: "DocOpen", Length: 32 } },
      StmF: "StdCF",
      StrF: "StdCF",
      O: PDFHexString.of(hex(owner.entry)),
      U: PDFHexString.of(hex(user.entry)),
      OE: PDFHexString.of(hex(owner.encrypted)),
      UE: PDFHexString.of(hex(user.encrypted)),
      P: p,
      Perms: PDFHexString.of(hex(perms)),
      EncryptMetadata: encryptMetadata ? PDFBool.True : PDFBool.False,
    }),
  );
  ctx.trailerInfo.Encrypt = encryptRef;

  // ⚠ A `/ID` is required alongside an encryption dictionary. pdf-lib does not
  // invent one, and a missing `/ID` makes some readers reject the file outright.
  if (!ctx.trailerInfo.ID) {
    const id = PDFHexString.of(hex(random(16)));
    ctx.trailerInfo.ID = ctx.obj([id, id]);
  }
}

/**
 * Load, encrypt and save — the blessed path.
 *
 * ⚠ `useObjectStreams: false` is LOAD-BEARING, not a default worth tidying: see
 * `encryptDocument`.
 */
export async function encryptPdfBytes(
  bytes: ArrayBuffer | Uint8Array,
  opts: EncryptOptions,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes as ArrayBuffer, { updateMetadata: false });
  await encryptDocument(doc, opts);
  return doc.save({ useObjectStreams: false });
}
