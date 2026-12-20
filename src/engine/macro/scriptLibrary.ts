import { newId } from "../scene/markup";
import type { SavedHotFolder, SavedMacro } from "../settings/schema";
import { useSettingsStore } from "../../state/settingsStore";
import { settingsEdit } from "../settings/settingsHistory";
import { MACRO_VERSION, type Macro } from "./macro";
import type { HotFolderConfig, HotFolderLogEntry, MacroWorkflow } from "../batch/hotFolder";

/** Convert a persisted `SavedMacro` into a runnable `Macro` JSON object. */
export function savedMacroToMacro(s: SavedMacro): Macro {
  return {
    version: MACRO_VERSION,
    name: s.name,
    ...(s.recordedOn ? { recordedOn: s.recordedOn } : {}),
    steps: s.steps.map((st) => ({
      name: st.name,
      ...(st.params !== undefined ? { params: st.params } : {}),
      ...(st.disabled ? { disabled: true } : {}),
    })),
  };
}

/** Convert a persisted `SavedMacro` into a `MacroWorkflow` for Hot Folders (§55.0). */
export function savedMacroToWorkflow(s: SavedMacro): MacroWorkflow {
  return {
    id: s.id,
    name: s.name,
    macro: savedMacroToMacro(s),
    continueOnError: s.continueOnError,
  };
}

/** Convert a persisted `SavedHotFolder` into a `HotFolderConfig` for `hotFolder.ts`. */
export function savedHotFolderToConfig(h: SavedHotFolder): HotFolderConfig {
  return {
    id: h.id,
    watchPath: h.watchPath,
    workflowId: h.workflowId,
    successPath: h.successPath,
    processedPath: h.processedPath,
    errorPath: h.errorPath,
    logPath: h.logPath,
    sweepMs: h.sweepMs,
    maxBytes: h.maxBytes,
  };
}

/** Save a `Macro` into `settings.savedMacros` (replacing by `id` if given, or appending a new entry). */
export function saveMacroToLibrary(
  macro: Macro,
  opts?: { id?: string; continueOnError?: boolean },
): SavedMacro {
  const existingId = opts?.id;
  const entry: SavedMacro = {
    id: existingId || `macro-${newId()}`,
    name: macro.name.trim() || "Untitled script",
    recordedOn: macro.recordedOn ?? new Date().toISOString(),
    steps: macro.steps.map((st) => ({
      name: st.name,
      ...(st.params !== undefined ? { params: st.params } : {}),
      ...(st.disabled ? { disabled: true } : {}),
    })),
    continueOnError: opts?.continueOnError ?? false,
  };
  settingsEdit(`Save script “${entry.name}”`, () => {
    useSettingsStore.getState().update((s) => {
      const idx = existingId ? s.savedMacros.findIndex((m) => m.id === existingId) : -1;
      const savedMacros =
        idx >= 0
          ? s.savedMacros.map((m, i) => (i === idx ? entry : m))
          : [...s.savedMacros, entry];
      return { ...s, savedMacros };
    });
  });
  return entry;
}

export function updateSavedMacro(
  id: string,
  patch: Partial<Pick<SavedMacro, "name" | "steps" | "continueOnError">>,
): void {
  settingsEdit("Update script", () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      savedMacros: s.savedMacros.map((m) =>
        m.id === id
          ? {
              ...m,
              ...(patch.name !== undefined ? { name: patch.name.trim() || m.name } : {}),
              ...(patch.steps !== undefined ? { steps: patch.steps } : {}),
              ...(patch.continueOnError !== undefined ? { continueOnError: patch.continueOnError } : {}),
            }
          : m,
      ),
    }));
  });
}

export function deleteSavedMacro(id: string): void {
  settingsEdit("Delete script", () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      savedMacros: s.savedMacros.filter((m) => m.id !== id),
    }));
  });
}

export function duplicateSavedMacro(id: string): SavedMacro | null {
  const src = useSettingsStore.getState().settings.savedMacros.find((m) => m.id === id);
  if (!src) return null;
  return saveMacroToLibrary(
    { ...savedMacroToMacro(src), name: `${src.name} (Copy)` },
    { continueOnError: src.continueOnError },
  );
}

export function moveMacroStep(id: string, index: number, dir: -1 | 1): void {
  const target = useSettingsStore.getState().settings.savedMacros.find((m) => m.id === id);
  if (!target) return;
  const swap = index + dir;
  if (index < 0 || swap < 0 || swap >= target.steps.length) return;
  const nextSteps = [...target.steps];
  [nextSteps[index], nextSteps[swap]] = [nextSteps[swap], nextSteps[index]];
  updateSavedMacro(id, { steps: nextSteps });
}

