import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_TRADE_VISUAL_PACKS,
  importVisualTemplatePack,
  loadTradeVisualPack,
  parseVisualTemplatePackJson,
  serializeVisualTemplatePack,
  useVisualTemplateStore,
} from "./visualTemplateStore.ts";
import { buildMultiSymbolAutoCountMarkups } from "../engine/search/visualGroup.ts";

test("BUILTIN_TRADE_VISUAL_PACKS round-trip cleanly via .amvc.json", () => {
  assert.ok(BUILTIN_TRADE_VISUAL_PACKS.length >= 4);
  const raw = serializeVisualTemplatePack(BUILTIN_TRADE_VISUAL_PACKS);
  const parsed = parseVisualTemplatePackJson(raw);
  assert.ok(parsed);
  assert.equal(parsed.length, BUILTIN_TRADE_VISUAL_PACKS.length);
  assert.equal(parsed[0]!.symbols[0]!.assemblyId, "wall-interior-metal");
  assert.equal(parseVisualTemplatePackJson("{bad"), null);
});

test("loadTradeVisualPack and importVisualTemplatePack populate store and propagate assemblyId", () => {
  const prev = useVisualTemplateStore.getState();
  try {
    useVisualTemplateStore.setState({ templates: [], activeTemplateId: "" });
    const loaded = loadTradeVisualPack("trade-electrical");
    assert.ok(loaded);
    assert.equal(useVisualTemplateStore.getState().templates.length, 1);

    const sym = loaded.symbols[0]!;
    const json = serializeVisualTemplatePack([loaded]);
    const imported = importVisualTemplatePack(json);
    assert.ok(imported && imported.length === 1);

    const markups = buildMultiSymbolAutoCountMarkups(
      [
        {
          id: "h1",
          docId: "doc",
          page: 0,
          score: 0.96,
          rotation: 0,
          thumbnail: null,
          bounds: { minX: 10, minY: 10, maxX: 30, maxY: 30 },
          symbolId: sym.id,
        },
      ],
      new Map([
        [
          sym.id,
          {
            subject: sym.subject,
            label: sym.label,
            color: sym.color,
            countStyle: sym.countStyle,
            assemblyId: sym.assemblyId,
          },
        ],
      ]),
      { subject: "Fallback", color: "#e5484d" },
      () => null,
      { stamp: 1000 },
    );
    assert.equal(markups.length, 1);
    assert.equal(markups[0]!.assemblyId, "wall-interior-metal");
  } finally {
    useVisualTemplateStore.setState(prev);
  }
});
