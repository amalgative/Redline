import test from "node:test";
import assert from "node:assert/strict";
import {
  AMTC_SCHEMA,
  AMTC_VERSION,
  parseToolChestBundle,
  serializeToolChestBundle,
  serializeToolSet,
} from "./toolsetFormat.ts";
import type { CustomTool } from "../settings/schema.ts";

function sampleHanger(): CustomTool {
  return {
    id: "h1",
    name: "Fire Riser",
    baseTool: "count",
    subject: "Fire Suppression",
    label: "Riser",
    section: "Fire",
    style: {
      strokeColor: "#dc2626",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: "#dc2626",
      fillOpacity: 0.2,
      lineStyle: "solid",
    },
  };
}

function sampleStamp(): CustomTool {
  return {
    id: "s1",
    name: "APPROVED",
    baseTool: "symbol",
    symbolId: "approved",
    section: "Review Stamps",
    style: {
      strokeColor: "#16a34a",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 0.2,
      lineStyle: "solid",
    },
  };
}

test("serializeToolChestBundle + parseToolChestBundle round-trip multi-panel .amtc libraries", () => {
  const json = serializeToolChestBundle("MEP + Review Standard", [
    { name: "MEP Takeoffs", panel: "toolbox", tools: [sampleHanger()] },
    { name: "Field Stamps", panel: "stampCollection", tools: [sampleStamp()] },
  ]);
  const raw = JSON.parse(json) as { schema: string; version: number; toolSets: unknown[] };
  assert.equal(raw.schema, AMTC_SCHEMA);
  assert.equal(raw.version, AMTC_VERSION);
  assert.equal(raw.toolSets.length, 2);

  const parsed = parseToolChestBundle(json, "mep.amtc");
  assert.equal(parsed.fileRefusal, undefined);
  assert.equal(parsed.name, "MEP + Review Standard");
  assert.equal(parsed.toolSets.length, 2);
  assert.equal(parsed.toolSets[0]?.panel, "toolbox");
  assert.equal(parsed.toolSets[0]?.tools[0]?.name, "Fire Riser");
  assert.notEqual(parsed.toolSets[0]?.tools[0]?.id, "h1");
  assert.equal(parsed.toolSets[1]?.panel, "stampCollection");
  assert.equal(parsed.toolSets[1]?.tools[0]?.name, "APPROVED");
});

test("parseToolChestBundle supports single .redlinetoolset.json and rejects bad versions", () => {
  const singleJson = serializeToolSet("Electrical", [sampleHanger()]);
  const parsed = parseToolChestBundle(singleJson, "elec.redlinetoolset.json");
  assert.equal(parsed.fileRefusal, undefined);
  assert.equal(parsed.toolSets.length, 1);
  assert.equal(parsed.toolSets[0]?.panel, "toolbox");

  const badVer = parseToolChestBundle(
    JSON.stringify({ schema: AMTC_SCHEMA, version: 99, name: "Future", toolSets: [] }),
    "future.amtc",
  );
  assert.ok(badVer.fileRefusal?.includes("Unsupported"));
});
