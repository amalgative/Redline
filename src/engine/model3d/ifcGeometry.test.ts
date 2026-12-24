import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODEL_IFC } from "../testing/fixtures.ts";
import { readIfc } from "./ifc.ts";
import { flattenNodes } from "./tree.ts";
import { extractIfcMeshes } from "./ifcGeometry.ts";

const enc = (s: string) => new TextEncoder().encode(s);

function minimalIfcHeader(body: string, unitLine = "#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);"): string {
  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    "#1=IFCPROJECT('0000000000000000000001',$,'Test',$,$,$,$,(#10),#2);",
    "#2=IFCUNITASSIGNMENT((#3));",
    unitLine,
    "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#12,$);",
    "#11=IFCCARTESIANPOINT((0.,0.,0.));",
    "#12=IFCAXIS2PLACEMENT3D(#11,$,$);",
    "#13=IFCLOCALPLACEMENT($,#12);",
    body,
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
}

test("extractIfcMeshes tessellates real fixtures/model-building.ifc without breaking readIfc() ids or storeys", () => {
  const bytes = readFileSync(MODEL_IFC);
  const meta = readIfc(bytes);
  assert.equal(meta.ok, true);
  if (!meta.ok) return;

  const geo = extractIfcMeshes(bytes);
  assert.ok(geo.parts.length >= 1, "expected at least wall1 mesh from model-building.ifc");
  assert.equal(geo.lengthUnitLabel, "m");
  assert.equal(geo.storeys.length, 2);
  assert.equal(geo.storeys[0]?.label, "Level 1");
  assert.equal(geo.storeys[0]?.elevation, 0);
  assert.equal(geo.storeys[1]?.label, "Level 2");
  assert.equal(geo.storeys[1]?.elevation, 3200);

  const metaIds = new Set(flattenNodes(meta.roots).map((r) => r.node.id));
  for (const part of geo.parts) {
    assert.ok(metaIds.has(part.nodeId), `mesh nodeId ${part.nodeId} missing from readIfc tree`);
    assert.ok(part.positions.length >= 9);
    assert.ok(part.indices.length >= 3);
    for (let i = 0; i < part.positions.length; i++) {
      assert.ok(Number.isFinite(part.positions[i]), "non-finite vertex coord");
    }
  }
  assert.ok(geo.bbox && geo.bbox.max[1] > geo.bbox.min[1]);
});

