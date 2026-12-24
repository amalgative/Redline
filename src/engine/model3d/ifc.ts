import {
  looksLikeStep,
  readStep,
  refOf,
  refsOf,
  scalarOf,
  stringOf,
  type StepEntity,
  type StepFile,
  type StepValue,
} from "./step.ts";
import type { BimNode } from "./tree.ts";

/**
 * **IFC → the BIM metadata tree. `Feature_list.md:205`, route 1 of §H10.1a's four.**
 *
 * > *"3D BIM metadata tree browser (IFC/Revit structural properties)"*
 *
 * ## ⚠⚠⚠ ROUTE 1: AN OWN METADATA PARSER, **NO IFC GEOMETRY**
 *
 * §H10.1a costs four routes and splits IFC into two jobs *"of wildly different
 * size"*. This is the small one, and the whole of it:
 *
 * > *"walk the spatial hierarchy (project → site → building → storey → element)
 * > and read `IfcPropertySet` / `IfcElementQuantity`. **Breadth, not depth** — a
 * > lot of entity types, no hard algorithms. **This alone delivers what
 * > `Feature_list.md:205` actually specifies.**"*
 *
 * ⚠⚠ **The other job is not started and must not be started by accident.** Swept
 * solids, B-reps with NURBS, mapped items and — decisively — CSG booleans:
 * *"every door and window is an `IfcOpeningElement` SUBTRACTED from a wall.
 * Without a boolean solid modeller you render solid walls with no openings,
 * which is worse than rendering nothing."* IfcOpenShell delegates that to
 * OpenCASCADE, an entire CAD kernel. **Multi-month specialist work, and the tree
 * needs none of it.**
 *
 * ▶ **The line, stated so it can be checked rather than trusted:** this module
 * reads `IfcRelVoidsElement` and `IfcRelFillsElement` — so the tree KNOWS a wall
 * has an opening and that a door fills it, which is hierarchy — and it never
 * looks at `Representation`, `IfcExtrudedAreaSolid`, `IfcBooleanClippingResult`
 * or any profile, placement or transform. Nothing here computes a coordinate.
 * `fixtures/model-building.ifc` carries real geometry records for exactly that
 * reason: `ifc.test.ts` proves they are IN the file and ABSENT from the tree, so
 * the claim has an instrument behind it and is not a promise in a comment.
 *
 * ## What the tree shows
 *
 * - The spatial chain — project, site, building, storey — by `IfcRelAggregates`.
 * - The elements in each storey, by `IfcRelContainedInSpatialStructure`.
 * - Sub-elements by `IfcRelNests` and `IfcRelAggregates`, openings by
 *   `IfcRelVoidsElement`, and what fills them by `IfcRelFillsElement`.
 * - Every `IfcPropertySet` and `IfcElementQuantity` attached to an element,
 *   directly (`IfcRelDefinesByProperties`) or through its type
 *   (`IfcRelDefinesByType` → `IfcTypeObject.HasPropertySets`).
 * - The material name, by `IfcRelAssociatesMaterial`.
 * - The project's length/area/volume units, so a quantity has a unit beside it.
 *
 * ## ⚠ What it does NOT show, stated rather than left silent
 *
 * - **No geometry, no viewport.** Opening an IFC fills the tree and leaves the
 *   Model view's canvas empty, with a sentence saying why. §H10.1's posture:
 *   refusing to fake it is the design.
 * - **No `.rvt`.** §H10.5 — Revit's own format is proprietary and needs the
 *   Revit API. `Feature_list.md:205` says *"IFC/Revit"*; what is delivered is
 *   the IFC half, which is how Revit exports.
 * - **`Feature_list.md:420`** (*"3D PDF files can be created from U3D and IFC
 *   files"*) is **WRITING** and is untouched by this. Reading an IFC discharges
 *   nothing on that line.
 * - Property values that are not a single scalar — bounded, table, reference and
 *   complex properties — are COUNTED, not rendered. See {@link BimNode.properties}.
 */

/** The units a project declares, as short symbols. */
export interface IfcUnits {
  length: string | null;
  area: string | null;
  volume: string | null;
  mass: string | null;
}

