import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readZip } from "../export/zipArchive";
import {
  exportPinsToBcf3Json,
  exportPinsToBcfZip,
  importPinsFromBcf3Json,
  importPinsFromBcfFile,
  importPinsFromBcfZip,
  orbitFromCameraDirection,
} from "./bcf";
import { DEFAULT_SECTION_STATE, type Model3DPin } from "./section";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const DRAFT_BCF3 = join(ROOT, "..", "Amalgative Draft", "src", "bim", "io", "bcf3.ts");
const SEQ_INTEROP = join(ROOT, "..", "Amalgative Sequence", "src", "model", "suiteInterop.ts");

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

  it("exports BCF 3.0 with Priority and AssignedTo and bridges pins to Punch markups", async () => {
    const { bcfPinsToPunchMarkups, punchAndRfiToBcfPins } = await import("./bcfPunchBridge");
    const pins: Model3DPin[] = [
      { id: "p3", title: "Sleeve conflict", notes: "Beam web", status: "open", pos: [1, 2, 3], author: "VDC", createdAt: 1000 },
    ];
    const zip3 = exportPinsToBcfZip(pins, { version: "3.0" });
    const files3 = await readZip(zip3);
    const verXml = new TextDecoder().decode(files3.get("bcf.version")!);
    assert.match(verXml, /VersionId="3\.0"/);
    const back3 = await importPinsFromBcfZip(zip3);
    assert.equal(back3.length, 1);
    assert.equal(back3[0]!.title, "Sleeve conflict");

    const punches = bcfPinsToPunchMarkups(pins, { page: 0, pageWidth: 612, pageHeight: 792, layerId: null });
    assert.equal(punches.length, 1);
    assert.equal(punches[0]!.bimPinId, "p3");
    assert.equal(punches[0]!.punch?.trade, "BIM Coordination");

    const merged = punchAndRfiToBcfPins(
      [{ id: "m9", number: "P-09", title: "Missing damper", trade: "HVAC", priority: "high", punchStatus: "open", page: 0, x: 100, y: 200, comments: "", photos: [], assignee: "Alex", dueDate: "", createdAt: 2000 }],
      [],
      pins,
    );
    assert.equal(merged.length, 2);
  });

  it("round-trips multiple nested BCF comments cleanly without leaking raw XML tags", async () => {
    const pins: Model3DPin[] = [
      {
        id: "pin-multi",
        title: "Fire damper access conflict",
        status: "open",
        pos: [1, 2, 3],
        createdAt: Date.UTC(2026, 11, 18, 9, 0, 0),
        author: "VDC",
        comments: [
          { id: "cmt-1111-41a0-9000-000000000001", author: "Alice", date: "2026-12-18T09:05:00.000Z", text: "Need 600mm access panel" },
          { id: "cmt-2222-41a0-9000-000000000002", author: "Bob", date: "2026-12-18T09:15:00.000Z", text: "Rerouted conduit north" },
        ],
      },
    ];
    const zipBytes = exportPinsToBcfZip(pins, { version: "3.0" });
    const back = await importPinsFromBcfZip(zipBytes);
    assert.equal(back.length, 1);
    const p = back[0]!;
    assert.equal(p.comments?.length, 2);
    assert.equal(p.comments?.[0]?.author, "Alice");
    assert.equal(p.comments?.[0]?.text, "Need 600mm access panel");
    assert.equal(p.comments?.[1]?.author, "Bob");
    assert.equal(p.comments?.[1]?.text, "Rerouted conduit north");
    assert.ok(!p.notes?.includes("<Date>"));
    assert.ok(!p.notes?.includes("<Author>"));
    assert.ok(!p.notes?.includes("<Comment>"));
  });

  it("round-trips BCF 3.0 Priority, AssignedTo, CameraDirection, and FieldOfView", async () => {
    const pins: Model3DPin[] = [
      {
        id: "pin-bcf3-meta",
        title: "Beam sleeve clearance",
        status: "open",
        pos: [2, 3, -4],
        author: "VDC",
        priority: "Critical",
        assignedTo: "mep-lead@example.com",
        createdAt: Date.UTC(2026, 11, 24, 9, 0, 0),
      },
    ];
    const zipBytes = exportPinsToBcfZip(pins, { version: "3.0" });
    const back = await importPinsFromBcfZip(zipBytes);
    assert.equal(back.length, 1);
    const p = back[0]!;
    assert.equal(p.priority, "Critical");
    assert.equal(p.assignedTo, "mep-lead@example.com");
    assert.ok(p.cameraDirection, "expected parsed cameraDirection");
    assert.equal(p.cameraFov, 45);
  });

  it("inverts exported BCF 3.0 CameraDirection back to matching orbit angles via orbitFromCameraDirection", async () => {
    const theta = 0.65;
    const phi = 1.1;
    const distance = 8;
    const target: [number, number, number] = [2, 3, -4];
    const zipBytes = exportPinsToBcfZip(
      [{ id: "pin-dir", title: "Angle Check", status: "open", pos: target, viewpointId: "vp-a", createdAt: 1000 }],
      {
        version: "3.0",
        viewpoints: [{ id: "vp-a", name: "VP", orbit: { theta, phi, distance }, target }],
      },
    );
    const [imported] = await importPinsFromBcfZip(zipBytes);
    assert.ok(imported?.cameraDirection);
    const derived = orbitFromCameraDirection(imported!.cameraDirection!);
    assert.ok(derived);
    assert.ok(Math.abs(derived!.theta - theta) < 1e-2, `theta mismatch: ${derived!.theta} vs ${theta}`);
    assert.ok(Math.abs(derived!.phi - phi) < 1e-2, `phi mismatch: ${derived!.phi} vs ${phi}`);
    assert.equal(orbitFromCameraDirection([0, 0, 0]), null);
  });
});

