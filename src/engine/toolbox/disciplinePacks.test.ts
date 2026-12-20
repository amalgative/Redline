import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDisciplinePackBundle, DISCIPLINE_PACKS, installDisciplinePack } from "./disciplinePacks.ts";

test("DISCIPLINE_PACKS defines 6 unique packs and builds portable .amtc bundles", () => {
  assert.equal(DISCIPLINE_PACKS.length, 6);
  const ids = new Set(DISCIPLINE_PACKS.map((p) => p.id));
  assert.equal(ids.size, 6);

  const bundle = buildDisciplinePackBundle("electrical");
  assert.ok(bundle);
  assert.equal(bundle.schema, "amalgative.toolchest");
  assert.equal(bundle.toolSets[0]!.tools.length, 4);
  assert.equal(buildDisciplinePackBundle("missing"), null);
});

test("installDisciplinePack merges idempotently without duplicates", () => {
  let seq = 0;
  const first = installDisciplinePack("mechanical", [], () => `t-${++seq}`);
  assert.ok(first);
  assert.equal(first.added.length, 4);
  assert.equal(first.skipped, 0);

  const second = installDisciplinePack("mechanical", first.nextTools, () => `t-${++seq}`);
  assert.ok(second);
  assert.equal(second.added.length, 0);
  assert.equal(second.skipped, 4);
  assert.equal(second.nextTools.length, 4);
});
