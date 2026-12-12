/**
 * One download from a FINISHED Huddle, produced on this computer — `spec.md` §63.8:
 * *"An attendee with Redline produces either form locally from the archive, so the
 * choice is always available even if the host did not produce flattened copies."*
 *
 * The same pieces as the host's finish (`gatherDocuments`, `produceHuddleArchive`), so a
 * download and the archive can never disagree about what a document looks like. Anyone
 * in the Huddle may do it: it reads the round's frozen snapshot, which every role may.
 * ⚠ The report spans EVERY document, so asking for it gathers all of them; a single
 * document's form gathers only that one.
 *
 * Injected throughout, so it runs under `node --test` with no server and no renderer.
 */

import type { HuddleSession } from "../../ipc/huddleClient";
import type { HuddleStateFrame } from "../../ipc/huddleProtocol";
import type { Units } from "../../engine/settings/schema";
import { REPORT_CSV_NAME, REPORT_PDF_NAME, type ArchiveDocument, type ArchiveOptions, type HuddleArchive } from "../../engine/huddle/archive";
import { gatherDocuments } from "./finishRun";

export type DownloadWhat =
  | { kind: "document"; docId: string; form: "annotated" | "flattened" }
  | { kind: "report"; format: "csv" | "pdf" };

export type DownloadOutcome =
  | { ok: true; name: string; bytes: Uint8Array; mime: string }
  | { ok: false; message: string };

export async function produceDownload(
  session: Pick<HuddleSession, "fetchDocument" | "finalSnapshot">,
  huddle: HuddleStateFrame,
  what: DownloadWhat,
  opts: { units: Units; generated: string },
  produce: (docs: readonly ArchiveDocument[], opts: ArchiveOptions) => Promise<HuddleArchive>,
): Promise<DownloadOutcome> {
  if (huddle.state !== "finished") return { ok: false, message: "Downloads are made from a finished Huddle's final markups." };
  const only = what.kind === "document" ? [what.docId] : undefined;
  const { docs, failed } = await gatherDocuments(session, huddle, () => {}, only);
  if (failed.length) return { ok: false, message: `Could not fetch ${failed.join(", ")}. Try again.` };
  if (!docs.length) return { ok: false, message: "That document is not in this Huddle any more." };

  const archive = await produce(docs, {
    flattened: what.kind === "document" && what.form === "flattened",
    units: opts.units, title: huddle.title, generated: opts.generated,
    ...(what.kind === "document" ? { only: [what.docId], report: false } : { only: [] }),
  });
  const want = what.kind === "document"
    ? archive.artifacts.find((a) => a.docId === what.docId && a.kind === what.form)
    : archive.artifacts.find((a) => a.name === (what.format === "csv" ? REPORT_CSV_NAME : REPORT_PDF_NAME));
  if (!want) {
    const why = archive.failures[0]?.error ?? "it could not be produced";
    return { ok: false, message: `${what.kind === "document" ? docs[0]!.name : "The report"}: ${why}.` };
  }
  return { ok: true, name: want.name, bytes: want.bytes, mime: want.name.endsWith(".csv") ? "text/csv" : "application/pdf" };
}