describe("BCF 3.0 JSON interop (Amalgative Draft clash export)", () => {
  it("round-trips pins through exportPinsToBcf3Json, importPinsFromBcf3Json, and importPinsFromBcfFile", async () => {
    const pins: Model3DPin[] = [
      {
        id: "pin-clash-1",
        title: "Duct clash with girder",
        notes: "A-101 B-204 42000",
        status: "open",
        pos: [1250, 3200, -4500],
        cameraDirection: [-0.5774, -0.4157, -0.7026],
        cameraFov: 60,
        elementId: "ifc-duct-01",
        priority: "Critical",
        createdAt: Date.UTC(2026, 11, 29, 10, 0, 0),
      },
      {
        id: "pin-iss-2",
        title: "Missing sleeve",
        status: "resolved",
        pos: [0, 1200, 0],
        priority: "Normal",
        createdAt: Date.UTC(2026, 11, 29, 11, 0, 0),
      },
    ];

    const json = exportPinsToBcf3Json(pins, { projectName: "Clinic" });
    const parsed = importPinsFromBcf3Json(json);
    assert.equal(parsed.length, 2);

    const a = parsed.find((p) => p.id === "pin-clash-1")!;
    assert.equal(a.title, "Duct clash with girder");
    assert.equal(a.notes, "A-101 B-204 42000");
    assert.equal(a.status, "open");
    assert.equal(a.priority, "Critical");
    assert.equal(a.elementId, "ifc-duct-01");
    assert.equal(a.cameraFov, 60);
    assert.ok(Math.abs(a.pos[0] - 1250) < 1e-3);
    assert.ok(Math.abs(a.pos[1] - 3200) < 1e-3);
    assert.ok(Math.abs(a.pos[2] - -4500) < 1e-3);

    const b = parsed.find((p) => p.id === "pin-iss-2")!;
    assert.equal(b.status, "resolved");
    assert.equal(b.priority, "Normal");

    const viaAuto = await importPinsFromBcfFile(new TextEncoder().encode(json), "clashes.json");
    assert.equal(viaAuto.length, 2);

    const zipBytes = exportPinsToBcfZip(pins, { version: "3.0" });
    const viaZip = await importPinsFromBcfFile(zipBytes, "issues.bcfzip");
    assert.equal(viaZip.length, 2);

    assert.deepEqual(importPinsFromBcf3Json("{bad json"), []);
    assert.deepEqual(importPinsFromBcf3Json(JSON.stringify({ version: "3.0" })), []);
  });

  it("interoperates directly with Amalgative Draft exportBimClashesToBcf3 and parseBcf3Topics", async (t) => {
    if (!existsSync(DRAFT_BCF3)) {
      return t.skip(`Amalgative Draft checkout not present at ${DRAFT_BCF3}`);
    }
    const draftBcf = (await import(pathToFileURL(DRAFT_BCF3).href)) as {
      exportBimClashesToBcf3: (
        clashes: readonly {
          id: string;
          elementA: string;
          elementB: string;
          volumeMm3: number;
          summary: string;
          at: { x: number; y: number; z: number };
        }[],
        issues: readonly {
          kind: string;
          message: string;
          subject?: string;
          at?: { x: number; y: number };
        }[],
        projectName?: string,
      ) => string;
      parseBcf3Topics: (raw: string) => { ok: true; topics: Array<{ guid: string; title: string; topic_status: string; viewpoints: Array<{ components: { selection: Array<{ ifc_guid: string }> } }> }> } | { ok: false; error: string };
    };

    const raw = draftBcf.exportBimClashesToBcf3(
      [
        {
          id: "c-42",
          elementA: "wall-101",
          elementB: "duct-202",
          volumeMm3: 185000.4,
          summary: "HVAC duct intersects shear wall",
          at: { x: 1000, y: 2000, z: 3000 },
        },
      ],
      [
        {
          kind: "untagged_door",
          message: "Door missing fire rating",
          subject: "door-9",
          at: { x: 500, y: 800 },
        },
      ],
      "Hospital Wing B",
    );

    const imported = await importPinsFromBcfFile(new TextEncoder().encode(raw), "draft-clashes.json");
    assert.equal(imported.length, 2);

    const clash = imported.find((p) => p.id === "bcf-clash-c-42")!;
    assert.equal(clash.title, "HVAC duct intersects shear wall");
    assert.equal(clash.notes, "wall-101 duct-202 185000");
    assert.equal(clash.priority, "Critical");
    assert.equal(clash.elementId, "wall-101");
    assert.equal(clash.cameraFov, 60);
    // Draft makeCamera offsets eye by (+2500, -2500, +1800) in BCF Z-up -> Three Y-up (x, z, -y)
    assert.equal(clash.pos[0], 3500);
    assert.equal(clash.pos[1], 4800);
    assert.equal(clash.pos[2], 500);
    assert.ok(clash.cameraDirection, "expected converted cameraDirection");

    const backJson = exportPinsToBcf3Json(imported, { projectName: "Hospital Wing B" });
    const reparsed = draftBcf.parseBcf3Topics(backJson);
    assert.equal(reparsed.ok, true);
    if (reparsed.ok) {
      assert.equal(reparsed.topics.length, 2);
      const t0 = reparsed.topics.find((x) => x.guid === "bcf-clash-c-42")!;
      assert.equal(t0.title, "HVAC duct intersects shear wall");
      assert.equal(t0.topic_status, "Open");
      assert.equal(t0.viewpoints[0]?.components.selection[0]?.ifc_guid, "wall-101");
    }
  });

  it("completes the 3-way Draft -> Redline -> Sequence BCF 3.0 triangle when sibling Sequence is present", async (t) => {
    if (!existsSync(SEQ_INTEROP)) {
      return t.skip(`Amalgative Sequence checkout not present at ${SEQ_INTEROP}`);
    }
    const seqMod = (await import(pathToFileURL(SEQ_INTEROP).href)) as {
      parseBcf3JsonInput: (raw: string) =>
        | { ok: true; project: string; topics: Array<{ guid: string; topicType: string; highPriority: boolean; status: string; ifcGuids: string[] }> }
        | { ok: false; error: string };
    };
    const json = exportPinsToBcf3Json(
      [
        {
          id: "tri-1",
          title: "Clash: duct vs girder",
          notes: "Shift duct 150 mm",
          status: "open",
          pos: [1, 2, 3],
          priority: "Critical",
          elementId: "IFC-DUCT-1",
          createdAt: Date.UTC(2026, 11, 29, 12, 0, 0),
        },
        {
          id: "tri-2",
          title: "Anchor bolt verified",
          status: "resolved",
          pos: [4, 5, 6],
          priority: "Normal",
          createdAt: Date.UTC(2026, 11, 29, 13, 0, 0),
        },
      ],
      { projectName: "Triangle Check" },
    );
    const parsed = seqMod.parseBcf3JsonInput(json);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.project, "Triangle Check");
    assert.equal(parsed.topics.length, 2);
    assert.equal(parsed.topics[0]?.guid, "tri-1");
    assert.equal(parsed.topics[0]?.topicType, "Clash");
    assert.equal(parsed.topics[0]?.highPriority, true);
    assert.deepEqual(parsed.topics[0]?.ifcGuids, ["IFC-DUCT-1"]);
    assert.equal(parsed.topics[1]?.status, "Resolved");
  });
});
