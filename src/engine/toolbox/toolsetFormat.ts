import { newId } from "../scene/markup";
import type { CustomTool } from "../settings/schema";
import { CustomToolSchema } from "../settings/subSchemas";
import {
  parseBtxFile,
  type ToolSetImportResult,
  type ToolSetRefusal,
  type XmlParserLike,
} from "./btxImport";

export const TOOLSET_SCHEMA = "amalgative.toolset";
export const TOOLSET_VERSION = 1;

export interface ToolSetFile {
  schema: typeof TOOLSET_SCHEMA;
  version: typeof TOOLSET_VERSION;
  name: string;
  tools: Omit<CustomTool, "section">[];
}

const VALID_BASE_TOOLS = new Set([
  "line", "rectangle", "ellipse", "arrow", "text", "polyline", "polygon", "symbol",
  "length", "multilength", "perimeter", "area", "count", "group",
]);

/** Serialize a tool set into a portable JSON file (stripping local `section` tags). */
export function serializeToolSet(name: string, tools: readonly CustomTool[]): string {
  const payload: ToolSetFile = {
    schema: TOOLSET_SCHEMA,
    version: TOOLSET_VERSION,
    name: name.trim() || "Tool Set",
    tools: tools.map((t) => {
      const { section: _drop, ...rest } = t;
      return rest;
    }),
  };
  return JSON.stringify(payload, null, 2) + "\n";
}

/** Parse a portable Redline JSON toolset file (envelope or bare array of tools),
 *  validating each item element-wise and assigning fresh tool IDs. */
export function parseToolSetJson(text: string, fallbackName = "Imported Tool Set"): ToolSetImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return {
      name: fallbackName,
      tools: [],
      refused: [],
      fileRefusal: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  let setName = fallbackName;
  let list: unknown[];

  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if ("schema" in obj && obj.schema !== TOOLSET_SCHEMA) {
      return {
        name: fallbackName,
        tools: [],
        refused: [],
        fileRefusal: `Unexpected schema “${String(obj.schema)}” (expected ${TOOLSET_SCHEMA}).`,
      };
    }
    if ("version" in obj && (typeof obj.version !== "number" || obj.version > TOOLSET_VERSION)) {
      return {
        name: fallbackName,
        tools: [],
        refused: [],
        fileRefusal: `Unsupported tool set version ${String(obj.version)}.`,
      };
    }
    if (typeof obj.name === "string" && obj.name.trim()) setName = obj.name.trim();
    if (!Array.isArray(obj.tools)) {
      return {
        name: setName,
        tools: [],
        refused: [],
        fileRefusal: "Tool set JSON must contain a `tools` array.",
      };
    }
    list = obj.tools;
  } else {
    return {
      name: fallbackName,
      tools: [],
      refused: [],
      fileRefusal: "Expected a tool set object or array.",
    };
  }

  const tools: CustomTool[] = [];
  const refused: ToolSetRefusal[] = [];
  list.forEach((entry, index) => {
    const rawName =
      entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string"
        ? ((entry as { name: string }).name || `Tool ${index + 1}`)
        : `Tool ${index + 1}`;
    if (!entry || typeof entry !== "object") {
      refused.push({ index, name: rawName, reason: "Entry is not an object." });
      return;
    }
    const { section: _drop, ...withoutSection } = entry as Record<string, unknown>;
    if (typeof withoutSection.baseTool !== "string" || !VALID_BASE_TOOLS.has(withoutSection.baseTool)) {
      refused.push({
        index,
        name: rawName,
        reason: `Unsupported or missing baseTool “${String(withoutSection.baseTool ?? "")}”.`,
      });
      return;
    }
    const parsed = CustomToolSchema.safeParse({ ...withoutSection, id: newId() });
    if (!parsed.success) {
      refused.push({
        index,
        name: rawName,
        reason: parsed.error.issues[0]?.message ?? "Invalid tool definition.",
      });
      return;
    }
    tools.push(parsed.data);
  });

  if (list.length === 0) {
    return { name: setName, tools: [], refused: [], fileRefusal: "This tool set contains no tools." };
  }

  return { name: setName, tools, refused };
}

/** Auto-detect `.btx` XML vs Redline JSON toolset and parse with diagnostics. */
export function importToolSetText(
  text: string,
  filename?: string,
  opts: { parser?: XmlParserLike } = {},
): ToolSetImportResult {
  const base = filename
    ? filename.replace(/\.[^.]+$/, "").replace(/\.redlinetoolset$/i, "").trim() || "Imported Tool Set"
    : "Imported Tool Set";
  const lower = (filename ?? "").trim().toLowerCase();
  if (lower.endsWith(".btx") || lower.endsWith(".xml") || text.trimStart().startsWith("<")) {
    return parseBtxFile(text, { fallbackName: base, parser: opts.parser });
  }
  return parseToolSetJson(text, base);
}

export const AMTC_SCHEMA = "amalgative.toolchest";
export const AMTC_VERSION = 1;

export type ToolChestPanelTarget = "toolbox" | "stampCollection";

export interface ToolChestSectionBundle {
  name: string;
  panel: ToolChestPanelTarget;
  tools: CustomTool[];
}