test("extractIfcMeshes clips sloped roofs via IfcBooleanClippingResult + IfcHalfSpaceSolid and subtracts IfcOpeningElement voids", () => {
  const body = [
    "#20=IFCRECTANGLEPROFILEDEF(.AREA.,'WallProf',$,4000.,200.);",
    "#21=IFCAXIS2PLACEMENT3D(#11,$,$);",
    "#22=IFCDIRECTION((0.,0.,1.));",
    "#23=IFCEXTRUDEDAREASOLID(#20,#21,#22,3000.);",
    // Half-space plane sloped at z = 2500 (Three.js Y = 2.5m), normal tilted toward +Z: keep Z below plane.
    "#24=IFCCARTESIANPOINT((0.,0.,2500.));",
    "#25=IFCDIRECTION((0.5,0.,0.8660254));",
    "#26=IFCAXIS2PLACEMENT3D(#24,#25,$);",
    "#27=IFCPLANE(#26);",
    "#28=IFCHALFSPACESOLID(#27,.T.);",
    "#29=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#23,#28);",
    "#30=IFCSHAPEREPRESENTATION(#10,'Body','Clipping',(#29));",
    "#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));",
    "#32=IFCWALLSTANDARDCASE('1000000000000000000001',$,'Sloped Wall',$,$,#13,#31,'W1',.STANDARD.);",
    // Opening in the middle of the wall (x: -500..500, y: -200..200, z: 0..2000)
    "#40=IFCRECTANGLEPROFILEDEF(.AREA.,'DoorVoid',$,1000.,400.);",
    "#41=IFCEXTRUDEDAREASOLID(#40,#21,#22,2000.);",
    "#42=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#41));",
    "#43=IFCPRODUCTDEFINITIONSHAPE($,$,(#42));",
    "#44=IFCOPENINGELEMENT('1000000000000000000002',$,'Door Opening',$,$,#13,#43,'O1',.OPENING.);",
    "#45=IFCRELVOIDSELEMENT('1000000000000000000003',$,$,$,#32,#44);",
  ].join("\n");

  const geo = extractIfcMeshes(enc(minimalIfcHeader(body)));
  assert.equal(geo.lengthUnitScale, 0.001);
  assert.equal(geo.lengthUnitLabel, "mm");
  assert.equal(geo.parts.length, 1, "opening element must be subtracted and hidden, leaving only the voided wall");
  const wall = geo.parts[0]!;
  assert.equal(wall.nodeId, "ifc:32");

  // Verify the sloped roof clipped positive-X side below the unclipped top (3.0m), and center bottom (x=0, y=0.5m) was carved by opening.
  let maxYRight = -Infinity;
  let hitsInsideOpening = 0;
  for (let i = 0; i < wall.positions.length; i += 3) {
    const x = wall.positions[i]!;
    const y = wall.positions[i + 1]!;
    if (x > 1.2 && y > maxYRight) maxYRight = y;
    if (Math.abs(x) < 0.45 && y > 0.05 && y < 1.95) hitsInsideOpening++;
  }
  assert.ok(maxYRight < 2.1 && maxYRight > 1.0, `expected sloped right edge clipped below 2.1m, got maxYRight=${maxYRight}`);
  assert.equal(hitsInsideOpening, 0, "expected zero wall vertices strictly inside the doorway opening");
});

