export type SheetDiscipline = "architectural" | "structural" | "mechanical" | "plumbing" | "civil" | "general";

export interface DetectedSheetDiscipline {
  discipline: SheetDiscipline;
  label: string;
  steps: string[];
}

const DISCIPLINE_META: Record<SheetDiscipline, { label: string; steps: string[] }> = {
  architectural: {
    label: "Architectural Floor Plan",
    steps: ["Scale Check", "Auto-Room Segmentation", "Cross-Sheet Finish Schedule"],
  },
  structural: {
    label: "Structural Framing / Foundation",
    steps: ["Scale Check", "Steel Callout-to-Vector (W/HSS)", "Concrete / Rebar / Steel"],
  },
  mechanical: {
    label: "Mechanical / HVAC Plan",
    steps: ["Scale Check", "Equipment Schedule Auto-Count", "Duct Callout-to-Vector", "MEP Fittings & Risers"],
  },
  plumbing: {
    label: "Plumbing Plan",
    steps: ["Scale Check", "Fixture Schedule Auto-Count", "Pipe Callout-to-Vector", "MEP Fittings & Risers"],
  },
  civil: {
    label: "Civil Grading / Site Plan",
    steps: ["Scale Check", "Civil Cut/Fill & Roof Slope"],
  },
  general: {
    label: "General Plan Sheet",
    steps: ["Scale Check", "Vector CAD Scan", "Schedule Tag Auto-Count"],
  },
};

/**
 * Infer a sheet's AEC discipline from its NCS/AIA sheet label (e.g. `A-121`,
 * `S-121`, `M-121`, `P-121`, `C-200`) and fallback plan text keywords so
 * 1-click Smart Sheet Auto-Takeoff runs the right pipeline automatically.
 */
export function detectSheetDiscipline(sheetLabel: string, pageText: string): DetectedSheetDiscipline {
  const lbl = sheetLabel.trim().toUpperCase();
  const txt = pageText.toUpperCase();

  let discipline: SheetDiscipline = "general";
  if (/^C[-.\s]?\d/.test(lbl) || /\b(GRADING\s+PLAN|SITE\s+GRADING|EROSION\s+CONTROL)\b/.test(txt)) {
    discipline = "civil";
  } else if (/^S[-.\s]?\d/.test(lbl) || /\b(FRAMING\s+PLAN|FOUNDATION\s+PLAN|SLAB\s+ON\s+GRADE|FOOTING\s+SCHEDULE)\b/.test(txt)) {
    discipline = "structural";
  } else if (/^P[-.\s]?\d/.test(lbl) || /\b(PLUMBING\s+PLAN|PLUMBING\s+FIXTURE|SANITARY|VENT\s+UP\s+TO\s+VTR)\b/.test(txt)) {
    discipline = "plumbing";
  } else if (/^M[-.\s]?\d/.test(lbl) || /\b(MECHANICAL|HVAC|SA\s+DUCT|EXHAUST\s+FAN|VAV|SUPPLY\s+AIR)\b/.test(txt)) {
    discipline = "mechanical";
  } else if (/^[AI][-.\s]?\d/.test(lbl) || /\b(FLOOR\s+PLAN|FINISH\s+PLAN|REFLECTED\s+CEILING|ROOF\s+PLAN)\b/.test(txt)) {
    discipline = "architectural";
  }

  return {
    discipline,
    ...DISCIPLINE_META[discipline],
  };
}
