import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  buildSigningAuditCertificatePdf,
  createSignatureRequest,
  formatSigReqChatRecord,
  nextEligibleSigners,
  parseSigReqFromChatMessages,
  recordSignerEvent,
} from "./signatureRequest.ts";

describe("Multi-Signer E-Signature Requests", () => {
  it("enforces sequential vs parallel routing and builds Signing Audit Certificate PDF", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const pdfBytes = await doc.save();

    const env = await createSignatureRequest({
      title: "GMP Contract Exhibits",
      documentName: "Contract.pdf",
      pdfBytes,
      createdBy: "PM Lead",
      routingOrder: "sequential",
      signers: [
        { name: "Architect", email: "arch@example.com", role: "Architect" },
        { name: "Owner", email: "owner@example.com", role: "Owner" },
      ],
    });
    assert.equal(env.status, "sent");
    assert.equal(env.documentSha256.length, 64);

    // Sequential: only Signer 1 eligible initially
    assert.deepEqual(
      nextEligibleSigners(env).map((s) => s.name),
      ["Architect"],
    );

    const step1 = recordSignerEvent(env, env.signers[0]!.id, "signed", "Approved R1");
    assert.equal(step1.status, "sent");
    assert.deepEqual(
      nextEligibleSigners(step1).map((s) => s.name),
      ["Owner"],
    );

    const step2 = recordSignerEvent(step1, step1.signers[1]!.id, "signed");
    assert.equal(step2.status, "completed");
    assert.equal(nextEligibleSigners(step2).length, 0);

    // Plan Room chat serialization round-trip
    const chatRec = formatSigReqChatRecord(step2);
    const parsed = parseSigReqFromChatMessages([{ body: chatRec, at: Date.now() }]);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.status, "completed");

    // Certificate PDF appends a summary page onto basePdfBytes
    const certBytes = await buildSigningAuditCertificatePdf(step2, pdfBytes);
    const certDoc = await PDFDocument.load(certBytes);
    assert.equal(certDoc.getPageCount(), 2);
  });
});
