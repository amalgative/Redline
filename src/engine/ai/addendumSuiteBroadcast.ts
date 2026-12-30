import type { RecordPromotionPackage } from "../interop/recordBridge";
import { pushRecordPromotionToServer } from "../interop/recordBridge";
import type { RevisionImpactReport } from "./revisionTakeoffImpact";
import { appendSequenceTaskRow } from "../../ipc/sequenceClient";

export interface SuiteBroadcastOutcome {
  ok: boolean;
  message: string;
  count?: number;
}

/**
 * Publish an Addendum Autopilot slip-sheeted PDF revision to the active
 * Amalgative Plan Room session (checking in over the linked file or adding as
 * a new revision) and post a summary notice to Plan Room chat.
 */
export async function publishAddendumToPlanroom(opts: {
  localDocId: string;
  fileName: string;
  pdfBytes: Uint8Array;
  addendumName: string;
  impactedCount: number;
  costDelta: number | null;
}): Promise<SuiteBroadcastOutcome> {
  const { currentPlanroomSession, usePlanroomStore } = await import("../../ui/planroomSession");
  const st = usePlanroomStore.getState();
  const session = currentPlanroomSession();
  if (st.phase !== "in" || !session) {
    return {
      ok: false,
      message: "Join a Plan Room session first to publish this Addendum revision.",
    };
  }

  const copy = (Object.values(st.copies) as { localDocId: string; fileId: string }[]).find(
    (c) => c.localDocId === opts.localDocId,
  );
  const byName = st.summary?.files.find(
    (f) => f.name.trim().toLowerCase() === opts.fileName.trim().toLowerCase(),
  );
  const fileId: string | undefined =
    typeof copy?.fileId === "string"
      ? copy.fileId
      : typeof byName?.id === "string"
        ? byName.id
        : undefined;

  let uploadedNote = "";
  if (fileId) {
    const res = await session.checkin(fileId, opts.pdfBytes, {
      note: `Addendum Autopilot: ${opts.addendumName}`,
    });
    if (!res.ok) {
      return { ok: false, message: `Plan Room check-in failed: ${res.message}` };
    }
    uploadedNote = `checked in new version of ${opts.fileName}`;
  } else {
    const res = await session.addFile("", opts.fileName, opts.pdfBytes, {
      note: `Addendum Autopilot: ${opts.addendumName}`,
    });
    if (!res.ok) {
      return { ok: false, message: `Plan Room upload failed: ${res.message}` };
    }
    uploadedNote = `uploaded ${opts.fileName}`;
  }

  const costPart =
    opts.costDelta !== null
      ? ` · Cost Δ ${opts.costDelta >= 0 ? "+" : ""}$${opts.costDelta.toFixed(2)}`
      : "";
  await session.postChat({
    body: `Addendum "${opts.addendumName}" published (${uploadedNote}): ${opts.impactedCount} impacted takeoff${opts.impactedCount === 1 ? "" : "s"}${costPart}.`,
  });

  return {
    ok: true,
    message: `Published "${opts.addendumName}" to Plan Room (${uploadedNote}) and notified room chat.`,
  };
}

/**
 * Push impacted Addendum takeoff markups as RFI / Issue records to Amalgative Record.
 */
export async function broadcastAddendumToRecord(opts: {
  serverUrl: string;
  workspace: string;
  token?: string;
  recordPackage: RecordPromotionPackage | null;
  fetchImpl?: typeof fetch;
}): Promise<SuiteBroadcastOutcome> {
  if (!opts.recordPackage || opts.recordPackage.items.length === 0) {
    return {
      ok: false,
      message: "No impacted takeoff items to push to Amalgative Record.",
    };
  }
  const server = opts.serverUrl.trim();
  if (!server) {
    return {
      ok: false,
      message: "Configure an Amalgative Server URL in Settings before pushing RFIs to Record.",
    };
  }
  const res = await pushRecordPromotionToServer(
    {
      server,
      workspace: opts.workspace.trim() || "default",
      pkg: opts.recordPackage,
      actor: "Redline Addendum Autopilot",
      ...(opts.token ? { bearerToken: opts.token } : {}),
    },
    opts.fetchImpl,
  );
  if (!res.ok) {
    return {
      ok: false,
      count: 0,
      message: `Amalgative Record push failed (${res.status}): ${res.error}`,
    };
  }
  return {
    ok: res.accepted > 0,
    count: res.accepted,
    message: `Pushed ${res.accepted} Addendum RFI event${res.accepted === 1 ? "" : "s"} to Amalgative Record.`,
  };
}

/**
 * Sync Addendum quantity and direct-cost delta rows directly into an
 * Amalgative Sequence schedule/cost sheet via `sheet.addRow`.
 */
export async function broadcastAddendumToSequence(opts: {
  serverUrl: string;
  token: string;
  roomId: string;
  sheetId: string;
  addendumName: string;
  impact: RevisionImpactReport;
  fetchImpl?: typeof fetch;
}): Promise<SuiteBroadcastOutcome> {
  if (!opts.serverUrl.trim() || !opts.roomId.trim() || !opts.sheetId.trim()) {
    return {
      ok: false,
      message: "Connect an Amalgative Sequence server/room/sheet before syncing Addendum deltas.",
    };
  }
  const rows: { name: string; unit: string; quantity: number; cost: number }[] = [];
  for (const d of opts.impact.quantityDeltas) {
    if (Math.abs(d.delta) < 1e-6) continue;
    rows.push({
      name: `${opts.addendumName}: ${d.subject}`,
      unit: d.unit,
      quantity: d.delta,
      cost: 0,
    });
  }
  if (opts.impact.costDelta !== null && Math.abs(opts.impact.costDelta) > 0.005) {
    rows.push({
      name: `${opts.addendumName}: Direct Cost Delta`,
      unit: "LS",
      quantity: 1,
      cost: opts.impact.costDelta,
    });
  }
  if (rows.length === 0) {
    return {
      ok: false,
      message: "No non-zero Addendum quantity or cost deltas to sync to Sequence.",
    };
  }
  let pushed = 0;
  for (const r of rows) {
    await appendSequenceTaskRow(
      opts.serverUrl,
      opts.token,
      {
        roomId: opts.roomId,
        sheetId: opts.sheetId,
        cells: {
          name: r.name,
          unit: r.unit,
          quantity: r.quantity,
          cost: r.cost,
          source: "Redline Addendum Autopilot",
        },
      },
      opts.fetchImpl,
    );
    pushed++;
  }
  return {
    ok: true,
    count: pushed,
    message: `Synced ${pushed} Addendum delta row${pushed === 1 ? "" : "s"} to Amalgative Sequence.`,
  };
}
