import test from "node:test";
import assert from "node:assert/strict";
import {
  AMSPEC_FORMAT,
  AMSPEC_MANIFEST_FORMAT,
  AMSPEC_SCHEMA_VERSION,
  extractSubmittalRequirements,
  formatSpecDocumentAsText,
  parseSpecDocument,
  parseSpecManifest,
  specDocumentToCalloutTargets,
} from "./amspec";
import { specManifestFindings } from "../ai/specCrossCheck";
import { validateQrInviteUrl } from "./qrCode";

const SAMPLE_SPEC = {
  format: AMSPEC_FORMAT,
  schemaVersion: AMSPEC_SCHEMA_VERSION,
  classification: "csi-masterformat",
  project: { name: "Civic Annex", number: "26-014", issueLabel: "CD 100%" },
  items: [
    {
      id: "sp-1",
      code: "09 29 00",
      division: "09",
      title: "Gypsum Board",
      keynote: "GWB-1",
      status: "active",
      mode: "threePart",
      metadata: {
        manufacturer: "USG",
        product: "Sheetrock Firecode X",
        fireRating: "1-hour",
        submittals: ["Product Data", "  UL Assembly Sheet  ", ""],
      },
      parts: { general: "ASTM C1396 compliance.", products: "Type X 5/8 in.", execution: "Tape level 4." },
    },
    {
      id: "sp-2",
      code: "07 21 00",
      division: "07",
      title: "Thermal Insulation",
      keynote: "INS-1",
      status: "superseded",
      mode: "outline",
      metadata: { submittals: ["Ignored Cut Sheet"] },
    },
  ],
};

test("parseSpecDocument validates v1 schema and filters active submittals/text/targets", () => {
  const doc = parseSpecDocument(SAMPLE_SPEC);
  assert.ok(doc);
  assert.equal(doc.items.length, 2);

  const reqs = extractSubmittalRequirements(doc);
  assert.equal(reqs.length, 2);
  assert.equal(reqs[0]?.requirement, "Product Data");
  assert.equal(reqs[1]?.requirement, "UL Assembly Sheet");

  const txt = formatSpecDocumentAsText(doc);
  assert.match(txt, /SECTION 09 29 00 Gypsum Board/);
  assert.match(txt, /Fire Rating: 1-hour/);
  assert.doesNotMatch(txt, /Thermal Insulation/);

  const targets = specDocumentToCalloutTargets(doc, "/specs/civic.amspec");
  assert.equal(targets.length, 1);
  assert.equal(targets[0]?.compact, "092900");
  assert.equal(targets[0]?.docPath, "/specs/civic.amspec");

  assert.equal(parseSpecDocument({ ...SAMPLE_SPEC, schemaVersion: 99 }), null);
  assert.equal(parseSpecDocument({ format: "wrong" }), null);
});

test("parseSpecManifest and specManifestFindings map issues to severities", () => {
  const manifest = parseSpecManifest({
    format: AMSPEC_MANIFEST_FORMAT,
    schemaVersion: 1,
    project: { name: "Civic Annex", number: "26-014" },
    assigned: [{ specItemId: "sp-1", code: "09 29 00", title: "Gypsum Board", typeIds: ["t1"], materials: ["gypsum"], elementCount: 12 }],
    unassignedTypes: [{ typeId: "t2", name: "Curtain Panel", category: "curtainWall", elementCount: 4 }],
    unassignedMaterials: [{ material: "bim-mat:steel", typeIds: ["t3"] }],
    orphanedRefs: [{ specItemId: "missing-9", targetKind: "layer", typeId: "t1", label: "Exterior Sheathing" }],
    unusedSpecIds: ["sp-2"],
  });
  assert.ok(manifest);

  const findings = specManifestFindings(manifest);
  assert.equal(findings.filter((f) => f.severity === "critical").length, 1);
  assert.equal(findings.filter((f) => f.severity === "warning").length, 2);
  assert.equal(findings.filter((f) => f.severity === "info").length, 1);
  assert.equal(parseSpecManifest({ ...manifest, orphanedRefs: [{ specItemId: "x", targetKind: "bogus", typeId: "t", label: "L" }] }), null);
});

test("validateQrInviteUrl rejects embedded credentials and sensitive tokens", () => {
  assert.equal(validateQrInviteUrl("https://collab.example/open/resource?kind=huddle&id=h1&code=ABC").ok, true);
  assert.equal(validateQrInviteUrl("https://user:pass@collab.example/open").ok, false);
  assert.equal(validateQrInviteUrl("https://collab.example/open?token=xyz").ok, false);
  assert.equal(validateQrInviteUrl("https://collab.example/open?session=ams_12345").ok, false);
  assert.equal(validateQrInviteUrl("https://collab.example/open#key=secret").ok, false);
  assert.equal(validateQrInviteUrl("javascript:alert(1)").ok, false);
});
