import { useEffect, useRef } from "react";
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

/**
 * Closes a modal dialog when the user presses Escape while `active` is true,
 * unless the key event was already handled or a higher-priority Confirm/Prompt
 * overlay is currently open above it.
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
    const onKey = (e: KeyboardEvent) => {
      const selectOpen =
        typeof document !== "undefined" &&
        document.querySelector(".uisel-popup[role='listbox']") !== null;
      const overlayOpen =
        useConfirmStore.getState().queue.length > 0 ||
        usePromptStore.getState().queue.length > 0 ||
        selectOpen;
      if (!shouldHandleModalEscape(e, { active, overlayOpen, ignoreOverlayCheck })) return;
      e.preventDefault();
      if (capture) e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, capture);
    return () => window.removeEventListener("keydown", onKey, capture);
  }, [active, ignoreOverlayCheck, capture]);
}
