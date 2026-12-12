/**
 * ⚠⚠ **TEST FIXTURE ONLY — this is NOT production encryption and must never be
 * used as any.** It builds a deliberately weak PDF (V1/R2, RC4-40, a cipher
 * broken for decades) because that is the cheapest thing pdf.js will decrypt,
 * and its whole job is to give §H7's tests a file that is genuinely encrypted.
 * §H7.3's real encryption is Phase 3, AES-256/R6, in Rust — see
 * `src-tauri/src/pdf/encrypt.rs` when it exists.
 *
 * It lives in `src/` rather than beside one test because TWO test files need
 * it and importing a `.test.ts` from another would register its tests twice.
 * Nothing in the app imports it, so it is not in the bundle.
 *
 * ⚠ There was no encrypted fixture in the repo and **pdf-lib cannot make one**,
 * so without this §H7 is unverifiable — the "looks finished, does nothing" ship
 * the HANDOFF warns about. ISO 32000 Algorithms 1-5.
 */

import { createHash } from "node:crypto";

/* ── the standard security handler, just enough of it ─────────────────────── */

/** ISO 32000 Table 20 — the 32-byte padding string. */
const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

const md5 = (b: Uint8Array): Uint8Array => new Uint8Array(createHash("md5").update(b).digest());

const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};

/** Pad or truncate a password to 32 bytes (Algorithm 2, step a). */
function padPassword(pw: string): Uint8Array {
  const bytes = new TextEncoder().encode(pw).slice(0, 32);
  return cat(bytes, PAD.slice(0, 32 - bytes.length));
}

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 0xff];
  }
  return out;
}

const le32 = (n: number): Uint8Array => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, n, true);
  return b;
};

/** Algorithm 3 — /O from the owner and user passwords (R2, 5-byte key). */
function computeO(ownerPw: string, userPw: string): Uint8Array {
  const key = md5(padPassword(ownerPw)).slice(0, 5);
  return rc4(key, padPassword(userPw));
}

/** Algorithm 2 — the file encryption key (R2, 5 bytes). */
function computeKey(userPw: string, o: Uint8Array, p: number, id: Uint8Array): Uint8Array {
  return md5(cat(padPassword(userPw), o, le32(p), id)).slice(0, 5);
}

/** Algorithm 4 — /U for R2: RC4 the padding string with the file key. */
const computeU = (key: Uint8Array): Uint8Array => rc4(key, PAD);

/** Algorithm 1 — the per-object key. */
function objectKey(key: Uint8Array, num: number, gen: number): Uint8Array {
  const extra = Uint8Array.from([num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, gen & 0xff, (gen >> 8) & 0xff]);
  return md5(cat(key, extra)).slice(0, Math.min(key.length + 5, 16));
}

const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/**
 * A one-page PDF encrypted with the standard security handler (V1/R2, RC4-40).
 *
 * ⚠ The owner password differs from the user password on purpose: §H7.2 asks
 * the feature to distinguish "password to OPEN" from "password for
 * PERMISSIONS", and a fixture where they are equal cannot show the difference.
 */
export function encryptedPdfForTest(
  userPw: string,
  ownerPw = "owner-secret",
  P = -1,
  /**
   * The `/Encrypt` `/Filter` name.
   *
   * ⚠⚠ **Parameterised for §H11, and the DRM case is the whole reason.** A
   * rights-managed PDF differs from a password-protected one by exactly this
   * name, and there is no Microsoft-protected file in this repo to test
   * against. §H11.1 forbids hard-coding a vendor name from memory, so what the
   * detector actually promises is "anything that is not /Standard" — and THAT
   * is testable with a fixture that says so. The rest of the file is byte-for-
   * byte the standard one, which is what makes the comparison mean something:
   * the only difference between "ask for a password" and "refuse and explain"
   * is this string.
   */
  filter = "Standard",
): Uint8Array {
  const idBytes = Uint8Array.from([...Array(16)].map((_, i) => (i * 37 + 11) & 0xff));
  const o = computeO(ownerPw, userPw);
  const key = computeKey(userPw, o, P, idBytes);
  const u = computeU(key);

  const content = new TextEncoder().encode("BT /F1 24 Tf 20 100 Td (SECRET) Tj ET\n");
  const encContent = rc4(objectKey(key, 4, 0), content);

  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    len += b.length;
  };
  const pushText = (t: string) => push(enc.encode(t));
  const mark = () => offsets.push(len);

  pushText("%PDF-1.4\n");
  mark(); pushText("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  mark(); pushText("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  mark();
  pushText(
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] " +
      "/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> " +
      "/Contents 4 0 R >>\nendobj\n",
  );
  mark();
  pushText(`4 0 obj\n<< /Length ${encContent.length} >>\nstream\n`);
  push(encContent);
  pushText("\nendstream\nendobj\n");
  mark();
  pushText(
    `5 0 obj\n<< /Filter /${filter} /V 1 /R 2 /O <${hex(o)}> /U <${hex(u)}> /P ${P} >>\nendobj\n`,
  );
  const xref = len;
  pushText("xref\n0 6\n0000000000 65535 f \n");
  for (const off of offsets) pushText(`${String(off).padStart(10, "0")} 00000 n \n`);
  pushText(
    `trailer\n<< /Size 6 /Root 1 0 R /Encrypt 5 0 R /ID [<${hex(idBytes)}> <${hex(idBytes)}>] >>\n` +
      `startxref\n${xref}\n%%EOF\n`,
  );
  return cat(...chunks);
}