/** What an IFC file says about itself, plus the tree. */
export interface IfcSummary {
  /** `FILE_SCHEMA`, verbatim — `IFC2X3`, `IFC4`, `IFC4X3_ADD2`. */
  schema: string;
  /** `FILE_NAME`'s first attribute, when it is not empty. */
  name: string | null;
  /** The originating application, from `FILE_NAME`'s preprocessor/originator. */
  application: string | null;
  /** Every numbered instance in the DATA section — geometry included. */
  entityCount: number;
  /** How many nodes the tree holds. Far smaller than `entityCount`, always. */
  nodeCount: number;
  propertySetCount: number;
  quantityCount: number;
  units: IfcUnits;
  roots: BimNode[];
  /**
   * Entity type counts, highest first — the *"breadth, not depth"* evidence, and
   * the honest measure of how much of a file the tree did not claim to read.
   */
  typeCounts: { type: string; count: number }[];
  /** Property values that were not a single scalar and are not shown. */
  droppedProperties: number;
  /** Non-fatal problems: dangling references, duplicate ids, unknown sections. */
  warnings: string[];
}

export type IfcRead = ({ ok: true } & IfcSummary) | { ok: false; reason: string };

/** Whether these bytes open as an IFC — a STEP file is the necessary condition. */
export function looksLikeIfc(bytes: Uint8Array): boolean {
  return looksLikeStep(bytes);
}

/* ── IFC entity names, in the schema's own spelling ─────────────────────────
 *
 * ⚠⚠ **A STEP keyword is conventionally UPPER CASE, so the file says
 * `IFCWALLSTANDARDCASE` and the schema says `IfcWallStandardCase`.** The casing
 * cannot be recovered mechanically — `IFCWALL` and `IFCWALLTYPE` split
 * differently — so this table carries the spellings for the types a building
 * model is actually made of, which is precisely §H10.1a's *"a lot of entity
 * types, no hard algorithms"*.
 *
 * ⚠ **An unlisted type is shown VERBATIM, in the file's own upper case.** That
 * is deliberate and it is the honest fallback: a row reading
 * `IFCAUDIOVISUALAPPLIANCE` is visibly a type this table does not know, where a
 * guessed `IfcAudioVisualAppliance` would be indistinguishable from one it does.
 * `ifc.test.ts` drives an unlisted type for exactly this.
 */
const IFC_SPELLING: Record<string, string> = Object.fromEntries(
  [
    // Spatial structure
    "IfcProject", "IfcSite", "IfcBuilding", "IfcBuildingStorey", "IfcSpace", "IfcZone",
    "IfcSpatialZone", "IfcFacility", "IfcBridge", "IfcExternalSpatialElement",
    // Building elements
    "IfcWall", "IfcWallStandardCase", "IfcWallElementedCase", "IfcCurtainWall",
    "IfcSlab", "IfcSlabStandardCase", "IfcRoof", "IfcBeam", "IfcBeamStandardCase",
    "IfcColumn", "IfcColumnStandardCase", "IfcMember", "IfcPlate", "IfcFooting",
    "IfcPile", "IfcRamp", "IfcRampFlight", "IfcStair", "IfcStairFlight",
    "IfcRailing", "IfcCovering", "IfcDoor", "IfcWindow", "IfcChimney", "IfcShadingDevice",
    "IfcBuildingElementProxy", "IfcElementAssembly", "IfcOpeningElement", "IfcVoidingFeature",
    "IfcFurnishingElement", "IfcFurniture", "IfcSystemFurnitureElement", "IfcTransportElement",
    "IfcDiscreteAccessory", "IfcFastener", "IfcMechanicalFastener", "IfcReinforcingBar",
    "IfcReinforcingMesh", "IfcTendon", "IfcBuiltElement", "IfcGeographicElement",
    // Distribution
    "IfcDistributionElement", "IfcFlowSegment", "IfcFlowTerminal", "IfcFlowFitting",
    "IfcFlowController", "IfcEnergyConversionDevice", "IfcDistributionControlElement",
    "IfcDuctSegment", "IfcPipeSegment", "IfcCableCarrierSegment", "IfcLightFixture",
    "IfcSanitaryTerminal", "IfcAirTerminal", "IfcSpaceHeater", "IfcOutlet", "IfcSwitchingDevice",
    // Types
    "IfcWallType", "IfcSlabType", "IfcColumnType", "IfcBeamType", "IfcDoorType",
    "IfcWindowType", "IfcCoveringType", "IfcFurnitureType", "IfcBuildingElementProxyType",
    "IfcDoorStyle", "IfcWindowStyle", "IfcTypeObject", "IfcTypeProduct",
    // Property and quantity carriers
    "IfcPropertySet", "IfcElementQuantity", "IfcPropertySingleValue",
    // Actors and groups
    "IfcGroup", "IfcSystem", "IfcBuildingSystem", "IfcAnnotation", "IfcGrid", "IfcGridAxis",
  ].map((s) => [s.toUpperCase(), s]),
);

