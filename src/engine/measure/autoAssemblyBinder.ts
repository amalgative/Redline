import type { Markup } from "../scene/markup.ts";

/**
 * Infer a built-in 5D/6D takeoff assembly ID from a generated markup's type,
 * subject, finish code, or CSI custom tags so 1-click Auto-Takeoff populates
 * real Direct Cost (`$`), `$/SF`, and `tCO2e` immediately.
 */
export function inferBuiltinAssemblyId(m: Markup): string | undefined {
  if (m.assemblyId) return m.assemblyId;
  const subj = (m.subject ?? "").toUpperCase();
  const csi = String(m.custom?.csiDivision ?? "").trim();
  const finish = String(m.custom?.finishCode ?? m.custom?.wallType ?? m.custom?.cladding ?? "").toUpperCase();
  const combined = `${subj} ${finish}`;

  if (m.type === "area") {
    if (/\b(BRICK|MASONRY|CMU\s*VENEER|STONE\s*VENEER)\b/.test(combined) || csi === "04") {
      return "exterior-masonry-veneer";
    }
    if (/\b(SIDING|CLADDING|FIBER.?CEMENT|HARDIE|METAL\s+PANEL|STUCCO|EIFS|FACADE|ELEVATION)\b/.test(combined)) {
      return "exterior-siding-cladding";
    }
    if (/\b(ROOF|SHINGLE|MEMBRANE|TPO|EPDM)\b/.test(combined) || csi === "07") {
      return "roofing-pitched-shingle";
    }
    if (/\b(GRADING|EARTHWORK|CUT|FILL|EXCAVAT|PLAY\s+PAD)\b/.test(combined) || csi === "31") {
      return "civil-earthwork-grading";
    }
    if (/\b(SLAB|SOG|FOOTING|FOUNDATION|CONC\s+SLAB)\b/.test(combined) || csi === "03") {
      return "concrete-slab";
    }
    if (/\b(ACT|CEILING|GYP\s*CLG)\b/.test(combined)) {
      return "act-ceiling";
    }
    if (/\b(CT-\d+|POR-\d+|CERAMIC|PORCELAIN|TILE)\b/.test(combined)) {
      return "finish-floor-tile";
    }
    if (/\b(PCONC|SCONC|CONC-\d+|SEALED\s+CONC|POLISHED\s+CONC)\b/.test(combined)) {
      return "finish-floor-concrete";
    }
    if (/\b(FLOOR|RF-\d+|LVT|VCT|CPT|CARPET|WOM|VINYL|LIN-|RUB-|FINISH)\b/.test(combined) || csi === "09") {
      return "finish-floor-resilient";
    }
  }

  if (m.type === "polylength" || m.type === "length") {
    if (/\b(FLASHING|TRIM|SEALANT|CAULK|OPENING\s+PERIM)\b/.test(combined)) {
      return "exterior-trim-flashing";
    }
    if (/\b(WALL\s+BASE|BASEBOARD|COVE\s+BASE|RB-\d+|WB-\d+|CB-\d+|VB-\d+)\b/.test(combined)) {
      return "finish-wall-base";
    }
    if (/\b(WALL\s+FINISH|PAINT|PT-\d+|GWB\s+FINISH)\b/.test(combined)) {
      return "finish-wall-paint";
    }
    if (/\b(WALL\s+PARTITION|PARTITION|STUD|1-?HR|2-?HR|P\d+[A-Z]?|W\d+[A-Z]?)\b/.test(combined)) {
      return "wall-interior-metal";
    }
    if (/\b(DUCT|HVAC|SA\b|RA\b|EA\b|EXHAUST)\b/.test(combined) || csi === "23") {
      return "mep-duct-galv";
    }
    if (/\b(SAN|SS\b|STORM|DWV|VTR|VENT|SEWER)\b/.test(combined)) {
      return "plumbing-sanitary-dwv";
    }
    if (/\b(PIPE|COPPER|CW\b|HW\b|DCW|DHW|PLUMB)\b/.test(combined) || csi === "22") {
      return "mep-pipe-copper";
    }
    if (/\b(CONDUIT|EMT|HOME.?RUN|FEEDER|BRANCH|WIRE|ELEC)\b/.test(combined) || csi === "26") {
      return "mep-conduit-emt";
    }
  }

  if (m.type === "count") {
    if (/\b(WC|LAV|URINAL|SINK|FD|PLUMB|FIXTURE)\b/.test(combined) || csi === "22") {
      return "plumbing-fixture-commercial";
    }
    if (/\b(LUMINAIRE|LIGHT|FIXTURE\s+TYPE|LED|EXIT|EM\b)\b/.test(combined)) {
      return "electrical-luminaire-led";
    }
    if (/\b(RECEPT|SWITCH|GFCI|STROBE|SMOKE|FACP|FIRE\s+ALARM|PANEL|LP-|RP-)\b/.test(combined) || csi === "26" || csi === "28") {
      return "electrical-device-branch";
    }
  }

  return undefined;
}

/**
 * Attach inferred built-in `assemblyId` values to markups that do not already
 * carry one, returning a new array without mutating inputs.
 */
export function bindBuiltinAssemblies<T extends Markup>(markups: readonly T[]): T[] {
  return markups.map((m) => {
    if (m.assemblyId) return m;
    const inferred = inferBuiltinAssemblyId(m);
    return inferred ? { ...m, assemblyId: inferred } : m;
  });
}
