#!/usr/bin/env node
/**
 * **The IFC fixture — generated, small, committed, and self-asserting.**
 *
 * ## ⚠⚠ Why this exists: the corpus has no IFC, and could not have one
 *
 * `tools/make-glb-fixture.mjs` is the precedent and the discipline is taken
 * whole from it: byte-deterministic, regenerate rather than hand-edit, and
 * **the generator REFUSES TO WRITE unless what it built is what it claims.**
 * A real IFC out of Revit is 20-200 MB and would be a client drawing set; a
 * downloaded one is somebody else's licence and nobody's control. So this
 * writes a small building by hand.
 *
 * ## ⚠⚠⚠ IT CONTAINS REAL GEOMETRY, AND THAT IS THE WHOLE POINT OF IT
 *
 * `spec_hard.md` §H10.1a takes route 1 — *"own metadata parser, NO IFC
 * geometry"* — because a door is an `IfcOpeningElement` **subtracted** from a
 * wall and drawing solid walls with no openings is *"worse than rendering
 * nothing"*. A claim that we do not parse geometry is worth nothing unless
 * something can FAIL it, and a fixture with no geometry in it cannot:
 *
 * > A parser that ignores `IfcExtrudedAreaSolid` and a parser that has never
 * > met one look identical on a file that has none.
 *
 * ▶ So the wall here carries a genuine `IfcProductDefinitionShape` →
 * `IfcShapeRepresentation` → `IfcBooleanClippingResult` → `IfcExtrudedAreaSolid`
 * chain, with profiles, placements and directions. `checkFixture` asserts those
 * records are PRESENT (so the control is not vacuous), and `ifc.test.ts` asserts
 * none of them reaches the tree. Two instruments, opposite ends, same bytes.
 *
 * ## What else it is shaped to exercise
 *
 * | in the file | what it defeats |
 * |---|---|
 * | project → site → building → **two** storeys | a walk that stops at the first child, or hardcodes one storey |
 * | `IfcRelContainedInSpatialStructure` | ⚠ its RELATED list is attribute 4 and `IfcRelAggregates`' is 5 — the commonest way to build an inverted tree |
 * | wall → opening → door (`IfcRelVoidsElement`, `IfcRelFillsElement`) | a tree that is only two levels deep |
 * | `IfcPropertySet` **and** `IfcElementQuantity` | reading one and calling `:205` done |
 * | a property on the **TYPE** (`IfcRelDefinesByType`) | a Revit export whose data is mostly on types showing as empty |
 * | `IfcPropertyBoundedValue` + `IfcComplexProperty` | a tree that renders `[object Object]` instead of counting what it dropped |
 * | an `IfcMaterialLayerSetUsage` two hops from its name | a material lookup that only handles `IfcMaterial` |
 * | `IFCAUDIOVISUALAPPLIANCE` | a spelling table that guesses instead of falling back |
 * | an `IfcFurniture` in **no** spatial structure | a walk that drops elements it cannot reach and says nothing |
 * | `'Mur b\X2\00E9\X0\ton ''A'''` | a string scanner that stops at the first `'`, and one that ignores `\X2\` |
 * | a `/* … *\/` comment, and a record split over three lines | a line-based parser pretending to be a tokeniser |
 *
 *     node tools/make-ifc-fixture.mjs
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const IFC_OUT = join(ROOT, "fixtures/model-building.ifc");

/* ── instance numbering ────────────────────────────────────────────────────
 *
 * ⚠ Allocated through a counter rather than written by hand. A hand-numbered
 * STEP file gets one id wrong during an edit and the reference graph silently
 * points somewhere plausible — `checkFixture` would catch a DANGLING reference
 * but not a reference to the wrong existing record.
 */
let next = 1;
const ids = {};
/** Declare a name for the next instance id. */
const id = (name) => {
  if (ids[name]) throw new Error(`duplicate fixture name ${name}`);
  ids[name] = next++;
  return ids[name];
};
/** `#n` for a previously declared name. */
const R = (name) => {
  if (!ids[name]) throw new Error(`unknown fixture name ${name}`);
  return `#${ids[name]}`;
};

const lines = [];
/** Emit `#n=TYPE(attrs);` and remember the name. */
const E = (name, type, attrs) => {
  lines.push(`#${id(name)}=${type}(${attrs});`);
};
const raw = (text) => lines.push(text);

/**
 * An IFC GlobalId — 22 characters of IFC's own base-64 alphabet.
 *
 * ⚠ Derived from the name with a fixed hash, never random: a fixture that
 * changes on every regeneration is a fixture nobody can diff.
 */
