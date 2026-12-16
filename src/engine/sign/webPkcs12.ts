/**
 * Pure-TypeScript PKCS#12 (`.p12` / `.pfx`) parser & builder using WebCrypto.
 * Supports modern PBES2 (PBKDF2 + AES-128/192/256-CBC), BER indefinite-length
 * encodings, RFC 7292 HMAC verification/generation, and leaf + chain bags.
 */
import {
  asArrayBuffer,
  bytesEqual,
  concatBytes,
  decodeOid,
  derExplicit,
  derInt,
  derNull,
  derOctetString,
  derOid,
  derSeq,
  derSet,
  derTag,
  parseDerNode,
  parseX509Cert,
} from "./webAsn1";

const OID_DATA = "1.2.840.113549.1.7.1";
const OID_ENCRYPTED_DATA = "1.2.840.113549.1.7.6";
const OID_PBES2 = "1.2.840.113549.1.5.13";
const OID_PBKDF2 = "1.2.840.113549.1.5.12";
const OID_HMAC_SHA1 = "1.2.840.113549.2.7";
const OID_HMAC_SHA256 = "1.2.840.113549.2.9";
const OID_HMAC_SHA384 = "1.2.840.113549.2.10";
const OID_HMAC_SHA512 = "1.2.840.113549.2.11";
const OID_AES128_CBC = "2.16.840.1.101.3.4.1.2";
const OID_AES192_CBC = "2.16.840.1.101.3.4.1.22";
const OID_AES256_CBC = "2.16.840.1.101.3.4.1.42";
const OID_PBES1_3DES = "1.2.840.113549.1.12.1.3";
const OID_PBES1_RC2 = "1.2.840.113549.1.12.1.6";
const OID_KEY_BAG = "1.2.840.113549.1.12.10.1.1";
const OID_SHROUDED_KEY_BAG = "1.2.840.113549.1.12.10.1.2";
const OID_CERT_BAG = "1.2.840.113549.1.12.10.1.3";
const OID_FRIENDLY_NAME = "1.2.840.113549.1.9.20";
const OID_LOCAL_KEY_ID = "1.2.840.113549.1.9.21";
const OID_X509_CERT = "1.2.840.113549.1.9.22.1";
const OID_SHA1 = "1.3.14.3.2.26";
const OID_SHA256 = "2.16.840.1.101.3.4.2.1";
const OID_SHA384 = "2.16.840.1.101.3.4.2.2";
const OID_SHA512 = "2.16.840.1.101.3.4.2.3";

type WebHash = "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512";

interface BerNode {
  tag: number;
  constructed: boolean;
  indefinite: boolean;
  start: number;
  end: number;
  content: Uint8Array;
  children: BerNode[];
}

function parseBerNode(bytes: Uint8Array, offset = 0): BerNode {
  if (offset >= bytes.length) throw new Error("Unexpected end of PKCS#12 ASN.1 input");
  const start = offset;
  const tag = bytes[offset++];
  const constructed = (tag & 0x20) !== 0;
  if ((tag & 0x1f) === 0x1f) {
    throw new Error("High-tag-number ASN.1 tags are not supported");
  }
  if (offset >= bytes.length) throw new Error("Truncated ASN.1 length");
  const lenByte = bytes[offset++];

  if (lenByte === 0x80) {
    if (!constructed) throw new Error("Indefinite length on primitive ASN.1 tag is invalid");
    const contentStart = offset;
    const children: BerNode[] = [];
    let cur = contentStart;
    while (true) {
      if (cur + 1 >= bytes.length) throw new Error("Unterminated indefinite-length ASN.1 item");
      if (bytes[cur] === 0x00 && bytes[cur + 1] === 0x00) {
        return {
          tag,
          constructed,
          indefinite: true,
          start,
          end: cur + 2,
          content: bytes.subarray(contentStart, cur),
          children,
        };
      }
      const child = parseBerNode(bytes, cur);
      children.push(child);
      cur = child.end;
    }
  }

  let len = 0;
  if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    const count = lenByte & 0x7f;
    if (count > 4 || offset + count > bytes.length) throw new Error("Invalid ASN.1 length");
    for (let i = 0; i < count; i++) len = (len << 8) | bytes[offset++];
  }
  const contentStart = offset;
  const end = contentStart + len;
  if (end > bytes.length || end < contentStart) throw new Error("Truncated ASN.1 content");
  const content = bytes.subarray(contentStart, end);
  const children: BerNode[] = [];
  if (constructed) {
    let cur = contentStart;
    while (cur < end) {
      const child = parseBerNode(bytes, cur);
      children.push(child);
      cur = child.end;
    }
  }
  return { tag, constructed, indefinite: false, start, end, content, children };
}