test("extractIfcMeshes supports IfcCircleProfileDef, IfcFacetedBrep, IfcTriangulatedFaceSet, IfcPolygonalFaceSet, IfcMappedItem, and IfcStyledItem", () => {
  const body = [
    // Circle extrusion column with custom red surface style
    "#20=IFCCIRCLEPROFILEDEF(.AREA.,'Col',$,250.);",
    "#21=IFCEXTRUDEDAREASOLID(#20,#12,#22,2400.);",
    "#22=IFCDIRECTION((0.,0.,1.));",
    "#23=IFCCOLOURRGB($,0.9,0.1,0.1);",
    "#24=IFCSURFACESTYLERENDERING(#23,0.,$,$,$,$,$,$,.NOTDEFINED.);",
    "#25=IFCSURFACESTYLE('Red',.BOTH.,(#24));",
    "#26=IFCSTYLEDITEM(#21,(#25),$);",
    "#27=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#21));",
    "#28=IFCPRODUCTDEFINITIONSHAPE($,$,(#27));",
    "#29=IFCCOLUMN('2000000000000000000001',$,'Round Col',$,$,#13,#28,'C1');",
    // Triangulated face set slab via MappedItem
    "#30=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(2000.,0.,0.),(2000.,2000.,0.),(0.,2000.,0.)));",
    "#31=IFCTRIANGULATEDFACESET(#30,$,.T.,((1,2,3),(1,3,4)),$);",
    "#32=IFCSHAPEREPRESENTATION(#10,'Body','Tessellation',(#31));",
    "#33=IFCREPRESENTATIONMAP(#12,#32);",
    "#34=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#11,1.,$);",
    "#35=IFCMAPPEDITEM(#33,#34);",
    "#36=IFCSHAPEREPRESENTATION(#10,'Body','MappedRepresentation',(#35));",
    "#37=IFCPRODUCTDEFINITIONSHAPE($,$,(#36));",
    "#38=IFCSLAB('2000000000000000000002',$,'Mapped Slab',$,$,#13,#37,'S1');",
    // PolygonalFaceSet plate
    "#40=IFCCARTESIANPOINTLIST3D(((0.,0.,500.),(1000.,0.,500.),(1000.,1000.,500.),(0.,1000.,500.)));",
    "#41=IFCINDEXEDPOLYGONALFACE((1,2,3,4));",
    "#42=IFCPOLYGONALFACESET(#40,.T.,(#41),$);",
    "#43=IFCSHAPEREPRESENTATION(#10,'Body','Tessellation',(#42));",
    "#44=IFCPRODUCTDEFINITIONSHAPE($,$,(#43));",
    "#45=IFCPLATE('2000000000000000000003',$,'Poly Plate',$,$,#13,#44,'P1');",
    // FacetedBrep single quad face
    "#50=IFCCARTESIANPOINT((0.,0.,1000.));",
    "#51=IFCCARTESIANPOINT((1000.,0.,1000.));",
    "#52=IFCCARTESIANPOINT((1000.,1000.,1000.));",
    "#53=IFCCARTESIANPOINT((0.,1000.,1000.));",
    "#54=IFCPOLYLOOP((#50,#51,#52,#53));",
    "#55=IFCFACEOUTERBOUND(#54,.T.);",
    "#56=IFCFACE((#55));",
    "#57=IFCCLOSEDSHELL((#56));",
    "#58=IFCFACETEDBREP(#57);",
    "#59=IFCSHAPEREPRESENTATION(#10,'Body','Brep',(#58));",
    "#60=IFCPRODUCTDEFINITIONSHAPE($,$,(#59));",
    "#61=IFCROOF('2000000000000000000004',$,'Brep Roof',$,$,#13,#60,'R1');",
  ].join("\n");

  const geo = extractIfcMeshes(enc(minimalIfcHeader(body)));
  assert.equal(geo.parts.length, 4);
  const col = geo.parts.find((p) => p.nodeId === "ifc:29");
  assert.ok(col);
  assert.ok(Math.abs(col.color[0] - 0.9) < 1e-4 && col.color[1] < 0.2);
  assert.ok(geo.parts.some((p) => p.nodeId === "ifc:38"));
  assert.ok(geo.parts.some((p) => p.nodeId === "ifc:45"));
  assert.ok(geo.parts.some((p) => p.nodeId === "ifc:61"));
});

test("extractIfcMeshes supports MEP IfcSweptDiskSolid (Polyline & IndexedPolyCurve arcs) and IfcRevolvedAreaSolid", () => {
  const body = [
    // Pipe along 3D Polyline via IfcSweptDiskSolid
    "#20=IFCCARTESIANPOINT((0.,0.,1000.));",
    "#21=IFCCARTESIANPOINT((2000.,0.,1000.));",
    "#22=IFCCARTESIANPOINT((2000.,1500.,1000.));",
    "#23=IFCPOLYLINE((#20,#21,#22));",
    "#24=IFCSWEPTDISKSOLID(#23,100.,$,$,$);",
    "#25=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#24));",
    "#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));",
    "#27=IFCPIPESEGMENT('3000000000000000000001',$,'CW Run',$,$,#13,#26,'P1');",
    // Swept disk solid along IndexedPolyCurve with IfcArcIndex elbow
    "#30=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1000.,0.,0.),(1707.,293.,0.),(2000.,1000.,0.)));",
    "#31=IFCINDEXEDPOLYCURVE(#30,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4))),$);",
    "#32=IFCSWEPTDISKSOLID(#31,75.,$,$,$);",
    "#33=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#32));",
    "#34=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));",
    "#35=IFCFLOWSEGMENT('3000000000000000000002',$,'Arc Conduit',$,$,#13,#34,'C2');",
    // Revolved fitting (90 degree elbow)
    "#40=IFCCIRCLEPROFILEDEF(.AREA.,'FittingProf',$,120.);",
    "#41=IFCCARTESIANPOINT((500.,0.,0.));",
    "#42=IFCAXIS2PLACEMENT3D(#41,$,$);",
    "#43=IFCCARTESIANPOINT((0.,0.,0.));",
    "#44=IFCDIRECTION((0.,1.,0.));",
    "#45=IFCAXIS1PLACEMENT(#43,#44);",
    "#46=IFCREVOLVEDAREASOLID(#40,#42,#45,1.5707963);",
    "#47=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#46));",
    "#48=IFCPRODUCTDEFINITIONSHAPE($,$,(#47));",
    "#49=IFCPIPEFITTING('3000000000000000000003',$,'90 Elbow',$,$,#13,#48,'E1');",
  ].join("\n");

  const geo = extractIfcMeshes(enc(minimalIfcHeader(body)));
  assert.equal(geo.parts.length, 3);
  for (const part of geo.parts) {
    assert.ok(part.positions.length > 60, `${part.name} should have tessellated rings`);
    assert.ok(part.indices.length > 60, `${part.name} should have triangle indices`);
    for (let i = 0; i < part.positions.length; i++) {
      assert.ok(Number.isFinite(part.positions[i]), "non-finite vertex coord");
    }
  }
  const pipe = geo.parts.find((p) => p.nodeId === "ifc:27")!;
  assert.equal(pipe.ifcType, "IFCPIPESEGMENT");
  const elbow = geo.parts.find((p) => p.nodeId === "ifc:49")!;
  assert.equal(elbow.ifcType, "IFCPIPEFITTING");
});