/** The schema's spelling for a type, or the file's own when it is not known. */
export function ifcSpelling(rawType: string): string {
  return IFC_SPELLING[rawType.toUpperCase()] ?? rawType;
}

/* ── the walk ──────────────────────────────────────────────────────────────── */

/**
 * Read an IFC file's metadata.
 *
 * ⚠⚠ **It never throws**, like `readGltf`. A user chose this file; a parser
 * that throws turns a bad file into a blank panel with nothing to say about it.
 */
export function readIfc(bytes: Uint8Array): IfcRead {
  const step = readStep(bytes);
  if (!step.ok) return { ok: false, reason: step.reason };
  const file = step.file;

  const schema = headerSchema(file);
  if (!schema) return { ok: false, reason: "the STEP file declares no FILE_SCHEMA — it cannot be identified" };
  // ⚠ Checked, not assumed. STEP carries AP203/AP214 mechanical CAD too, and
  // those tokenise perfectly while producing an empty tree — a refusal naming
  // the schema is a far better report than an empty panel.
  if (!/^IFC/i.test(schema)) {
    return { ok: false, reason: `this is a STEP file, but its schema is ${schema} — not IFC` };
  }
  if (!file.entities.size) return { ok: false, reason: "the IFC file's DATA section is empty" };

  return { ok: true, ...build(file, schema) };
}

function headerSchema(file: StepFile): string | null {
  const rec = file.header.find((r) => r.type.toUpperCase() === "FILE_SCHEMA");
  if (!rec) return null;
  const first = rec.attrs[0];
  const names = first?.kind === "list" ? first.items : first ? [first] : [];
  for (const n of names) {
    const s = stringOf(n);
    if (s) return s;
  }
  return null;
}

/** `FILE_NAME(name, time_stamp, author, organization, preprocessor, originator, authorisation)`. */
function headerName(file: StepFile): { name: string | null; application: string | null } {
  const rec = file.header.find((r) => r.type.toUpperCase() === "FILE_NAME");
  if (!rec) return { name: null, application: null };
  const name = stringOf(rec.attrs[0]);
  // ⚠ Originator (index 5) is the AUTHORING tool; preprocessor (4) is the
  // exporter. Real Revit files fill both and the originator is the useful one;
  // fall back rather than showing nothing.
  const application = stringOf(rec.attrs[5]) || stringOf(rec.attrs[4]);
  return { name: name || null, application: application || null };
}

/** An entity's `Name` — attribute index 2 on every `IfcRoot` subtype. */
const nameOf = (e: StepEntity): string | null => stringOf(e.attrs[2]);
/** An entity's `GlobalId` — attribute index 0 on every `IfcRoot` subtype. */
const globalIdOf = (e: StepEntity): string | null => stringOf(e.attrs[0]);

const upper = (e: StepEntity): string => e.type.toUpperCase();