export function reorderMacroStep(id: string, fromIdx: number, toIdx: number): void {
  const target = useSettingsStore.getState().settings.savedMacros.find((m) => m.id === id);
  if (!target) return;
  if (
    fromIdx === toIdx ||
    fromIdx < 0 ||
    toIdx < 0 ||
    fromIdx >= target.steps.length ||
    toIdx >= target.steps.length
  ) {
    return;
  }
  const nextSteps = [...target.steps];
  const [moved] = nextSteps.splice(fromIdx, 1);
  nextSteps.splice(toIdx, 0, moved);
  updateSavedMacro(id, { steps: nextSteps });
}

export function toggleMacroStep(id: string, index: number): void {
  const target = useSettingsStore.getState().settings.savedMacros.find((m) => m.id === id);
  if (!target || index < 0 || index >= target.steps.length) return;
  const nextSteps = target.steps.map((st, i) =>
    i === index
      ? {
          name: st.name,
          ...(st.params !== undefined ? { params: st.params } : {}),
          ...(st.disabled ? {} : { disabled: true }),
        }
      : st,
  );
  updateSavedMacro(id, { steps: nextSteps });
}

export const BUILTIN_MACRO_STARTERS: readonly Macro[] = [
  {
    version: MACRO_VERSION,
    name: "Rotate & Flatten Sheet Set",
    steps: [
      { name: "page.rotate", params: { angle: 90 } },
      { name: "flatten.apply", params: {} },
    ],
  },
  {
    version: MACRO_VERSION,
    name: "Label Cover Sheet",
    steps: [
      { name: "page.setLabels", params: { labels: { 0: "A-101" } } },
    ],
  },
  {
    version: MACRO_VERSION,
    name: "Blank Script",
    steps: [],
  },
];

export function deleteMacroStep(id: string, index: number): void {
  const target = useSettingsStore.getState().settings.savedMacros.find((m) => m.id === id);
  if (!target || index < 0 || index >= target.steps.length) return;
  updateSavedMacro(id, { steps: target.steps.filter((_, i) => i !== index) });
}

export function addMacroStep(
  id: string,
  actionName: string,
  params?: Record<string, unknown>,
): void {
  const cleanName = actionName.trim();
  const target = useSettingsStore.getState().settings.savedMacros.find((m) => m.id === id);
  if (!target || !cleanName) return;
  updateSavedMacro(id, {
    steps: [
      ...target.steps,
      {
        name: cleanName,
        ...(params !== undefined ? { params } : {}),
      },
    ],
  });
}

export function updateMacroStepParams(
  id: string,
  index: number,
  params: Record<string, unknown> | undefined,
): void {
  const target = useSettingsStore.getState().settings.savedMacros.find((m) => m.id === id);
  if (!target || index < 0 || index >= target.steps.length) return;
  const nextSteps = target.steps.map((st, i) =>
    i === index
      ? {
          name: st.name,
          ...(params !== undefined ? { params } : {}),
          ...(st.disabled ? { disabled: true } : {}),
        }
      : st,
  );
  updateSavedMacro(id, { steps: nextSteps });
}

export function upsertHotFolderConfig(cfg: SavedHotFolder): void {
  const clean: SavedHotFolder = {
    ...cfg,
    id: cfg.id.trim() || `hf-${newId()}`,
    name: cfg.name.trim() || "Hot Folder",
  };
  settingsEdit(`Save hot folder “${clean.name}”`, () => {
    useSettingsStore.getState().update((s) => {
      const idx = s.hotFolders.findIndex((h) => h.id === clean.id);
      const hotFolders =
        idx >= 0
          ? s.hotFolders.map((h, i) => (i === idx ? clean : h))
          : [...s.hotFolders, clean];
      return { ...s, hotFolders };
    });
  });
}

export function deleteHotFolderConfig(id: string): void {
  settingsEdit("Delete hot folder", () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      hotFolders: s.hotFolders.filter((h) => h.id !== id),
    }));
  });
}

/** Parse a hot-folder JSONL audit log safely, returning newest entries first up to `limit`. */
export function parseHotFolderLogLines(text: string, limit = 30): HotFolderLogEntry[] {
  const entries: HotFolderLogEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as Partial<HotFolderLogEntry>;
      if (parsed && typeof parsed === "object" && typeof parsed.event === "string" && typeof parsed.at === "string") {
        entries.push(parsed as HotFolderLogEntry);
      }
    } catch {
      // Ignore malformed lines cleanly
    }
  }
  return entries.slice(-limit).reverse();
}
