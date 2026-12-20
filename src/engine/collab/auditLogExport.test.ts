import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSignedAuditBundle,
  buildSignedAuditReportPdf,
  exportSignedAuditCsv,
  exportSignedAuditJson,
  verifyAuditBundleHashChain,
} from "./auditLogExport";

test("auditLogExport builds a verifiable SHA-256 hash chain and exports JSON/CSV/PDF", async () => {
  const bundle = await buildSignedAuditBundle(
    "Northstar AEC",
    [
      { ts: 2000, source: "planroom", actor: "ben@firm.example", action: "checkin", detail: "Uploaded Rev B" },
      { ts: 1000, source: "huddle", actor: "ann@firm.example", action: "join", detail: "Joined markup review" },
    ],
    3000,
  );
  assert.equal(bundle.entryCount, 2);
  assert.equal(bundle.entries[0]!.source, "huddle"); // sorted chronologically
  assert.equal(await verifyAuditBundleHashChain(bundle), true);

  const tampered = {
    ...bundle,
    entries: bundle.entries.map((e, i) => (i === 0 ? { ...e, detail: "tampered" } : e)),
  };
  assert.equal(await verifyAuditBundleHashChain(tampered), false);

  const json = exportSignedAuditJson(bundle);
  assert.ok(json.includes(bundle.chainRootSha256));
  const csv = exportSignedAuditCsv(bundle);
  assert.ok(csv.includes("timestamp_iso,source,actor,action,detail,entry_sha256"));
  assert.ok(csv.includes("planroom"));

  const pdfBytes = await buildSignedAuditReportPdf(bundle);
  assert.ok(pdfBytes.byteLength > 500);
});