/** Collect raw octets from either primitive (0x04) or constructed (0x24) OCTET STRING. */
function berOctetBytes(node: BerNode): Uint8Array {
  if (!node.constructed) return node.content;
  return concatBytes(...node.children.map((c) => berOctetBytes(c)));
}

function hashForDigestOid(oid: string): { hash: WebHash; u: number; v: number } | null {
  switch (oid) {
    case OID_SHA1:
      return { hash: "SHA-1", u: 20, v: 64 };
    case OID_SHA256:
      return { hash: "SHA-256", u: 32, v: 64 };
    case OID_SHA384:
      return { hash: "SHA-384", u: 48, v: 128 };
    case OID_SHA512:
      return { hash: "SHA-512", u: 64, v: 128 };
    default:
      return null;
  }
}

function encodeBmpPassword(passphrase: string, includeNull = true): Uint8Array {
  if (passphrase.length === 0) {
    return includeNull ? Uint8Array.of(0, 0) : new Uint8Array(0);
  }
  const out = new Uint8Array(passphrase.length * 2 + (includeNull ? 2 : 0));
  for (let i = 0; i < passphrase.length; i++) {
    const code = passphrase.charCodeAt(i);
    out[i * 2] = (code >>> 8) & 0xff;
    out[i * 2 + 1] = code & 0xff;
  }
  return out;
}

function readAsnInt(node: BerNode | undefined): number {
  if (!node || node.content.length === 0) return 0;
  let v = 0;
  for (const b of node.content) v = (v << 8) | b;
  return v;
}

/** RFC 7292 Appendix B key/IV/MAC derivation. */
async function pkcs12Kdf(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  id: 1 | 2 | 3,
  outLen: number,
  hash: WebHash,
  v: number,
  u: number,
): Promise<Uint8Array> {
  const pwBytes = encodeBmpPassword(passphrase, true);
  const D = new Uint8Array(v).fill(id);
  const S = new Uint8Array(Math.ceil(salt.length / v) * v);
  for (let i = 0; i < S.length; i++) S[i] = salt[i % salt.length];
  const P = new Uint8Array(Math.ceil(pwBytes.length / v) * v);
  for (let i = 0; i < P.length; i++) P[i] = pwBytes[i % pwBytes.length];
  let I = concatBytes(S, P);

  const c = Math.ceil(outLen / u);
  const derived: Uint8Array[] = [];
  for (let i = 0; i < c; i++) {
    let A = concatBytes(D, I);
    for (let r = 0; r < Math.max(1, iterations); r++) {
      A = new Uint8Array(await globalThis.crypto.subtle.digest(hash, asArrayBuffer(A)));
    }
    derived.push(A);
    if (i + 1 < c) {
      const B = new Uint8Array(v);
      for (let k = 0; k < v; k++) B[k] = A[k % A.length];
      // Treat B as a v-octet big-endian integer + 1, add into each v-octet block of I
      const nextI = new Uint8Array(I.length);
      for (let off = 0; off < I.length; off += v) {
        let carry = 1;
        for (let k = v - 1; k >= 0; k--) {
          const sum = I[off + k] + B[k] + carry;
          nextI[off + k] = sum & 0xff;
          carry = sum >>> 8;
        }
      }
      I = nextI;
    }
  }
  return concatBytes(...derived).subarray(0, outLen);
}

