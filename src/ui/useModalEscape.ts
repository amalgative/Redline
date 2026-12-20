import { useEffect, useRef, useState } from "react";
import { useConfirmStore } from "../state/confirmStore";
import { usePromptStore } from "../state/promptStore";

export interface ModalEscapeState {
  active: boolean;
  overlayOpen: boolean;
  ignoreOverlayCheck?: boolean;
}

/**
 * Pure decision helper for modal Escape handling so it can be unit-tested
 * without a DOM environment.
 */
export function shouldHandleModalEscape(
  e: { key: string; defaultPrevented: boolean },
  opts: ModalEscapeState,
): boolean {
  if (!opts.active || e.key !== "Escape" || e.defaultPrevented) return false;
  if (!opts.ignoreOverlayCheck && opts.overlayOpen) return false;
  return true;
}

const TABBABLE_SELECTOR =
  'button:not(:disabled), a[href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const modalStack: symbol[] = [];
const modalListeners = new Set<() => void>();

function notifyModalListeners(): void {
  for (const fn of modalListeners) fn();
}

/** Reactive hook returning true while any modal, ConfirmDialog, or PromptDialog is open. */
export function useAnyModalOpen(): boolean {
  const [stackOpen, setStackOpen] = useState(() => modalStack.length > 0);
  const confirmOpen = useConfirmStore((s) => s.queue.length > 0);
  const promptOpen = usePromptStore((s) => s.queue.length > 0);

  useEffect(() => {
    const sync = () => setStackOpen(modalStack.length > 0);
    modalListeners.add(sync);
    sync();
    return () => {
      modalListeners.delete(sync);
    };
  }, []);

  return stackOpen || confirmOpen || promptOpen;
}

/**
 * Pure index helper for wrapping Tab / Shift+Tab navigation inside a modal focus trap.
 */
export function nextTrapFocusIndex(currentIndex: number, count: number, shiftKey: boolean): number {
  if (count <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= count) return shiftKey ? count - 1 : 0;
  return shiftKey ? (currentIndex - 1 + count) % count : (currentIndex + 1) % count;
}

function topmostModalContainer(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const dialogs = [...document.querySelectorAll<HTMLElement>('.modal-backdrop [role="dialog"], .modal-backdrop .modal')];
  const visible = dialogs.filter((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
  });
  return visible[visible.length - 1] ?? null;
}

function collectTabbables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)].filter((el) => {
    if (el.tabIndex < 0) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    return el.getClientRects().length > 0;
  });
}

/**
 * Closes a modal dialog when the user presses Escape while `active` is true,
 * unless the key event was already handled or a higher-priority Confirm/Prompt
 * overlay is currently open above it. Also traps Tab focus inside the topmost
 * modal dialog and restores prior focus on close.
 */
export function useModalEscape(
  active: boolean,
  onClose: () => void,
  opts?: { ignoreOverlayCheck?: boolean; capture?: boolean },
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const ignoreOverlayCheck = opts?.ignoreOverlayCheck ?? false;
  const capture = opts?.capture ?? false;

  useEffect(() => {
    if (!active) return;
    const token = Symbol("modal");
    modalStack.push(token);
    notifyModalListeners();
    const prevFocus =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const onKey = (e: KeyboardEvent) => {
      const selectOpen =
        typeof document !== "undefined" &&
        document.querySelector(".uisel-popup[role='listbox']") !== null;
      const overlayOpen =
        useConfirmStore.getState().queue.length > 0 ||
        usePromptStore.getState().queue.length > 0 ||
        selectOpen;
      if (e.key === "Tab" && !e.defaultPrevented && !overlayOpen && modalStack[modalStack.length - 1] === token) {
        const container = topmostModalContainer();
        if (container) {
          const stops = collectTabbables(container);
          if (stops.length > 0) {
            const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            const cur = activeEl && container.contains(activeEl) ? stops.indexOf(activeEl) : -1;
            const nextIdx = nextTrapFocusIndex(cur, stops.length, e.shiftKey);
            if (nextIdx >= 0 && stops[nextIdx]) {
              e.preventDefault();
              stops[nextIdx]!.focus();
            }
          }
        }
        return;
      }
      if (!shouldHandleModalEscape(e, { active, overlayOpen, ignoreOverlayCheck })) return;
      e.preventDefault();
      if (capture) e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, capture);
    return () => {
      window.removeEventListener("keydown", onKey, capture);
      const idx = modalStack.lastIndexOf(token);
      if (idx >= 0) modalStack.splice(idx, 1);
      notifyModalListeners();
      if (
        prevFocus &&
        prevFocus.isConnected &&
        modalStack.length === 0 &&
        (!document.activeElement || document.activeElement === document.body)
      ) {
        prevFocus.focus({ preventScroll: true });
      }
    };
  }, [active, ignoreOverlayCheck, capture]);
}
