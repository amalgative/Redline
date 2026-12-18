import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDraftQuantityLinks,
  parseDraftQuantityLinks,
  readScheduleStatusDocument,
  resolveNode4DColors,
  scheduleDateRange,
  statusAt,
} from "./draftBimInterop";
import { readAmbd } from "../model3d/ambd";

describe("Draft BIM Interop (QuantityLink + 4D .amsts)", () => {
  it("parses Draft QuantityLinkDocument JSON and builds export from BIM nodes", () => {
    const jsonBytes = new TextEncoder().encode(
      JSON.stringify({
        schemaVersion: 1,
        exportedAt: "2026-12-17T00:00:00Z",
        project: { name: "Clinic Wing", number: "26-104" },
        links: [
          {
            id: "ql-1",
            name: "Interior Partition",
            measure: "length",
            value: 42.5,
            unit: "m",
            basisText: "4 × IfcWall",
            elementCount: 4,
            phase: "Fitout",
          },
        ],
      }),
    );
    const parsed = parseDraftQuantityLinks(jsonBytes);
    assert.equal(parsed.project.name, "Clinic Wing");
    assert.equal(parsed.links.length, 1);
    assert.equal(parsed.links[0]!.measure, "length");

    const ambdRes = readAmbd(
      new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          levels: [{ id: "l1", name: "L1", elevation: 0 }],
          elements: [
            {
              id: "w1",
              name: "Wall A",
              category: "wall",
              level: "l1",
              phase: "Phase 1",
              location: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } },
            },
          ],
        }),
      ),
    );
    assert.equal(ambdRes.ok, true);
    if (!ambdRes.ok) return;
    const exported = buildDraftQuantityLinks(ambdRes.roots, "Clinic Wing");
    const roundTrip = parseDraftQuantityLinks(exported.bytes);
    assert.equal(roundTrip.links.length, 1);
    assert.equal(roundTrip.links[0]!.name, "Wall A");
  });

  it("reads .amsts 4D schedule status and resolves colors across scrub dates", () => {
    const sched = readScheduleStatusDocument(
      new TextEncoder().encode(
        JSON.stringify({
          schemaVersion: 1,
          dataDate: "2026-06-15",
          entries: [
            {
              kind: "phase",
              key: "Foundation",
              start: "2026-06-01",
              finish: "2026-06-10",
              actualStart: "2026-06-01",
              actualFinish: "2026-06-10",
              percentComplete: 100,
            },
            {
              kind: "phase",
              key: "Framing",
              start: "2026-06-11",
              finish: "2026-06-25",
              actualStart: "2026-06-11",
              actualFinish: null,
              percentComplete: 40,
            },
          ],
        }),
      ),
    );

    const range = scheduleDateRange(sched);
    assert.equal(range.minDate, "2026-06-01");
    assert.equal(range.maxDate, "2026-06-25");
    assert.equal(statusAt(sched.entries[0]!, "2026-06-12", sched.dataDate), "complete");
    assert.equal(statusAt(sched.entries[1]!, "2026-06-12", sched.dataDate), "inProgress");

    const ambdRes = readAmbd(
      new TextEncoder().encode(
        JSON.stringify({
          version: 1,
          levels: [{ id: "l1", name: "L1", elevation: 0 }],
          elements: [
            { id: "e-found", name: "Footing", category: "foundation", phase: "Foundation", level: "l1" },
            { id: "e-frame", name: "Column C1", category: "column", phase: "Framing", level: "l1" },
          ],
        }),
      ),
    );
    assert.equal(ambdRes.ok, true);
    if (!ambdRes.ok) return;

    const colors = resolveNode4DColors(ambdRes.roots, sched, "2026-06-12");
    assert.deepEqual(colors.get("e-found"), [0.09, 0.64, 0.29]); // complete
    assert.deepEqual(colors.get("e-frame"), [0.96, 0.62, 0.04]); // inProgress
  });
});
