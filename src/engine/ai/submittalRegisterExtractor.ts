import type { SequenceUpsertColumnSpec, SequenceUpsertGridOptions } from "../../ipc/sequenceClient";

export interface SubmittalSourceDoc {
  label: string;
  text: string;
}

export interface SubmittalRegisterItem {
  id: string;
  csiSection: string;
  csiDivision: string;
  title: string;
  submittalTypes: string[];
  trade: string;
  sourceLabel: string;
  status: "Required";
}

export interface SubmittalRegisterResult {
  items: SubmittalRegisterItem[];
  divisionsCovered: string[];
  summaryMd: string;
}

const CSI_DIVISION_TRADE: Record<string, string> = {
  "03": "Concrete",
  "04": "Masonry",
  "05": "Metals / Structural Steel",
  "06": "Wood & Casework",
  "07": "Thermal & Moisture",
  "08": "Openings (Doors/Glazing)",
  "09": "Finishes",
  "10": "Specialties",
  "21": "Fire Suppression",
  "22": "Plumbing",
  "23": "HVAC / Mechanical",
  "26": "Electrical",
  "27": "Communications",
  "28": "Electronic Safety",
  "31": "Earthwork",
  "32": "Exterior Improvements",
  "33": "Utilities",
};

const DEFAULT_SUBMITTAL_TYPES: Record<string, string[]> = {
  "03": ["Mix Design", "Shop Drawings (Rebar)", "Product Data"],
  "05": ["Shop Drawings", "Mill Certificates", "Weld Procedures"],
  "06": ["Shop Drawings", "Finish Samples"],
  "07": ["Product Data", "Warranty", "Shop Drawings"],
  "08": ["Product Data", "Hardware Schedule", "Shop Drawings"],
  "09": ["Product Data", "Color Samples", "Maintenance Data"],
  "10": ["Product Data", "Shop Drawings"],
  "22": ["Product Data", "Fixture Cut Sheets", "O&M Manual"],
  "23": ["Product Data", "Shop Drawings", "TAB / O&M Manual"],
  "26": ["Product Data", "Panel Schedules", "O&M Manual"],
  "31": ["Geotech / Proctor Report", "Material Gradation"],
};

const CSI_SECTION_RX = /\b(\d{2})\s+(\d{2})\s+(\d{2})(?:\.(\d{2}))?\b/g;

function inferTitleNear(text: string, endIdx: number, div: string): string {
  const after = text.slice(endIdx, endIdx + 72).replace(/^\s*[-—:/|]\s*/, "");
  const clean = after
    .split(/[.;\n|]|(?:\b\d{2}\s+\d{2}\s+\d{2}\b)/)[0]
    ?.replace(/\s+/g, " ")
    .trim() ?? "";
  if (clean.length >= 3 && /[A-Za-z]{3,}/.test(clean)) {
    return clean.slice(0, 48);
  }
  return `${CSI_DIVISION_TRADE[div] ?? `Division ${div}`} Specification`;
}

function inferTypesNear(text: string, idx: number, div: string): string[] {
  const window = text.slice(Math.max(0, idx - 80), Math.min(text.length, idx + 180));
  const found: string[] = [];
  if (/shop\s+draw/i.test(window)) found.push("Shop Drawings");
  if (/product\s+data|cut\s+sheet/i.test(window)) found.push("Product Data");
  if (/sample|color\s+chart/i.test(window)) found.push("Samples");
  if (/mock-?up/i.test(window)) found.push("Mock-up");
  if (/warrant/i.test(window)) found.push("Warranty");
  if (/o&m|closeout|maintenance/i.test(window)) found.push("O&M Manual");
  if (/test\s+report|certif/i.test(window)) found.push("Test Report");
  return found.length > 0 ? found : (DEFAULT_SUBMITTAL_TYPES[div] ?? ["Product Data", "Shop Drawings"]);
}

/**
 * Extract a structured CSI MasterFormat Submittal Register from spec book text
 * and/or drawing sheet notes (`03 35 00`, `08 71 00`, `09 65 00`, `23 31 00`, etc.).
 */
