/**
 * Finishing a Huddle, as one resumable run — `spec.md` §63.7, `docs/COLLAB_PLAN.md` H1.4–H1.6.
 *
 *   1. retention      set what the host chose (the date starts at step 5)
 *   2. freeze         OPEN → FINISHING on the server — instant, for everyone ⚠ skipped when
 *                     resuming: a Huddle already FINISHING is already frozen
 *   3. gather         each document's PDF and its round's FROZEN snapshot
 *   4. render         the archive (`engine/huddle/archive.ts`) — per document, failure-isolated
 *   5. upload+complete every artifact, then the manifest; the server checks every hash and
 *                     only then is the Huddle FINISHED and the retention clock running
 *   6. mail           optionally, each invitee their own download links
 *
 * ⚠⚠ The run STOPS rather than completing a partial archive: a document that failed to
 * render or upload leaves the Huddle FINISHING — frozen, nothing lost — and "Try again"
 * resumes from step 1 with the freeze skipped (§63.7: "the host resumes it"). A manifest
 * naming only the documents that happened to succeed would finish the Huddle with a hole
 * in its archive that nobody would notice until they needed that sheet.
 *
 * Everything is injected, so this runs under `node --test` with no server and no renderer.
 */

import type { HuddleSession, Result } from "../../ipc/huddleClient";
import type { HuddleArtifactManifest, HuddleStateFrame } from "../../ipc/huddleProtocol";
import { RoomSnapshotSchema, snapshotLayers, snapshotMarkups } from "../../ipc/collabProtocol";
import type { ArchiveArtifact, ArchiveDocument, ArchiveOptions, ArchiveProgress, HuddleArchive } from "../../engine/huddle/archive";
import type { Units } from "../../engine/settings/schema";

export type FinishStep = "retention" | "freeze" | "gather" | "render" | "upload" | "complete" | "mail";

export interface FinishEvent {
  step: FinishStep;
  status: "started" | "done" | "failed";
  /** The document or artifact this is about, when it is about one. */
  name?: string;
  message?: string;
  /** 0..1 for an upload in flight. */
  progress?: number;
}

export interface FinishChoices {
  flattened: boolean;
  /** Days, or `null` for "keep until I delete it". */
  retentionDays: number | null;
  /** Mail invitees their links — needs the join code only for reopen, not here. */
  email: boolean;
  units: Units;
  /** How the report dates its production — the caller formats it; nothing here reads the clock. */
  generated: string;
}

export interface FinishDeps {
  produce: (docs: readonly ArchiveDocument[], opts: ArchiveOptions) => Promise<HuddleArchive>;
  manifestOf: (artifacts: readonly ArchiveArtifact[]) => Promise<HuddleArtifactManifest>;
}

export type FinishOutcome =
  | { kind: "finished"; purgeAt: number | null; mail: { to: string; sent: boolean; reason?: string; text?: string }[] }
  /** Stopped with the Huddle FINISHING — `failed` names what to retry. */
  | { kind: "stopped"; step: FinishStep; failed: string[]; message: string };

const failure = <T>(r: Result<T>): string => (r.ok ? "" : r.message);

/**
 * Each wanted document's PDF and its round's FROZEN snapshot — what the archive is built
 * from, at finish (host) and for a download (anyone, §63.8: "produces either form
 * locally from the archive"). ⚠ Removed documents are not in the archive — they left the
 * Huddle's list; their markups are kept on the server until the Huddle is deleted (§63.5).
 */
export async function gatherDocuments(
  session: Pick<HuddleSession, "fetchDocument" | "finalSnapshot">,
  huddle: HuddleStateFrame,
  on: (e: FinishEvent) => void = () => {},
  only?: readonly string[],
): Promise<{ docs: ArchiveDocument[]; failed: string[] }> {
  const wanted = huddle.documents
    .filter((d) => d.status !== "removed" && (!only || only.includes(d.docId)))
    .sort((a, b) => a.position - b.position);
  const docs: ArchiveDocument[] = [];
  const failed: string[] = [];
  for (const d of wanted) {
    on({ step: "gather", status: "started", name: d.name });
    const pdf = await session.fetchDocument(d.docId);
    const snap = await session.finalSnapshot(d.docId, huddle.round);
    const parsed = snap.ok ? RoomSnapshotSchema.safeParse(snap.value) : null;
    if (!pdf.ok || pdf.value.status !== "downloaded" || !parsed?.success) {
      failed.push(d.name);
      on({ step: "gather", status: "failed", name: d.name, message: !pdf.ok ? pdf.message : !snap.ok ? snap.message : "its frozen snapshot could not be read" });
      continue;
    }
    docs.push({ docId: d.docId, name: d.name, pdf: pdf.value.pdf, markups: snapshotMarkups(parsed.data, d.docId), layers: snapshotLayers(parsed.data, d.docId) });
    on({ step: "gather", status: "done", name: d.name });
  }
  return { docs, failed };
}

