import { useCallback, useEffect, useState } from "react";
import type { PageTextRun } from "../../engine/edit/pageText";
import type { MarkupsExportFormat } from "../../engine/export/markupsExport";
import { bus } from "../../ipc/bus";
import { useEditParagraphStore, type ParagraphSelection } from "../../state/editParagraphStore";
import { useSceneStore } from "../../state/sceneStore";

interface TextEditAndMarkupsIoDeps {
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
}

/**
 * In-document text/paragraph editing state + lazily loaded markup export/import
 * (JSON & XFDF) extracted from `App.tsx`.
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
      const { executeExportMarkups } = await import("./shellActionRunners");
      await executeExportMarkups(format, { setError, setNotice });
    },
    [setError, setNotice],
  );

  const importMarkups = useCallback(async () => {
    const { executeImportMarkups } = await import("./shellActionRunners");
    await executeImportMarkups({ setError });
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