async function pbes2Decrypt(algSeq: BerNode, cipherText: Uint8Array, passphrase: string): Promise<Uint8Array> {
  const algOid = algSeq.children[0] ? decodeOid(algSeq.children[0].content) : "";
  if (algOid === OID_PBES1_3DES || algOid === OID_PBES1_RC2) {
    throw new Error(
      "This .p12/.pfx uses legacy RC2/3DES encryption — re-export it with modern AES-256 PBES2 encryption (OpenSSL 3+ or Redline), or import it in the desktop app.",
    );
  }
  if (algOid !== OID_PBES2) {
    throw new Error(`Unsupported PKCS#12 encryption algorithm (${algOid || "unknown"}).`);
  }

  const params = algSeq.children[1];
  const kdf = params?.children[0];
  const scheme = params?.children[1];
  const kdfOid = kdf?.children[0] ? decodeOid(kdf.children[0].content) : "";
  if (kdfOid !== OID_PBKDF2) {
    throw new Error(`Unsupported PBES2 key derivation (${kdfOid}).`);
  }

  const kdfParams = kdf?.children[1];
  const salt = kdfParams?.children[0] ? berOctetBytes(kdfParams.children[0]) : undefined;
  const iterations = readAsnInt(kdfParams?.children[1]);
  let hash: WebHash = "SHA-1";
  for (const extra of kdfParams?.children.slice(2) ?? []) {
    if (extra.tag === 0x30 && extra.children[0]) {
      const prfOid = decodeOid(extra.children[0].content);
      if (prfOid === OID_HMAC_SHA256) hash = "SHA-256";
      else if (prfOid === OID_HMAC_SHA384) hash = "SHA-384";
      else if (prfOid === OID_HMAC_SHA512) hash = "SHA-512";
      else if (prfOid === OID_HMAC_SHA1) hash = "SHA-1";
    }
  }

  const schemeOid = scheme?.children[0] ? decodeOid(scheme.children[0].content) : "";
  const bitLen: 128 | 192 | 256 | null =
    schemeOid === OID_AES128_CBC
      ? 128
      : schemeOid === OID_AES192_CBC
        ? 192
        : schemeOid === OID_AES256_CBC
          ? 256
          : null;
  const iv = scheme?.children[1] ? berOctetBytes(scheme.children[1]) : undefined;
  if (!salt || !iterations || !bitLen || !iv) {
    throw new Error("Unsupported PBES2 AES encryption parameters in .p12/.pfx.");
  }

  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  const aesKey = await globalThis.crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: asArrayBuffer(salt), iterations, hash },
    baseKey,
    { name: "AES-CBC", length: bitLen },
    false,
    ["decrypt"],
  );
  try {
    return new Uint8Array(
      await globalThis.crypto.subtle.decrypt(
        { name: "AES-CBC", iv: asArrayBuffer(iv) },
        aesKey,
        asArrayBuffer(cipherText),
      ),
    );
  } catch {
    throw new Error("Wrong passphrase for PKCS#12 digital ID");
  }
}

async function pbes2Encrypt(
  plain: Uint8Array,
  passphrase: string,
  iterations = 100_000,
): Promise<{ algIdDer: Uint8Array; cipherText: Uint8Array }> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  const aesKey = await globalThis.crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: asArrayBuffer(salt), iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-CBC", length: 256 },
    false,
    ["encrypt"],
  );
  const cipherText = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: "AES-CBC", iv: asArrayBuffer(iv) }, aesKey, asArrayBuffer(plain)),
  );
  const kdfAlg = derSeq(
    derOid(OID_PBKDF2),
    derSeq(derOctetString(salt), derInt(iterations), derSeq(derOid(OID_HMAC_SHA256), derNull())),
  );
  const encScheme = derSeq(derOid(OID_AES256_CBC), derOctetString(iv));
  const algIdDer = derSeq(derOid(OID_PBES2), derSeq(kdfAlg, encScheme));
  return { algIdDer, cipherText };
}

function readBagLocalKeyId(bagNode: BerNode): Uint8Array | undefined {
  const attrs = bagNode.children[2];
  if (!attrs) return undefined;
  for (const attr of attrs.children) {
    if (attr.children.length < 2) continue;
    if (decodeOid(attr.children[0].content) === OID_LOCAL_KEY_ID) {
      const val = attr.children[1].children[0];
      if (val) return berOctetBytes(val);
    }
  }
  return undefined;
}

function rsaModulusFromPkcs8(pkcs8: Uint8Array): Uint8Array | null {
  try {
    const top = parseDerNode(pkcs8);
    const privOctet = top.children[2];
    if (!privOctet) return null;
    const rsaSeq = parseDerNode(privOctet.content);
    return rsaSeq.children[1]?.content ?? null;
  } catch {
    return null;
  }
}

function rsaModulusFromCertDer(certDer: Uint8Array): Uint8Array | null {
  try {
    const parsed = parseX509Cert(certDer);
    const spki = parseDerNode(parsed.spkiRaw);
    const bits = spki.children[1];
    if (!bits || bits.content.length < 2) return null;
    const rsaPub = parseDerNode(bits.content.subarray(1));
    return rsaPub.children[0]?.content ?? null;
  } catch {
    return null;
  }
}

/**
 * Parse a PKCS#12 (`.p12` / `.pfx`) archive into a PKCS#8 private key and
 * matching leaf certificate + any intermediate CA certificates.
 */