const GUID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
const guid = (seed) => {
  const h = createHash("sha256").update(`amalgative-ifc-fixture:${seed}`).digest();
  let out = "";
  for (let i = 0; i < 22; i++) out += GUID_CHARS[h[i] % 64];
  return `'${out}'`;
};

/* ── header support ────────────────────────────────────────────────────────── */

E("person", "IFCPERSON", "$,'Fixture','Amalgative',$,$,$,$,$");
E("org", "IFCORGANIZATION", "$,'Amalgative','Fixture organisation',$,$");
E("personorg", "IFCPERSONANDORGANIZATION", `${R("person")},${R("org")},$`);
E("app", "IFCAPPLICATION", `${R("org")},'1.0','make-ifc-fixture.mjs','AMED-IFC-FIXTURE'`);
/* ⚠ Both timestamps are FIXED INTEGERS. `Math.floor(Date.now()/1000)` here
   would make every regeneration a diff, which is the one thing the precedent
   generators are emphatic about. */
E("owner", "IFCOWNERHISTORY", `${R("personorg")},${R("app")},$,.ADDED.,$,$,$,1750000000`);

/* Units. ⚠ `*` is a DERIVED attribute, not `$` — they are different tokens and
   a tokeniser that folds them together will mis-read real files. */
E("unit_len", "IFCSIUNIT", "*,.LENGTHUNIT.,$,.METRE.");
E("unit_area", "IFCSIUNIT", "*,.AREAUNIT.,$,.SQUARE_METRE.");
E("unit_vol", "IFCSIUNIT", "*,.VOLUMEUNIT.,$,.CUBIC_METRE.");
E("unit_mass", "IFCSIUNIT", "*,.MASSUNIT.,.KILO.,.GRAM.");
E("units", "IFCUNITASSIGNMENT", `(${R("unit_len")},${R("unit_area")},${R("unit_vol")},${R("unit_mass")})`);

/* Geometric context — needed by the geometry below, and itself ignored. */
E("origin", "IFCCARTESIANPOINT", "(0.,0.,0.)");
E("dir_z", "IFCDIRECTION", "(0.,0.,1.)");
E("dir_x", "IFCDIRECTION", "(1.,0.,0.)");
E("axis_world", "IFCAXIS2PLACEMENT3D", `${R("origin")},${R("dir_z")},${R("dir_x")}`);
E("ctx", "IFCGEOMETRICREPRESENTATIONCONTEXT", `$,'Model',3,1.E-05,${R("axis_world")},$`);
E("place_world", "IFCLOCALPLACEMENT", `$,${R("axis_world")}`);

/* ── the spatial structure ─────────────────────────────────────────────────── */

E(
  "project",
  "IFCPROJECT",
  `${guid("project")},${R("owner")},'Amalgative Fixture Project',` +
    `'A building small enough to commit',$,$,$,(${R("ctx")}),${R("units")}`,
);
E(
  "site",
  "IFCSITE",
  `${guid("site")},${R("owner")},'Fixture Site',$,$,${R("place_world")},$,$,.ELEMENT.,$,$,$,$,$`,
);
E(
  "building",
  "IFCBUILDING",
  `${guid("building")},${R("owner")},'Fixture Building',$,$,${R("place_world")},$,$,.ELEMENT.,$,$,$`,
);
E(
  "storey1",
  "IFCBUILDINGSTOREY",
  `${guid("storey1")},${R("owner")},'Level 1',$,$,${R("place_world")},$,$,.ELEMENT.,0.`,
);
E(
  "storey2",
  "IFCBUILDINGSTOREY",
  `${guid("storey2")},${R("owner")},'Level 2',$,$,${R("place_world")},$,$,.ELEMENT.,3200.`,
);

raw("/* The spatial decomposition. ⚠ RelatingObject is attribute 5 here and the");
raw("   RELATED list is 6 — the opposite way round from the containment relation");
raw("   below, which is the single commonest way to build an inverted IFC tree. */");
E("agg_project", "IFCRELAGGREGATES", `${guid("agg1")},${R("owner")},$,$,${R("project")},(${R("site")})`);
E("agg_site", "IFCRELAGGREGATES", `${guid("agg2")},${R("owner")},$,$,${R("site")},(${R("building")})`);
E(
  "agg_building",
  "IFCRELAGGREGATES",
  `${guid("agg3")},${R("owner")},$,$,${R("building")},(${R("storey1")},${R("storey2")})`,
);

/* ── the geometry the parser must IGNORE ───────────────────────────────────── */

