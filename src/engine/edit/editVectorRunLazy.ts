import type { PageVectorObject } from "./pageVectors";

const loadMod = () => import("./editVectorRun");

export async function scanDocumentVectors(docId: string, page: number): Promise<PageVectorObject[]> {
  return (await loadMod()).scanDocumentVectors(docId, page);
}

export async function runMovePageVectors(
  ...args: Parameters<typeof import("./editVectorRun").runMovePageVectors>
): ReturnType<typeof import("./editVectorRun").runMovePageVectors> {
  return (await loadMod()).runMovePageVectors(...args);
}

export async function runTransformPageVector(
  ...args: Parameters<typeof import("./editVectorRun").runTransformPageVector>
): ReturnType<typeof import("./editVectorRun").runTransformPageVector> {
  return (await loadMod()).runTransformPageVector(...args);
}

export async function runStylePageVectors(
  ...args: Parameters<typeof import("./editVectorRun").runStylePageVectors>
): ReturnType<typeof import("./editVectorRun").runStylePageVectors> {
  return (await loadMod()).runStylePageVectors(...args);
}

export async function runDeletePageVectors(
  ...args: Parameters<typeof import("./editVectorRun").runDeletePageVectors>
): ReturnType<typeof import("./editVectorRun").runDeletePageVectors> {
  return (await loadMod()).runDeletePageVectors(...args);
}

export async function runDuplicatePageVectors(
  ...args: Parameters<typeof import("./editVectorRun").runDuplicatePageVectors>
): ReturnType<typeof import("./editVectorRun").runDuplicatePageVectors> {
  return (await loadMod()).runDuplicatePageVectors(...args);
}

export async function runAlignPageVectors(
  ...args: Parameters<typeof import("./editVectorRun").runAlignPageVectors>
): ReturnType<typeof import("./editVectorRun").runAlignPageVectors> {
  return (await loadMod()).runAlignPageVectors(...args);
}

export async function runDistributePageVectors(
  ...args: Parameters<typeof import("./editVectorRun").runDistributePageVectors>
): ReturnType<typeof import("./editVectorRun").runDistributePageVectors> {
  return (await loadMod()).runDistributePageVectors(...args);
}

export async function undoVectorEdit(docId: string): Promise<string | null> {
  return (await loadMod()).undoVectorEdit(docId);
}

export async function runSplitSelectedVector(
  ...args: Parameters<typeof import("./editVectorRun").runSplitSelectedVector>
): ReturnType<typeof import("./editVectorRun").runSplitSelectedVector> {
  return (await loadMod()).runSplitSelectedVector(...args);
}

export async function runSnapVectorNodes(
  ...args: Parameters<typeof import("./editVectorRun").runSnapVectorNodes>
): ReturnType<typeof import("./editVectorRun").runSnapVectorNodes> {
  return (await loadMod()).runSnapVectorNodes(...args);
}
