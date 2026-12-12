/**
 * Putting a document INTO a Huddle — shared by Start (§63.2 step 4) and the document
 * manager's Add (§63.5), so both record the same two things after an upload lands:
 * the content hash in My Huddles (§63.10's offer matches copies by it) and the copy's
 * carry-back base in its sidecar (the agreed state at upload).
 */

import { useSettingsStore } from "../../state/settingsStore";
import { docRegistry } from "../../engine/documents/registry";
import { readFileBytes, sidecarPath } from "../../ipc/commands";
import { sha256Hex, type HuddleSession } from "../../ipc/huddleClient";
import { embeddedSide, writeHuddleLink } from "./huddleLinkIo";
import { noteHuddle, type UploadRow } from "./huddlesModel";
import { heldCopies } from "./localCopy";
import { diskCopies } from "./diskCopies";

/** `sidecar` — where this copy's carry-back base is recorded (§63.10); `null` = nowhere to record it. */
export type UploadSource = {
  key: string; name: string; bytes: () => Promise<Uint8Array>; sidecar: () => Promise<string | null>;
  /** §63.5 — its page count when this computer knows it (an open document); absent from disk. */
  pages?: number;
};

/** An open document as a source — its PDF as loaded, its own sidecar. */
export function openDocumentSource(d: { id: string; name: string; amedPath: string | null; pageCount?: number }): UploadSource {
  return {
    key: d.id,
    ...(d.pageCount !== undefined && d.pageCount >= 1 ? { pages: d.pageCount } : {}), name: d.name.toLowerCase().endsWith(".pdf") ? d.name : `${d.name}.pdf`,
    bytes: async () => {
      const rt = docRegistry.get(d.id);
      if (!rt?.pdfBytes) throw new Error("its PDF is not loaded");
      return new Uint8Array(rt.pdfBytes);
    },
    sidecar: async () => d.amedPath,
  };
}

/** A file chosen from disk as a source. */
export function diskSource(p: string): UploadSource {
  return { key: `disk:${p}`, name: p.split(/[\\/]/).pop() ?? p, bytes: async () => new Uint8Array(await readFileBytes(p)), sidecar: () => sidecarPath(p).catch(() => null) };
}

/** Upload ONE row — used by a first pass and by Retry alike. Reports through `set`. */
export async function uploadToHuddle(s: HuddleSession, row: { docId: string; name: string }, src: UploadSource, title: string, set: (patch: Partial<UploadRow>) => void): Promise<void> {
  set({ phase: "uploading", progress: 0, message: undefined });
  try {
    const bytes = await src.bytes();
    const r = await s.uploadDocument(row.docId, row.name, bytes, (f) => set({ progress: f }), src.pages);
    const sha256 = await sha256Hex(bytes);
    if (!r.ok) {
      if (r.status !== 409) { set({ phase: "failed", message: r.message }); return; }
      /* ⚠⚠ A 409 is "that id is taken" — by an earlier attempt of THIS upload that landed
         after all (a retry), or by a DIFFERENT document (someone else added one under the
         same id meanwhile). It used to be read as the first, always, and reported "added"
         for a document that never was. Ask the server whether it holds these very bytes. */
      const same = await s.fetchDocument(row.docId, sha256);
      if (!same.ok || same.value.status !== "unchanged") {
        set({ phase: "failed", message: `${row.name}: a different document already has the id "${row.docId}" in this Huddle. Try again.` });
        return;
      }
    }
    set({ phase: "done", progress: 1 });
    /* §63.5 — the uploader holds these exact bytes, so opening this document in the Huddle
       later need not download what was just sent (`localCopy.ts`; the server still confirms). */
    heldCopies.put(sha256, bytes);
    void diskCopies.put(sha256, bytes);
    /* §63.10 — remembered by content, so the copy is recognised when opened later. */
    useSettingsStore.getState().update((st) => ({ ...st, collab: noteHuddle(st.collab, s.huddleId, { doc: { docId: row.docId, name: row.name, sha256 } }) }));
    /* §63.10 — the agreed state at upload is what these bytes carry; recorded in the copy's
       sidecar so a carry-back can tell "changed here" from "changed there". ⚠ Unrecordable
       (no sidecar, unreadable payload) → no base, and the carry-back lists every
       difference: more to read, nothing overwritten. */
    const [where, side] = await Promise.all([src.sidecar(), embeddedSide(bytes)]);
    if (where && side) {
      await writeHuddleLink(where, { huddleId: s.huddleId, docId: row.docId }, {
        server: s.base, huddleId: s.huddleId, docId: row.docId, title, round: 0, recordedAt: Date.now(), base: { markups: [...side.markups], layers: [...side.layers] },
      }).catch((e: unknown) => set({ message: `Uploaded, but this computer could not note it for bringing markups back later (${e instanceof Error ? e.message : String(e)}).` }));
    }
  } catch (e) {
    set({ phase: "failed", message: `${row.name}: ${e instanceof Error ? e.message : String(e)}` });
  }
}