function build(file: StepFile, schema: string): IfcSummary {
  const warnings = [...file.warnings];
  const ents = file.entities;

  /** Resolve a reference, counting the dangling ones rather than ignoring them. */
  const at = (id: number | null): StepEntity | undefined => {
    if (id === null) return undefined;
    const e = ents.get(id);
    if (!e) warnings.push(`#${id} is referenced but never declared`);
    return e;
  };

  /* ── relationships, indexed once ──────────────────────────────────────── */

  /** parent id → child ids, in the order the file gives them. */
  const children = new Map<number, number[]>();
  const link = (parent: number, child: number) => {
    const list = children.get(parent);
    if (list) list.push(child);
    else children.set(parent, [child]);
  };

  /** element id → { psetName → { propName → value } }. */
  const props = new Map<number, Record<string, string | number | boolean>>();
  const addProp = (element: number, key: string, value: string | number | boolean) => {
    const bag = props.get(element) ?? {};
    bag[key] = value;
    props.set(element, bag);
  };

  let propertySetCount = 0;
  let quantityCount = 0;
  let droppedProperties = 0;

  const typeCounts = new Map<string, number>();
  for (const e of ents.values()) typeCounts.set(e.type, (typeCounts.get(e.type) ?? 0) + 1);

  /** Property-set ids, resolved once each even when shared by many elements. */
  const psetCache = new Map<number, Record<string, string | number | boolean>>();

  const readPset = (id: number): Record<string, string | number | boolean> => {
    const cached = psetCache.get(id);
    if (cached) return cached;
    const out: Record<string, string | number | boolean> = {};
    psetCache.set(id, out);
    const e = at(id);
    if (!e) return out;
    const kind = upper(e);
    if (kind === "IFCPROPERTYSET") {
      propertySetCount++;
      const set = nameOf(e) ?? `PropertySet #${id}`;
      for (const pid of refsOf(e.attrs[4])) readProperty(pid, set, out);
    } else if (kind === "IFCELEMENTQUANTITY") {
      quantityCount++;
      const set = nameOf(e) ?? `Quantities #${id}`;
      for (const qid of refsOf(e.attrs[5])) readQuantity(qid, set, out);
    } else if (kind === "IFCPROPERTYSETDEFINITIONSET") {
      // ⚠ IFC4 allows the relating definition to be a COLLECTION of sets.
      // Matched by name only — a catch-all that recursed into "anything with a
      // list attribute" would walk into geometry, which is the one direction
      // this module must never take.
      for (const inner of refsOf(e.attrs[0])) Object.assign(out, readPset(inner));
    }
    return out;
  };

  /**
   * One property.
   *
   * ⚠⚠ **Keys are `<SetName>.<PropertyName>`, and the prefix is load-bearing.**
   * `Pset_WallCommon.LoadBearing` and `Pset_ColumnCommon.LoadBearing` are
   * different properties of the same element in real files; flattening to
   * `LoadBearing` silently keeps whichever the walk happened to reach last.
   */
  const readProperty = (id: number, set: string, out: Record<string, string | number | boolean>): void => {
    const p = at(id);
    if (!p) return;
    const label = stringOf(p.attrs[0]);
    if (!label) return;
    const key = `${set}.${label}`;
    const kind = upper(p);
    if (kind === "IFCPROPERTYSINGLEVALUE") {
      const v = scalarOf(p.attrs[2]);
      if (v === null) droppedProperties++;
      else out[key] = v;
      return;
    }
    if (kind === "IFCPROPERTYENUMERATEDVALUE" || kind === "IFCPROPERTYLISTVALUE") {
      const list = p.attrs[2];
      const items = list?.kind === "list" ? list.items.map((i) => scalarOf(i)) : [scalarOf(list)];
      const good = items.filter((i): i is string | number | boolean => i !== null);
      if (!good.length || good.length !== items.length) droppedProperties++;
      if (good.length) out[key] = good.join(", ");
      return;
    }
    // ⚠ Bounded, table, reference and complex properties are COUNTED, never
    // rendered. A tree row saying `[object Object]` is worse than a tree that
    // says how many values it left out — the same rule `gltf.ts` applies to a
    // non-scalar `extras` key.
    droppedProperties++;
  };

  /**
   * One quantity. `IfcQuantityLength/Area/Volume/Count/Weight/Time` all place
   * their value at attribute 3: `(Name, Description, Unit, <X>Value, Formula)`.
   */
  const readQuantity = (id: number, set: string, out: Record<string, string | number | boolean>): void => {
    const q = at(id);
    if (!q) return;
    const label = stringOf(q.attrs[0]);
    if (!label) return;
    if (!/^IFCQUANTITY/.test(upper(q))) {
      // `IfcPhysicalComplexQuantity` — a nesting container, not a value.
      droppedProperties++;
      return;
    }
    const v = scalarOf(q.attrs[3]);
    if (v === null) droppedProperties++;
    else out[`${set}.${label}`] = v;
  };

  /* ── one pass over every relationship ─────────────────────────────────── */

  /** element id → material name. */
  const materials = new Map<number, string>();
  /** element id → the type object it is an occurrence of. */
  const ofType = new Map<number, number>();
  /** element id → distribution port ids attached via IfcRelConnectsPortToElement. */
  const elementPorts = new Map<number, number[]>();
  /** port id → peer port ids linked via IfcRelConnectsPorts. */
  const connectedPortIds = new Map<number, Set<number>>();

  for (const e of ents.values()) {
    switch (upper(e)) {
      /* Decomposition: project → site → building → storey, and assemblies.
         `(GlobalId, OwnerHistory, Name, Description, RelatingObject, RelatedObjects)` */
      case "IFCRELAGGREGATES":
      case "IFCRELNESTS": {
        const parent = refOf(e.attrs[4]);
        if (parent === null) break;
        for (const c of refsOf(e.attrs[5])) link(parent, c);
        break;
      }
      /* ⚠⚠ The OPPOSITE attribute order, and it is the commonest way to get this
         wrong: `IfcRelContainedInSpatialStructure(GlobalId, OwnerHistory, Name,
         Description, RelatedElements, RelatingStructure)` — the RELATED list
         comes FIRST here and second above. Swapping them builds a tree with
         every storey hanging off a wall. */
      case "IFCRELCONTAINEDINSPATIALSTRUCTURE": {
        const parent = refOf(e.attrs[5]);
        if (parent === null) break;
        for (const c of refsOf(e.attrs[4])) link(parent, c);
        break;
      }
      /* ⚠⚠⚠ THE OPENING IS HIERARCHY, NOT GEOMETRY, AND THE DISTINCTION IS THE
         WHOLE OF §H10.1a's WARNING. `IfcRelVoidsElement(…, RelatingBuildingElement,
         RelatedOpeningElement)` says a wall HAS an opening. Computing the wall's
         shape MINUS the opening's shape is the CSG boolean that needs a solid
         modeller and is not attempted anywhere in this codebase. Reading the
         relationship costs nothing and is exactly what a metadata tree is for. */
      case "IFCRELVOIDSELEMENT": {
        const parent = refOf(e.attrs[4]);
        const child = refOf(e.attrs[5]);
        if (parent !== null && child !== null) link(parent, child);
        break;
      }
      /* `IfcRelFillsElement(…, RelatingOpeningElement, RelatedBuildingElement)` —
         the door or window that fills the opening above. */
      case "IFCRELFILLSELEMENT": {
        const parent = refOf(e.attrs[4]);
        const child = refOf(e.attrs[5]);
        if (parent !== null && child !== null) link(parent, child);
        break;
      }
      /* `(…, RelatedObjects, RelatingPropertyDefinition)` */
      case "IFCRELDEFINESBYPROPERTIES": {
        const defs = refsOf(e.attrs[5]);
        const targets = refsOf(e.attrs[4]);
        for (const d of defs) {
          const bag = readPset(d);
          for (const t of targets) for (const [k, v] of Object.entries(bag)) addProp(t, k, v);
        }
        break;
      }
      /* `(…, RelatedObjects, RelatingType)` */
      case "IFCRELDEFINESBYTYPE": {
        const type = refOf(e.attrs[5]);
        if (type === null) break;
        for (const t of refsOf(e.attrs[4])) ofType.set(t, type);
        break;
      }
      /* `(…, RelatedObjects, RelatingMaterial)` */
      case "IFCRELASSOCIATESMATERIAL": {
        const m = materialName(refOf(e.attrs[5]), at, 0);
        if (!m) break;
        for (const t of refsOf(e.attrs[4])) materials.set(t, m);
        break;
      }
      /* `IfcRelConnectsPortToElement(…, RelatingPort, RelatedElement)` — Draft v0.9.23 MEP ports. */
      case "IFCRELCONNECTSPORTTOELEMENT": {
        const portId = refOf(e.attrs[4]);
        const elemId = refOf(e.attrs[5]);
        if (portId !== null && elemId !== null) {
          const list = elementPorts.get(elemId) ?? [];
          if (!list.includes(portId)) list.push(portId);
          elementPorts.set(elemId, list);
        }
        break;
      }
      /* `IfcRelConnectsPorts(…, RelatingPort, RelatedPort, RealizingElement)`. */
      case "IFCRELCONNECTSPORTS": {
        const p1 = refOf(e.attrs[4]);
        const p2 = refOf(e.attrs[5]);
        if (p1 !== null && p2 !== null) {
          let s1 = connectedPortIds.get(p1);
          if (!s1) {
            s1 = new Set();
            connectedPortIds.set(p1, s1);
          }
          s1.add(p2);
          let s2 = connectedPortIds.get(p2);
          if (!s2) {
            s2 = new Set();
            connectedPortIds.set(p2, s2);
          }
          s2.add(p1);
        }
        break;
      }
      default:
        break;
    }
  }

  /* Type-borne property sets — `IfcTypeObject(GlobalId, OwnerHistory, Name,
     Description, ApplicableOccurrence, HasPropertySets)`. ⚠ A Revit export puts
     a great deal on the TYPE rather than the occurrence, so a tree that reads
     only `IfcRelDefinesByProperties` shows a door with almost nothing on it. */
  for (const [element, typeId] of ofType) {
    const t = at(typeId);
    if (!t) continue;
    const typeName = nameOf(t);
    if (typeName) addProp(element, "Type", typeName);
    for (const pid of refsOf(t.attrs[5])) {
      for (const [k, v] of Object.entries(readPset(pid))) addProp(element, k, v);
    }
  }

  /* ── the roots ────────────────────────────────────────────────────────── */

  const isChild = new Set<number>();
  for (const list of children.values()) for (const c of list) isChild.add(c);

  let roots = [...ents.values()].filter((e) => upper(e) === "IFCPROJECT").map((e) => e.id);
  if (!roots.length) {
    // ⚠ A file with no `IfcProject` is malformed but readable, and an empty
    // panel would be a worse answer than a partial tree. Fall back to whatever
    // decomposes something without being decomposed itself.
    roots = [...children.keys()].filter((p) => !isChild.has(p));
    if (roots.length) warnings.push("no IfcProject — the tree is rooted at whatever decomposes something");
  }

  const units = readUnits(roots[0] ?? null, at);

  /* ── build ────────────────────────────────────────────────────────────── */

  const visited = new Set<number>();
  const node = (id: number): BimNode | null => {
    // ⚠ A CYCLE guard, per walk. IFC forbids one; a file is whatever somebody
    // wrote, and a self-aggregating assembly would recurse until the stack dies.
    // A viewer must not be crashable by a file it was only asked to describe.
    if (visited.has(id)) return null;
    const e = ents.get(id);
    /* ⚠⚠ WARNED, not merely skipped — and this was found by a test, not by
       reading. A relationship naming a child that was never declared produced a
       tree one row short with NOTHING said about it, which is the same failure
       as the orphan bucket below seen from the other side: a gap you cannot see
       is indistinguishable from a tree that is complete. */
    if (!e) {
      warnings.push(`#${id} is referenced but never declared`);
      return null;
    }
    visited.add(id);

    const spelling = ifcSpelling(e.type);
    const properties: Record<string, string | number | boolean> = { IfcType: spelling };
    const gid = globalIdOf(e);
    if (gid) properties.GlobalId = gid;
    const description = stringOf(e.attrs[3]);
    if (description) properties.Description = description;
    const material = materials.get(id);
    if (material) properties.Material = material;
    const ports = elementPorts.get(id);
    if (ports?.length) {
      properties.PortCount = ports.length;
      const connected = ports.reduce((acc, pid) => acc + ((connectedPortIds.get(pid)?.size ?? 0) > 0 ? 1 : 0), 0);
      if (connected > 0) properties.ConnectedPorts = connected;
    }
    Object.assign(properties, props.get(id) ?? {});
    normalizeAmalgativePsetKeys(properties);

    return {
      id: `ifc:${id}`,
      // ⚠ An unnamed element is common and must still be identifiable: the type
      // plus the instance number is what the file itself calls it.
      label: nameOf(e) || `${spelling} #${id}`,
      ifcType: spelling,
      children: (children.get(id) ?? []).map((c) => node(c)).filter((n): n is BimNode => n !== null),
      properties,
      extraKeysDropped: 0,
    };
  };

  const tree = roots.map((r) => node(r)).filter((n): n is BimNode => n !== null);

  /* ⚠⚠ THE ORPHANS, AND THEY ARE NOT A CURIOSITY. An element with property sets
     that no containment relationship reaches is invisible in a tree built only
     from the spatial chain — and a silently missing element is precisely the
     failure `Feature_list.md:205` would be marked done over. They get a bucket
     and the bucket says what it is. */
  const orphans = [...props.keys()]
    .filter((id) => !visited.has(id) && ents.has(id))
    .map((id) => node(id))
    .filter((n): n is BimNode => n !== null);
  if (orphans.length) {
    tree.push({
      id: "ifc:unassigned",
      label: `Not in any spatial structure (${orphans.length})`,
      children: orphans,
      properties: {},
      extraKeysDropped: 0,
    });
  }

  const nodeCount = visited.size + (orphans.length ? 1 : 0);

  return {
    schema,
    ...headerName(file),
    entityCount: ents.size,
    nodeCount,
    propertySetCount,
    quantityCount,
    units,
    roots: tree,
    typeCounts: [...typeCounts.entries()]
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    droppedProperties,
    warnings,
  };
}

