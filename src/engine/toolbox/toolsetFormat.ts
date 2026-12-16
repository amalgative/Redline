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