export async function parsePkcs12(
  bytes: Uint8Array,
  passphrase: string,
): Promise<{ pkcs8Der: Uint8Array; leafCertDer: Uint8Array; chainCertDers: Uint8Array[] }> {
  const pfx = parseBerNode(bytes, 0);
  if (pfx.tag !== 0x30 || pfx.children.length < 2) {
    throw new Error("Invalid PKCS#12 archive structure.");
  }
  const authSafe = pfx.children[1];
  const authOid = authSafe.children[0] ? decodeOid(authSafe.children[0].content) : "";
  if (authOid !== OID_DATA || !authSafe.children[1]?.children[0]) {
    throw new Error("PKCS#12 authSafe is missing Data content.");
  }
  const authContent = berOctetBytes(authSafe.children[1].children[0]);

  const macData = pfx.children[2];
  if (macData && macData.tag === 0x30 && macData.children.length >= 2) {
    const digestInfo = macData.children[0];
    const macSalt = berOctetBytes(macData.children[1]);
    const macIters = macData.children[2] ? Math.max(1, readAsnInt(macData.children[2])) : 1;
    const algOid = digestInfo.children[0]?.children[0] ? decodeOid(digestInfo.children[0].children[0].content) : "";
    const expectedMac = digestInfo.children[1] ? berOctetBytes(digestInfo.children[1]) : new Uint8Array(0);
    const info = hashForDigestOid(algOid);
    if (info && expectedMac.length > 0) {
      const macKey = await pkcs12Kdf(passphrase, macSalt, macIters, 3, info.u, info.hash, info.v, info.u);
      const hmacKey = await globalThis.crypto.subtle.importKey(
        "raw",
        asArrayBuffer(macKey),
        { name: "HMAC", hash: info.hash },
        false,
        ["sign"],
      );
      const actualMac = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", hmacKey, asArrayBuffer(authContent)));
      if (!bytesEqual(actualMac, expectedMac)) {
        throw new Error("Wrong passphrase for PKCS#12 digital ID");
      }
    }
  }

  const safeSeq = parseBerNode(authContent, 0);
  if (safeSeq.tag !== 0x30) throw new Error("Malformed PKCS#12 AuthenticatedSafe.");

  const keys: Array<{ pkcs8: Uint8Array; localKeyId?: Uint8Array }> = [];
  const certs: Array<{ der: Uint8Array; localKeyId?: Uint8Array }> = [];

  const processSafeContents = async (safeContentsDer: Uint8Array) => {
    const seq = parseBerNode(safeContentsDer, 0);
    for (const bag of seq.children) {
      const bagOid = bag.children[0] ? decodeOid(bag.children[0].content) : "";
      const bagValWrap = bag.children[1];
      const bagVal = bagValWrap?.children[0];
      if (!bagVal) continue;
      const localKeyId = readBagLocalKeyId(bag);
      if (bagOid === OID_KEY_BAG) {
        keys.push({ pkcs8: safeContentsDer.subarray(bagVal.start, bagVal.end), localKeyId });
      } else if (bagOid === OID_SHROUDED_KEY_BAG) {
        const algSeq = bagVal.children[0];
        const cipherNode = bagVal.children[1];
        if (!algSeq || !cipherNode) continue;
        const pkcs8 = await pbes2Decrypt(algSeq, berOctetBytes(cipherNode), passphrase);
        keys.push({ pkcs8, localKeyId });
      } else if (bagOid === OID_CERT_BAG) {
        const certOid = bagVal.children[0] ? decodeOid(bagVal.children[0].content) : "";
        const innerCert = bagVal.children[1]?.children[0];
        if (certOid === OID_X509_CERT && innerCert) {
          certs.push({ der: berOctetBytes(innerCert), localKeyId });
        }
      }
    }
  };

  for (const ci of safeSeq.children) {
    const ciOid = ci.children[0] ? decodeOid(ci.children[0].content) : "";
    const wrapped = ci.children[1]?.children[0];
    if (!wrapped) continue;
    if (ciOid === OID_DATA) {
      await processSafeContents(berOctetBytes(wrapped));
    } else if (ciOid === OID_ENCRYPTED_DATA) {
      const encInfo = wrapped.children[1];
      const algSeq = encInfo?.children[1];
      const encContent = encInfo?.children[2];
      if (!algSeq || !encContent) continue;
      const plain = await pbes2Decrypt(algSeq, berOctetBytes(encContent), passphrase);
      await processSafeContents(plain);
    }
  }

  if (keys.length === 0 || certs.length === 0) {
    throw new Error("The PKCS#12 file does not contain both a private key and an X.509 certificate.");
  }

  const chosenKey = keys[0];
  let leafIdx = -1;
  if (chosenKey.localKeyId) {
    leafIdx = certs.findIndex((c) => c.localKeyId && bytesEqual(c.localKeyId, chosenKey.localKeyId!));
  }
  if (leafIdx < 0) {
    const keyMod = rsaModulusFromPkcs8(chosenKey.pkcs8);
    if (keyMod) {
      leafIdx = certs.findIndex((c) => {
        const cm = rsaModulusFromCertDer(c.der);
        return cm ? bytesEqual(cm, keyMod) : false;
      });
    }
  }
  if (leafIdx < 0) leafIdx = 0;

  const leafCertDer = certs[leafIdx].der;
  const chainCertDers = certs.filter((_, i) => i !== leafIdx).map((c) => c.der);
  return { pkcs8Der: chosenKey.pkcs8, leafCertDer, chainCertDers };
}

