import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "@xmldom/xmldom";
import { serializeToolSet, parseToolSetJson, importToolSetText, TOOLSET_SCHEMA, TOOLSET_VERSION } from "./toolsetFormat.ts";
import { parseBtxFile, parseRawBtxPdfDict } from "./btxImport.ts";
import { importToolSet } from "./toolbox.ts";
import { useSettingsStore } from "../../state/settingsStore.ts";
import { parseSettings, type CustomTool } from "../settings/schema.ts";
import { settingsHistory } from "../settings/settingsHistory.ts";

const xmlParser = new DOMParser() as unknown as { parseFromString(s: string, t: string): Document };

function hexEncode(s: string): string {
  return [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

beforeEach(() => {
  settingsHistory.clear();
  useSettingsStore.setState({ settings: parseSettings({}) });
});

test("serializeToolSet & parseToolSetJson round-trip tools with fresh IDs and section stripped", () => {
  const sample: CustomTool[] = [
    {
      id: "orig-1",
      name: "3/4 in Conduit",
      baseTool: "multilength",
      style: { strokeColor: "#1d4ed8", strokeWidth: 2, lineStyle: "dashed" },
      subject: "Conduit",
      label: "EMT",
      section: "Electrical",
    },
    {
      id: "orig-2",
      name: "Slab Area",
      baseTool: "area",
      style: { strokeColor: "#047857", fillColor: "#10b981", fillOpacity: 0.25, hatch: "diagonal" },
      subject: "Concrete Slab",
      depth: 0.5,
      section: "Electrical",
    },
  ];
  const json = serializeToolSet("Electrical Set", sample);
  const rawObj = JSON.parse(json) as Record<string, unknown>;
  assert.equal(rawObj.schema, TOOLSET_SCHEMA);
  assert.equal(rawObj.version, TOOLSET_VERSION);
  assert.equal((rawObj.tools as { section?: string }[])[0].section, undefined);

  const res = parseToolSetJson(json);
  assert.equal(res.fileRefusal, undefined);
  assert.equal(res.name, "Electrical Set");
  assert.equal(res.refused.length, 0);
  assert.equal(res.tools.length, 2);
  assert.notEqual(res.tools[0].id, "orig-1");
  assert.equal(res.tools[0].subject, "Conduit");
  assert.equal(res.tools[1].depth, 0.5);
});

test("parseToolSetJson implements detect-retain-report on partially invalid entries", () => {
  const bad = JSON.stringify({
    schema: TOOLSET_SCHEMA,
    version: TOOLSET_VERSION,
    name: "Mixed",
    tools: [
      { name: "Good Line", baseTool: "line", style: { strokeColor: "#ff0000" } },
      { name: "Bad Tool", baseTool: "nonexistentTool", style: {} },
      "not-an-object",
    ],
  });
  const res = parseToolSetJson(bad);
  assert.equal(res.fileRefusal, undefined);
  assert.equal(res.tools.length, 1);
  assert.equal(res.tools[0].name, "Good Line");
  assert.equal(res.refused.length, 2);
  assert.match(res.refused[0].reason, /Unsupported/i);
});

test("parseBtxFile parses Bluebeam XML tags and hex-encoded <Raw> PDF dictionaries", () => {
  const rawPdf = `<< /Subtype /Polygon /IT /PolygonDimension /Subj (Roof Area) /Contents (TPO) /C [1 0 0] /IC [0.2 0.4 0.8] /CA 0.75 /BS << /W 2.5 /S /D /D [6 3] >> >>`;
  const rawArrowPdf = `<< /Subtype /Line /Subj (Leader Note) /C [0 0.5 1] /LE [/None /ClosedArrow] /BS << /W 1.5 >> >>`;
  const btx = `<?xml version="1.0" encoding="utf-8"?>
<RevuToolChest>
  <Name>Estimator Chest</Name>
  <ToolChestItem>
    <Name>Roof Area Tool</Name>
    <Raw>${hexEncode(rawPdf)}</Raw>
  </ToolChestItem>
  <ToolChestItem>
    <Name>Blue Arrow</Name>
    <Raw>${hexEncode(rawArrowPdf)}</Raw>
  </ToolChestItem>
  <ToolChestItem>
    <Name>Wall Length</Name>
    <Type>Line</Type>
    <Intent>LineDimension</Intent>
    <Subject>Interior Partition</Subject>
    <Color>#aa2233</Color>
    <LineWidth>2</LineWidth>
    <LineStyle>Dashed</LineStyle>
  </ToolChestItem>
  <ToolChestItem>
    <Name>Legacy Stamp</Name>
    <Type>Stamp</Type>
  </ToolChestItem>
</RevuToolChest>`;

  const parsed = parseRawBtxPdfDict(hexEncode(rawPdf));
  assert.equal(parsed.subtype, "Polygon");
  assert.equal(parsed.intent, "PolygonDimension");
  assert.equal(parsed.strokeColor, "#ff0000");
  assert.deepEqual(parsed.dashArray, [6, 3]);

  const res = importToolSetText(btx, "my-chest.btx", { parser: xmlParser });
  assert.equal(res.fileRefusal, undefined);
  assert.equal(res.name, "Estimator Chest");
  assert.equal(res.tools.length, 3);
  assert.equal(res.refused.length, 1);
  assert.equal(res.refused[0].name, "Legacy Stamp");

  assert.equal(res.tools[0].baseTool, "area");
  assert.equal(res.tools[0].subject, "Roof Area");
  assert.equal(res.tools[0].label, "TPO");
  assert.equal(res.tools[0].style.strokeColor, "#ff0000");
  assert.equal(res.tools[0].style.fillColor, "#3366cc");
  assert.deepEqual(res.tools[0].style.dashArray, [6, 3]);

  assert.equal(res.tools[1].baseTool, "arrow");
  assert.equal(res.tools[1].style.arrowHead, "arrow");

  assert.equal(res.tools[2].baseTool, "length");
  assert.equal(res.tools[2].style.strokeColor, "#aa2233");
  assert.equal(res.tools[2].style.lineStyle, "dashed");
});

test("parseBtxFile rejects wrong root element cleanly", () => {
  const res = parseBtxFile("<xfdf><annots/></xfdf>", { parser: xmlParser });
  assert.ok(res.fileRefusal);
  assert.equal(res.tools.length, 0);
});

test("importToolSet creates non-colliding section, skips stamp-only tools, and undoes in one step", () => {
  const mixed: CustomTool[] = [
    { id: "t1", name: "Power Run", baseTool: "multilength", style: { strokeColor: "#cc0000" } },
    { id: "t2", name: "Symbol Stamp", baseTool: "symbol", symbolId: "north-arrow", style: {} },
  ];
  const r1 = importToolSet("MEP Tools", mixed, "toolbox");
  assert.equal(r1.section, "MEP Tools");
  assert.equal(r1.added, 1);
  assert.equal(r1.skippedPanel, 1);

  const r2 = importToolSet("MEP Tools", mixed, "toolbox");
  assert.equal(r2.section, "MEP Tools (2)");
  assert.equal(useSettingsStore.getState().settings.toolbox.sections.length, 2);

  settingsHistory.undo();
  assert.deepEqual(useSettingsStore.getState().settings.toolbox.sections, ["MEP Tools"]);
  assert.equal(useSettingsStore.getState().settings.customTools.length, 1);
});
