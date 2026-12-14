import { useCallback, useState } from "react";
import { selectedIndices } from "../../engine/pages/pageSelection";
import type { PrintJob } from "../../engine/print/job";
import { pickSavePdf, writeFileBytes } from "../../ipc/commands";
import { useDocumentsStore } from "../../state/documentsStore";
import { usePageModelStore } from "../../state/pageModelStore";
import { usePageSelectionStore } from "../../state/pageSelectionStore";
import { useSetsStore } from "../../state/setsStore";

interface PrintActionDeps {
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
}

/**
 * Document and Set printing actions extracted from `App.tsx`, loading print
 * and set-composition engines on demand.
 */
export function usePrintActions({ setError, setNotice }: PrintActionDeps) {
  const [setCollation, setSetCollation] = useState<string | null>(null);

  /**
   * §1194 Print Set — compose the active Set through the shared dialog.
   *
   * ⚠ Memoised, because `PrintDialog` re-composes whenever this identity
   * changes and a fresh closure per render would recompose forever.
   */
  const printSetCompose = useCallback(async (job: PrintJob) => {
    const set = useSetsStore.getState().set;
    if (!set) throw new Error("No Set is open.");
    const [{ composeSetForPrint }, { describeCollation }] = await Promise.all([
      import("../../engine/print/printRun"),
      import("../../engine/sets/printSet"),
    ]);
    const r = await composeSetForPrint(set, job);
    // ⚠ Surfaced in the dialog BEFORE anything is printed: a stack two sheets
    // short is checked against the index, and by then the paper is spent.
    setSetCollation(describeCollation(r.collation));
    return r;
  }, []);

  const runSetPrint = useCallback(
    async (job: PrintJob) => {
      const set = useSetsStore.getState().set;
      if (!set) return;
      try {
        setError(null);
        setNotice(null);
        const [{ composeSetForPrint, spoolComposedFiles }, { describeCollation }] = await Promise.all([
          import("../../engine/print/printRun"),
          import("../../engine/sets/printSet"),
        ]);
        const r = await composeSetForPrint(set, job);
        if ("printer" in job.target && job.target.printer) {
          const [spooled] = await spoolComposedFiles(
            [{ name: `${set.name}.pdf`, bytes: r.bytes }],
            job.target.printer,
            job,
          );
          if (!spooled.ok) throw new Error(spooled.error ?? "Spooling failed.");
          setNotice(`Sent ${r.sheets} sheet(s) of "${set.name}" to ${job.target.printer}. ${describeCollation(r.collation)}.`);
        } else {
          setError("Choose a printer, or use Save print-ready PDF.");
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [setError, setNotice],
  );

  const saveSetPrintReady = useCallback(
    async (job: PrintJob) => {
      const set = useSetsStore.getState().set;
      if (!set) return;
      try {
        setError(null);
        setNotice(null);
        const [{ composeSetForPrint }, { describeCollation }] = await Promise.all([
          import("../../engine/print/printRun"),
          import("../../engine/sets/printSet"),
        ]);
        const r = await composeSetForPrint(set, job);
        const target = await pickSavePdf(`${set.name} — print.pdf`);
        if (!target) return;
        await writeFileBytes(target, r.bytes);
        setNotice(`Saved ${r.sheets} sheet(s) to ${target}. ${describeCollation(r.collation)}.`);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [setError, setNotice],
  );

  /**
   * The Pages panel's selection, as logical indices, read at the moment a print
   * job runs.
   *
   * ⚠ Read through `getState()` rather than a hook: this runs inside a callback
   * at print time, and the answer must be the selection as it is THEN.
   */
  const selectedPageIndices = useCallback((docId: string): number[] => {
    const sel = usePageSelectionStore.getState().byDoc[docId];
    return sel ? selectedIndices(sel, usePageModelStore.getState().modelOf(docId)) : [];
  }, []);

  const runPrint = useCallback(
    async (job: PrintJob) => {
      const active = useDocumentsStore.getState().getActive();
      if (!active) return;
      try {
        setError(null);
        setNotice(null);
        const { runPrintJob } = await import("../../engine/print/printRun");
        const r = await runPrintJob(active.id, job, {
          current: active.currentPage,
          selected: selectedPageIndices(active.id),
        });
        // ⚠ A NOTICE, not an error — a successful job reported through `.menubar-error` reads as a failure.
        const bits = [`Sent ${r.sheets} sheet${r.sheets === 1 ? "" : "s"} to ${r.target}.`];
        if (r.note) bits.push(r.note);
        if (r.ignoredOptions?.length) bits.push(`This platform ignored: ${r.ignoredOptions.join(", ")}.`);
        setNotice(bits.join(" "));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [setError, setNotice, selectedPageIndices],
  );

  /** File ▸ Print ▸ Save print-ready PDF — §H3.1's degrade, and useful alone. */
  const savePrintReady = useCallback(
    async (job: PrintJob) => {
      const active = useDocumentsStore.getState().getActive();
      if (!active) return;
      try {
        setError(null);
        setNotice(null);
        const target = await pickSavePdf(`${(active.name || "document").replace(/\.pdf$/i, "")}-print.pdf`);
        if (!target) return;
        const { runPrintJob } = await import("../../engine/print/printRun");
        const r = await runPrintJob(
          active.id,
          { ...job, target: { savePdf: target } },
          { current: active.currentPage, selected: selectedPageIndices(active.id) },
        );
        setNotice([`Saved ${r.sheets} sheet${r.sheets === 1 ? "" : "s"} to ${target}.`, r.note].filter(Boolean).join(" "));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [setError, setNotice, selectedPageIndices],
  );

  return {
    setCollation,
    printSetCompose,
    runSetPrint,
    saveSetPrintReady,
    runPrint,
    savePrintReady,
  };
}