/**
 * Map Draft v0.9.22 `Pset_AmalgativeMep` and `Pset_AmalgativeFamily` keys to the
 * flat Identity keys used by `.ambd` so IFC4 exports get the same MEP System
 * filter chips, clash presets, and inspector layout while keeping original
 * `<SetName>.<PropName>` entries intact.
 */
function normalizeAmalgativePsetKeys(properties: Record<string, string | number | boolean>): void {
  const mepSys = properties["Pset_AmalgativeMep.System"];
  if (typeof mepSys === "string" && mepSys.trim() && properties.MepSystem === undefined) {
    properties.MepSystem = mepSys.trim().toLowerCase();
  }
  const mepShape = properties["Pset_AmalgativeMep.Shape"];
  if (typeof mepShape === "string" && mepShape.trim() && properties.MepShape === undefined) {
    properties.MepShape = mepShape.trim().toLowerCase();
  }
  if (properties.MepSizeMm === undefined && properties["Pset_AmalgativeMep.System"] !== undefined) {
    const shape = String(properties.MepShape ?? "").toLowerCase();
    const w = properties["Pset_AmalgativeMep.WidthMm"];
    const h = properties["Pset_AmalgativeMep.HeightMm"];
    const d = properties["Pset_AmalgativeMep.DiameterMm"] ?? properties["Pset_AmalgativeMep.NominalSizeMm"];
    if (shape === "rect" && w !== undefined && h !== undefined) {
      properties.MepSizeMm = `${Number(w)}×${Number(h)} mm`;
    } else if (d !== undefined) {
      properties.MepSizeMm = `Ø${Number(d)} mm`;
    }
  }
  const mepElev = properties["Pset_AmalgativeMep.ElevationMm"];
  if (mepElev !== undefined && properties.MepElevationMm === undefined) {
    properties.MepElevationMm = mepElev;
  }
  const mepSlope = properties["Pset_AmalgativeMep.SlopePct"];
  if (mepSlope !== undefined && properties.MepSlopePct === undefined) {
    properties.MepSlopePct = mepSlope;
  }
  const famTypeId = properties["Pset_AmalgativeFamily.FamilyTypeId"];
  if (famTypeId !== undefined && properties.FamilyTypeId === undefined) {
    properties.FamilyTypeId = famTypeId;
  }
  const famTypeName = properties["Pset_AmalgativeFamily.FamilyTypeName"];
  if (famTypeName !== undefined && properties.FamilyTypeName === undefined) {
    properties.FamilyTypeName = famTypeName;
  }
  const connCount = properties["Pset_AmalgativeFamily.ConnectorCount"];
  if (connCount !== undefined && properties.ConnectorCount === undefined) {
    properties.ConnectorCount = connCount;
  }
  const sectionProfile = properties["Pset_AmalgativeMep.SectionProfile"] ?? properties["Pset_AmalgativeFamily.SectionProfile"];
  if (sectionProfile !== undefined && properties.SectionProfile === undefined) {
    properties.SectionProfile = sectionProfile;
  }
  const nominalSizeMm = properties["Pset_AmalgativeMep.NominalSizeMm"];
  if (nominalSizeMm !== undefined && properties.NominalSizeMm === undefined) {
    properties.NominalSizeMm = nominalSizeMm;
  }
}

