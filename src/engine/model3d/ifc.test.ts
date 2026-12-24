import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkFixture, EXPECTED_TREE, IFC_BYTES } from "../../../tools/make-ifc-fixture.mjs";
import { MODEL_IFC, MODEL_GLB } from "../testing/fixtures.ts";
import { describeIfc, IFC_NO_GEOMETRY, ifcSpelling, looksLikeIfc, readIfc } from "./ifc.ts";
import { readGltf } from "./gltf.ts";
import { countNodes, flattenNodes, type BimNode } from "./tree.ts";

/**
 * **`Feature_list.md:205` — the BIM metadata tree, read out of a real IFC.**
 *
 * > *"3D BIM metadata tree browser (IFC/Revit structural properties)"*
 *
 * ⚠⚠ **Two instruments, opposite ends of the same bytes.**
 * `tools/make-ifc-fixture.mjs` asserts what it BUILT, by regexing the text it
 * emitted — the reference graph closes, the spatial chain is four deep, the
 * geometry records are there. That is a generator checking its own arithmetic
 * and it cannot notice that the READER disagrees. This file runs `readIfc` over
 * the file on disk. `CLAUDE.md`: *"every defect in this project was found by a
 * DIFFERENT INSTRUMENT DISAGREEING."*
 *
 * ⚠⚠⚠ **AND THE THIRD INSTRUMENT IS THE PROBE**, which drives the real panel:
 * this file cannot tell you whether a single row is on screen. The division is
 * the same one `glbFixture.test.ts` draws — a container defect, a reader defect
 * and a rendering defect must not be able to masquerade as one another.
 */

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const ifc = () => {
  const r = readIfc(readFileSync(MODEL_IFC));
  assert.ok(r.ok, r.ok ? "" : `the fixture was refused: ${r.reason}`);
  return r;
};

/* ── the fixture itself ───────────────────────────────────────────────────── */

test("⚠⚠ the generator still agrees with itself — every structural claim it makes", () => {
  // If this fails nothing below is worth reading: the fixture is not the shape
  // the assertions assume.
  const problems = checkFixture();
  assert.deepEqual(problems, [], `the generator's own checks failed:\n  ${problems.join("\n  ")}`);
});

