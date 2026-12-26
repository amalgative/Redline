import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  buildSigningAuditCertificatePdf,
  createSignatureRequest,
  decodeSigningPacketFragment,
  encodeSigningPacketFragment,
  formatSigReqChatRecord,
  mergeSignatureRequestEnvelopes,
  nextEligibleSigners,
  parseSigReqFromChatMessages,
  parseSignatureRequestJson,
  recordSignerEvent,
  signRequestCanDischarge,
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

  it("merges concurrent signer events, parses JSON packages, and round-trips URL packet fragments", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const pdfBytes = await doc.save();

    const base = await createSignatureRequest({
      title: "Change Order #4",
      documentName: "CO-4.pdf",
      pdfBytes,
      createdBy: "GC",
      routingOrder: "parallel",
      signers: [
        { name: "Sub A", email: "a@example.com", role: "Sub" },
        { name: "Owner B", email: "b@example.com", role: "Owner" },
      ],
      server: "https://server.example.com",
      planroomCode: "PR-404",
      fileId: "file-9",
    });
    assert.equal(base.server, "https://server.example.com");
    assert.equal(base.planroomCode, "PR-404");
    assert.equal(base.fileId, "file-9");

    const branchA = recordSignerEvent(base, base.signers[0]!.id, "signed", "OK", 2000);
    const branchB = recordSignerEvent(base, base.signers[1]!.id, "declined", "Revise fee", 2500);
    const merged = mergeSignatureRequestEnvelopes(branchA, branchB);
    assert.equal(merged.signers[0]!.status, "signed");
    assert.equal(merged.signers[1]!.status, "declined");
    assert.equal(merged.status, "sent");
    assert.equal(merged.events.length, 3);
    assert.equal(merged.planroomCode, "PR-404");

    const parsedJson = parseSignatureRequestJson(JSON.stringify(merged));
    assert.ok(parsedJson);
    assert.equal(parsedJson.id, merged.id);
    assert.equal(parseSignatureRequestJson("not-json"), null);

    const frag = encodeSigningPacketFragment(merged);
    const decoded = decodeSigningPacketFragment(`#sigpkt=${frag}`);
    assert.ok(decoded);
    assert.equal(decoded.id, merged.id);
    assert.equal(decoded.fileId, "file-9");
  });

  it("tracks signedSha256 and recordJobId across events/merge and matches Record signRequestCanDischarge", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const pdfBytes = await doc.save();
    const signedHash = "f".repeat(64);

    const env = await createSignatureRequest({
      title: "CO #7 Approval",
      documentName: "CO-7.pdf",
      pdfBytes,
      createdBy: "Record",
      routingOrder: "sequential",
      signers: [
        { name: "GC", email: "gc@example.com", role: "GC" },
        { name: "Owner", email: "owner@example.com", role: "Owner" },
      ],
      recordJobId: "job-42",
      recordWorkspace: "ws-main",
    });
    assert.equal(signRequestCanDischarge(null), false);
    assert.equal(signRequestCanDischarge(env), false);

    const s1 = recordSignerEvent(env, env.signers[0]!.id, "signed", "Signed", 1000, "b".repeat(64));
    assert.equal(signRequestCanDischarge(s1), false);
    assert.equal(s1.signedSha256, "b".repeat(64));

    const declined = recordSignerEvent(s1, s1.signers[1]!.id, "declined", "Needs revision", 2000);
    assert.equal(signRequestCanDischarge(declined), false);

    const s2 = recordSignerEvent(s1, s1.signers[1]!.id, "signed", "Approved", 3000, signedHash);
    assert.equal(signRequestCanDischarge(s2), true);
    assert.equal(s2.signedSha256, signedHash);
    assert.equal(s2.recordJobId, "job-42");
    assert.equal(s2.recordWorkspace, "ws-main");

    const merged = mergeSignatureRequestEnvelopes(env, s2);
    assert.equal(merged.signedSha256, signedHash);
    assert.equal(merged.recordJobId, "job-42");
    assert.equal(merged.recordWorkspace, "ws-main");

    const certBytes = await buildSigningAuditCertificatePdf(merged, pdfBytes);
    const certDoc = await PDFDocument.load(certBytes);
    assert.equal(certDoc.getPageCount(), 2);
  });
});
