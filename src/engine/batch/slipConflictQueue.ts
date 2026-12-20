import type { Markup } from "../scene/markup";

/** Exact tag written onto carried-forward markups overlapping a slip-sheet diff cloud. */
export const SLIP_CONFLICT_TAG = "[Slip-sheet conflict]";

/** True when a markup still carries an unresolved `[Slip-sheet conflict]` flag. */
export function isSlipConflictMarkup(m: Pick<Markup, "comments">): boolean {
  return (m.comments ?? "").includes(SLIP_CONFLICT_TAG);
}

/** Remove `[Slip-sheet conflict]` while preserving any user-written comment lines. */
function stripSlipConflictTag(comments?: string): string {
  if (!comments) return "";
  return comments
    .split(/\r?\n/)
    .map((line) => line.replace(SLIP_CONFLICT_TAG, "").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/** Build the undoable markup patch to resolve a slip-sheet conflict as accepted or reviewed. */
export function buildConflictResolvePatch(
  m: Pick<Markup, "comments">,
  action: "accept" | "reviewed",
): Partial<Markup> {
  return {
    comments: stripSlipConflictTag(m.comments),
    status: action === "accept" ? "Accepted" : "Completed",
  };
}
