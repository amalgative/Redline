import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readZip } from "../export/zipArchive";
import { exportPinsToBcfZip, importPinsFromBcfZip } from "./bcf";
import { DEFAULT_SECTION_STATE, type Model3DPin } from "./section";

describe("BCF 2.1 export and import", () => {
  it("round-trips 3D issue pins, status, notes, element GUID, and coordinates through .bcfzip", async () => {
    const pins: Model3DPin[] = [
      {
        id: "pin-alpha",
        title: "Duct clashes with beam",
        notes: "Lower duct elevation by 150 mm",
        status: "open",
        pos: [4.25, 3.1, -6.5],
        elementId: "3abcXYZ123",
        elementName: "Supply Duct #12",
        createdAt: Date.UTC(2026, 11, 17, 10, 30, 0),
        author: "Reviewer",
      },
      {
        id: "pin-beta",
        title: "Verify anchor bolt spacing",
        status: "resolved",
        pos: [1.0, 0.5, 2.0],
        createdAt: Date.UTC(2026, 11, 17, 11, 0, 0),
        author: "BIM Team",
      },
    ];

    const bytes = exportPinsToBcfZip(pins, { modelName: "clinic.ifc" });
    const back = await importPinsFromBcfZip(bytes);
    assert.equal(back.length, 2);

    const a = back.find((p) => p.id === "pin-alpha");
    assert.ok(a);
    assert.equal(a.title, "Duct clashes with beam");
    assert.equal(a.status, "open");
    assert.equal(a.elementId, "3abcXYZ123");
    assert.ok(Math.abs(a.pos[0] - 4.25) < 1e-3);
    assert.ok(Math.abs(a.pos[1] - 3.1) < 1e-3);
    assert.ok(Math.abs(a.pos[2] - -6.5) < 1e-3);

    const b = back.find((p) => p.id === "pin-beta");
    assert.ok(b);
    assert.equal(b.status, "resolved");
  });

  it("includes per-pin viewpoints, clipping planes, <Comment>, and optional PNG snapshots", async () => {
    const TINY_PNG =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
    const zipBytes = exportPinsToBcfZip(
      [
        {
          id: "pin-vp",
          title: "Beam Penetration",
          notes: "Sleeve missing",
          status: "open",
          pos: [2, 3, 4],
          viewpointId: "vp-2",
          snapshotDataUrl: TINY_PNG,
          createdAt: Date.UTC(2026, 11, 17, 12, 0, 0),
        },
      ],
      {
        modelName: "struct.ambd",
        viewpoints: [
          { id: "vp-1", name: "Default", orbit: { theta: 0, phi: 1, distance: 10 }, target: [0, 0, 0] },
          {
            id: "vp-2",
            name: "Level 2",
            orbit: { theta: 0.4, phi: 0.9, distance: 6 },
            target: [2, 3, 4],
            section: { ...DEFAULT_SECTION_STATE, boxEnabled: true, minXPct: 20, maxXPct: 80 },
          },
        ],
        modelBox: { min: [-10, -5, -10], max: [10, 5, 10] },
      },
    );
    const files = await readZip(zipBytes);
    const names = [...files.keys()];
    assert.ok(names.some((n) => n.endsWith("/snapshot.png")));
    const markupName = names.find((n) => n.endsWith("/markup.bcf"))!;
    const vpName = names.find((n) => n.endsWith("/viewpoint.bcfv"))!;
    const markupXml = new TextDecoder().decode(files.get(markupName)!);
    const vpXml = new TextDecoder().decode(files.get(vpName)!);
    assert.match(markupXml, /<Comment>/);
    assert.match(markupXml, /<Snapshot>snapshot\.png<\/Snapshot>/);
    assert.match(vpXml, /<ClippingPlanes>/);
  });
});
