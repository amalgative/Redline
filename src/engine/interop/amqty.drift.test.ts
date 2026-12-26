/**
 * Cross-repo drift guard for the `.amqty` (`QuantityLinkDocument` v1) wire
 * contract shared across Amalgative Draft, Amalgative Record, and Amalgative Redline.
 *
 * Skips sibling checks cleanly when `../Amalgative Draft` or `../Amalgative Record`
 * is absent (e.g. standalone public CI).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  QUANTITY_LINK_MEASURES,
  QUANTITY_LINK_SCHEMA_VERSION,
  buildDraftQuantityLinks,
  parseDraftQuantityLinks,
} from "./draftBimInterop";
import { buildTakeoffAmqtyDocument } from "../export/quantityLink";
import { readAmbd } from "../model3d/ambd";
import type { Markup } from "../scene/markup";
import { DEFAULT_STYLE } from "../scene/markup";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const DRAFT_QL = join(ROOT, "..", "Amalgative Draft", "src", "bim", "io", "quantityLink.ts");
const RECORD_HANDOFF = join(ROOT, "..", "Amalgative Record", "src", "ipc", "draft-handoff.ts");

function extractZodKeys(src: string, schemaName: string): string[] {
  const re = new RegExp(`export const ${schemaName}\\s*=\\s*z\\.object\\(\\{([\\s\\S]*?)\\}\\);`);
  const m = src.match(re);
  assert.ok(m, `Missing ${schemaName} z.object definition`);
  const keys: string[] = [];
  let depth = 0;
  for (const rawLine of m[1]!.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//") || line.startsWith("*")) continue;
    if (depth === 0) {
      const k = line.match(/^([a-zA-Z0-9_]+)\s*:/);
      if (k) keys.push(k[1]!);
    }
    for (const ch of line) {
      if (ch === "{" || ch === "(") depth++;
      else if (ch === "}" || ch === ")") depth--;
    }
  }
  return keys.sort();
}

test(".amqty schema version, measures, and object keys match Amalgative Draft when sibling is present", (t) => {
  if (!existsSync(DRAFT_QL)) {
    t.skip("Sibling Amalgative Draft checkout not present (standalone CI)");
    return;
  }
  const draftSrc = readFileSync(DRAFT_QL, "utf8");
  assert.match(draftSrc, new RegExp(`QUANTITY_LINK_SCHEMA_VERSION\\s*=\\s*${QUANTITY_LINK_SCHEMA_VERSION}\\b`));
  assert.deepEqual(
    extractZodKeys(draftSrc, "ExportedLinkSchema"),
    ["basisText", "elementCount", "id", "measure", "name", "phase", "unit", "value"],
  );
  assert.deepEqual(
    extractZodKeys(draftSrc, "QuantityLinkDocumentSchema"),
    ["links", "project", "schemaVersion"],
  );
});

test(".amqty schema version, measures, and object keys match Amalgative Record when sibling is present", (t) => {
  if (!existsSync(RECORD_HANDOFF)) {
    t.skip("Sibling Amalgative Record checkout not present (standalone CI)");
    return;
  }
  const recordSrc = readFileSync(RECORD_HANDOFF, "utf8");
  assert.match(recordSrc, new RegExp(`QUANTITY_LINK_SCHEMA_VERSION\\s*=\\s*${QUANTITY_LINK_SCHEMA_VERSION}\\b`));
  for (const measure of QUANTITY_LINK_MEASURES) {
    assert.match(recordSrc, new RegExp(`['"]${measure}['"]`), `Record missing measure ${measure}`);
  }
  assert.deepEqual(
    extractZodKeys(recordSrc, "ExportedLinkSchema"),
    ["basisText", "elementCount", "id", "measure", "name", "phase", "unit", "value"],
  );
  assert.deepEqual(
    extractZodKeys(recordSrc, "QuantityLinkDocumentSchema"),
    ["links", "project", "schemaVersion"],
  );
});

test("Redline 2D takeoff and 3D BIM .amqty exports satisfy Record/Draft strict schema and byte determinism", () => {
  const markups: Markup[] = [
    {
      id: "m-len-1",
      type: "length",
      page: 0,
      layerId: null,
      author: "Est",
      subject: "Interior Partition",
      createdAt: 1,
      x1: 0,
      y1: 0,
      x2: 72,
      y2: 0,
      ...DEFAULT_STYLE,
    },
    {
      id: "m-cnt-1",
      type: "count",
      page: 0,
      layerId: null,
      author: "Est",
      subject: "Duplex Receptacle",
      createdAt: 1,
      x: 20,
      y: 20,
      ...DEFAULT_STYLE,
    },
  ];

  const out1 = buildTakeoffAmqtyDocument(
    [{ docName: "A-101.pdf", markups }],
    { projectName: "Civic Center", projectNumber: "26-042" },
  );
  const out2 = buildTakeoffAmqtyDocument(
    [{ docName: "A-101.pdf", markups }],
    { projectName: "Civic Center", projectNumber: "26-042" },
  );
  // Deterministic: zero wall-clock timestamps (Draft Invariant 11)
  assert.deepEqual(out1.bytes, out2.bytes);
  assert.equal("exportedAt" in out1.doc, false);
  assert.equal(out1.doc.schemaVersion, 1);
  assert.deepEqual(out1.doc.project, { name: "Civic Center", number: "26-042" });
  assert.equal(out1.doc.links.length, 2);
  for (const link of out1.doc.links) {
    assert.equal(typeof link.id, "string");
    assert.ok(link.id.length > 0);
    assert.equal(typeof link.value, "number");
    assert.ok(Number.isFinite(link.value));
    assert.equal(link.phase, null);
    assert.equal(typeof link.basisText, "string");
    if (link.measure === "count") assert.equal(link.basisText, "");
    else assert.ok(link.basisText.length > 0);
  }
  const reparsed = parseDraftQuantityLinks(out1.bytes);
  assert.equal(reparsed.links.length, 2);
  assert.equal(reparsed.project.number, "26-042");

  // BIM export also emits required project.number + phase: null
  const ambd = readAmbd(
    new TextEncoder().encode(
      JSON.stringify({
        version: 1,
        levels: [{ id: "l1", name: "L1", elevation: 0 }],
        elements: [
          {
            id: "w1",
            name: "Core Wall",
            category: "wall",
            level: "l1",
            location: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
          },
        ],
      }),
    ),
  );
  assert.equal(ambd.ok, true);
  if (!ambd.ok) return;
  const bim1 = buildDraftQuantityLinks(ambd.roots, "Civic Center", "m", "26-042");
  const bim2 = buildDraftQuantityLinks(ambd.roots, "Civic Center", "m", "26-042");
  assert.deepEqual(bim1.bytes, bim2.bytes);
  assert.equal(bim1.doc.project.number, "26-042");
  assert.equal(bim1.doc.links[0]!.phase, null);
});
