/**
 * Export / import serializers for portable keyboard shortcuts (`.amkeys.json`)
 * and toolbar layout bundles (`.amtoolbar.json`).
 */

import { allBindings, assignableTools, conflictsWithExtras, normalizeChord } from "../input/keymap";
import { CustomToolbarSchema, type LayoutSettings } from "./subSchemas";

const KEYS_SCHEMA = "amalgative.keys.v1";
const TOOLBAR_SCHEMA = "amalgative.toolbar.v1";

export function serializeShortcutsBundle(
  shortcuts: Readonly<Record<string, string>>,
  extraShortcuts: readonly { toolId: string; chord: string }[],
): string {
  return JSON.stringify(
    {
      schema: KEYS_SCHEMA,
      shortcuts,
      extraShortcuts,
    },
    null,
    2,
  );
}

export function parseShortcutsBundle(
  raw: string,
):
  | {
      ok: true;
      shortcuts: Record<string, string>;
      extraShortcuts: { toolId: string; chord: string }[];
      droppedCount: number;
      conflictCount: number;
    }
  | { ok: false; error: string } {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return { ok: false, error: "File is not valid JSON." };
  }
  if (!obj || typeof obj !== "object") {
    return { ok: false, error: "Shortcut bundle must be a JSON object." };
  }
  const rec = obj as Record<string, unknown>;
  if (rec.schema !== undefined && rec.schema !== KEYS_SCHEMA) {
    return { ok: false, error: `Unsupported shortcut bundle schema: ${String(rec.schema)}` };
  }

  const bindings = allBindings();
  const knownBindingIds = new Set(bindings.map((b) => b.id));
  const knownToolIds = new Set(assignableTools().map((t) => t.id));

  const shortcuts: Record<string, string> = {};
  const extraShortcuts: { toolId: string; chord: string }[] = [];
  let droppedCount = 0;

  if (rec.shortcuts && typeof rec.shortcuts === "object" && !Array.isArray(rec.shortcuts)) {
    for (const [id, rawChord] of Object.entries(rec.shortcuts as Record<string, unknown>)) {
      if (!knownBindingIds.has(id) || typeof rawChord !== "string") {
        droppedCount++;
        continue;
      }
      const norm = normalizeChord(rawChord);
      if (!norm) {
        droppedCount++;
        continue;
      }
      shortcuts[id] = norm;
    }
  }

  if (Array.isArray(rec.extraShortcuts)) {
    for (const item of rec.extraShortcuts) {
      if (!item || typeof item !== "object") {
        droppedCount++;
        continue;
      }
      const { toolId, chord } = item as Record<string, unknown>;
      if (typeof toolId !== "string" || typeof chord !== "string" || !knownToolIds.has(toolId)) {
        droppedCount++;
        continue;
      }
      const norm = normalizeChord(chord);
      if (!norm) {
        droppedCount++;
        continue;
      }
      extraShortcuts.push({ toolId, chord: norm });
    }
  }

  const conflictCount = conflictsWithExtras(bindings, shortcuts, extraShortcuts).length;
  return { ok: true, shortcuts, extraShortcuts, droppedCount, conflictCount };
}

export function serializeToolbarBundle(layout: LayoutSettings): string {
  return JSON.stringify(
    {
      schema: TOOLBAR_SCHEMA,
      toolbar: layout.toolbar,
      toolbarColumns: layout.toolbarColumns,
      toolbarButtonSize: layout.toolbarButtonSize,
      toolGroups: layout.toolGroups,
      toolGroupOrder: layout.toolGroupOrder,
      commandToolGroups: layout.commandToolGroups,
      commandToolGroupOrder: layout.commandToolGroupOrder,
      customToolbars: layout.customToolbars,
      hiddenTools: layout.hiddenTools,
      activityBarColumns: layout.activityBarColumns,
      activityBarButtonSize: layout.activityBarButtonSize,
      activityPanelOrder: layout.activityPanelOrder,
    },
    null,
    2,
  );
}

