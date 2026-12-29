import { useCallback, useState } from "react";
import type { CombineOptions } from "../../engine/documents/combine";
import type { SummaryOptions } from "../../engine/export/summaryReport";
import type { SummaryFormat } from "../../engine/export/summaryTemplates";
import type { FlattenScope } from "../../engine/flatten/flatten";
import type { CombineFileEntry } from "../CombineDialog";

interface DocumentActionsDeps {
  openDocumentNames: () => string[];
  openPath: (path: string) => Promise<unknown>;
  openBytes: (name: string, pdfBytes: ArrayBuffer) => Promise<string | null>;
  finishOpen: (
    buf: ArrayBuffer,
    opts: { path: string | null; amedPath: string | null; name: string; markupsRaw: string | null },
  ) => Promise<string>;
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
  setLoading: (busy: boolean) => void;
}

/**
 * Document creation, markup summary, flatten/unflatten, and combine modal/handlers
 * extracted from `App.tsx`, loading runner implementations lazily.
 */
export function useDocumentActions({
  openDocumentNames,
  openPath,
  openBytes,
  finishOpen,
  setError,
  setNotice,
  setLoading,
}: DocumentActionsDeps) {
  const [combineOpen, setCombineOpen] = useState(false);
  const [combineBusy, setCombineBusy] = useState(false);
  const [combineError, setCombineError] = useState<string | null>(null);

  const newFromTemplate = useCallback(async () => {
    const { runNewFromTemplate } = await import("./shellActionRunners");
    await runNewFromTemplate({ openDocumentNames, openBytes, setError });
  }, [openBytes, openDocumentNames, setError]);

  const createNewPdf = useCallback(
    async (opts: { width: number; height: number; pageCount: number }) => {
      const { runCreateNewPdf } = await import("./shellActionRunners");
      await runCreateNewPdf(opts, { openDocumentNames, finishOpen, setError, setLoading });
    },
    [finishOpen, openDocumentNames, setError, setLoading],
  );

  const generateSummary = useCallback(
    async (opts: SummaryOptions & { format?: SummaryFormat }) => {
      const { runGenerateSummary } = await import("./shellActionRunners");
      await runGenerateSummary(opts, { setError, setLoading });
    },
    [setError, setLoading],
  );

  const flattenMarkups = useCallback(
    async (scope: FlattenScope, allowRecovery: boolean) => {
      const { runFlattenMarkups } = await import("./shellActionRunners");
      await runFlattenMarkups(scope, allowRecovery, { setError, setLoading });
    },
    [setError, setLoading],
  );

  const unflattenMarkups = useCallback(async () => {
    const { runUnflattenMarkups } = await import("./shellActionRunners");
    await runUnflattenMarkups({ setError, setLoading });
  }, [setError, setLoading]);

  const runCombine = useCallback(
    async (files: readonly CombineFileEntry[], options: CombineOptions) => {
      const { executeCombine } = await import("./shellActionRunners");
      await executeCombine(files, options, {
        openPath,
        setCombineError,
        setCombineBusy,
        setCombineOpen,
        setNotice,
      });
    },
    [openPath, setNotice],
  );

  return {
    combineOpen,
    setCombineOpen,
    combineBusy,
    combineError,
    setCombineError,
    newFromTemplate,
    createNewPdf,
    generateSummary,
    flattenMarkups,
    unflattenMarkups,
    runCombine,
  };
}