export async function runFinish(
  session: Pick<HuddleSession, "setRetention" | "finish" | "fetchDocument" | "finalSnapshot" | "putArtifact" | "complete" | "listInvites" | "mintLinks">,
  huddle: HuddleStateFrame,
  choices: FinishChoices,
  deps: FinishDeps,
  on: (e: FinishEvent) => void = () => {},
): Promise<FinishOutcome> {
  const stop = (step: FinishStep, message: string, failed: string[] = []): FinishOutcome => {
    on({ step, status: "failed", message });
    return { kind: "stopped", step, failed, message };
  };

  on({ step: "retention", status: "started" });
  const ret = await session.setRetention(choices.retentionDays);
  if (!ret.ok) return stop("retention", failure(ret));
  on({ step: "retention", status: "done" });

  if (huddle.state === "open") {
    on({ step: "freeze", status: "started" });
    const f = await session.finish();
    if (!f.ok) return stop("freeze", failure(f));
    on({ step: "freeze", status: "done" });
  } else if (huddle.state !== "finishing") {
    return stop("freeze", `This Huddle is ${huddle.state}; only an open or finishing Huddle can be finished.`);
  }

  const { docs, failed: gatherFailed } = await gatherDocuments(session, huddle, on);
  if (gatherFailed.length) return stop("gather", `Could not fetch ${gatherFailed.join(", ")}. The Huddle stays frozen; try again.`, gatherFailed);

  on({ step: "render", status: "started" });
  const archive = await deps.produce(docs, {
    flattened: choices.flattened, units: choices.units, title: huddle.title, generated: choices.generated,
    onProgress: (p: ArchiveProgress) => on({ step: "render", status: p.status === "failed" ? "failed" : p.status === "done" ? "done" : "started", name: p.name, ...(p.error ? { message: p.error } : {}) }),
  });
  if (archive.failures.length) {
    return stop("render", `${archive.failures.map((f) => f.artifactName).join(", ")} could not be produced. The Huddle stays frozen; try again.`, archive.failures.map((f) => f.name));
  }

  const uploadFailed: string[] = [];
  for (const a of archive.artifacts) {
    on({ step: "upload", status: "started", name: a.name, progress: 0 });
    const r = await session.putArtifact(huddle.round, a.name, a.bytes, (f) => on({ step: "upload", status: "started", name: a.name, progress: f }));
    if (!r.ok) { uploadFailed.push(a.name); on({ step: "upload", status: "failed", name: a.name, message: r.message }); }
    else on({ step: "upload", status: "done", name: a.name, progress: 1 });
  }
  if (uploadFailed.length) return stop("upload", `${uploadFailed.join(", ")} did not upload. The Huddle stays frozen; try again.`, uploadFailed);

  on({ step: "complete", status: "started" });
  const done = await session.complete(await deps.manifestOf(archive.artifacts));
  if (!done.ok) return stop("complete", failure(done));
  on({ step: "complete", status: "done" });
  const purgeAt = done.value.purgeAt ?? null;

  let mail: { to: string; sent: boolean; reason?: string; text?: string }[] = [];
  if (choices.email) {
    on({ step: "mail", status: "started" });
    const inv = await session.listInvites();
    const recipients = inv.ok ? inv.value.invites.map((i) => i.email) : [];
    if (recipients.length) {
      const links = await session.mintLinks({ recipients, send: true });
      if (links.ok) mail = (links.value.mail ?? []) as typeof mail;
      else on({ step: "mail", status: "failed", message: links.message });
    }
    on({ step: "mail", status: "done", message: recipients.length ? `${mail.filter((m) => m.sent).length} of ${recipients.length} mailed` : "nobody is on the invite list" });
  }
  return { kind: "finished", purgeAt, mail };
}
