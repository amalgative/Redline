import type { DigitalId, DigitalIdDetails } from "../../ipc/commands";
import {
  asArrayBuffer,
  base64ToBytes,
  bytesToBase64,
  decodeOid,
  derBitString,
  derExplicit,
  derIa5,
  derInt,
  derNull,
  derOctetString,
  derOid,
  derPrintable,
  derSeq,
  derSet,
  derTag,
  derUnsignedInt,
  derUtf8,
  derX509Time,
  parseDerNode,
  parseX509Cert,
  pemDecode,
  pemEncode,
  sha256Hex,
} from "./webAsn1";
import { buildPkcs12, parsePkcs12 } from "./webPkcs12";

const LS_IDS = "amalgative-web-digital-ids";
const LS_TRUSTED = "amalgative-web-trusted-certs";
const PBKDF2_ITERS = 210_000;

interface StoredIdentity {
  id: string;
  subject: string;
  dn?: string;
  issuer: string;
  fingerprint: string;
  selfSigned: boolean;
  certBase64: string;
  chainBase64?: string[];
  saltBase64: string;
  ivBase64: string;
  encKeyBase64: string;
}

interface StoredTrusted {
  id: string;
  subject: string;
  dn?: string;
  issuer: string;
  fingerprint: string;
  selfSigned: boolean;
  certBase64: string;
}

const memoryStorage = new Map<string, string>();

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage.getItem(key) : memoryStorage.get(key) ?? null;
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  const s = JSON.stringify(value);
  try {
    if (typeof globalThis.localStorage !== "undefined") {
      globalThis.localStorage.setItem(key, s);
      return;
    }
  } catch {
    // Fall through to memory storage
  }
  memoryStorage.set(key, s);
}

function toDigitalId(r: {
  id: string;
  subject: string;
  dn?: string;
  issuer: string;
  fingerprint: string;
  selfSigned: boolean;
  certBase64?: string;
}): DigitalId {
  let dn = r.dn;
  let notBefore: number | undefined;
  let notAfter: number | undefined;
  if (r.certBase64) {
    try {
      const parsed = parseX509Cert(base64ToBytes(r.certBase64));
      if (!dn) dn = parsed.subjectDn;
      if (parsed.notBefore > 0) notBefore = parsed.notBefore;
      if (parsed.notAfter > 0) notAfter = parsed.notAfter;
    } catch {
      // Leave dn / validity dates undefined for unparseable legacy entries
    }
  }
  return {
    id: r.id,
    subject: r.subject,
    commonName: r.subject,
    ...(dn ? { dn } : {}),
    issuer: r.issuer,
    fingerprint: r.fingerprint,
    selfSigned: r.selfSigned,
    ...(notBefore !== undefined ? { notBefore } : {}),
    ...(notAfter !== undefined ? { notAfter } : {}),
  };
}

function makeSlug(subject: string, fingerprint: string): string {
  const clean =
    subject
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "id";
  return `${clean}-${fingerprint.slice(0, 8)}`;
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  name: "AES-GCM" | "AES-CBC",
  length: 128 | 192 | 256,
  hash: "SHA-1" | "SHA-256" | "SHA-512",
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return await globalThis.crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: asArrayBuffer(salt), iterations, hash },
    baseKey,
    { name, length },
    false,
    usages,
  );
}

async function encryptPkcs8(pkcs8: Uint8Array, passphrase: string): Promise<{
  saltBase64: string;
  ivBase64: string;
  encKeyBase64: string;
}> {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERS, "AES-GCM", 256, "SHA-256", ["encrypt"]);
  const cipher = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: asArrayBuffer(iv) }, key, asArrayBuffer(pkcs8)),
  );
  return {
    saltBase64: bytesToBase64(salt),
    ivBase64: bytesToBase64(iv),
    encKeyBase64: bytesToBase64(cipher),
  };
}

async function decryptPkcs8(rec: StoredIdentity, passphrase: string): Promise<Uint8Array> {
  const salt = base64ToBytes(rec.saltBase64);
  const iv = base64ToBytes(rec.ivBase64);
  const cipher = base64ToBytes(rec.encKeyBase64);
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERS, "AES-GCM", 256, "SHA-256", ["decrypt"]);
  try {
    return new Uint8Array(
      await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: asArrayBuffer(iv) }, key, asArrayBuffer(cipher)),
    );
  } catch {
    throw new Error("Wrong passphrase for digital ID");
  }
}

