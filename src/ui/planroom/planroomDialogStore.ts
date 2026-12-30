import { create } from "zustand";
import type { PlanroomJoinPrefill } from "./PlanroomJoinDialogs";

/**
 * Plan Room dialog state, extracted so host panels (`CollabPanel.tsx`) can open
 * Plan Room dialogs without statically importing `PlanroomView.tsx`.
 */
export type PlanroomDialog =
  | null
  | { kind: "create" }
  | { kind: "join"; prefill?: PlanroomJoinPrefill }
  | { kind: "add"; folder: string }
  | { kind: "checkout"; fileId: string }
  | { kind: "checkin"; fileId: string; initialSlipSheet?: boolean }
  | { kind: "break"; fileId: string }
  | { kind: "newFolder"; parent: string }
  | { kind: "moveFolder"; path: string }
  | { kind: "renameFile"; fileId: string }
  | { kind: "moveFile"; fileId: string }
  | { kind: "share"; fileId: string; version?: number }
  | { kind: "huddle"; pinned?: { fileId: string; version: number } };

export const usePlanroomDialog = create<{ dialog: PlanroomDialog }>(() => ({ dialog: null }));

export const openPlanroomDialog = (d: PlanroomDialog): void => usePlanroomDialog.setState({ dialog: d });