test("extractIfcMeshes colors IFC4 MEP segments from Pset_AmalgativeMep.System", () => {
  const body = [
    "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);",
    "#11=IFCAXIS2PLACEMENT3D(#12,$,$);",
    "#12=IFCCARTESIANPOINT((0.,0.,0.));",
    "#13=IFCLOCALPLACEMENT($,#11);",
    "#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1000.,0.,0.)));",
    "#21=IFCINDEXEDPOLYCURVE(#20,$,$);",
    "#22=IFCSWEPTDISKSOLID(#21,50.,$,$,$);",
    "#23=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#22));",
    "#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));",
    "#25=IFCPIPESEGMENT('4000000000000000000001',$,'HW Run',$,$,#13,#24,'HW1');",
    "#26=IFCPROPERTYSINGLEVALUE('System',$,IFCLABEL('hot_water'),$);",
    "#27=IFCPROPERTYSET('4000000000000000000002',$,'Pset_AmalgativeMep',$,(#26));",
    "#28=IFCRELDEFINESBYPROPERTIES('4000000000000000000003',$,$,$,(#25),#27);",
    "#30=IFCDUCTSEGMENT('4000000000000000000004',$,'SA Run',$,$,#13,#24,'SA1');",
    "#31=IFCPROPERTYSINGLEVALUE('System',$,IFCLABEL('supply_air'),$);",
    "#32=IFCPROPERTYSET('4000000000000000000005',$,'Pset_AmalgativeMep',$,(#31));",
    "#33=IFCRELDEFINESBYPROPERTIES('4000000000000000000006',$,$,$,(#30),#32);",
  ].join("\n");

  const geo = extractIfcMeshes(enc(minimalIfcHeader(body)));
  const hw = geo.parts.find((p) => p.nodeId === "ifc:25")!;
  assert.ok(hw);
  assert.ok(Math.abs(hw.color[0] - 220 / 255) < 1e-4);
  assert.ok(Math.abs(hw.color[1] - 38 / 255) < 1e-4);
  assert.ok(Math.abs(hw.color[2] - 38 / 255) < 1e-4);

  const sa = geo.parts.find((p) => p.nodeId === "ifc:30")!;
  assert.ok(sa);
  assert.ok(Math.abs(sa.color[0] - 2 / 255) < 1e-4);
  assert.ok(Math.abs(sa.color[1] - 132 / 255) < 1e-4);
  assert.ok(Math.abs(sa.color[2] - 199 / 255) < 1e-4);
});
