import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODEL_IFC } from "../testing/fixtures.ts";
import { extractIfcMeshesAsync } from "./ifcGeometryWorker.ts";
import { extractSchedulesFromPageAsync } from "../schedule/scheduleWorker.ts";

describe("Worker offload fallbacks", () => {
  it("extracts IFC meshes asynchronously via Node fallback on real fixture", async () => {
    const bytes = new Uint8Array(readFileSync(MODEL_IFC));
    const res = await extractIfcMeshesAsync(bytes);
    assert.ok(res.parts.length > 0);
    assert.ok(res.storeys.length > 0);
  });

  it("extracts schedules asynchronously via Node fallback", async () => {
    const tables = await extractSchedulesFromPageAsync(
      [
        { str: "MARK", x: 50, y: 400, width: 30, height: 10 },
        { str: "TYPE", x: 140, y: 400, width: 30, height: 10 },
        { str: "D1", x: 50, y: 382, width: 20, height: 10 },
        { str: "HM", x: 140, y: 382, width: 20, height: 10 },
        { str: "D2", x: 50, y: 364, width: 20, height: 10 },
        { str: "SC", x: 140, y: 364, width: 20, height: 10 },
      ],
      [],
      0,
    );
    assert.equal(tables.length, 1);
    assert.deepEqual(tables[0]!.rows, [
      ["D1", "HM"],
      ["D2", "SC"],
    ]);
  });
});
