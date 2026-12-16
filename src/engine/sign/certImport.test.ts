import { test } from "node:test";
import assert from "node:assert/strict";
import { webIdExport, webIdGenerate } from "./webIdStore.ts";
import { pemDecode, concatBytes } from "./webAsn1.ts";
import {
  classifySignatureImportBytes,
  extractCertificatesFromBytes,
  normalizePrivateKeyPem,
} from "./certImport.ts";

test("extractCertificatesFromBytes handles PEM .cer and binary DER .cer (single & concatenated)", async () => {
  const idA = await webIdGenerate("Alice PE", "pass-a", { email: "alice@example.com" });
  const pemA = await webIdExport(idA.id);
  const derA = pemDecode(pemA)[0]!.der;

  const idB = await webIdGenerate("Bob SE", "pass-b", { email: "bob@example.com" });
  const pemB = await webIdExport(idB.id);
  const derB = pemDecode(pemB)[0]!.der;

  // PEM ASCII .cer
  const fromPem = extractCertificatesFromBytes(new TextEncoder().encode(pemA));
  assert.equal(fromPem.format, "pem");
  assert.equal(fromPem.certs.length, 1);
  assert.equal(fromPem.certs[0]?.subjectCn, "Alice PE");
  assert.ok(fromPem.pemBundle.includes("-----BEGIN CERTIFICATE-----"));

  // Single binary DER .cer
  const fromDer = extractCertificatesFromBytes(derA);
  assert.equal(fromDer.format, "der");
  assert.equal(fromDer.certs.length, 1);
  assert.equal(fromDer.certs[0]?.subjectCn, "Alice PE");
  assert.ok(fromDer.pemBundle.includes("-----BEGIN CERTIFICATE-----"));

  // Concatenated multi-cert binary DER bundle
  const fromMultiDer = extractCertificatesFromBytes(concatBytes(derA, derB));
  assert.equal(fromMultiDer.format, "der");
  assert.equal(fromMultiDer.certs.length, 2);
  assert.equal(fromMultiDer.certs[0]?.subjectCn, "Alice PE");
  assert.equal(fromMultiDer.certs[1]?.subjectCn, "Bob SE");

  // Garbage rejected cleanly
  assert.throws(() => extractCertificatesFromBytes(new Uint8Array([1, 2, 3, 4])), /Unsupported certificate format/);
});

test("classifySignatureImportBytes detects .cer public certs vs key bundles vs pkcs12", async () => {
  const id = await webIdGenerate("Cert Only", "pw");
  const pem = await webIdExport(id.id);
  const der = pemDecode(pem)[0]!.der;

  const cDer = classifySignatureImportBytes(der);
  assert.equal(cDer.kind, "public-cert-only");
  if (cDer.kind === "public-cert-only") {
    assert.equal(cDer.certs[0]?.subjectCn, "Cert Only");
  }

  const cPemWithKey = classifySignatureImportBytes(
    new TextEncoder().encode(`${pem}\n-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----`),
  );
  assert.equal(cPemWithKey.kind, "pem-with-key");

  // Random DER SEQUENCE not matching an X.509 cert classifies as pkcs12 candidate
  const cP12 = classifySignatureImportBytes(new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x03]));
  assert.equal(cP12.kind, "pkcs12");

  const normKey = normalizePrivateKeyPem(new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x00]));
  assert.ok(normKey.includes("-----BEGIN PRIVATE KEY-----"));
});
