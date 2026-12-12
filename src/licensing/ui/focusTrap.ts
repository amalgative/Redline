// ⚠ VENDORED from amalgative-support/licence/src/ui/focusTrap.ts - DO NOT EDIT HERE.
// Fix it there and re-run: node licence/tools/sync.mjs "<this app>"
// Drift is caught by: node licence/tools/sync.mjs "<this app>" --check
/**
 * Keyboard focus for the module's MODAL surfaces — the licence screen and the Help dialogs: in on
 * open, kept in while open, back out on close.
 *
 * ⚠⚠ **Found by Sequence's accessibility pass, 2026-10-06.** Both surfaces carried
 * `role="dialog"` and `aria-modal="true"` and neither behaved like one: Tab walked straight out of
 * an About box into the application behind the backdrop, which then took arrow keys and Enter;
 * closing one dropped focus on `<body>`, where an application's own shortcuts do not reach; and the
 * licence screen's overlay had no accessible name at all, so a screen reader announced "dialog" and
 * nothing else.
 *
 * ⚠ **Self-contained, deliberately.** This module is vendored into several applications and may
 * import nothing of theirs, so the rules are COPIED from Sequence's `src/common/modalFocus.ts`
 * (the same three decisions, the same tests) rather than imported. If one copy learns something,
 * the other should be told.
 *
 * The decisions are made here without a DOM (`trapTarget`, `radioStops`, `returnTarget`,
 * `isTopModal`) and the hook only asks; amalgative-support's `licence/src/ui/focusTrap.test.ts` holds
 * them under plain `node --test`, which has no DOM. ⚠ Named WITH its repository: the tests are not
 * vendored, so in an application's copy of this file a bare `focusTrap.test.ts` names nothing there.
 */
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/** What can take focus by Tab. Filtered further by `isTabbable` (disabled, hidden, inert, -1). */
export const TABBABLE =
  'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex], [contenteditable="true"]';

/**
 * Where focus is when Tab is pressed, relative to the modal's tab stops:
 * - `on`: ON stop `index`;
 * - `between`: inside the modal but not on a stop (the frame itself), with `before` stops ahead of
 *   it in document order;
 * - `outside`: not in the modal at all (on `<body>` because the focused control unmounted, say).
 */
export type TrapPosition = { kind: "on"; index: number } | { kind: "between"; before: number } | { kind: "outside" };

/**
 * Where Tab (or Shift+Tab) should send focus, or `null` to let the browser move it as usual.
 *
 * - on the LAST stop and Tab → the first; on the FIRST and Shift+Tab → the last; anywhere else on a
 *   stop, the browser's own order (`null`);
 * - inside but between stops → the next stop each way, wrapping;
 * - outside → the first, or the last going backwards;
 * - no stops at all → the frame itself, so focus at least stays in the dialog.
 */
export function trapTarget<T>(items: readonly T[], at: TrapPosition, shift: boolean, frame: T): T | null {
  const n = items.length;
  if (n === 0) return frame;
  const first = items[0] as T;
  const last = items[n - 1] as T;
  if (at.kind === "outside") return shift ? last : first;
  if (at.kind === "between") {
    if (shift) return at.before > 0 ? (items[at.before - 1] as T) : last;
    return at.before < n ? (items[at.before] as T) : first;
  }
  if (shift && at.index === 0) return last;
  if (!shift && at.index === n - 1) return first;
  return null;
}

/**
 * The stops Tab really visits among `els` (document order): one per named radio group — the checked
 * one, else the first — as a browser does. Without this, a group whose checked radio is not its last
 * looks like it has a stop after the real last one, and Tab walks out of the modal from there.
 */
export function radioStops<T>(els: readonly T[], radio: (el: T) => { name: string; checked: boolean } | null): T[] {
  return els.filter((el) => {
    const r = radio(el);
    if (!r || !r.name) return true;
    const group = els.filter((o) => radio(o)?.name === r.name);
    const checked = group.find((o) => radio(o)?.checked);
    return checked ? el === checked : el === group[0];
  });
}