async function importRsaSignKey(pkcs8: Uint8Array): Promise<CryptoKey> {
  try {
    return await globalThis.crypto.subtle.importKey(
      "pkcs8",
      asArrayBuffer(pkcs8),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch (e) {
    throw new Error(
      `This browser signer currently supports RSA PKCS#8 keys (${e instanceof Error ? e.message : String(e)})`,
    );
  }
}

/** Wrap a PKCS#1 RSAPrivateKey DER inside PKCS#8 PrivateKeyInfo. */
function wrapPkcs1InPkcs8(pkcs1Der: Uint8Array): Uint8Array {
  return derSeq(
    derInt(0),
    derSeq(derOid("1.2.840.113549.1.1.1"), derNull()),
    derOctetString(pkcs1Der),
  );
}

/** Decrypt PKCS#8 EncryptedPrivateKeyInfo when encrypted with PBES2 + PBKDF2 + AES-CBC. */
async function decryptEncryptedPkcs8(der: Uint8Array, passphrase: string): Promise<Uint8Array> {
  const root = parseDerNode(der);
  if (root.children.length < 2) throw new Error("Invalid EncryptedPrivateKeyInfo");
  const encAlg = root.children[0];
  const encData = root.children[1].content;
  const algOid = encAlg.children[0] ? decodeOid(encAlg.children[0].content) : "";
  if (algOid !== "1.2.840.113549.1.5.13") {
    throw new Error(
      "Legacy password-protected key format is not supported in browser import — re-export as unencrypted or AES-PBES2 PKCS#8 PEM, or import in the desktop app.",
    );
  }
  const pbes2Params = encAlg.children[1];
  const kdfNode = pbes2Params?.children[0];
  const encSchemeNode = pbes2Params?.children[1];
  const kdfParams = kdfNode?.children[1];
  const salt = kdfParams?.children[0]?.content;
  const iterNode = kdfParams?.children[1];
  let iterations = 0;
  for (const b of iterNode?.content ?? []) iterations = (iterations << 8) | b;
  // Optional keyLength INT, optional prf AlgorithmIdentifier
  let hash: "SHA-1" | "SHA-256" | "SHA-512" = "SHA-1";
  for (const c of kdfParams?.children.slice(2) ?? []) {
    if (c.tag === 0x30 && c.children[0]) {
      const prfOid = decodeOid(c.children[0].content);
      if (prfOid === "1.2.840.113549.2.9") hash = "SHA-256";
      else if (prfOid === "1.2.840.113549.2.11") hash = "SHA-512";
    }
  }
  const schemeOid = encSchemeNode?.children[0] ? decodeOid(encSchemeNode.children[0].content) : "";
  const aesLen: 128 | 192 | 256 | null =
    schemeOid === "2.16.840.1.101.3.4.1.2"
      ? 128
      : schemeOid === "2.16.840.1.101.3.4.1.22"
        ? 192
        : schemeOid === "2.16.840.1.101.3.4.1.42"
          ? 256
          : null;
  const iv = encSchemeNode?.children[1]?.content;
  if (!salt || !iterations || !aesLen || !iv) {
    throw new Error("Unsupported PBES2 encryption parameters for browser key import.");
  }
  const key = await deriveAesKey(passphrase, salt, iterations, "AES-CBC", aesLen, hash, ["decrypt"]);
  try {
    return new Uint8Array(
      await globalThis.crypto.subtle.decrypt({ name: "AES-CBC", iv: asArrayBuffer(iv) }, key, asArrayBuffer(encData)),
    );
  } catch {
    throw new Error("Wrong passphrase for encrypted private key");
  }
}

export async function webIdList(): Promise<DigitalId[]> {
  return readJson<StoredIdentity[]>(LS_IDS, [])
    .map(toDigitalId)
    .sort((a, b) => a.subject.localeCompare(b.subject));
}

export async function webIdListTrusted(): Promise<DigitalId[]> {
  return readJson<StoredTrusted[]>(LS_TRUSTED, [])
    .map(toDigitalId)
    .sort((a, b) => a.subject.localeCompare(b.subject));
}

export async function webIdGenerate(
  commonName: string,
  passphrase: string,
  details?: DigitalIdDetails,
): Promise<DigitalId> {
  const cn = commonName.trim();
  if (!cn) throw new Error("Enter a common name for the digital ID.");
  if (!passphrase) throw new Error("Enter a passphrase to protect the private key.");

  const country = details?.country?.trim().toUpperCase() ?? "";
  if (country && !/^[A-Z]{2}$/.test(country)) {
    throw new Error("Country must be a 2-letter ISO code (e.g. US).");
  }
  const email = details?.email?.trim() ?? "";
  if (email && /[^\x20-\x7e]/.test(email)) {
    throw new Error("Email must use standard ASCII characters.");
  }
  const org = details?.organization?.trim() ?? "";
  const orgUnit = details?.organizationalUnit?.trim() ?? "";

  const pair = await globalThis.crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );

  const spkiDer = new Uint8Array(await globalThis.crypto.subtle.exportKey("spki", pair.publicKey));
  const pkcs8Der = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey));

  const serialBytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  serialBytes[0] = (serialBytes[0] & 0x7f) | 0x01;

  const sigAlg = derSeq(derOid("1.2.840.113549.1.1.11"), derNull()); // sha256WithRSAEncryption
  const rdns: Uint8Array[] = [];
  if (country) rdns.push(derSet(derSeq(derOid("2.5.4.6"), derPrintable(country))));
  if (email) rdns.push(derSet(derSeq(derOid("1.2.840.113549.1.9.1"), derIa5(email))));
  if (org) rdns.push(derSet(derSeq(derOid("2.5.4.10"), derUtf8(org))));
  if (orgUnit) rdns.push(derSet(derSeq(derOid("2.5.4.11"), derUtf8(orgUnit))));
  rdns.push(derSet(derSeq(derOid("2.5.4.3"), derUtf8(cn))));
  const nameDer = derSeq(...rdns);
  const now = Date.now();
  const notBefore = new Date(now - 5 * 60_000);
  const notAfter = new Date(now + 5 * 365 * 86_400_000);
  const validity = derSeq(derX509Time(notBefore), derX509Time(notAfter));

  const boolTrue = derTag(0x01, Uint8Array.of(0xff));
  const basicConstraints = derSeq(derOid("2.5.29.19"), boolTrue, derOctetString(derSeq()));
  const keyUsage = derSeq(derOid("2.5.29.15"), boolTrue, derOctetString(derBitString(Uint8Array.of(0xc0), 6)));
  const extensions = derExplicit(3, derSeq(basicConstraints, keyUsage));

  const tbs = derSeq(
    derExplicit(0, derInt(2)), // X.509 v3
    derUnsignedInt(serialBytes),
    sigAlg,
    nameDer,
    validity,
    nameDer,
    spkiDer,
    extensions,
  );

  const sig = new Uint8Array(
    await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, asArrayBuffer(tbs)),
  );
  const certDer = derSeq(tbs, sigAlg, derBitString(sig, 0));

  const parsed = parseX509Cert(certDer);
  const fingerprint = await sha256Hex(certDer);
  const id = makeSlug(parsed.subjectCn, fingerprint);
  const encrypted = await encryptPkcs8(pkcs8Der, passphrase);

  const record: StoredIdentity = {
    id,
    subject: parsed.subjectCn,
    dn: parsed.subjectDn,
    issuer: parsed.issuerCn,
    fingerprint,
    selfSigned: true,
    certBase64: bytesToBase64(certDer),
    ...encrypted,
  };

  const list = readJson<StoredIdentity[]>(LS_IDS, []).filter((x) => x.id !== id);
  list.push(record);
  writeJson(LS_IDS, list);
  return toDigitalId(record);
}

