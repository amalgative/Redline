/**
 * **Where the gate's receipt lives** — one answer for the gate that writes it and the cut that
 * reads it.
 *
 * ⚠⚠ ONE FILE, OVERWRITTEN BY EVERY RUN, UNTIL 2026-10-18. `.gate/receipt.json` was the only
 * receipt, so gating a branch silently invalidated `main`'s and two commits could never both
 * hold one — and when a receipt vanished on the Linux host that day, nobody could tell whether
 * it had never been written or had been written somewhere else, so the cause was left
 * unclaimed. (The Linux session's findings; owner, the same day: "Receipt per commit".)
 *
 * ▶ So every run now writes TWO files: `.gate/receipts/<commit>.json`, which the next run on
 * another commit does not touch, and `.gate/receipt.json` as before — the latest run, kept so
 * that nothing which reads it breaks. The receipt records both paths in `writtenTo`, and the
 * gate's last line names the per-commit one. The cut reads the receipt FOR THE COMMIT IT IS
 * CUTTING, and says which file it read.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Both places a run writes its receipt. */
export function receiptPaths(root, commit) {
  if (!/^[0-9a-f]{40}$/.test(String(commit))) throw new Error(`receiptPaths: "${commit}" is not a full commit id`);
  return { byCommit: join(root, ".gate", "receipts", `${commit}.json`), latest: join(root, ".gate", "receipt.json") };
}

/**
 * The receipt for `commit`, and the file it came from. The per-commit receipt first; the
 * latest-run file only when that is the same commit — a receipt about another commit is no
 * receipt for this one, and is reported as what it is rather than returned.
 * @param {string} root
 * @param {string} commit
 * @param {{ readFile?: (p: string) => string }} [io]
 * @returns {{ receipt: object | null, path: string | null, other: { commit: string, path: string } | null }}
 */
export function readReceiptFor(root, commit, { readFile = (p) => readFileSync(p, "utf8") } = {}) {
  const { byCommit, latest } = receiptPaths(root, commit);
  const parse = (p) => {
    try {
      return JSON.parse(readFile(p));
    } catch {
      return null; // absent or unreadable — both are "no receipt here"
    }
  };
  const own = parse(byCommit);
  if (own && own.commit === commit) return { receipt: own, path: byCommit, other: null };
  const last = parse(latest);
  if (last && last.commit === commit) return { receipt: last, path: latest, other: null };
  return { receipt: null, path: null, other: last && typeof last.commit === "string" ? { commit: last.commit, path: latest } : null };
}
