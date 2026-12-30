import { create } from "zustand";
import type { JoinPrefill } from "./JoinHuddleDialog";

/**
 * Start / Join dialog state, extracted so host panels (`CollabPanel.tsx`) can open
 * Huddles dialogs without statically importing `HuddlesPanel.tsx`.
 */
export type HuddlesDialogRequest = null | { kind: "start" } | { kind: "join"; prefill?: JoinPrefill };

export const useHuddlesDialog = create<{ dialog: HuddlesDialogRequest }>(() => ({ dialog: null }));

export const openHuddlesDialog = (d: HuddlesDialogRequest): void => useHuddlesDialog.setState({ dialog: d });