export function extractCsiSubmittalRegister(opts: {
  sources: readonly SubmittalSourceDoc[];
}): SubmittalRegisterResult {
  const bySection = new Map<string, SubmittalRegisterItem>();

  for (const src of opts.sources) {
    if (!src.text) continue;
    CSI_SECTION_RX.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CSI_SECTION_RX.exec(src.text)) !== null) {
      const div = m[1]!;
      const divNum = Number(div);
      if (divNum < 1 || divNum > 49) continue;
      const section = m[4] ? `${m[1]} ${m[2]} ${m[3]}.${m[4]}` : `${m[1]} ${m[2]} ${m[3]}`;
      if (bySection.has(section)) continue;
      bySection.set(section, {
        id: `sub-${section.replace(/\s+/g, "-")}`,
        csiSection: section,
        csiDivision: div,
        title: inferTitleNear(src.text, m.index + m[0].length, div),
        submittalTypes: inferTypesNear(src.text, m.index, div),
        trade: CSI_DIVISION_TRADE[div] ?? `Div ${div}`,
        sourceLabel: src.label,
        status: "Required",
      });
    }
  }

  const items = [...bySection.values()].sort((a, b) => a.csiSection.localeCompare(b.csiSection));
  const divisionsCovered = [...new Set(items.map((i) => i.csiDivision))].sort();
  return {
    items,
    divisionsCovered,
    summaryMd: formatSubmittalRegisterMarkdown(items, divisionsCovered),
  };
}

/** Format extracted CSI Submittal Register as compact Markdown for the AI Panel. */
export function formatSubmittalRegisterMarkdown(
  items: readonly SubmittalRegisterItem[],
  divisions: readonly string[],
): string {
  if (items.length === 0) {
    return "No CSI MasterFormat section numbers (`03 30 00`, `08 71 00`, `09 65 00`) found in the active spec or drawing sheets.";
  }
  const lines = [
    `**CSI Submittal Register** (${items.length} section${items.length === 1 ? "" : "s"} across ${divisions.length} division${divisions.length === 1 ? "" : "s"})`,
    "",
    "| Section | Trade | Title | Submittals | Source |",
    "|---|---|---|---|---|",
  ];
  for (const it of items.slice(0, 16)) {
    lines.push(
      `| ${it.csiSection} | ${it.trade} | ${it.title.slice(0, 26)} | ${it.submittalTypes.slice(0, 2).join(", ")} | ${it.sourceLabel} |`,
    );
  }
  return lines.join("\n");
}

/** Build an atomic `sheet.upsertGrid` payload to push the Submittal Register into Amalgative Sequence. */
export function buildSubmittalRegisterSequencePayload(
  register: SubmittalRegisterResult,
  opts: { sheetId?: string; projectTitle?: string } = {},
): SequenceUpsertGridOptions {
  const columns: SequenceUpsertColumnSpec[] = [
    { id: "csiSection", name: "CSI Section", type: "text", locked: true },
    { id: "trade", name: "Trade", type: "text", locked: true },
    { id: "title", name: "Specification Title", type: "text" },
    { id: "submittalTypes", name: "Required Submittals", type: "text" },
    { id: "sourceLabel", name: "Source Sheet / Spec", type: "text", locked: true },
    { id: "status", name: "Status", type: "text" },
  ];
  return {
    sheetId: opts.sheetId?.trim() || "submittal-register",
    keyColumn: "csiSection",
    columns,
    rows: register.items.map((it) => ({
      csiSection: it.csiSection,
      trade: it.trade,
      title: it.title,
      submittalTypes: it.submittalTypes.join(", "),
      sourceLabel: it.sourceLabel,
      status: it.status,
    })),
    summary: {
      projectTitle: opts.projectTitle || "Project Submittal Register",
      sectionCount: register.items.length,
      divisionCount: register.divisionsCovered.length,
    },
  };
}
