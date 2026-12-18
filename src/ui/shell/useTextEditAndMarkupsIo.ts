import { useCallback, useEffect, useState } from "react";
import { history } from "../../engine/commands/history";
import { AddMarkupsCommand } from "../../engine/commands/markupCommands";
import type { PageTextRun } from "../../engine/edit/pageText";
import type { MarkupsExportFormat } from "../../engine/export/markupsExport";
import { buildPageSpace } from "../../engine/export/pageSpace";
import { parseMarkupsPayload } from "../../engine/export/pdf/payloadData";
import { newId, type Markup } from "../../engine/scene/markup";
import { bus } from "../../ipc/bus";
import { pickSaveAnyFile, pickTextFile, saveTextViaPicker, writeFileBytes } from "../../ipc/commands";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useEditParagraphStore, type ParagraphSelection } from "../../state/editParagraphStore";
import { useFlagsStore } from "../../state/flagsStore";
import { useLinksStore } from "../../state/linksStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useSpacesStore } from "../../state/spacesStore";
import { useXfdfVaultStore } from "../../state/xfdfVaultStore";

interface TextEditAndMarkupsIoDeps {
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
}

/**
 * In-document text/paragraph editing state + markup export/import (JSON & XFDF)
 * extracted from `App.tsx`.
 */
