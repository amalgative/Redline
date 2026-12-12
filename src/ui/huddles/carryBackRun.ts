/**
 * "Bring in" as one function — the apply AND the base record, so the pairing that
 * matters can be proved under `node --test` (a probe cannot see it: the harness opens
 * documents from bytes, with no sidecar — `engine/documents/forgetDocument.ts` records
 * that measurement).
 *
 * ⚠⚠ The rule it holds: the base moves WITH the History row. Applied → the new base is
 * written by the row's do, the previous one by its undo, and the new one again by redo.
 * Nothing to apply → the new base is written once (this copy HAS now been compared with
 * that round — the owner's "after every carry-back"). Stale → nothing is written, because
 * nothing was agreed. No sidecar → nothing can be written, and the caller says so.
 *
 * ⛔ Stated limit: the base follows the UNDO STACK, not the save. A copy whose carried
 * markups are later lost without an undo (a PDF whose embedded payload wins over the
 * sidecar at the next open) keeps a base saying they were agreed, and the next
 * carry-back reads them as deleted here.
 */

import { applyCarryBack, type CarryBackOutcome, type CarryBackPlan } from "../../engine/huddle/carryBack";
import type { History } from "../../engine/commands/history";
import type { HuddleLink } from "../../engine/huddle/huddleLinks";

export function bringInAndRecord(a: {
  docId: string;
  plan: CarryBackPlan;
  huddleTitle: string;
  /** The copy's sidecar; `null` = it has none, and no base can be kept. */
  where: string | null;
  next: HuddleLink;
  previous: HuddleLink | null;
  write: (where: string, link: HuddleLink | null) => void;
  history?: History;
}): CarryBackOutcome {
  const record = (link: HuddleLink | null) => { if (a.where) a.write(a.where, link); };
  const out = applyCarryBack(a.docId, a.plan, {
    huddleTitle: a.huddleTitle,
    ...(a.history ? { history: a.history } : {}),
    onDo: () => record(a.next),
    onUndo: () => record(a.previous),
  });
  if (out.kind === "nothing") record(a.next);
  return out;
}