/**
 * Where focus goes when the modal closes, or `null` to leave it.
 *
 * ⚠ Only focus the modal was holding is moved — on `<body>` (the focused control unmounted with the
 * dialog), or still inside it. If something else has taken focus meanwhile, that is where the person
 * now is. Back to what had focus before the modal opened if it is still on the page, else `fallback`
 * (whatever the HOST names — this module knows nothing of an application's layout).
 */
export interface ReturnScene<T> {
  active: T | null;
  isBody: (el: T) => boolean;
  /** Is this element inside the closing modal, or detached from the page with it? */
  inModal: (el: T) => boolean;
  remembered: T | null;
  isAttached: (el: T) => boolean;
  fallback: T | null;
}

export function returnTarget<T>(s: ReturnScene<T>): T | null {
  const held = s.active === null || s.isBody(s.active) || s.inModal(s.active);
  if (!held) return null;
  return s.remembered && s.isAttached(s.remembered) && !s.isBody(s.remembered) && !s.inModal(s.remembered) ? s.remembered : s.fallback;
}

/** Visible, enabled, not inert, not `tabindex="-1"` — a control Tab would really stop on. */
export function isTabbable(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled || el.tabIndex < 0) return false;
  if (el.closest("[inert]")) return false;
  if (el.getClientRects().length === 0) return false;
  return getComputedStyle(el).visibility !== "hidden";
}

/** The modal's tab stops, in document order. */
export function stopsIn(frame: Element): HTMLElement[] {
  const els = Array.from(frame.querySelectorAll<HTMLElement>(TABBABLE)).filter(isTabbable);
  return radioStops(els, (el) => (el instanceof HTMLInputElement && el.type === "radio" ? { name: el.name, checked: el.checked } : null));
}

/**
 * One modal `useFocusTrap` holds open: its frame, and the `aria-modal` elements that were ALREADY on
 * the page when it opened — whatever is there now and was not then opened after it, and is above it.
 */
export interface OpenModal {
  readonly frame: Element;
  readonly before: readonly Element[];
}

/**
 * The modals `useFocusTrap` holds open right now, in the order they OPENED — the last is on top.
 * Module state, because the licence screen and a Help dialog in different trees still have to agree.
 */
const openOrder: OpenModal[] = [];

/** Every `aria-modal` element on the page, in document order. */
const pageModals = (): Element[] =>
  typeof document === "undefined" ? [] : Array.from(document.querySelectorAll('[aria-modal="true"]'));

/**
 * Is `frame` the modal on top? A modal under another must leave Tab to the one above it — a Help
 * dialog under the HOST's save chooser that its own "Save a copy" opened above all.
 *
 * ⚠⚠ **By the order they OPENED, not by where they sit in the document** (2026-10-07). This read the
 * LAST `aria-modal` in the document, on the theory that a modal opened later is mounted later. A host
 * need not mount that way, and nothing here can make it: Sequence's `src/common/modalFocus.ts` read
 * the same rule and was wrong for its own modals — a save chooser mounted once near the top of the
 * application, opened OVER a preview mounted further down, was "under" the preview by document order,
 * and the preview pulled the first Tab out of the chooser into itself. Whether a host's chooser sits
 * before or after a Help dialog in the document is the host's layout, not a fact this module may lean
 * on. (The registry is the one Sequence moved to; ordering a HOST's modals by when they appeared is
 * this module's addition, because it cannot register them.)
 *
 * The rule, for a frame this module holds open:
 * - a modal of THIS module opened after it is above it;
 * - so is any `aria-modal` element on the page now that was not there when it opened — the HOST's
 *   modals, which this module cannot register, are ordered by when they APPEARED;
 * - one that was already there when it opened is under it, wherever it sits in the document.
 *
 * Document order is kept only for a frame that was never registered (`order` does not hold it).
 *
 * ⚠ `order` and `modals` default to the live registry and the page; tests pass their own.
 */
export function isTopModal(frame: Element, order: readonly OpenModal[] = openOrder, modals: readonly Element[] = pageModals()): boolean {
  const live = order.filter((m) => m.frame.isConnected);
  const mine = live.find((m) => m.frame === frame);
  if (!mine) {
    const top = modals[modals.length - 1];
    return !top || top === frame;
  }
  if (live[live.length - 1] !== mine) return false;
  return modals.every((el) => el === frame || mine.before.includes(el));
}