export function useTextEditAndMarkupsIo({ setError, setNotice }: TextEditAndMarkupsIoDeps) {
  const [editText, setEditText] = useState<{
    docId: string;
    run: PageTextRun;
    error: string | null;
    busy: boolean;
    missing: string[] | null;
    suggestions: string[];
  } | null>(null);
  const [editPara, setEditPara] = useState<{
    selection: ParagraphSelection;
    shown: string;
    ragged: boolean;
    error: string | null;
    busy: boolean;
    missing: string[] | null;
    suggestions: string[];
  } | null>(null);

  useEffect(
    () =>
      bus.on("edit:textPicked", ({ docId, page, point }) => {
        void import("../../engine/edit/editTextRun")
          .then(({ pickTextRun }) => pickTextRun(docId, page, point))
          .then((r) =>
            r.kind === "run"
              ? setEditText({ docId, run: r.run, error: null, busy: false, missing: null, suggestions: [] })
              : setNotice(r.message),
          )
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      }),
    [setError, setNotice],
  );

  const openParagraph = useCallback(
    async (selection: ParagraphSelection) => {
      const { selectionText, isRagged } = await import("../../engine/edit/editParagraphRun");
      const shown = selectionText(selection);
      if (shown === null) {
        setNotice("Some of this paragraph's characters can't be read from the file, so it can't be edited safely.");
      } else {
        setEditPara({ selection, shown, ragged: isRagged(selection), error: null, busy: false, missing: null, suggestions: [] });
      }
    },
    [setNotice],
  );

  useEffect(
    () =>
      bus.on("edit:paragraphPicked", ({ docId, page, point, shift }) => {
        void import("../../engine/edit/editParagraphRun")
          .then(({ pickParagraphLine }) => pickParagraphLine(docId, page, point, shift))
          .then(async (r) => {
            if (r.kind === "message") setNotice(r.message);
            else if (r.kind === "open") await openParagraph(r.selection);
          })
          .catch((e) => setError(e instanceof Error ? e.message : String(e)));
      }),
    [setError, setNotice, openParagraph],
  );

  const editParaSel = editPara?.selection ?? null;
  const measureParagraph = useCallback(
    async (text: string) => {
      if (!editParaSel) return { ok: false as const, message: "" };
      const { measureParagraphEdit } = await import("../../engine/edit/editParagraphRun");
      return measureParagraphEdit(editParaSel, text);
    },
    [editParaSel],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useSceneStore.getState().activeTool !== "editparagraph" || editPara) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) {
        return;
      }
      const sel = useEditParagraphStore.getState().selection;
      if (!sel) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void openParagraph(sel);
      } else if (e.key === "Escape") {
        useEditParagraphStore.getState().set(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editPara, openParagraph]);

  useEffect(
    () =>
      useSceneStore.subscribe((s, prev) => {
        if (prev.activeTool === "editparagraph" && s.activeTool !== "editparagraph") {
          useEditParagraphStore.getState().set(null);
        }
      }),
    [],
  );

  const exportMarkups = useCallback(
    async (format: MarkupsExportFormat | "xlsx") => {
      const active = useDocumentsStore.getState().getActive();
      if (!active) return;
      try {
        setError(null);
        const scene = sceneOf(useSceneStore.getState(), active.id);
        const base = (active.name || "markups").replace(/\.pdf$/i, "");
        if (format === "xlsx") {
          const [{ buildMarkupsXlsx }, { resolveAssemblies, rollupAssemblies }] = await Promise.all([
            import("../../engine/export/exportXlsx"),
            import("../../engine/measure/assemblies"),
          ]);
          const calibration = useCalibrationStore.getState().ofDoc(active.id);
          const settings = useSettingsStore.getState().settings;
          const assemblyRollup = rollupAssemblies(
            scene.markups,
            resolveAssemblies(settings.takeoffAssemblies),
            calibration,
          );
          const bytes = buildMarkupsXlsx({
            markups: scene.markups,
            calibration,
            spaces: useSpacesStore.getState().ofDoc(active.id).spaces,
            customColumns: settings.markupCustomColumns,
            assemblyRollup,
            title: active.name || base,
          });
          const target = await pickSaveAnyFile(`${base}-markups.xlsx`);
          if (!target) return;
          await writeFileBytes(
            target,
            bytes,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          );
          setNotice(`Exported ${scene.markups.length} markup${scene.markups.length === 1 ? "" : "s"} to ${target}.`);
          return;
        }
        const { serializeMarkups, MARKUPS_EXPORT_META } = await import("../../engine/export/markupsExport");
        const meta = MARKUPS_EXPORT_META[format];
        let text: string;
        if (format === "xfdf") {
          const [{ exportXfdf }, pageSpace] = await Promise.all([
            import("../../engine/export/xfdf"),
            buildPageSpace(active.id, scene.markups),
          ]);
          const res = exportXfdf(scene.markups, {
            pageSpace,
            href: active.name || undefined,
            foreign: useXfdfVaultStore.getState().ofDoc(active.id),
          });
          text = res.xml;
          if (res.skipped.length) {
            const total = res.skipped.reduce((n, s) => n + s.count, 0);
            setError(
              `Exported ${scene.markups.length - total} of ${scene.markups.length} markups. ` +
                `Not yet supported in XFDF: ` +
                res.skipped.map((s) => `${s.count}× ${s.type}`).join(", ") +
                ". Use JSON for a full round-trip.",
            );
          }
        } else {
          const cal = useCalibrationStore.getState().ofDoc(active.id);
          text = serializeMarkups(
            format,
            {
              markups: scene.markups,
              layers: scene.layers,
              activeLayerId: scene.activeLayerId,
              calibration: cal,
              flags: useFlagsStore.getState().ofDoc(active.id),
              links: useLinksStore.getState().ofDoc(active.id),
              spaces: useSpacesStore.getState().ofDoc(active.id),
              xfdfVault: useXfdfVaultStore.getState().ofDoc(active.id),
            },
            {
              customColumns: useSettingsStore.getState().settings.markupCustomColumns,
              calibration: cal,
            },
          );
        }
        await saveTextViaPicker(`${base}-markups.${meta.ext}`, meta.ext, text, meta.mime);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [setError],
  );

  const importMarkups = useCallback(async () => {
    const active = useDocumentsStore.getState().getActive();
    if (!active) return;
    try {
      setError(null);
      const raw = await pickTextFile(".json,.xfdf,application/json,application/vnd.adobe.xfdf");
      if (!raw) return;
      let markups: Markup[];
      if (/^\s*<\?xml|<xfdf[\s>]/.test(raw)) {
        const { parseXfdf } = await import("../../engine/export/xfdf");
        const probe = parseXfdf(raw, { newId });
        const space = await buildPageSpace(active.id, probe.markups);
        const res = parseXfdf(raw, { pageSpace: space, newId });
        markups = res.markups;
        useXfdfVaultStore.getState().add(active.id, res.foreign);
        if (!markups.length && !res.foreign.length) {
          throw new Error("No importable annotations in that XFDF.");
        }
        if (res.skipped.length) {
          setError(
            `Imported ${markups.length}. ` +
              res.skipped.map((s) => `${s.count}× <${s.tag}>`).join(", ") +
              ` can't be edited here, but ${res.skipped.length === 1 ? "it is" : "they are"} ` +
              `preserved and will be written back on export.`,
          );
        }
      } else {
        const payload = parseMarkupsPayload(JSON.parse(raw));
        if (!payload) throw new Error("Unrecognised markups file (expected JSON or XFDF)");
        markups = payload.markups;
      }
      const layerId = sceneOf(useSceneStore.getState(), active.id).activeLayerId;
      const imported = markups.map((m) => ({ ...m, id: newId(), layerId }));
      if (imported.length) history.execute(new AddMarkupsCommand(active.id, imported));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [setError]);

  return {
    editText,
    setEditText,
    editPara,
    setEditPara,
    measureParagraph,
    exportMarkups,
    importMarkups,
  };
}
