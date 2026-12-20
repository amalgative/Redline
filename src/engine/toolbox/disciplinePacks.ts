import type { CustomTool } from "../settings/schema";
import type { ToolChestBundleFile } from "./toolsetFormat";
import { AMTC_SCHEMA, AMTC_VERSION } from "./toolsetFormat";

export interface DisciplinePackDef {
  id: string;
  name: string;
  discipline: string;
  description: string;
  tools: Omit<CustomTool, "id" | "section">[];
}

const baseStyle = (strokeColor: string, fillColor?: string) => ({
  strokeColor,
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: fillColor ?? strokeColor,
  fillOpacity: fillColor ? 0.18 : 0,
  lineStyle: "solid" as const,
});

/** Six ready-to-use AEC discipline Tool Chest packs (installable into Takeoff Hanger). */
export const DISCIPLINE_PACKS: readonly DisciplinePackDef[] = [
  {
    id: "architectural",
    name: "Architectural Pack",
    discipline: "Architectural",
    description: "Interior partitions, flooring areas, door counts, and ceiling takeoffs.",
    tools: [
      { name: "Interior Partition (LF)", baseTool: "length", subject: "Interior Partition", style: baseStyle("#2563eb") },
      { name: "Floor Finish Area (SF)", baseTool: "area", subject: "Floor Finish", style: baseStyle("#0891b2", "#22d3ee") },
      { name: "ACT Ceiling Area (SF)", baseTool: "area", subject: "ACT Ceiling", style: baseStyle("#4f46e5", "#818cf8") },
      { name: "Door Count", baseTool: "count", subject: "Door", style: baseStyle("#1d4ed8") },
    ],
  },
  {
    id: "structural",
    name: "Structural Pack",
    discipline: "Structural",
    description: "Slab-on-grade pours, footing lengths, column counts, and steel beams.",
    tools: [
      { name: "Slab-on-Grade (SF)", baseTool: "area", subject: "Concrete Slab", style: baseStyle("#475569", "#94a3b8") },
      { name: "Strip Footing (LF)", baseTool: "length", subject: "Strip Footing", style: baseStyle("#334155") },
      { name: "Steel Column Count", baseTool: "count", subject: "Steel Column", style: baseStyle("#0f172a") },
      { name: "Structural Beam (LF)", baseTool: "length", subject: "Structural Beam", style: baseStyle("#64748b") },
    ],
  },
  {
    id: "mechanical",
    name: "Mechanical / HVAC Pack",
    discipline: "Mechanical",
    description: "Supply/return ductwork runs, diffuser counts, and VAV/RTU equipment tags.",
    tools: [
      { name: "Supply Duct (LF)", baseTool: "length", subject: "Supply Duct", style: baseStyle("#0284c7") },
      { name: "Return Duct (LF)", baseTool: "length", subject: "Return Duct", style: baseStyle("#d97706") },
      { name: "Ceiling Diffuser", baseTool: "count", subject: "Supply Diffuser", style: baseStyle("#0369a1") },
      { name: "VAV Box", baseTool: "count", subject: "VAV Box", style: baseStyle("#b45309") },
    ],
  },
  {
    id: "electrical",
    name: "Electrical Pack",
    discipline: "Electrical",
    description: "Feeder conduit runs, duplex receptacles, light fixtures, and panels.",
    tools: [
      { name: "Feeder Conduit (LF)", baseTool: "length", subject: "Feeder Conduit", style: baseStyle("#ca8a04") },
      { name: "Duplex Receptacle", baseTool: "count", subject: "Duplex Receptacle", style: baseStyle("#a16207") },
      { name: "2x4 LED Troffer", baseTool: "count", subject: "LED Troffer", style: baseStyle("#eab308") },
      { name: "Distribution Panel", baseTool: "count", subject: "Electrical Panel", style: baseStyle("#dc2626") },
    ],
  },
  {
    id: "plumbing",
    name: "Plumbing Pack",
    discipline: "Plumbing",
    description: "Domestic water, sanitary piping, cleanouts, and fixture counts.",
    tools: [
      { name: "Domestic Water Pipe (LF)", baseTool: "length", subject: "Domestic Water", style: baseStyle("#059669") },
      { name: "Sanitary Waste Pipe (LF)", baseTool: "length", subject: "Sanitary Pipe", style: baseStyle("#65a30d") },
      { name: "Floor Drain", baseTool: "count", subject: "Floor Drain", style: baseStyle("#047857") },
      { name: "Water Closet", baseTool: "count", subject: "Water Closet", style: baseStyle("#15803d") },
    ],
  },
  {
    id: "fire-protection",
    name: "Fire Protection & Life Safety",
    discipline: "Fire Protection",
    description: "Sprinkler heads, branch mains, horn/strobes, and rated barrier lengths.",
    tools: [
      { name: "Sprinkler Head", baseTool: "count", subject: "Sprinkler Head", style: baseStyle("#dc2626") },
      { name: "Sprinkler Main (LF)", baseTool: "length", subject: "Sprinkler Main", style: baseStyle("#b91c1c") },
      { name: "Horn / Strobe", baseTool: "count", subject: "Horn Strobe", style: baseStyle("#e11d48") },
      { name: "Fire-Rated Wall (LF)", baseTool: "length", subject: "Fire Barrier", style: baseStyle("#991b1b") },
    ],
  },
];

/** Build a portable `.amtc` Tool Chest bundle object for one discipline pack. */
export function buildDisciplinePackBundle(packId: string): ToolChestBundleFile | null {
  const pack = DISCIPLINE_PACKS.find((p) => p.id === packId);
  if (!pack) return null;
  return {
    schema: AMTC_SCHEMA,
    version: AMTC_VERSION,
    name: pack.name,
    createdAt: new Date().toISOString(),
    toolSets: [
      {
        name: pack.name,
        panel: "toolbox",
        tools: pack.tools.map((t, i) => ({
          ...t,
          id: `pack-${pack.id}-${i + 1}`,
          section: pack.name,
        })) as CustomTool[],
      },
    ],
  };
}

/**
 * Idempotently merge a built-in discipline pack's tools into `existingTools`,
 * skipping any tool already present with the same `(section, name)`.
 */
export function installDisciplinePack(
  packId: string,
  existingTools: readonly CustomTool[],
  makeId: () => string = () => crypto.randomUUID(),
): { packName: string; added: CustomTool[]; skipped: number; nextTools: CustomTool[] } | null {
  const pack = DISCIPLINE_PACKS.find((p) => p.id === packId);
  if (!pack) return null;
  const seen = new Set(existingTools.map((t) => `${(t.section ?? "").toLowerCase()}::${t.name.toLowerCase()}`));
  const added: CustomTool[] = [];
  let skipped = 0;
  for (const t of pack.tools) {
    const key = `${pack.name.toLowerCase()}::${t.name.toLowerCase()}`;
    if (seen.has(key)) {
      skipped++;
      continue;
    }
    seen.add(key);
    added.push({
      ...t,
      id: makeId(),
      section: pack.name,
    } as CustomTool);
  }
  return {
    packName: pack.name,
    added,
    skipped,
    nextTools: [...existingTools, ...added],
  };
}
