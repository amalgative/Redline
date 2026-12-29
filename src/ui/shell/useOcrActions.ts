import { useCallback, useState } from "react";
import type { OcrEngineReport } from "../../ipc/commands";
import type { OcrPreviewResult, SheetSize } from "../ocrDialogModel";

interface OcrActionsDeps {
  setError: (msg: string | null) => void;
  setNotice: (msg: string | null) => void;
}

/**
 * OCR dialog pre-flight, preview, text-recognition runner, and scan
 * skew/straightening actions extracted from `App.tsx`, loading runners lazily.
 */
export function useOcrActions({ setError, setNotice }: OcrActionsDeps) {
  const [ocrReq, setOcrReq] = useState<{
    engine: OcrEngineReport;
    sheets: SheetSize[];
    /** §H4d's `ocr.estimate` input — trimmed extractable characters per page. */
    textChars: Map<number, number>;
  } | null>(null);

  const recogniseText = useCallback(async () => {
    const { runRecogniseText } = await import("./shellActionRunners");
    await runRecogniseText({ setError, setNotice, setOcrReq });
  }, [setError, setNotice]);

  const runOcrJob = useCallback(
    async (o: { pages: number[]; lang: string; dpi: number; deskew: boolean; exportPdfA?: boolean }) => {
      const { executeOcrJob } = await import("./shellActionRunners");
      await executeOcrJob(o, { setError, setNotice });
    },
    [setError, setNotice],
  );

  const checkScanSkew = useCallback(async () => {
    const { runCheckScanSkew } = await import("./shellActionRunners");
    await runCheckScanSkew({ setError, setNotice });
  }, [setError, setNotice]);

  const straightenScans = useCallback(async () => {
    const { runStraightenScans } = await import("./shellActionRunners");
    await runStraightenScans({ setError, setNotice });
  }, [setError, setNotice]);

  const previewOcrPage = useCallback(
    async (o: { page: number; lang: string; dpi: number; deskew: boolean }): Promise<OcrPreviewResult> => {
      const { runPreviewOcrPage } = await import("./shellActionRunners");
      return runPreviewOcrPage(o);
    },
    [],
  );

  return {
    ocrReq,
    setOcrReq,
    recogniseText,
    runOcrJob,
    previewOcrPage,
    checkScanSkew,
    straightenScans,
  };
}
