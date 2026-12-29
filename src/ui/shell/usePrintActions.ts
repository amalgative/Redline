import { useCallback, useState } from "react";
import type { PrintJob } from "../../engine/print/job";

interface PrintActionDeps {
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
}

/**
 * Document and Set printing actions extracted from `App.tsx`, loading print
 * and set-composition runners on demand.
 */
export function usePrintActions({ setError, setNotice }: PrintActionDeps) {
  const [setCollation, setSetCollation] = useState<string | null>(null);

  const printSetCompose = useCallback(async (job: PrintJob) => {
    const { executePrintSetCompose } = await import("./shellActionRunners");
    return executePrintSetCompose(job, setSetCollation);
  }, []);

  const runSetPrint = useCallback(
    async (job: PrintJob) => {
      const { executeRunSetPrint } = await import("./shellActionRunners");
      await executeRunSetPrint(job, { setError, setNotice });
    },
    [setError, setNotice],
  );

  const saveSetPrintReady = useCallback(
    async (job: PrintJob) => {
      const { executeSaveSetPrintReady } = await import("./shellActionRunners");
      await executeSaveSetPrintReady(job, { setError, setNotice });
    },
    [setError, setNotice],
  );

  const runPrint = useCallback(
    async (job: PrintJob) => {
      const { executeRunPrint } = await import("./shellActionRunners");
      await executeRunPrint(job, { setError, setNotice });
    },
    [setError, setNotice],
  );

  const savePrintReady = useCallback(
    async (job: PrintJob) => {
      const { executeSavePrintReady } = await import("./shellActionRunners");
      await executeSavePrintReady(job, { setError, setNotice });
    },
    [setError, setNotice],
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
