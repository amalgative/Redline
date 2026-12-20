import test from "node:test";
import assert from "node:assert/strict";
import {
  AMPROJ_SCHEMA,
  appendAmprojActivity,
  buildAmprojJumpUrl,
  createAmprojManifest,
  mergeCloudProjectIntoAmproj,
  parseAmproj,
  removeAmprojAsset,
  serializeAmproj,
  upsertAmprojAsset,
} from "./amproj";

test("create, serialize, and parse round-trips .amproj manifest cleanly", () => {
  const created = createAmprojManifest({
    name: "Riverfront Clinic",
    number: "2026-014",
    serverUrl: "https://collab.firm.example",
    now: 1700000000000,
  });
  const withPdf = upsertAmprojAsset(created, {
    kind: "redline-pdf",
    name: "A-101.pdf",
    path: "/projects/riverfront/A-101.pdf",
  }, 1700000001000);
  const withBim = upsertAmprojAsset(withPdf, {
    kind: "draft-bim",
    name: "Clinic.ambd",
    path: "/projects/riverfront/Clinic.ambd",
  }, 1700000002000);
  const withAct = appendAmprojActivity(withBim, {
    app: "draft",
    summary: "Published Rev B",
    actor: "alex@firm.example",
    ts: 1700000003000,
  });

  const json = serializeAmproj(withAct);
  const parsed = parseAmproj(json);
  assert.ok(parsed);
  assert.equal(parsed.schema, AMPROJ_SCHEMA);
  assert.equal(parsed.name, "Riverfront Clinic");
  assert.equal(parsed.number, "2026-014");
  assert.equal(parsed.assets.length, 2);
  assert.equal(parsed.activity.length, 2);
});

test("parseAmproj rejects invalid JSON or wrong schema", () => {
  assert.equal(parseAmproj("not json"), null);
  assert.equal(parseAmproj(JSON.stringify({ schema: "other", name: "X" })), null);
  assert.equal(parseAmproj(JSON.stringify({ schema: AMPROJ_SCHEMA, name: "" })), null);
});

test("upsertAmprojAsset deduplicates by path and removeAmprojAsset drops by id", () => {
  const base = createAmprojManifest({ name: "Tower" });
  const a1 = upsertAmprojAsset(base, { kind: "redline-pdf", name: "A-101.pdf", path: "/a.pdf" });
  const a2 = upsertAmprojAsset(a1, { kind: "redline-pdf", name: "A-101 Rev B.pdf", path: "/a.pdf" });
  assert.equal(a2.assets.length, 1);
  assert.equal(a2.assets[0]!.name, "A-101 Rev B.pdf");
  const removed = removeAmprojAsset(a2, a2.assets[0]!.id);
  assert.equal(removed.assets.length, 0);
});

test("mergeCloudProjectIntoAmproj maps cloud links and builds cross-app jump URLs", () => {
  const base = createAmprojManifest({ name: "Civic Center" });
  const merged = mergeCloudProjectIntoAmproj(
    base,
    { id: "cp-1", orgId: "org-9", name: "Civic Center Cloud", createdAt: 100 },
    [
      { projectId: "cp-1", kind: "planroom", resourceId: "pr-42", label: "Bid Set", linkedAt: 100 },
      { projectId: "cp-1", kind: "sequence_room", resourceId: "seq-7", label: "Master Schedule", linkedAt: 100 },
      { projectId: "cp-1", kind: "draft_space", resourceId: "dr-3", label: "Arch BIM", linkedAt: 100 },
    ],
    "https://cloud.amalgative.example",
  );
  assert.equal(merged.cloudProjectId, "cp-1");
  assert.equal(merged.cloudOrgId, "org-9");
  assert.equal(merged.assets.length, 3);
  assert.match(buildAmprojJumpUrl(merged.assets[0]!, merged) ?? "", /^amalgative-redline:\/\/planroom\?/);
  assert.match(buildAmprojJumpUrl(merged.assets[1]!, merged) ?? "", /^amalgative-sequence:\/\/open\?/);
  assert.match(buildAmprojJumpUrl(merged.assets[2]!, merged) ?? "", /^amalgative-draft:\/\/open\?/);
  assert.match(
    buildAmprojJumpUrl({ id: "r1", kind: "record-doc", name: "Spec", addedAt: 1 }, merged) ?? "",
    /^amalgative-record:\/\/open\?/,
  );
  assert.match(
    buildAmprojJumpUrl({ id: "b1", kind: "build-package", name: "RFI Log", addedAt: 1 }, merged) ?? "",
    /^amalgative-build:\/\/open\?/,
  );
});