export async function webIdImportBytes(bytes: Uint8Array, passphrase: string): Promise<DigitalId> {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 64));
  let pkcs8Der: Uint8Array;
  let leafCertDer: Uint8Array;
  let chainCertDers: Uint8Array[] = [];

  if (!head.includes("-----BEGIN ")) {
    const p12 = await parsePkcs12(bytes, passphrase);
    pkcs8Der = p12.pkcs8Der;
    leafCertDer = p12.leafCertDer;
    chainCertDers = p12.chainCertDers;
  } else {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const blocks = pemDecode(text);
    const certBlocks = blocks.filter((b) => b.label === "CERTIFICATE");
    if (certBlocks.length === 0) throw new Error("PEM file does not contain a CERTIFICATE block.");
    leafCertDer = certBlocks[0].der;
    chainCertDers = certBlocks.slice(1).map((b) => b.der);

    const encKeyBlock = blocks.find((b) => b.label === "ENCRYPTED PRIVATE KEY");
    const plainKeyBlock = blocks.find((b) => b.label === "PRIVATE KEY");
    const rsaKeyBlock = blocks.find((b) => b.label === "RSA PRIVATE KEY");

    if (plainKeyBlock) {
      pkcs8Der = plainKeyBlock.der;
    } else if (rsaKeyBlock) {
      pkcs8Der = wrapPkcs1InPkcs8(rsaKeyBlock.der);
    } else if (encKeyBlock) {
      pkcs8Der = await decryptEncryptedPkcs8(encKeyBlock.der, passphrase);
    } else {
      throw new Error("PEM file does not contain a PRIVATE KEY or ENCRYPTED PRIVATE KEY block.");
    }
  }

  await importRsaSignKey(pkcs8Der);
  const parsed = parseX509Cert(leafCertDer);
  const fingerprint = await sha256Hex(leafCertDer);
  const id = makeSlug(parsed.subjectCn, fingerprint);
  const encrypted = await encryptPkcs8(pkcs8Der, passphrase);

  const record: StoredIdentity = {
    id,
    subject: parsed.subjectCn,
    dn: parsed.subjectDn,
    issuer: parsed.issuerCn,
    fingerprint,
    selfSigned: parsed.selfSigned,
    certBase64: bytesToBase64(leafCertDer),
    ...(chainCertDers.length > 0 ? { chainBase64: chainCertDers.map(bytesToBase64) } : {}),
    ...encrypted,
  };
  const list = readJson<StoredIdentity[]>(LS_IDS, []).filter((x) => x.id !== id);
  list.push(record);
  writeJson(LS_IDS, list);
  return toDigitalId(record);
}