export interface ToolChestBundleFile {
  schema: typeof AMTC_SCHEMA;
  version: typeof AMTC_VERSION;
  name: string;
  createdAt: string;
  toolSets: {
    name: string;
    panel: ToolChestPanelTarget;
    tools: Omit<CustomTool, "section">[];
  }[];
}

function defaultPanelForTool(t: CustomTool): ToolChestPanelTarget {
  return t.baseTool === "symbol" || t.baseTool === "group" ? "stampCollection" : "toolbox";
}

/** Serialize one or more tool/stamp sections into a portable `.amtc` library bundle. */
export function serializeToolChestBundle(
  name: string,
  toolSets: readonly { name: string; panel?: ToolChestPanelTarget; tools: readonly CustomTool[] }[],
): string {
  const payload: ToolChestBundleFile = {
    schema: AMTC_SCHEMA,
    version: AMTC_VERSION,
    name: name.trim() || "Tool Chest Library",
    createdAt: new Date().toISOString(),
    toolSets: toolSets
      .filter((ts) => ts.tools.length > 0)
      .map((ts) => ({
        name: ts.name.trim() || "Imported Tools",
        panel: ts.panel ?? defaultPanelForTool(ts.tools[0]!),
        tools: ts.tools.map((t) => {
          const { section: _drop, ...rest } = t;
          return rest;
        }),
      })),
  };
  return JSON.stringify(payload, null, 2) + "\n";
}

/** Parse a `.amtc` bundle, single `.json` toolset, or `.btx`/`.xml` file into partitioned sections. */
export function parseToolChestBundle(
  text: string,
  filename?: string,
  opts: { parser?: XmlParserLike; preferredPanel?: ToolChestPanelTarget } = {},
): {
  name: string;
  toolSets: ToolChestSectionBundle[];
  refused: ToolSetRefusal[];
  fileRefusal?: string;
} {
  const base = filename
    ? filename.replace(/\.[^.]+$/, "").replace(/\.redlinetoolset$/i, "").trim() || "Tool Chest Library"
    : "Tool Chest Library";
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("<") && trimmed.startsWith("{")) {
    try {
      const raw = JSON.parse(text) as Record<string, unknown>;
      if (raw && typeof raw === "object" && raw.schema === AMTC_SCHEMA) {
        if (typeof raw.version === "number" && raw.version > AMTC_VERSION) {
          return { name: base, toolSets: [], refused: [], fileRefusal: `Unsupported .amtc version ${raw.version}.` };
        }
        if (!Array.isArray(raw.toolSets)) {
          return { name: base, toolSets: [], refused: [], fileRefusal: ".amtc bundle must contain a `toolSets` array." };
        }
        const libName = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : base;
        const toolSets: ToolChestSectionBundle[] = [];
        const refused: ToolSetRefusal[] = [];
        for (const [secIdx, sec] of raw.toolSets.entries()) {
          if (!sec || typeof sec !== "object") continue;
          const sObj = sec as Record<string, unknown>;
          const secName = typeof sObj.name === "string" && sObj.name.trim() ? sObj.name.trim() : `Section ${secIdx + 1}`;
          const parsedSec = parseToolSetJson(JSON.stringify(Array.isArray(sObj.tools) ? sObj.tools : []), secName);
          refused.push(...parsedSec.refused);
          if (parsedSec.tools.length === 0) continue;
          const hTools = parsedSec.tools.filter((t) => defaultPanelForTool(t) === "toolbox");
          const sTools = parsedSec.tools.filter((t) => defaultPanelForTool(t) === "stampCollection");
          const explicitPanel = sObj.panel === "stampCollection" || sObj.panel === "toolbox" ? sObj.panel : undefined;
          if (explicitPanel === "stampCollection") {
            if (sTools.length > 0) toolSets.push({ name: secName, panel: "stampCollection", tools: sTools });
            if (hTools.length > 0) toolSets.push({ name: secName, panel: "toolbox", tools: hTools });
          } else {
            if (hTools.length > 0) toolSets.push({ name: secName, panel: "toolbox", tools: hTools });
            if (sTools.length > 0) toolSets.push({ name: secName, panel: "stampCollection", tools: sTools });
          }
        }
        if (toolSets.length === 0 && refused.length === 0) {
          return { name: libName, toolSets: [], refused: [], fileRefusal: "This .amtc library contains no valid tools." };
        }
        return { name: libName, toolSets, refused };
      }
    } catch {
      /* fall through to single-toolset JSON / XML handler for detailed error */
    }
  }

  const single = importToolSetText(text, filename, opts);
  if (single.fileRefusal) {
    return { name: single.name, toolSets: [], refused: single.refused, fileRefusal: single.fileRefusal };
  }
  const hTools = single.tools.filter((t) => defaultPanelForTool(t) === "toolbox");
  const sTools = single.tools.filter((t) => defaultPanelForTool(t) === "stampCollection");
  const toolSets: ToolChestSectionBundle[] = [];
  if (hTools.length > 0) toolSets.push({ name: single.name, panel: "toolbox", tools: hTools });
  if (sTools.length > 0) toolSets.push({ name: single.name, panel: "stampCollection", tools: sTools });
  return { name: single.name, toolSets, refused: single.refused };
}
