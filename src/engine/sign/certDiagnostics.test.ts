import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseCertificate } from "./certDiagnostics.ts";

test("diagnoseCertificate classifies valid, expiringSoon, expired, notYetValid, selfSigned, and unknown", () => {
  const now = Date.parse("2026-12-19T00:00:00Z");
  const day = 86_400_000;

  assert.equal(diagnoseCertificate({ notBefore: now + day * 5, notAfter: now + day * 60 }, now).status, "notYetValid");
  assert.equal(diagnoseCertificate({ notBefore: now - day * 60, notAfter: now - day }, now).status, "expired");
  assert.equal(diagnoseCertificate({ notBefore: now - day * 10, notAfter: now + day * 10 }, now).status, "expiringSoon");
  assert.equal(diagnoseCertificate({ notBefore: now - day * 10, notAfter: now + day * 90, issuer: "A", subject: "A" }, now).status, "selfSigned");
  assert.equal(diagnoseCertificate({ notBefore: now - day * 10, notAfter: now + day * 90, chain: ["leaf", "root"] }, now).status, "valid");
  assert.equal(diagnoseCertificate({}, now).status, "unknown");
});
