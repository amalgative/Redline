import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeGrayPatch,
  deleteVisualTemplate,
  encodeGrayPatch,
  removeSymbolFromVisualTemplate,
  saveSymbolToVisualTemplate,
  setActiveVisualTemplate,
  useVisualTemplateStore,
} from "./visualTemplateStore.ts";
import {
  buildAutoCountMarkups,
  buildMultiSymbolAutoCountMarkups,
  mergeLegendSubjects,
} from "../engine/search/visualGroup.ts";

test("visualTemplateStore round-trips grayscale patches and manages multi-symbol templates", () => {
  for (const t of [...useVisualTemplateStore.getState().templates]) {
    deleteVisualTemplate(t.id);
  }
  const gray = { width: 4, height: 3, data: new Float32Array([0, 64, 128, 255, 10, 20, 30, 40, 200, 210, 220, 230]) };
  const enc = encodeGrayPatch(gray);
  const t1 = saveSymbolToVisualTemplate("Electrical Fixtures", {
    subject: "Duplex Receptacle",
    label: "E-1",
    color: "#2266cc",
    countStyle: "dot",
    groupAsOne: true,
    previewDataUrl: null,
    patchWidth: enc.width,
    patchHeight: enc.height,
    patchGrayBase64: enc.base64,
  });
  const t1Updated = saveSymbolToVisualTemplate("Electrical Fixtures", {
    subject: "Exit Sign",
    label: "E-2",
    color: "#e5484d",
    countStyle: "square",
    groupAsOne: false,
    previewDataUrl: null,
    patchWidth: enc.width,
    patchHeight: enc.height,
    patchGrayBase64: enc.base64,
  }, t1.id);

  assert.equal(t1Updated.symbols.length, 2);
  setActiveVisualTemplate(t1Updated.id);
  assert.equal(useVisualTemplateStore.getState().activeTemplateId, t1Updated.id);

  const decoded = decodeGrayPatch(t1Updated.symbols[0]!);
  assert.equal(decoded.width, 4);
  assert.equal(decoded.height, 3);
  assert.deepEqual([...decoded.data], [...gray.data]);

  const symA = t1Updated.symbols[0]!;
  const symB = t1Updated.symbols[1]!;
  const hits = [
    { id: "h1", docId: "d1", page: 0, bounds: { minX: 10, minY: 20, maxX: 30, maxY: 40 }, score: 0.95, rotation: 0, thumbnail: null, symbolId: symA.id },
    { id: "h2", docId: "d1", page: 0, bounds: { minX: 50, minY: 20, maxX: 70, maxY: 40 }, score: 0.91, rotation: 0, thumbnail: null, symbolId: symA.id },
    { id: "h3", docId: "d1", page: 1, bounds: { minX: 10, minY: 10, maxX: 30, maxY: 30 }, score: 0.89, rotation: 0, thumbnail: null, symbolId: symB.id },
  ];
  const fallback = { subject: "Fallback", color: "#000000" };
  assert.equal(buildAutoCountMarkups([], fallback, () => null).length, 0);
  const markups = buildMultiSymbolAutoCountMarkups(
    hits,
    new Map([
      [symA.id, { subject: symA.subject, label: symA.label, color: symA.color, countStyle: symA.countStyle, groupAsOne: symA.groupAsOne }],
      [symB.id, { subject: symB.subject, label: symB.label, color: symB.color, countStyle: symB.countStyle, groupAsOne: symB.groupAsOne }],
    ]),
    fallback,
    () => "L0",
  );
  assert.equal(markups.length, 3);
  assert.equal(markups[0]!.subject, "Duplex Receptacle");
  assert.equal(markups[0]!.groupId, markups[1]!.groupId);
  assert.ok(markups[0]!.groupId);
  assert.equal(markups[2]!.subject, "Exit Sign");
  assert.equal(markups[2]!.groupId, undefined);

  assert.deepEqual(mergeLegendSubjects(["Duplex Receptacle"], ["Exit Sign", "Duplex Receptacle", " GFI "]), [
    "Duplex Receptacle",
    "Exit Sign",
    "GFI",
  ]);

  removeSymbolFromVisualTemplate(t1Updated.id, symA.id);
  assert.equal(useVisualTemplateStore.getState().templates[0]!.symbols.length, 1);
  deleteVisualTemplate(t1Updated.id);
  assert.equal(useVisualTemplateStore.getState().templates.length, 0);
});