export function parseToolbarBundle(
  raw: string,
): { ok: true; patch: Partial<LayoutSettings> } | { ok: false; error: string } {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return { ok: false, error: "File is not valid JSON." };
  }
  if (!obj || typeof obj !== "object") {
    return { ok: false, error: "Toolbar bundle must be a JSON object." };
  }
  const rec = obj as Record<string, unknown>;
  if (rec.schema !== undefined && rec.schema !== TOOLBAR_SCHEMA) {
    return { ok: false, error: `Unsupported toolbar bundle schema: ${String(rec.schema)}` };
  }

  const patch: Partial<LayoutSettings> = {};
  if (rec.toolbar === "left" || rec.toolbar === "right" || rec.toolbar === "top" || rec.toolbar === "bottom") {
    patch.toolbar = rec.toolbar;
  }
  if (rec.toolbarColumns === "auto" || rec.toolbarColumns === 1 || rec.toolbarColumns === 2 || rec.toolbarColumns === 3) {
    patch.toolbarColumns = rec.toolbarColumns;
  }
  if (
    rec.toolbarButtonSize === "compact" ||
    rec.toolbarButtonSize === "normal" ||
    rec.toolbarButtonSize === "large" ||
    rec.toolbarButtonSize === "xlarge" ||
    rec.toolbarButtonSize === "xxlarge"
  ) {
    patch.toolbarButtonSize = rec.toolbarButtonSize;
  }
  if (rec.toolGroups && typeof rec.toolGroups === "object" && !Array.isArray(rec.toolGroups)) {
    const tg: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(rec.toolGroups as Record<string, unknown>)) {
      if (typeof v === "boolean") tg[k] = v;
    }
    patch.toolGroups = tg;
  }
  if (Array.isArray(rec.toolGroupOrder)) {
    patch.toolGroupOrder = rec.toolGroupOrder.filter((x): x is string => typeof x === "string");
  }
  if (rec.commandToolGroups && typeof rec.commandToolGroups === "object" && !Array.isArray(rec.commandToolGroups)) {
    const cg: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(rec.commandToolGroups as Record<string, unknown>)) {
      if (typeof v === "boolean") cg[k] = v;
    }
    patch.commandToolGroups = cg;
  }
  if (Array.isArray(rec.commandToolGroupOrder)) {
    patch.commandToolGroupOrder = rec.commandToolGroupOrder.filter((x): x is string => typeof x === "string");
  }
  if (Array.isArray(rec.customToolbars)) {
    const valid = [];
    for (const entry of rec.customToolbars) {
      const parsed = CustomToolbarSchema.safeParse(entry);
      if (parsed.success) valid.push(parsed.data);
    }
    patch.customToolbars = valid;
  }
  if (Array.isArray(rec.hiddenTools)) {
    patch.hiddenTools = rec.hiddenTools.filter((x): x is string => typeof x === "string");
  }
  if (rec.activityBarColumns === "auto" || rec.activityBarColumns === 1 || rec.activityBarColumns === 2 || rec.activityBarColumns === 3) {
    patch.activityBarColumns = rec.activityBarColumns;
  }
  if (
    rec.activityBarButtonSize === "compact" ||
    rec.activityBarButtonSize === "normal" ||
    rec.activityBarButtonSize === "large" ||
    rec.activityBarButtonSize === "xlarge" ||
    rec.activityBarButtonSize === "xxlarge"
  ) {
    patch.activityBarButtonSize = rec.activityBarButtonSize;
  }
  if (Array.isArray(rec.activityPanelOrder)) {
    patch.activityPanelOrder = rec.activityPanelOrder.filter((x): x is string => typeof x === "string");
  }
  return { ok: true, patch };
}

export const MARKUP_VIEWS_BUNDLE_FORMAT = "amalgative.markupViews.v1";

export interface MarkupViewsBundlePayload {
  views: unknown[];
  customColumns?: unknown[];
}

/** Serialize Markups List saved views (and optional custom column definitions) as `.amviews.json`. */
export function serializeMarkupViewsBundle(
  views: readonly unknown[],
  customColumns?: readonly unknown[],
): string {
  return JSON.stringify(
    {
      format: MARKUP_VIEWS_BUNDLE_FORMAT,
      exportedAt: new Date().toISOString(),
      views,
      ...(customColumns && customColumns.length > 0 ? { customColumns } : {}),
    },
    null,
    2,
  );
}

/** Parse and minimally validate an `.amviews.json` saved-views bundle. */
export function parseMarkupViewsBundle(
  raw: string,
): { ok: true; payload: MarkupViewsBundlePayload } | { ok: false; error: string } {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return { ok: false, error: "File is not valid JSON." };
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, error: "Invalid saved-views bundle format." };
  }
  const rec = obj as Record<string, unknown>;
  if (rec.format !== MARKUP_VIEWS_BUNDLE_FORMAT) {
    return { ok: false, error: `Expected format "${MARKUP_VIEWS_BUNDLE_FORMAT}".` };
  }
  if (!Array.isArray(rec.views)) {
    return { ok: false, error: "Saved-views bundle is missing a views array." };
  }
  const views = rec.views.filter(
    (v) => v && typeof v === "object" && typeof (v as Record<string, unknown>).id === "string" && typeof (v as Record<string, unknown>).name === "string",
  );
  const customColumns = Array.isArray(rec.customColumns)
    ? rec.customColumns.filter(
        (c) => c && typeof c === "object" && typeof (c as Record<string, unknown>).id === "string",
      )
    : undefined;
  return { ok: true, payload: { views, ...(customColumns ? { customColumns } : {}) } };
}