export async function webIdExportPkcs12(
  id: string,
  passphrase: string,
): Promise<{ filename: string; bytes: Uint8Array }> {
  const rec = readJson<StoredIdentity[]>(LS_IDS, []).find((x) => x.id === id);
  if (!rec) throw new Error(`Digital ID “${id}” was not found.`);
  const pkcs8Der = await decryptPkcs8(rec, passphrase);
  const certDer = base64ToBytes(rec.certBase64);
  const chainCertDers = (rec.chainBase64 ?? []).map(base64ToBytes);
  const bytes = await buildPkcs12({
    pkcs8Der,
    certDer,
    chainCertDers,
    passphrase,
    friendlyName: rec.subject,
  });
  return { filename: `${rec.id}.p12`, bytes };
}

export async function webIdUnlock(
  id: string,
  passphrase: string,
): Promise<{
  privateKey: CryptoKey;
  certDer: Uint8Array;
  chainDers: Uint8Array[];
  subject: string;
  dn: string;
  email?: string;
}> {
  const rec = readJson<StoredIdentity[]>(LS_IDS, []).find((x) => x.id === id);
  if (!rec) throw new Error(`Digital ID “${id}” was not found.`);
  const pkcs8 = await decryptPkcs8(rec, passphrase);
  const privateKey = await importRsaSignKey(pkcs8);
  const certDer = base64ToBytes(rec.certBase64);
  const chainDers = (rec.chainBase64 ?? []).map(base64ToBytes);
  let dn = rec.dn ?? rec.subject;
  let email: string | undefined;
  try {
    const parsed = parseX509Cert(certDer);
    dn = parsed.subjectDn || dn;
    email = parsed.subjectEmail;
  } catch {
    // Fall back to stored subject/dn
  }
  return { privateKey, certDer, chainDers, subject: rec.subject, dn, email };
}

export async function webIdExport(id: string): Promise<string> {
  const rec = readJson<StoredIdentity[]>(LS_IDS, []).find((x) => x.id === id);
  if (!rec) throw new Error(`Digital ID “${id}” was not found.`);
  return pemEncode("CERTIFICATE", base64ToBytes(rec.certBase64));
}

export async function webIdDelete(id: string): Promise<void> {
  const next = readJson<StoredIdentity[]>(LS_IDS, []).filter((x) => x.id !== id);
  writeJson(LS_IDS, next);
}

export async function webIdTrust(pem: string): Promise<DigitalId> {
  const all = await webIdTrustBundle(pem);
  return all[0];
}

export async function webIdTrustBundle(pem: string): Promise<DigitalId[]> {
  const certBlocks = pemDecode(pem).filter((b) => b.label === "CERTIFICATE");
  if (certBlocks.length === 0) {
    throw new Error("Provide one or more valid PEM certificates (-----BEGIN CERTIFICATE-----).");
  }
  let list = readJson<StoredTrusted[]>(LS_TRUSTED, []);
  const out: DigitalId[] = [];
  for (const certBlock of certBlocks) {
    const parsed = parseX509Cert(certBlock.der);
    const fingerprint = await sha256Hex(certBlock.der);
    const id = makeSlug(parsed.subjectCn, fingerprint);
    const rec: StoredTrusted = {
      id,
      subject: parsed.subjectCn,
      dn: parsed.subjectDn,
      issuer: parsed.issuerCn,
      fingerprint,
      selfSigned: parsed.selfSigned,
      certBase64: bytesToBase64(certBlock.der),
    };
    list = list.filter((x) => x.id !== id);
    list.push(rec);
    out.push(toDigitalId(rec));
  }
  writeJson(LS_TRUSTED, list);
  return out;
}

export async function webIdUntrust(id: string): Promise<void> {
  const next = readJson<StoredTrusted[]>(LS_TRUSTED, []).filter((x) => x.id !== id);
  writeJson(LS_TRUSTED, next);
}

export async function webIdExportTrusted(id: string): Promise<string> {
  const rec = readJson<StoredTrusted[]>(LS_TRUSTED, []).find((x) => x.id === id);
  if (!rec) throw new Error(`Trusted certificate “${id}” was not found.`);
  return pemEncode("CERTIFICATE", base64ToBytes(rec.certBase64));
}

export function webTrustedCertDers(): Uint8Array[] {
  return readJson<StoredTrusted[]>(LS_TRUSTED, []).map((r) => base64ToBytes(r.certBase64));
}