/**
 * A `keydown` listener that calls `close` on Escape — but ONLY while `frame()` is the modal on top,
 * by the same rule that decides who keeps Tab (`isTopModal`).
 *
 * ⚠⚠ **Found 2026-10-10.** The Help dialogs' window Escape listener closed on every Escape, asking
 * nothing. A Help dialog's "Save a copy" opens the HOST's save chooser ABOVE it, and an Escape meant
 * for the chooser closed the Help dialog under it as well. Draft was safe only because its chooser
 * happens to stop the key; a host whose chooser does not would lose both modals to one key.
 *
 * ⚠ When it is NOT on top it returns doing nothing — no `stopPropagation`, no `preventDefault`. The
 * key belongs to the modal above, and swallowing it here would take it from that modal instead.
 *
 * ⚠ `onTop` defaults to the live registry and page; tests pass their own.
 */
export function escapeClosesTop(
  frame: () => Element | null,
  close: () => void,
  onTop: (frame: Element) => boolean = (f) => isTopModal(f),
): (e: Pick<KeyboardEvent, "key">) => void {
  return (e) => {
    if (e.key !== "Escape") return;
    const f = frame();
    if (!f || !f.isConnected || !onTop(f)) return;
    close();
  };
}

export interface FocusTrapOptions {
  /**
   * Where focus goes on close when what had it before has gone (a menu row that unmounted with its
   * menu). Default: nowhere — focus is left where the browser puts it.
   */
  fallback?: () => HTMLElement | null;
}

/**
 * Keep keyboard focus in the modal `ref` points at while it is mounted, and give it back when it
 * unmounts.
 *
 * ⚠ `ref` is the element carrying `role="dialog"` and `aria-modal`; it is given `tabIndex=-1` if it
 * has none, so focus can rest on the frame when the modal holds no control.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, opts: FocusTrapOptions = {}): void {
  /**
   * ⚠ What had focus is read at the FIRST RENDER, not in the effect: a child's effects run before
   * this one, and a child that focuses its own field would otherwise leave nothing outside the modal
   * to remember.
   */
  const opener = useRef<Element | null | undefined>(undefined);
  if (opener.current === undefined) opener.current = typeof document === "undefined" ? null : document.activeElement;
  const fallbackRef = useRef(opts.fallback);
  fallbackRef.current = opts.fallback;
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const a = opener.current;
    const remembered = a instanceof HTMLElement && a !== document.body && !frame.contains(a) ? a : null;
    const entry: OpenModal = { frame, before: pageModals().filter((el) => el !== frame) };
    openOrder.push(entry);
    if (!frame.hasAttribute("tabindex")) frame.tabIndex = -1;
    if (!frame.contains(document.activeElement)) (stopsIn(frame)[0] ?? frame).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
      if (!frame.isConnected || !isTopModal(frame)) return;
      const items = stopsIn(frame);
      const act = document.activeElement;
      let at: TrapPosition = { kind: "outside" };
      if (act && frame.contains(act)) {
        const index = items.indexOf(act as HTMLElement);
        at =
          index >= 0
            ? { kind: "on", index }
            : { kind: "between", before: items.filter((it) => act.compareDocumentPosition(it) & Node.DOCUMENT_POSITION_PRECEDING).length };
      }
      const go = trapTarget<HTMLElement>(items, at, e.shiftKey, frame);
      if (go) {
        e.preventDefault();
        go.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      const at = openOrder.indexOf(entry);
      if (at >= 0) openOrder.splice(at, 1);
      const target = returnTarget<Element>({
        active: document.activeElement,
        isBody: (el) => el === document.body,
        inModal: (el) => frame.contains(el) || !el.isConnected,
        remembered,
        isAttached: (el) => el.isConnected,
        fallback: fallbackRef.current?.() ?? null,
      });
      if (target instanceof HTMLElement) target.focus();
    };
    // ⚠ Once per mount: the modal's lifetime IS the trap's.
  }, []);
}