function encodeAttrLocalKeyId(keyId: Uint8Array): Uint8Array {
  return derSeq(derOid(OID_LOCAL_KEY_ID), derSet(derOctetString(keyId)));
}

function encodeAttrFriendlyName(name: string): Uint8Array {
  return derSeq(derOid(OID_FRIENDLY_NAME), derSet(derTag(0x1e, encodeBmpPassword(name, false))));
}

/**
 * Package a PKCS#8 private key, leaf certificate, and optional chain into a
 * passphrase-protected AES-256 PBES2 + HMAC-SHA256 PKCS#12 (`.p12`) archive.
 */
export async function buildPkcs12(opts: {
  pkcs8Der: Uint8Array;
  certDer: Uint8Array;
  chainCertDers?: Uint8Array[];
  passphrase: string;
  friendlyName?: string;
}): Promise<Uint8Array> {
  if (!opts.passphrase) throw new Error("Enter a passphrase to protect the exported .p12 backup.");
  const keyId = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-1", asArrayBuffer(opts.certDer)));

  const keyAttrs = [encodeAttrLocalKeyId(keyId)];
  if (opts.friendlyName?.trim()) keyAttrs.push(encodeAttrFriendlyName(opts.friendlyName.trim()));

  const { algIdDer: keyAlgDer, cipherText: encKeyBytes } = await pbes2Encrypt(opts.pkcs8Der, opts.passphrase);
  const shroudedKeyInfo = derSeq(keyAlgDer, derOctetString(encKeyBytes));
  const keyBag = derSeq(derOid(OID_SHROUDED_KEY_BAG), derExplicit(0, shroudedKeyInfo), derSet(...keyAttrs));
  const keySafe = derSeq(derOid(OID_DATA), derExplicit(0, derOctetString(derSeq(keyBag))));

  const allCerts = [opts.certDer, ...(opts.chainCertDers ?? [])];
  const certBags = allCerts.map((der, idx) => {
    const attrs =
      idx === 0
        ? [encodeAttrLocalKeyId(keyId), ...(opts.friendlyName?.trim() ? [encodeAttrFriendlyName(opts.friendlyName.trim())] : [])]
        : [];
    const bagVal = derSeq(derOid(OID_X509_CERT), derExplicit(0, derOctetString(der)));
    return attrs.length > 0
      ? derSeq(derOid(OID_CERT_BAG), derExplicit(0, bagVal), derSet(...attrs))
      : derSeq(derOid(OID_CERT_BAG), derExplicit(0, bagVal));
  });
  const certPlain = derSeq(...certBags);
  const { algIdDer: certAlgDer, cipherText: encCertBytes } = await pbes2Encrypt(certPlain, opts.passphrase);
  const encryptedData = derSeq(
    derInt(0),
    derSeq(derOid(OID_DATA), certAlgDer, derTag(0x80, encCertBytes)),
  );
  const certSafe = derSeq(derOid(OID_ENCRYPTED_DATA), derExplicit(0, encryptedData));

  const authSafeContent = derSeq(certSafe, keySafe);
  const authSafe = derSeq(derOid(OID_DATA), derExplicit(0, derOctetString(authSafeContent)));

  const macSalt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const macIters = 100_000;
  const macKey = await pkcs12Kdf(opts.passphrase, macSalt, macIters, 3, 32, "SHA-256", 64, 32);
  const hmacKey = await globalThis.crypto.subtle.importKey(
    "raw",
    asArrayBuffer(macKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const macBytes = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", hmacKey, asArrayBuffer(authSafeContent)));
  const digestInfo = derSeq(derSeq(derOid(OID_SHA256), derNull()), derOctetString(macBytes));
  const macData = derSeq(digestInfo, derOctetString(macSalt), derInt(macIters));

  return derSeq(derInt(3), authSafe, macData);
}
