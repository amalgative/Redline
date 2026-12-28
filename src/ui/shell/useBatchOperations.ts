import { useCallback, useRef, useState } from "react";
import type { BatchFileResult, BatchOp, BatchSecurityOptions, BatchSlipOptions } from "../../engine/batch/batch";
import type { MacroBatchFileResult } from "../../engine/batch/batchMacro";
import type { QuantityDeltaRow } from "../../engine/measure/quantityAudit";
import { useAppStore } from "../../state/store";
import type { BatchKind } from "../BatchDialog";
import type { BatchOcrOptions, BatchSignOptions } from "./batchOperationRunners";

export type { BatchOcrOptions, BatchSignOptions };

interface BatchOperationsDeps {
  setError: (msg: string | null) => void;
}

/**
 * Multi-file Automate batch and macro-runner state + lazily loaded runners extracted from `App.tsx`.
 */
export function useBatchOperations({ setError }: BatchOperationsDeps) {
  const [batchKind, setBatchKind] = useState<BatchKind | null>(null);
  const [batchFiles, setBatchFiles] = useState<string[]>([]);
  const [slipFiles, setSlipFiles] = useState<string[]>([]);
  const [batchRunning, setBatchRunning] = useState<{ index: number; total: number; name: string } | null>(null);
  const compareRunRef = useRef<{ cancel: () => void } | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const cancelBatch = useCallback(() => {
    batchAbortRef.current?.abort();
    compareRunRef.current?.cancel();
  }, []);
  const reportBatchProgress = useCallback(
    (label: string, index: number, total: number, detail: string) => {
      setBatchRunning({ index, total, name: detail });
      useAppStore.getState().setJobProgress({
        id: "batch",
        label,
        current: index + 1,
        total,
        detail,
        cancel: cancelBatch,
      });
    },
    [cancelBatch],
  );
  const clearBatchRunState = useCallback(() => {
    batchAbortRef.current = null;
    compareRunRef.current = null;
    setBatchRunning(null);
    const cur = useAppStore.getState().jobProgress;
    if (cur?.id === "batch") useAppStore.getState().setJobProgress(null);
  }, []);
  const [batchResults, setBatchResults] = useState<BatchFileResult[] | null>(null);
  const [batchSummary, setBatchSummary] = useState<string | null>(null);
  const [slipQuantityDeltas, setSlipQuantityDeltas] = useState<QuantityDeltaRow[] | null>(null);

  const openBatch = useCallback((kind: BatchKind) => {
    setBatchKind(kind);
    setBatchFiles([]);
    setSlipFiles([]);
    setBatchResults(null);
    setBatchSummary(null);
    setSlipQuantityDeltas(null);
  }, []);

  const [macroOpen, setMacroOpen] = useState(false);
  const [macroFiles, setMacroFiles] = useState<string[]>([]);
  const [macroSetInputs, setMacroSetInputs] = useState<{ name: string; bytes: Uint8Array }[] | null>(null);
  const [macroSourceLabel, setMacroSourceLabel] = useState<string | null>(null);
  const [macroText, setMacroText] = useState("");
  const [macroContinue, setMacroContinue] = useState(false);
  const [macroRunning, setMacroRunning] = useState<{ index: number; total: number; name: string } | null>(null);
  const [macroResults, setMacroResults] = useState<MacroBatchFileResult[] | null>(null);
  const [macroSummary, setMacroSummary] = useState<string | null>(null);
  const macroAbortRef = useRef<AbortController | null>(null);

  const openMacroRunner = useCallback(() => {
    setMacroOpen(true);
    setMacroFiles([]);
    setMacroSetInputs(null);
    setMacroSourceLabel(null);
    setMacroResults(null);
    setMacroSummary(null);
  }, []);

  const pickMacroFiles = useCallback((picked: string[]) => {
    setMacroSetInputs(null);
    setMacroSourceLabel(null);
    setMacroFiles(picked);
  }, []);

  const pickMacroFolder = useCallback(async () => {
    const { pickMacroFolderRun } = await import("./batchOperationRunners");
    await pickMacroFolderRun({ setError, setMacroSetInputs, setMacroSourceLabel, setMacroFiles });
  }, [setError]);

  const useOpenSetForMacro = useCallback(async () => {
    const { useOpenSetForMacroRun } = await import("./batchOperationRunners");
    await useOpenSetForMacroRun({ setError, setMacroSetInputs, setMacroSourceLabel, setMacroFiles });
  }, [setError]);

  const cancelScriptRun = useCallback(() => {
    macroAbortRef.current?.abort();
  }, []);

  const batchCtx = () => ({
    batchFiles,
    slipFiles,
    batchAbortRef,
    compareRunRef,
    setError,
    setBatchResults,
    setBatchSummary,
    setBatchRunning,
    setSlipQuantityDeltas,
    reportBatchProgress,
    clearBatchRunState,
  });

  const runScriptBatch = useCallback(async () => {
    const { executeScriptBatch } = await import("./batchOperationRunners");
    await executeScriptBatch({
      macroFiles,
      macroSetInputs,
      macroText,
      macroContinue,
      macroAbortRef,
      cancelScriptRun,
      setError,
      setMacroFiles,
      setMacroSetInputs,
      setMacroSourceLabel,
      setMacroRunning,
      setMacroResults,
      setMacroSummary,
    });
  }, [macroFiles, macroSetInputs, macroText, macroContinue, cancelScriptRun, setError]);

  const runSlipSheetOp = useCallback(async (opts: BatchSlipOptions = {}) => {
    const { executeSlipSheetOp } = await import("./batchOperationRunners");
    await executeSlipSheetOp(batchCtx(), opts);
  }, [batchFiles, slipFiles, setError, reportBatchProgress, clearBatchRunState]);

  const runBatchOverlayOp = useCallback(async (opts?: { name?: string }) => {
    const { executeBatchOverlayOp } = await import("./batchOperationRunners");
    await executeBatchOverlayOp(batchCtx(), opts);
  }, [batchFiles, setError, reportBatchProgress, clearBatchRunState]);

  const runBatchCompareOp = useCallback(
    async (opts?: { sensitivity?: "low" | "normal" | "high"; autoAlign?: boolean; suffix?: string }) => {
      const { executeBatchCompareOp } = await import("./batchOperationRunners");
      await executeBatchCompareOp(batchCtx(), opts);
    },
    [batchFiles, slipFiles, setError, reportBatchProgress, clearBatchRunState],
  );

  const runBatchLinkOp = useCallback(async () => {
    const { executeBatchLinkOp } = await import("./batchOperationRunners");
    await executeBatchLinkOp(batchCtx());
  }, [batchFiles, setError, reportBatchProgress, clearBatchRunState]);

  const runBatchOp = useCallback(
    async (op: BatchOp) => {
      const { executeBatchOp } = await import("./batchOperationRunners");
      await executeBatchOp(batchCtx(), op);
    },
    [batchFiles, setError, reportBatchProgress, clearBatchRunState],
  );

  const runBatchOcrOp = useCallback(
    async (opts: BatchOcrOptions) => {
      const { executeBatchOcrOp } = await import("./batchOperationRunners");
      await executeBatchOcrOp(batchCtx(), opts);
    },
    [batchFiles, setError, reportBatchProgress, clearBatchRunState],
  );

  const runBatchSignOp = useCallback(
    async (opts: BatchSignOptions) => {
      const { executeBatchSignOp } = await import("./batchOperationRunners");
      await executeBatchSignOp(batchCtx(), opts);
    },
    [batchFiles, setError, reportBatchProgress, clearBatchRunState],
  );

  const runBatchSecurityOp = useCallback(
    async (opts: BatchSecurityOptions) => {
      const { executeBatchSecurityOp } = await import("./batchOperationRunners");
      await executeBatchSecurityOp(batchCtx(), opts);
    },
    [batchFiles, setError, reportBatchProgress, clearBatchRunState],
  );

  return {
    batchKind,
    setBatchKind,
    batchFiles,
    setBatchFiles,
    slipFiles,
    setSlipFiles,
    batchRunning,
    cancelBatch,
    compareRunRef,
    batchResults,
    batchSummary,
    slipQuantityDeltas,
    openBatch,
    macroOpen,
    setMacroOpen,
    macroFiles,
    setMacroFiles: pickMacroFiles,
    macroSourceLabel,
    pickMacroFolder,
    useOpenSetForMacro,
    cancelScriptRun,
    macroText,
    setMacroText,
    macroContinue,
    setMacroContinue,
    macroRunning,
    macroResults,
    macroSummary,
    openMacroRunner,
    runScriptBatch,
    runSlipSheetOp,
    runBatchOverlayOp,
    runBatchCompareOp,
    runBatchLinkOp,
    runBatchOp,
    runBatchOcrOp,
    runBatchSignOp,
    runBatchSecurityOp,
  };
}