/**
 * A material's name, through the several shapes IFC gives one.
 *
 * ⚠ `depth` guards a `IfcMaterialLayerSetUsage → IfcMaterialLayerSet → …` chain
 * that loops. Three hops is more than any real file needs and terminates on the
 * ones that do not.
 */
function materialName(
  id: number | null,
  at: (id: number | null) => StepEntity | undefined,
  depth: number,
): string | null {
  if (id === null || depth > 3) return null;
  const e = at(id);
  if (!e) return null;
  switch (e.type.toUpperCase()) {
    case "IFCMATERIAL":
      return stringOf(e.attrs[0]);
    case "IFCMATERIALLAYERSETUSAGE":
      return materialName(refOf(e.attrs[0]), at, depth + 1);
    case "IFCMATERIALLAYERSET": {
      const setName = stringOf(e.attrs[1]);
      if (setName) return setName;
      const layers = refsOf(e.attrs[0])
        .map((l) => materialName(refOf(at(l)?.attrs[0] ?? undefined), at, depth + 1))
        .filter((s): s is string => !!s);
      return layers.length ? layers.join(" / ") : null;
    }
    case "IFCMATERIALLIST": {
      const names = refsOf(e.attrs[0])
        .map((m) => materialName(m, at, depth + 1))
        .filter((s): s is string => !!s);
      return names.length ? names.join(" / ") : null;
    }
    case "IFCMATERIALCONSTITUENTSET":
      return stringOf(e.attrs[0]);
    default:
      return null;
  }
}