raw("/* ⚠⚠⚠ REAL GEOMETRY, PRESENT ON PURPOSE. §H10.1a route 1 reads metadata and");
raw("   NOT this: an IfcBooleanClippingResult is the CSG subtraction that needs a");
raw("   solid modeller. It is here so `ifc.test.ts` can prove the tree never");
raw("   mentions it — a parser that ignores geometry and one that has never seen");
raw("   any are indistinguishable on a file with none. */");
E("prof_pt", "IFCCARTESIANPOINT", "(0.,0.)");
E("prof_dir", "IFCDIRECTION", "(1.,0.)");
E("prof_axis", "IFCAXIS2PLACEMENT2D", `${R("prof_pt")},${R("prof_dir")}`);
E("profile", "IFCRECTANGLEPROFILEDEF", `.AREA.,'Wall 200mm',${R("prof_axis")},5000.,200.`);
E("solid", "IFCEXTRUDEDAREASOLID", `${R("profile")},${R("axis_world")},${R("dir_z")},3200.`);
E("plane", "IFCPLANE", R("axis_world"));
E("halfspace", "IFCHALFSPACESOLID", `${R("plane")},.F.`);
E("clip", "IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,${R("solid")},${R("halfspace")}`);
E("shape_rep", "IFCSHAPEREPRESENTATION", `${R("ctx")},'Body','Clipping',(${R("clip")})`);
E("shape", "IFCPRODUCTDEFINITIONSHAPE", `$,$,(${R("shape_rep")})`);

/* ── the elements ──────────────────────────────────────────────────────────── */

E(
  "wall1",
  "IFCWALLSTANDARDCASE",
  `${guid("wall1")},${R("owner")},'Basic Wall:Exterior - 200mm','Load-bearing exterior',$,` +
    `${R("place_world")},${R("shape")},'W-101',.STANDARD.`,
);

raw("/* ⚠ A record split across lines, with an escaped quote and a \\X2\\ escape in");
raw("   its name: 'Mur b\\X2\\00E9\\X0\\ton ''A''' decodes to  Mur béton 'A' . A");
raw("   line-based reader gets the name wrong AND the attribute count wrong. */");
raw(`#${id("wall2")}=IFCWALLSTANDARDCASE(${guid("wall2")},${R("owner")},`);
raw(`    'Mur b\\X2\\00E9\\X0\\ton ''A''',$,$,${R("place_world")},$,'W-201',`);
raw("    .STANDARD.);");

E(
  "slab",
  "IFCSLAB",
  `${guid("slab")},${R("owner")},'Floor:Generic 150mm',$,$,${R("place_world")},$,'F-101',.FLOOR.`,
);
E(
  "column",
  "IFCCOLUMN",
  `${guid("column")},${R("owner")},'Steel Column 203UC46',$,$,${R("place_world")},$,'C-101',.COLUMN.`,
);
E(
  "opening",
  "IFCOPENINGELEMENT",
  `${guid("opening")},${R("owner")},'Opening - Door',$,$,${R("place_world")},$,'O-101',.OPENING.`,
);
E(
  "door",
  "IFCDOOR",
  `${guid("door")},${R("owner")},'Single-Flush:0915 x 2134mm',$,$,${R("place_world")},$,'D-101',` +
    "2134.,915.,.DOOR.,.SINGLE_SWING_LEFT.,$",
);
raw("/* An entity type the spelling table deliberately does NOT carry — it must");
raw("   come through in the file's own upper case rather than be guessed. */");
E(
  "projector",
  "IFCAUDIOVISUALAPPLIANCE",
  `${guid("projector")},${R("owner")},'Ceiling Projector',$,$,${R("place_world")},$,'AV-201',.PROJECTOR.`,
);
raw("/* ⚠⚠ In NO spatial structure, and it has properties. A walk built only from");
raw("   the spatial chain drops it silently, which is exactly the shape of defect");
raw("   `Feature_list.md:205` would be marked done over. */");
E(
  "orphan",
  "IFCFURNITURE",
  `${guid("orphan")},${R("owner")},'Loose Desk (unplaced)',$,$,$,$,'FF-001',.TABLE.`,
);

/* Containment — ⚠ RelatedElements is attribute 5, RelatingStructure is 6. */
E(
  "cont1",
  "IFCRELCONTAINEDINSPATIALSTRUCTURE",
  `${guid("cont1")},${R("owner")},$,$,(${R("wall1")},${R("slab")},${R("column")}),${R("storey1")}`,
);
E(
  "cont2",
  "IFCRELCONTAINEDINSPATIALSTRUCTURE",
  `${guid("cont2")},${R("owner")},$,$,(${R("wall2")},${R("projector")}),${R("storey2")}`,
);

/* The opening chain: wall HAS an opening, opening IS FILLED BY a door. */
E("voids", "IFCRELVOIDSELEMENT", `${guid("voids")},${R("owner")},$,$,${R("wall1")},${R("opening")}`);
E("fills", "IFCRELFILLSELEMENT", `${guid("fills")},${R("owner")},$,$,${R("opening")},${R("door")}`);

/* ── materials ─────────────────────────────────────────────────────────────── */

raw("/* ⚠ The name is TWO HOPS away: usage -> layer set -> LayerSetName. A lookup");
raw("   that only understands IfcMaterial reports this wall as having none. */");
E("mat_concrete", "IFCMATERIAL", "'Concrete, Cast In Situ',$,$");
E("mat_layer", "IFCMATERIALLAYER", `${R("mat_concrete")},200.,.F.,'Core',$,$,$`);
E("mat_set", "IFCMATERIALLAYERSET", `(${R("mat_layer")}),'Exterior - 200mm Concrete',$`);
E("mat_usage", "IFCMATERIALLAYERSETUSAGE", `${R("mat_set")},.AXIS2.,.POSITIVE.,0.,$`);
E("mat_steel", "IFCMATERIAL", "'Steel, S355',$,$");
E(
  "rel_mat_wall",
  "IFCRELASSOCIATESMATERIAL",
  `${guid("relmat1")},${R("owner")},$,$,(${R("wall1")}),${R("mat_usage")}`,
);
E(
  "rel_mat_col",
  "IFCRELASSOCIATESMATERIAL",
  `${guid("relmat2")},${R("owner")},$,$,(${R("column")}),${R("mat_steel")}`,
);

/* ── property sets ─────────────────────────────────────────────────────────── */

E("p_loadbearing", "IFCPROPERTYSINGLEVALUE", "'LoadBearing',$,IFCBOOLEAN(.T.),$");
E("p_external", "IFCPROPERTYSINGLEVALUE", "'IsExternal',$,IFCBOOLEAN(.T.),$");
E("p_firerating", "IFCPROPERTYSINGLEVALUE", "'FireRating',$,IFCLABEL('REI 60'),$");
E("p_reference", "IFCPROPERTYSINGLEVALUE", "'Reference',$,IFCIDENTIFIER('EW-200'),$");
E("p_thermal", "IFCPROPERTYSINGLEVALUE", "'ThermalTransmittance',$,IFCREAL(0.23),$");
raw("/* ⚠⚠ A BOUNDED value and a COMPLEX one: neither is a single scalar. The tree");
raw("   must COUNT them, not render '[object Object]' — see gltf.ts's same rule. */");
E("p_bounded", "IFCPROPERTYBOUNDEDVALUE", "'AcousticRating',$,IFCREAL(52.),IFCREAL(45.),$,$");
E("p_nested", "IFCPROPERTYSINGLEVALUE", "'Layer',$,IFCLABEL('Core'),$");
E("p_complex", "IFCCOMPLEXPROPERTY", `'Buildup',$,'LayerSet',(${R("p_nested")})`);
E("p_status", "IFCPROPERTYENUMERATEDVALUE", "'Status',$,(IFCLABEL('New'),IFCLABEL('Approved')),$");

E(
  "pset_wall",
  "IFCPROPERTYSET",
  `${guid("psetwall")},${R("owner")},'Pset_WallCommon',$,(` +
    `${R("p_loadbearing")},${R("p_external")},${R("p_firerating")},${R("p_reference")},` +
    `${R("p_thermal")},${R("p_bounded")},${R("p_complex")},${R("p_status")})`,
);
E("p_isexternal_d", "IFCPROPERTYSINGLEVALUE", "'IsExternal',$,IFCBOOLEAN(.F.),$");
E("p_firerating_d", "IFCPROPERTYSINGLEVALUE", "'FireRating',$,IFCLABEL('EI 30'),$");
E(
  "pset_door",
  "IFCPROPERTYSET",
  `${guid("psetdoor")},${R("owner")},'Pset_DoorCommon',$,(${R("p_isexternal_d")},${R("p_firerating_d")})`,
);
E("p_desk", "IFCPROPERTYSINGLEVALUE", "'Reference',$,IFCIDENTIFIER('DESK-STD'),$");
E(
  "pset_orphan",
  "IFCPROPERTYSET",
  `${guid("psetorphan")},${R("owner")},'Pset_FurnitureTypeCommon',$,(${R("p_desk")})`,
);
E("p_projector", "IFCPROPERTYSINGLEVALUE", "'Reference',$,IFCIDENTIFIER('AV-PROJ-01'),$");
E(
  "pset_projector",
  "IFCPROPERTYSET",
  `${guid("psetproj")},${R("owner")},'Pset_ManufacturerTypeInformation',$,(${R("p_projector")})`,
);

/* ── quantities ────────────────────────────────────────────────────────────── */

E("q_length", "IFCQUANTITYLENGTH", "'Length',$,$,5.,$");
E("q_height", "IFCQUANTITYLENGTH", "'Height',$,$,3.2,$");
E("q_area", "IFCQUANTITYAREA", "'NetSideArea',$,$,15.04,$");
E("q_volume", "IFCQUANTITYVOLUME", "'NetVolume',$,$,3.008,$");
E("q_count", "IFCQUANTITYCOUNT", "'Count',$,$,1.,$");
E(
  "qto_wall",
  "IFCELEMENTQUANTITY",
  `${guid("qtowall")},${R("owner")},'Qto_WallBaseQuantities',$,'BaseQuantities',(` +
    `${R("q_length")},${R("q_height")},${R("q_area")},${R("q_volume")},${R("q_count")})`,
);

/* ── the type, and a property that lives only on it ────────────────────────── */

raw("/* ⚠ A Revit export puts a great deal on the TYPE rather than the occurrence.");
raw("   A tree reading only IfcRelDefinesByProperties shows this column as bare. */");
E("p_coltype", "IFCPROPERTYSINGLEVALUE", "'Reference',$,IFCIDENTIFIER('203UC46'),$");
E("p_colslender", "IFCPROPERTYSINGLEVALUE", "'Slope',$,IFCREAL(0.),$");
E(
  "pset_coltype",
  "IFCPROPERTYSET",
  `${guid("psetcoltype")},${R("owner")},'Pset_ColumnCommon',$,(${R("p_coltype")},${R("p_colslender")})`,
);
E(
  "coltype",
  "IFCCOLUMNTYPE",
  `${guid("coltype")},${R("owner")},'UC-Series:203UC46',$,$,(${R("pset_coltype")}),$,'UC46',$,.COLUMN.`,
);
E(
  "rel_coltype",
  "IFCRELDEFINESBYTYPE",
  `${guid("relcoltype")},${R("owner")},$,$,(${R("column")}),${R("coltype")}`,
);

/* ── attaching the property sets ───────────────────────────────────────────── */

E(
  "rel_pset_wall",
  "IFCRELDEFINESBYPROPERTIES",
  `${guid("relpw")},${R("owner")},$,$,(${R("wall1")},${R("wall2")}),${R("pset_wall")}`,
);
E(
  "rel_qto_wall",
  "IFCRELDEFINESBYPROPERTIES",
  `${guid("relqw")},${R("owner")},$,$,(${R("wall1")}),${R("qto_wall")}`,
);
E(
  "rel_pset_door",
  "IFCRELDEFINESBYPROPERTIES",
  `${guid("relpd")},${R("owner")},$,$,(${R("door")}),${R("pset_door")}`,
);
E(
  "rel_pset_orphan",
  "IFCRELDEFINESBYPROPERTIES",
  `${guid("relpo")},${R("owner")},$,$,(${R("orphan")}),${R("pset_orphan")}`,
);
E(
  "rel_pset_proj",
  "IFCRELDEFINESBYPROPERTIES",
  `${guid("relpp")},${R("owner")},$,$,(${R("projector")}),${R("pset_projector")}`,
);

/* ── assemble ──────────────────────────────────────────────────────────────── */

const HEADER = [
  "ISO-10303-21;",
  "HEADER;",
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('model-building.ifc','2026-09-19T00:00:00',('Amalgative'),('Amalgative'),",
  "  'make-ifc-fixture.mjs','Amalgative Redline fixture','');",
  "FILE_SCHEMA(('IFC4'));",
  "ENDSEC;",
  "DATA;",
];
const FOOTER = ["ENDSEC;", "END-ISO-10303-21;"];

/** The fixture text. ⚠ `\n` only, and a trailing newline — no platform in it. */
export const IFC_TEXT = [...HEADER, ...lines, ...FOOTER].join("\n") + "\n";
/** The fixture bytes, exactly as `fixtures/model-building.ifc` holds them. */
export const IFC_BYTES = Buffer.from(IFC_TEXT, "utf8");

/**
 * The tree the parser is expected to produce, as labels by depth.
 *
 * ⚠ Exported so `ifc.test.ts` asserts against the generator's INTENT rather
 * than against a string it copied out of a passing run — a snapshot taken from
 * the code under test proves only that it is deterministic.
 */
export const EXPECTED_TREE = [
  [0, "Amalgative Fixture Project"],
  [1, "Fixture Site"],
  [2, "Fixture Building"],
  [3, "Level 1"],
  [4, "Basic Wall:Exterior - 200mm"],
  [5, "Opening - Door"],
  [6, "Single-Flush:0915 x 2134mm"],
  [4, "Floor:Generic 150mm"],
  [4, "Steel Column 203UC46"],
  [3, "Level 2"],
  [4, "Mur béton 'A'"],
  [4, "Ceiling Projector"],
  [0, "Not in any spatial structure (1)"],
  [1, "Loose Desk (unplaced)"],
];

/* ── ⚠⚠ ASSERT WHAT WE CLAIM TO HAVE MADE — returns problems, never throws ──
 *
 * Every check below reads the EMITTED TEXT back, not the JavaScript that wrote
 * it. `make-glb-fixture.mjs` records why: *"read back out of the buffer, not off
 * the arrays that built it — an assertion against its own input measures
 * nothing."* The `ids` map is the arrays; the string is the buffer.
 */

/**
 * Comments and string literals blanked, so a `#`, `(` or `;` inside either
 * cannot be miscounted as structure.
 *
 * ⚠⚠ **COMMENTS FIRST, AND THAT ORDER WAS FOUND BY THIS TOOL REFUSING TO
 * WRITE.** A comment in this very file reads *"the file's own upper case"*.
 * Blanking strings first, the apostrophe in `file's` opened a literal that ran
 * on for twenty lines, swallowed eleven instance declarations, and the checker
 * reported **seven dangling references, two empty storeys and four broken
 * relationships** — on a file that was entirely correct, described as broken in
 * nine ways that had nothing to do with one another.
 *
 * ▶ The apostrophe is KEPT in that comment deliberately, and asserted for
 * below. Real exporters write comments with apostrophes in them, and `step.ts`
 * never had this bug for a reason worth preserving: it skips a comment as a
 * unit BETWEEN tokens and never enters string mode inside one. This helper is a
 * second, dumber reader — which is the point of it — and it had to learn.
 *
 * ⚠ `''` is an escaped quote, not a close-then-open. Consuming pairs is what
 * makes the doubled-quote wall name one literal and not three.
 */
function withoutStrings(text) {
  const blank = (m) => m.replace(/[^\n]/g, " ");
  const quote = String.fromCharCode(39);
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/'(?:''|[^'])*'/g, (m) => quote + blank(m).slice(2) + quote);
}

