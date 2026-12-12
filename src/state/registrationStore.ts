import { create } from "zustand";
import {
  registerFrom3Points,
  type RegistrationFailure,
  type RegistrationResult,
} from "../engine/compare/registration";
import type { Point } from "../engine/scene/markup";

/**
 * The in-progress §171 registration (Feature_list.md §171).
 *
 * ⚠ **This lives outside the dialog on purpose.** Every dialog in this app is
 * modal with a backdrop, so the canvas cannot be clicked while one is open — and
 * a registration is six clicks ON the canvas. The flow therefore has to survive
 * the dialog closing: the dialog starts a session and dismisses itself, the user
 * picks, and the result is waiting when the dialog reopens.
 *
 * ⚠ **Three points on the BASE sheet, then three on the OVER sheet, in the same
 * order.** Pick 1 must be the same feature as pick 4, 2 as 5, 3 as 6. That is
 * the whole contract, and getting it wrong produces a confident, plausible,
 * completely wrong alignment — so the prompt states which sheet and which point
 * at every step rather than leaving the user to count.
 */

/** How many points on each sheet. Three — see `registration.ts` for why. */
export const POINTS_PER_SHEET = 3;
export const TOTAL_POINTS = POINTS_PER_SHEET * 2;

export interface RegistrationSession {
  /**
   * Which dialog to return to when the sixth point lands.
   *
   * ⚠ Carried, not assumed. Both Compare (§275) and Overlay (§277) start a
   * session, and reopening the wrong one after six clicks strands the picks in a
   * dialog that has nothing to do with them — the work is not lost, but it looks
   * exactly as though it were.
   */
  origin: "compare" | "overlay";
  /** The sheet everything is aligned ONTO. */
  baseDocId: string;
  baseName: string;
  /** The sheet being moved. */
  overDocId: string;
  overName: string;
  /** Picks in order: the first three are on `base`, the last three on `over`. */
  picks: Point[];
  /** Set once six points are in; null while still collecting. */
  result: RegistrationResult | null;
  /** Set when six points are in but do not define a transform. */
  failure: RegistrationFailure | null;
}

interface RegistrationState {
  session: RegistrationSession | null;
  begin: (s: Omit<RegistrationSession, "picks" | "result" | "failure">) => void;
  /**
   * Record a pick.
   *
   * ⚠ The docId is CHECKED, not trusted. The user has to switch documents
   * half-way through, and a pick landing on the wrong sheet would otherwise be
   * silently folded into the solve — giving a transform built from four points
   * on one drawing and two on another, which solves perfectly and means nothing.
   */
  addPick: (docId: string, point: Point) => "added" | "wrong-document" | "complete" | "idle";
  /** Drop the last pick — a mis-click must not mean starting the six again. */
  undoPick: () => void;
  cancel: () => void;
  /** Which document the next pick must land on, or null when finished. */
  expectedDocId: () => string | null;
}

/** Solve once the sixth point lands. */
function solve(picks: Point[]): Pick<RegistrationSession, "result" | "failure"> {
  if (picks.length < TOTAL_POINTS) return { result: null, failure: null };
  const from = picks.slice(POINTS_PER_SHEET, TOTAL_POINTS) as [Point, Point, Point];
  const to = picks.slice(0, POINTS_PER_SHEET) as [Point, Point, Point];
  // ⚠ Direction matters: the transform maps the OVER sheet onto the BASE sheet,
  // because the base is the one that stays put. Solving it the other way round
  // produces the inverse — a plausible transform that moves the wrong sheet.
  const r = registerFrom3Points(from, to);
  return r.ok ? { result: r.result, failure: null } : { result: null, failure: r.failure };
}

export const useRegistrationStore = create<RegistrationState>((set, get) => ({
  session: null,

  begin: (s) =>
    set({ session: { ...s, picks: [], result: null, failure: null } }),

  addPick: (docId, point) => {
    const session = get().session;
    if (!session) return "idle";
    if (session.picks.length >= TOTAL_POINTS) return "complete";
    const expected = get().expectedDocId();
    if (expected && docId !== expected) return "wrong-document";

    const picks = [...session.picks, point];
    set({ session: { ...session, picks, ...solve(picks) } });
    return picks.length >= TOTAL_POINTS ? "complete" : "added";
  },

  undoPick: () => {
    const session = get().session;
    if (!session || !session.picks.length) return;
    const picks = session.picks.slice(0, -1);
    set({ session: { ...session, picks, ...solve(picks) } });
  },

  cancel: () => set({ session: null }),

  expectedDocId: () => {
    const session = get().session;
    if (!session) return null;
    if (session.picks.length >= TOTAL_POINTS) return null;
    return session.picks.length < POINTS_PER_SHEET ? session.baseDocId : session.overDocId;
  },
}));