/**
 * The project's units.
 *
 * `IfcProject(GlobalId, OwnerHistory, Name, Description, ObjectType, LongName,
 * Phase, RepresentationContexts, UnitsInContext)` — index 8.
 *
 * ⚠ A quantity is a bare number in the file. `12.5` is metres or millimetres
 * depending on a declaration five hops away, and a takeoff that does not say
 * which is not usable. The symbols are shown in the panel's header line rather
 * than glued onto each value, so a property stays a NUMBER for anything that
 * reads one.
 */
function readUnits(projectId: number | null, at: (id: number | null) => StepEntity | undefined): IfcUnits {
  const units: IfcUnits = { length: null, area: null, volume: null, mass: null };
  const project = at(projectId);
  if (!project) return units;
  const assignment = at(refOf(project.attrs[8]));
  if (!assignment) return units;
  for (const uid of refsOf(assignment.attrs[0])) {
    const u = at(uid);
    if (!u) continue;
    const kind = u.type.toUpperCase();
    if (kind !== "IFCSIUNIT" && kind !== "IFCCONVERSIONBASEDUNIT") continue;
    /* IfcSIUnit(Dimensions, UnitType, Prefix, Name);
       IfcConversionBasedUnit(Dimensions, UnitType, Name, ConversionFactor). */
    const unitType = valueText(u.attrs[1]);
    const symbol =
      kind === "IFCSIUNIT"
        ? `${SI_PREFIX[valueText(u.attrs[2]) ?? ""] ?? ""}${SI_NAME[valueText(u.attrs[3]) ?? ""] ?? ""}`
        : stringOf(u.attrs[2]);
    if (!symbol) continue;
    if (unitType === "LENGTHUNIT") units.length = symbol;
    else if (unitType === "AREAUNIT") units.area = symbol;
    else if (unitType === "VOLUMEUNIT") units.volume = symbol;
    else if (unitType === "MASSUNIT") units.mass = symbol;
  }
  return units;
}

