export function receiptPaths(root: string, commit: string): { byCommit: string; latest: string };
export function readReceiptFor(
  root: string,
  commit: string,
  io?: { readFile?: (p: string) => string },
): { receipt: Record<string, any> | null; path: string | null; other: { commit: string; path: string } | null };