test("⚠ the generator's checks are not vacuous — it makes a substantial number of them", () => {
  // A `checkFixture` that had lost its body would return `[]` and the test above
  // would be green over nothing. Count the population being checked instead.
  const src = readFileSync(new URL("../../../tools/make-ifc-fixture.mjs", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("export function checkFixture()"));
  const calls = body.match(/\bok\(/g)?.length ?? 0;
  assert.ok(calls >= 25, `checkFixture makes only ${calls} assertions — it has been hollowed out`);
});

test("the committed file is byte-identical to what the generator produces", () => {
  assert.equal(
    sha(readFileSync(MODEL_IFC)),
    sha(IFC_BYTES),
    "fixtures/model-building.ifc is stale — re-run `node tools/make-ifc-fixture.mjs` and commit it",
  );
});

/* ── the spatial hierarchy ────────────────────────────────────────────────── */

test("⚠⚠ project → site → building → storey → element, at the right DEPTHS", () => {
  /* ⚠ Depth is asserted, not just membership. The commonest way to get an IFC
     tree wrong is to swap `IfcRelContainedInSpatialStructure`'s attributes 4
     and 5 — its RELATED list comes first where `IfcRelAggregates`' comes second
     — and the result is a flat-or-inverted tree with all the same NAMES in it. */
  const flat = flattenNodes(ifc().roots).map(({ node, depth }) => [depth, node.label]);
  assert.deepEqual(flat, EXPECTED_TREE);
});

test("⚠ the opening chain is three levels under the storey — wall → opening → door", () => {
  /* `IfcRelVoidsElement` and `IfcRelFillsElement` are HIERARCHY, and reading
     them is not reading geometry: the tree knows a wall has an opening and that
     a door fills it, and nothing anywhere subtracts one shape from another. */
  const wall = find(ifc().roots, "Basic Wall:Exterior - 200mm");
  const opening = wall.children.find((c) => c.ifcType === "IfcOpeningElement");
  assert.ok(opening, "the wall's IfcOpeningElement is not under it");
  assert.equal(opening.children[0]?.ifcType, "IfcDoor", "the door does not fill the opening");
});

test("⚠⚠ an element in NO spatial structure is shown, in a bucket that says so", () => {
  // A silently missing element is exactly the shape of defect `:205` would be
  // marked done over — the tree looks complete because you cannot see the gap.
  const bucket = ifc().roots.find((r) => r.id === "ifc:unassigned");
  assert.ok(bucket, "the orphan element was dropped silently");
  assert.match(bucket.label, /Not in any spatial structure \(1\)/);
  assert.equal(bucket.children[0].label, "Loose Desk (unplaced)");
});

test("⚠ every node id is unique and namespaced — a glTF node 3 is not IFC #3", () => {
  const ids = flattenNodes(ifc().roots).map(({ node }) => node.id);
  assert.equal(new Set(ids).size, ids.length, "two nodes share an id — selection would follow the wrong row");
  assert.ok(
    ids.every((i) => i.startsWith("ifc:")),
    "an IFC node id is not namespaced, so it can collide with a glTF one",
  );
});

/* ── ⚠⚠⚠ THE GEOMETRY CONTROL ────────────────────────────────────────────── */

test("⚠⚠⚠ the file CONTAINS geometry — without this the next test proves nothing", () => {
  /* A parser that ignores `IfcExtrudedAreaSolid` and one that has never met an
     `IfcExtrudedAreaSolid` look identical on a file with none. This is the
     anti-vacuity floor for the claim that route 1 reads no geometry. */
  const text = readFileSync(MODEL_IFC, "utf8");
  for (const t of ["IFCEXTRUDEDAREASOLID", "IFCBOOLEANCLIPPINGRESULT", "IFCSHAPEREPRESENTATION"]) {
    assert.match(text, new RegExp(`=${t}\\(`), `the fixture has no ${t} — the control below is vacuous`);
  }
});

test("⚠⚠⚠ …and NONE of it reaches the tree — §H10.1a route 1, no IFC geometry", () => {
  /* §H10.1a: a door is an `IfcOpeningElement` SUBTRACTED from a wall, and
     without a boolean solid modeller you draw solid walls with no openings,
     *"which is worse than rendering nothing"*. Nothing here computes a
     coordinate; the assertion is that nothing geometric is even NAMED. */
  /* ⚠ Deliberately WIDE. A detector that also matches a comment or a coincidental
     word OVER-reports, which is the safe direction here — nothing in this
     fixture's labels or property keys contains any of these words, so a hit is
     a geometry record that got into the tree. Verified by mutation: linking a
     product's `Representation` as a child — the exact way this work would drift
     into geometry — is caught by `SHAPE`. */
  const GEOMETRY = /SOLID|BOOLEAN|PROFILE|SHAPE|REPRESENTATION|HALFSPACE|PLANE|CARTESIANPOINT|PLACEMENT|DIRECTION|AXIS/i;
  let rows = 0;
  for (const { node } of flattenNodes(ifc().roots)) {
    rows++;
    assert.doesNotMatch(node.label, GEOMETRY, `a geometry record became a tree row: ${node.label}`);
    assert.doesNotMatch(node.ifcType ?? "", GEOMETRY, `a geometry record became a tree row: ${node.ifcType}`);
    for (const k of Object.keys(node.properties)) {
      assert.doesNotMatch(k, GEOMETRY, `${node.label} carries a geometry-derived property: ${k}`);
    }
  }
  assert.ok(rows > 10, `only ${rows} rows were scanned — the sweep is not reaching the tree`);
});

test("⚠ the tree is a small fraction of the file — geometry is the bulk and is skipped", () => {
  const r = ifc();
  assert.ok(
    r.nodeCount * 3 < r.entityCount,
    `${r.nodeCount} nodes out of ${r.entityCount} entities — the walk is picking up more than products`,
  );
  assert.equal(r.nodeCount, countNodes(r.roots), "nodeCount disagrees with the tree it describes");
});

/* ── property sets and quantities ─────────────────────────────────────────── */

test("⚠ `IfcPropertySet` AND `IfcElementQuantity` — reading one is not `:205`", () => {
  const wall = find(ifc().roots, "Basic Wall:Exterior - 200mm");
  assert.equal(wall.properties["Pset_WallCommon.LoadBearing"], true, "IFCBOOLEAN(.T.) did not become true");
  assert.equal(wall.properties["Pset_WallCommon.FireRating"], "REI 60");
  assert.equal(wall.properties["Pset_WallCommon.ThermalTransmittance"], 0.23);
  assert.equal(wall.properties["Qto_WallBaseQuantities.NetSideArea"], 15.04);
  assert.equal(wall.properties["Qto_WallBaseQuantities.NetVolume"], 3.008);
  // ⚠ A NUMBER, not "15.04 m²". The unit lives on the summary line so a reader
  // of a property still gets a value it can compute with.
  assert.equal(typeof wall.properties["Qto_WallBaseQuantities.NetSideArea"], "number");
});

test("⚠⚠ property keys are PREFIXED BY THEIR SET — two psets, one property name", () => {
  /* `Pset_WallCommon.Reference` and `Pset_ColumnCommon.Reference` are different
     properties of different elements in this fixture, and both exist. Flattening
     to `Reference` keeps whichever the walk reached last — silently. */
  const roots = ifc().roots;
  assert.equal(find(roots, "Basic Wall:Exterior - 200mm").properties["Pset_WallCommon.Reference"], "EW-200");
  assert.equal(find(roots, "Steel Column 203UC46").properties["Pset_ColumnCommon.Reference"], "203UC46");
});

test("⚠ a property carried on the TYPE reaches the occurrence — Revit exports rely on it", () => {
  const column = find(ifc().roots, "Steel Column 203UC46");
  assert.equal(column.properties.Type, "UC-Series:203UC46");
  assert.equal(
    column.properties["Pset_ColumnCommon.Reference"],
    "203UC46",
    "IfcRelDefinesByType was not followed — a Revit export would show almost nothing",
  );
});

test("⚠ an enumerated property becomes its values, not `[object Object]`", () => {
  assert.equal(find(ifc().roots, "Basic Wall:Exterior - 200mm").properties["Pset_WallCommon.Status"], "New, Approved");
});

test("⚠⚠ a BOUNDED and a COMPLEX property are COUNTED, never rendered", () => {
  const r = ifc();
  assert.equal(r.droppedProperties, 2, "the two non-scalar properties were not accounted for");
  const wall = find(r.roots, "Basic Wall:Exterior - 200mm");
  assert.equal(wall.properties["Pset_WallCommon.AcousticRating"], undefined, "a bounded value was rendered");
  assert.equal(wall.properties["Pset_WallCommon.Buildup"], undefined, "a complex property was rendered");
});

test("⚠ the material name is found TWO HOPS away — usage → layer set → name", () => {
  const roots = ifc().roots;
  assert.equal(find(roots, "Basic Wall:Exterior - 200mm").properties.Material, "Exterior - 200mm Concrete");
  // The control: a direct `IfcMaterial` association resolves too, so the test
  // above is about the hops and not about material lookup working at all.
  assert.equal(find(roots, "Steel Column 203UC46").properties.Material, "Steel, S355");
});

test("every node carries its IfcType and its GlobalId", () => {
  for (const { node } of flattenNodes(ifc().roots)) {
    if (node.id === "ifc:unassigned") continue;
    assert.equal(node.properties.IfcType, node.ifcType, `${node.label} disagrees with itself about its type`);
    assert.match(String(node.properties.GlobalId ?? ""), /^.{22}$/, `${node.label} has no 22-character GlobalId`);
  }
});

/* ── units, header, spelling ──────────────────────────────────────────────── */

test("⚠ the project's units are read — a quantity without one is not a takeoff", () => {
  const r = ifc();
  assert.deepEqual(r.units, { length: "m", area: "m²", volume: "m³", mass: "kg" });
  assert.match(describeIfc(r), /units m · m² · m³/);
});

test("the summary names the schema and the counts, and claims nothing about geometry", () => {
  const r = ifc();
  assert.equal(r.schema, "IFC4");
  assert.equal(r.propertySetCount, 5);
  assert.equal(r.quantityCount, 1);
  assert.equal(r.warnings.length, 0, `the fixture produced warnings: ${r.warnings.join("; ")}`);
  const line = describeIfc(r);
  assert.match(line, /IFC4/);
  assert.doesNotMatch(line, /render|loaded|geometry/i, "the summary implies something was drawn");
});

test("⚠⚠ an UNLISTED entity type comes through VERBATIM rather than guessed", () => {
  /* A row reading `IFCAUDIOVISUALAPPLIANCE` is visibly a type the spelling table
     does not know. A guessed `IfcAudioVisualAppliance` would be
     indistinguishable from one it does, which is a claim to schema knowledge
     this reader has not got. */
  assert.equal(ifcSpelling("IFCAUDIOVISUALAPPLIANCE"), "IFCAUDIOVISUALAPPLIANCE");
  assert.equal(find(ifc().roots, "Ceiling Projector").ifcType, "IFCAUDIOVISUALAPPLIANCE");
  // The control: a LISTED type does get the schema's own casing.
  assert.equal(ifcSpelling("IFCWALLSTANDARDCASE"), "IfcWallStandardCase");
});

test("⚠ an escaped name survives — `''` and `\\X2\\00E9\\X0\\` both decode", () => {
  const node = find(ifc().roots, "Mur béton 'A'");
  assert.equal(node.ifcType, "IfcWallStandardCase", "the multi-line record's type was mis-read");
});

/* ── refusals, each with a control ────────────────────────────────────────── */

test("⚠⚠ a STEP file that is NOT IFC is refused by name, not read as an empty tree", () => {
  // AP203/AP214 mechanical CAD tokenises perfectly and produces nothing. A
  // refusal naming the schema is a far better report than a blank panel.
  const step =
    "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n#1=PRODUCT('a');\nENDSEC;\nEND-ISO-10303-21;\n";
  const r = readIfc(new TextEncoder().encode(step));
  assert.ok(!r.ok, "a non-IFC STEP file was accepted");
  assert.match(r.reason, /AUTOMOTIVE_DESIGN/);
});

test("⚠⚠ THE CONTROL — the GLB fixture is not IFC, and the two readers do not overlap", () => {
  /* Without this, "the panel reads the IFC with the IFC reader" could be an
     accident of which was tried first rather than a decision about format. */
  const glb = readFileSync(MODEL_GLB);
  assert.equal(looksLikeIfc(glb), false, "a GLB was sniffed as IFC");
  const r = readIfc(glb);
  assert.ok(!r.ok);
  // …and the converse: the glTF reader refuses the IFC.
  assert.equal(looksLikeIfc(readFileSync(MODEL_IFC)), true);
  const g = readGltf(readFileSync(MODEL_IFC));
  assert.ok(!g.ok, "an IFC file was read as glTF");
  assert.match(g.reason, /not glTF/);
});

test("⚠ an empty DATA section is refused rather than producing an empty tree", () => {
  const r = readIfc(
    new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"),
  );
  assert.ok(!r.ok);
  assert.match(r.reason, /empty/);
});

test("⚠ a file with NO IfcProject still yields a tree, and says so", () => {
  // Malformed but readable. An empty panel would be a worse answer than a
  // partial tree with a warning attached.
  const text =
    "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n" +
    "#1=IFCBUILDINGSTOREY('aaaaaaaaaaaaaaaaaaaaaa',$,'Orphan Level',$,$,$,$,$,.ELEMENT.,0.);\n" +
    "#2=IFCWALL('bbbbbbbbbbbbbbbbbbbbbb',$,'A Wall',$,$,$,$,'W',$);\n" +
    "#3=IFCRELCONTAINEDINSPATIALSTRUCTURE('cccccccccccccccccccccc',$,$,$,(#2),#1);\nENDSEC;\nEND-ISO-10303-21;\n";
  const r = readIfc(new TextEncoder().encode(text));
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.equal(r.roots[0].label, "Orphan Level");
  assert.equal(r.roots[0].children[0].label, "A Wall");
  assert.ok(
    r.warnings.some((w) => /no IfcProject/.test(w)),
    "the fallback rooting was silent",
  );
});

test("⚠ a DANGLING reference is warned about, and the rest of the tree survives", () => {
  const text =
    "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n" +
    "#1=IFCPROJECT('aaaaaaaaaaaaaaaaaaaaaa',$,'P',$,$,$,$,$,$);\n" +
    "#2=IFCSITE('bbbbbbbbbbbbbbbbbbbbbb',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);\n" +
    "#3=IFCRELAGGREGATES('cccccccccccccccccccccc',$,$,$,#1,(#2,#999));\nENDSEC;\nEND-ISO-10303-21;\n";
  const r = readIfc(new TextEncoder().encode(text));
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.equal(r.roots[0].children.length, 1, "the dangling child became a phantom row");
  assert.ok(r.warnings.some((w) => /#999/.test(w)), "the dangling reference was swallowed");
});

test("⚠⚠ a CYCLE cannot crash the walk — a viewer must not be killable by a file", () => {
  const text =
    "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n" +
    "#1=IFCPROJECT('aaaaaaaaaaaaaaaaaaaaaa',$,'P',$,$,$,$,$,$);\n" +
    "#2=IFCRELAGGREGATES('bbbbbbbbbbbbbbbbbbbbbb',$,$,$,#1,(#1));\nENDSEC;\nEND-ISO-10303-21;\n";
  const r = readIfc(new TextEncoder().encode(text));
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.equal(countNodes(r.roots), 1, "the self-aggregating project recursed");
});

test("⚠ the honest-degrade sentence names the REASON, not just the absence", () => {
  /* §H10.3 on the PRC case: "not a blank panel". The same demand applies here —
     an IFC tree beside an empty canvas with no sentence reads as a renderer
     that failed rather than as a stated boundary. */
  assert.match(IFC_NO_GEOMETRY, /not read in this build/);
  assert.match(IFC_NO_GEOMETRY, /subtracted/);
  assert.match(IFC_NO_GEOMETRY, /tree and the properties are complete/);
});

test("readIfc maps Draft v0.9.22 Pset_AmalgativeMep and Pset_AmalgativeFamily keys cleanly", () => {
  const text =
    "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n" +
    "#1=IFCPROJECT('0000000000000000000001',$,'Draft MEP',$,$,$,$,$,$);\n" +
    "#2=IFCBUILDINGSTOREY('0000000000000000000002',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);\n" +
    "#3=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#2));\n" +
    "#4=IFCDUCTSEGMENT('0000000000000000000004',$,'Supply Duct',$,$,$,$,'D1',$);\n" +
    "#5=IFCPROPERTYSINGLEVALUE('System',$,IFCLABEL('supply_air'),$);\n" +
    "#6=IFCPROPERTYSINGLEVALUE('Shape',$,IFCLABEL('rect'),$);\n" +
    "#7=IFCPROPERTYSINGLEVALUE('WidthMm',$,IFCREAL(400.),$);\n" +
    "#8=IFCPROPERTYSINGLEVALUE('HeightMm',$,IFCREAL(250.),$);\n" +
    "#9=IFCPROPERTYSINGLEVALUE('ElevationMm',$,IFCREAL(2600.),$);\n" +
    "#10=IFCPROPERTYSINGLEVALUE('SlopePct',$,IFCREAL(0.),$);\n" +
    "#11=IFCPROPERTYSET('0000000000000000000011',$,'Pset_AmalgativeMep',$,(#5,#6,#7,#8,#9,#10));\n" +
    "#12=IFCRELDEFINESBYPROPERTIES('0000000000000000000012',$,$,$,(#4),#11);\n" +
    "#13=IFCFURNISHINGELEMENT('0000000000000000000013',$,'Conference Table',$,$,$,$,'T1',$);\n" +
    "#14=IFCPROPERTYSINGLEVALUE('FamilyTypeId',$,IFCLABEL('ft-2400'),$);\n" +
    "#15=IFCPROPERTYSINGLEVALUE('FamilyTypeName',$,IFCLABEL('2400mm Table'),$);\n" +
    "#16=IFCPROPERTYSINGLEVALUE('ConnectorCount',$,IFCINTEGER(2),$);\n" +
    "#17=IFCPROPERTYSET('0000000000000000000017',$,'Pset_AmalgativeFamily',$,(#14,#15,#16));\n" +
    "#18=IFCRELDEFINESBYPROPERTIES('0000000000000000000018',$,$,$,(#13),#17);\n" +
    "#19=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000019',$,$,$,(#4,#13),#2);\n" +
    "ENDSEC;\nEND-ISO-10303-21;\n";

  const r = readIfc(new TextEncoder().encode(text));
  assert.ok(r.ok, r.ok ? "" : r.reason);

  const duct = find(r.roots, "Supply Duct");
  assert.equal(duct.properties.MepSystem, "supply_air");
  assert.equal(duct.properties.MepShape, "rect");
  assert.equal(duct.properties.MepSizeMm, "400×250 mm");
  assert.equal(duct.properties.MepElevationMm, 2600);
  assert.equal(duct.properties.MepSlopePct, 0);
  assert.equal(duct.properties["Pset_AmalgativeMep.System"], "supply_air");

  const table = find(r.roots, "Conference Table");
  assert.equal(table.properties.FamilyTypeId, "ft-2400");
  assert.equal(table.properties.FamilyTypeName, "2400mm Table");
  assert.equal(table.properties.ConnectorCount, 2);
});

test("maps Draft v0.9.23 IFC4 MEP ports, connected port counts, SectionProfile, and NominalSizeMm", () => {
  const text =
    "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n" +
    "FILE_NAME('ports.ifc','2026-12-24',(''),(''),'Draft','Draft','');\n" +
    "FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n" +
    "#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);\n" +
    "#2=IFCBUILDINGSTOREY('0000000000000000000002',$,'L1',$,$,$,$,$,.ELEMENT.,0.);\n" +
    "#3=IFCRELAGGREGATES('0000000000000000000003',$,$,$,#1,(#2));\n" +
    "#4=IFCPIPESEGMENT('0000000000000000000004',$,'CW Pipe A',$,$,$,$,'P1',$);\n" +
    "#5=IFCPIPESEGMENT('0000000000000000000005',$,'CW Pipe B',$,$,$,$,'P2',$);\n" +
    "#6=IFCDISTRIBUTIONPORT('0000000000000000000006',$,'Port A1',$,$,$,$,.NOTDEFINED.,.SINK.);\n" +
    "#7=IFCDISTRIBUTIONPORT('0000000000000000000007',$,'Port A2',$,$,$,$,.NOTDEFINED.,.SOURCE.);\n" +
    "#8=IFCDISTRIBUTIONPORT('0000000000000000000008',$,'Port B1',$,$,$,$,.NOTDEFINED.,.SINK.);\n" +
    "#9=IFCRELCONNECTSPORTTOELEMENT('0000000000000000000009',$,$,$,#6,#4);\n" +
    "#10=IFCRELCONNECTSPORTTOELEMENT('0000000000000000000010',$,$,$,#7,#4);\n" +
    "#11=IFCRELCONNECTSPORTTOELEMENT('0000000000000000000011',$,$,$,#8,#5);\n" +
    "#12=IFCRELCONNECTSPORTS('0000000000000000000012',$,$,$,#7,#8,$);\n" +
    "#13=IFCPROPERTYSINGLEVALUE('System',$,IFCLABEL('cold_water'),$);\n" +
    "#14=IFCPROPERTYSINGLEVALUE('SectionProfile',$,IFCLABEL('round'),$);\n" +
    "#15=IFCPROPERTYSINGLEVALUE('NominalSizeMm',$,IFCREAL(50.),$);\n" +
    "#16=IFCPROPERTYSET('0000000000000000000016',$,'Pset_AmalgativeMep',$,(#13,#14,#15));\n" +
    "#17=IFCRELDEFINESBYPROPERTIES('0000000000000000000017',$,$,$,(#4,#5),#16);\n" +
    "#18=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000018',$,$,$,(#4,#5),#2);\n" +
    "ENDSEC;\nEND-ISO-10303-21;\n";

  const r = readIfc(new TextEncoder().encode(text));
  assert.ok(r.ok, r.ok ? "" : r.reason);

  const pipeA = find(r.roots, "CW Pipe A");
  assert.equal(pipeA.properties.PortCount, 2);
  assert.equal(pipeA.properties.ConnectedPorts, 1);
  assert.equal(pipeA.properties.SectionProfile, "round");
  assert.equal(pipeA.properties.NominalSizeMm, 50);
  assert.equal(pipeA.properties.MepSizeMm, "Ø50 mm");

  const pipeB = find(r.roots, "CW Pipe B");
  assert.equal(pipeB.properties.PortCount, 1);
  assert.equal(pipeB.properties.ConnectedPorts, 1);
});

/** The one node with this label, anywhere in the tree. */
function find(roots: readonly BimNode[], label: string): BimNode {
  const hits = flattenNodes(roots).filter(({ node }) => node.label === label);
  assert.equal(hits.length, 1, `expected exactly one node labelled ${JSON.stringify(label)}, found ${hits.length}`);
  return hits[0].node;
}