/** An enum's name or a string's text — `$` gives `null`. */
function valueText(v: StepValue | undefined): string | null {
  if (!v) return null;
  if (v.kind === "enum") return v.value;
  return stringOf(v);
}

const SI_PREFIX: Record<string, string> = {
  MILLI: "m",
  CENTI: "c",
  DECI: "d",
  KILO: "k",
  MICRO: "µ",
};

const SI_NAME: Record<string, string> = {
  METRE: "m",
  SQUARE_METRE: "m²",
  CUBIC_METRE: "m³",
  GRAM: "g",
  SECOND: "s",
  DEGREE_CELSIUS: "°C",
  RADIAN: "rad",
  STERADIAN: "sr",
  WATT: "W",
  NEWTON: "N",
  PASCAL: "Pa",
  LUMEN: "lm",
  LUX: "lx",
};

/**
 * One line about an IFC file, for the panel header.
 *
 * ⚠⚠ It names the counts and the SCHEMA, and it claims nothing about geometry,
 * because nothing about geometry was read. `describeGltf`'s note applies here
 * with more force: *"Loaded" would be a claim about the render*, and there is
 * no render at all on this path.
 */
export function describeIfc(s: IfcSummary): string {
  const bits = [
    s.schema,
    `${s.nodeCount} ${s.nodeCount === 1 ? "element" : "elements"} of ${s.entityCount}`,
    `${s.propertySetCount} property ${s.propertySetCount === 1 ? "set" : "sets"}`,
    `${s.quantityCount} quantity ${s.quantityCount === 1 ? "set" : "sets"}`,
  ];
  const u = [s.units.length, s.units.area, s.units.volume].filter(Boolean);
  if (u.length) bits.push(`units ${u.join(" · ")}`);
  if (s.application) bits.push(`from ${s.application}`);
  return bits.join(" · ");
}

/**
 * The sentence the Model view shows beside an IFC tree.
 *
 * ⚠⚠ **It is not decoration — it is §H10.1's posture in one line.** An IFC has
 * geometry in it and this build does not read it, and a panel that showed a
 * tree beside an empty viewport WITHOUT saying why would be read as a renderer
 * that failed. §H10.3 makes the same demand of the PRC case: *"not a blank
 * panel"*.
 */
export const IFC_NO_GEOMETRY =
  "Metadata only. IFC geometry is not read in this build — a door or window is a solid subtracted " +
  "from a wall, which needs a boolean modeller — so the tree and the properties are complete and the " +
  "3D view stays empty.";