export function checkFixture() {
  const problems = [];
  const ok = (cond, what) => {
    if (!cond) problems.push(what);
  };
  const text = IFC_TEXT;
  const bare = withoutStrings(text);

  /* Framing. */
  ok(text.startsWith("ISO-10303-21;\n"), "the file does not open with ISO-10303-21;");
  ok(text.trimEnd().endsWith("END-ISO-10303-21;"), "the file does not close with END-ISO-10303-21;");
  ok((text.match(/^ENDSEC;$/gm) || []).length === 2, "there are not exactly two ENDSEC; lines");
  ok(/^DATA;$/m.test(text), "there is no DATA; section");
  ok(/FILE_SCHEMA\(\('IFC4'\)\)/.test(text), "FILE_SCHEMA does not declare IFC4");
  ok(!text.includes("\r"), "the file carries CR bytes — it is not newline-deterministic");
  ok(text.endsWith("\n"), "the file does not end with a newline");

  /* ⚠ No wall-clock anything. A generator that stamps the current time makes
     every regeneration a diff and every byte-identity test a false alarm. */
  ok(!/2[0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9:]{8}(?!')/.test(text.replace("'2026-09-19T00:00:00'", "")),
    "a timestamp other than the pinned one is in the file");

  /* The reference graph. ⚠ The single strongest structural check there is: if
     every `#n` used resolves to a `#n=` declared, the file cannot be internally
     broken in the way a hand-edit breaks one. */
  const declared = new Set();
  let dupes = 0;
  for (const m of bare.matchAll(/^#(\d+)=/gm)) {
    if (declared.has(m[1])) dupes++;
    declared.add(m[1]);
  }
  ok(dupes === 0, `${dupes} instance ids are declared more than once`);
  ok(declared.size >= 60, `only ${declared.size} instances — the fixture has been hollowed out`);
  const dangling = new Set();
  for (const m of bare.matchAll(/#(\d+)(?!=)/g)) if (!declared.has(m[1])) dangling.add(m[1]);
  ok(dangling.size === 0, `dangling references: ${[...dangling].map((d) => `#${d}`).join(", ")}`);

  /* Every record ends with `);` — an unterminated one would tokenise into the
     next record and produce a plausible, wrong tree. */
  const bodies = bare.split("\nDATA;\n")[1]?.split("\nENDSEC;")[0] ?? "";
  const opens = (bodies.match(/\(/g) || []).length;
  const closes = (bodies.match(/\)/g) || []).length;
  ok(opens === closes, `parentheses do not balance in DATA: ${opens} open, ${closes} close`);

  /* ⚠⚠⚠ THE GEOMETRY CONTROL. Without these the "we do not parse geometry"
     claim is untestable, because a parser that ignores geometry and one that
     has never met any look identical on a file with none. */
  for (const t of [
    "IFCEXTRUDEDAREASOLID",
    "IFCBOOLEANCLIPPINGRESULT",
    "IFCSHAPEREPRESENTATION",
    "IFCRECTANGLEPROFILEDEF",
    "IFCHALFSPACESOLID",
  ]) {
    ok(new RegExp(`=${t}\\(`).test(text), `no ${t} in the fixture — the geometry control would be vacuous`);
  }

  /* The spatial chain, followed through the emitted text rather than asserted
     from the builder's variables. */
  const recordOf = (n) => new RegExp(`^#${n}=([A-Z0-9_]+)\\(`, "m").exec(bare)?.[1] ?? null;
  const aggregates = new Map();
  for (const m of bare.matchAll(/^#\d+=IFCRELAGGREGATES\(([^;]*)\);/gm)) {
    const attrs = m[1].split(",");
    const parent = /#(\d+)/.exec(attrs[4] ?? "")?.[1];
    const kids = [...(attrs.slice(5).join(",").match(/#(\d+)/g) || [])].map((s) => s.slice(1));
    if (parent) aggregates.set(parent, kids);
  }
  const projectId = [...declared].find((n) => recordOf(n) === "IFCPROJECT");
  ok(!!projectId, "there is no IFCPROJECT");
  const siteId = aggregates.get(projectId)?.[0];
  ok(recordOf(siteId) === "IFCSITE", `the project does not aggregate a site (got ${recordOf(siteId)})`);
  const buildingId = aggregates.get(siteId)?.[0];
  ok(
    recordOf(buildingId) === "IFCBUILDING",
    `the site does not aggregate a building (got ${recordOf(buildingId)})`,
  );
  const storeys = aggregates.get(buildingId) ?? [];
  ok(storeys.length === 2, `the building aggregates ${storeys.length} storeys, expected 2`);
  ok(
    storeys.every((s) => recordOf(s) === "IFCBUILDINGSTOREY"),
    "something the building aggregates is not a storey",
  );

  /* Containment reaches both storeys, and carries elements. */
  const contained = new Map();
  for (const m of bare.matchAll(/^#\d+=IFCRELCONTAINEDINSPATIALSTRUCTURE\(([^;]*)\);/gm)) {
    const attrs = m[1].split(",");
    const structure = /#(\d+)/.exec(attrs[attrs.length - 1] ?? "")?.[1];
    const kids = [...(attrs.slice(4, -1).join(",").match(/#(\d+)/g) || [])].map((s) => s.slice(1));
    if (structure) contained.set(structure, kids);
  }
  for (const s of storeys) {
    ok((contained.get(s) ?? []).length > 0, `storey #${s} contains no elements`);
  }

  /* The opening chain — wall HAS opening, opening IS FILLED BY door. */
  const voids = /^#\d+=IFCRELVOIDSELEMENT\(([^;]*)\);/m.exec(bare)?.[1].split(",");
  const voidWall = /#(\d+)/.exec(voids?.[4] ?? "")?.[1];
  const voidOpening = /#(\d+)/.exec(voids?.[5] ?? "")?.[1];
  ok(recordOf(voidWall)?.startsWith("IFCWALL") === true, "IfcRelVoidsElement's relating element is not a wall");
  ok(recordOf(voidOpening) === "IFCOPENINGELEMENT", "IfcRelVoidsElement's related element is not an opening");
  const fills = /^#\d+=IFCRELFILLSELEMENT\(([^;]*)\);/m.exec(bare)?.[1].split(",");
  ok(
    /#(\d+)/.exec(fills?.[4] ?? "")?.[1] === voidOpening,
    "IfcRelFillsElement does not fill the opening IfcRelVoidsElement made",
  );
  ok(recordOf(/#(\d+)/.exec(fills?.[5] ?? "")?.[1]) === "IFCDOOR", "the opening is not filled by a door");

  /* Both kinds of definition, each actually attached. */
  const definedSets = [...bare.matchAll(/^#\d+=IFCRELDEFINESBYPROPERTIES\(([^;]*)\);/gm)].map(
    (m) => /#(\d+)/.exec(m[1].split(",").slice(-1)[0] ?? "")?.[1],
  );
  ok(
    definedSets.some((n) => recordOf(n) === "IFCPROPERTYSET"),
    "no IfcRelDefinesByProperties attaches an IfcPropertySet",
  );
  ok(
    definedSets.some((n) => recordOf(n) === "IFCELEMENTQUANTITY"),
    "no IfcRelDefinesByProperties attaches an IfcElementQuantity",
  );
  ok(/=IFCRELDEFINESBYTYPE\(/.test(bare), "no IfcRelDefinesByType — the type-borne pset path is unexercised");
  ok(/=IFCPROPERTYBOUNDEDVALUE\(/.test(bare), "no bounded property — the dropped-value count is unexercised");
  ok(/=IFCCOMPLEXPROPERTY\(/.test(bare), "no complex property — the dropped-value count is under-exercised");
  ok(/=IFCMATERIALLAYERSETUSAGE\(/.test(bare), "no layer-set usage — the two-hop material lookup is unexercised");

  /* The orphan really is unreachable. ⚠ Asserted by SEARCHING the relations for
     it, not by trusting that none was written. */
  const orphanId = String(ids.orphan);
  const reachable = new Set([...aggregates.values(), ...contained.values()].flat());
  ok(!reachable.has(orphanId), `#${orphanId} was meant to be in no spatial structure and is reachable`);
  ok(recordOf(orphanId) === "IFCFURNITURE", `#${orphanId} is not the IfcFurniture this expects`);

  /* The tokeniser's own traps. */
  ok(text.includes("\\X2\\00E9\\X0\\"), "the \\X2\\ escape is not in the file");
  ok(/'Mur b\\X2\\00E9\\X0\\ton ''A'''/.test(text), "the doubled-quote escape is not in the file");
  ok(/\/\*/.test(text) && /\*\//.test(text), "there is no comment in the file");
  /* ⚠⚠ The apostrophe-in-a-comment trap, kept on purpose — see `withoutStrings`.
     A reader that treats a comment's apostrophe as the start of a string
     literal swallows every record after it and reports the damage as a dozen
     unrelated structural faults somewhere else entirely. */
  ok(
    /\/\*(?:[^*]|\*(?!\/))*'(?:[^*]|\*(?!\/))*\*\//.test(text),
    "no comment contains an apostrophe — the trap that caught a real reader bug is gone",
  );
  ok(/=IFCWALLSTANDARDCASE\([^;]*\n[^;]*;/.test(text), "no record is split across lines");
  ok(/,\*,/.test(text) || /\(\*,/.test(text), "no DERIVED `*` attribute — `$` and `*` are different tokens");
  ok(/=IFCAUDIOVISUALAPPLIANCE\(/.test(bare), "the unlisted-type fallback is unexercised");

  /* ⚠ The expected tree must be SELF-CONSISTENT: every label in it must be a
     name the file actually carries, or the test asserts against a fiction. */
  for (const [, label] of EXPECTED_TREE) {
    if (label.startsWith("Not in any spatial structure")) continue;
    const spelled = label.replace(/'/g, "''").replace("é", "\\X2\\00E9\\X0\\");
    ok(text.includes(`'${spelled}'`), `EXPECTED_TREE names ${JSON.stringify(label)}, which is not in the file`);
  }

  return problems;
}

/* ── writing, only when this file is the command ──────────────────────────── */

const sha = (b) => createHash("sha256").update(b).digest("hex");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkFixture();
  if (problems.length) {
    console.error("make-ifc-fixture: REFUSING to write — the fixture is not what this tool claims:");
    for (const p of problems) console.error("  ✗ " + p);
    process.exit(1);
  }
  if (existsSync(IFC_OUT) && sha(readFileSync(IFC_OUT)) !== sha(IFC_BYTES)) console.log(`  changed: ${IFC_OUT}`);
  writeFileSync(IFC_OUT, IFC_BYTES);
  console.log(`wrote ${IFC_OUT} (${IFC_BYTES.length} B, sha256 ${sha(IFC_BYTES).slice(0, 16)}…)`);
  console.log(
    `  ${next - 1} instances — project → site → building → 2 storeys, ` +
      "a wall with an opening filled by a door, and real geometry that the tree must ignore",
  );
}
