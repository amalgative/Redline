import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import type { SetEntry } from "./sets";

/**
 * §1255 — stamp the previous revisions "Superseded", **in the PDF**.
 *
 * > "applies a 'Superseded' stamp to the PDF of previous revisions, informing
 * > users who view the PDF — **even outside the Set**"
 *
 * ⚠⚠ That last clause is the whole specification and it settles the shape:
 * **baked ink, not a scene markup.** A markup lives in this app's sidecar and in
 * nobody else's reader, so a stamp that is a markup cannot inform anyone outside
 * the Set. Defect 23 was open for two sessions on exactly this question, and the
 * planner has been computing `plan.supersede` correctly the whole time — it was
 * read only for its `.length`. **The writer was what was missing.**
 *
 * ## The file handling, and why nothing can be lost by running it
 *
 * ⚠ **A stamped COPY is written alongside; the original is never touched**
 * (the owner, 2026-08-13). `A-101_Rev A.pdf` → `A-101_Rev A (Superseded).pdf`, and the
 * Set entry is repointed at the copy. Nothing already issued is modified, so there
 * is no backup story to get wrong and an accidental run is undone by deleting
 * files.
 *
 * ⚠ **Only the superseded SHEET's page is banded** (the owner, 2026-08-13). A previous
 * revision may be a six-page issue in which one sheet was superseded, and banding
 * all six would lie about five sheets that are still current. A `SetEntry` IS a
 * sheet, which is why the pages come from the entries rather than from the file —
 * the rule that cost this repo three defects: **anything that groups a Set by FILE
 * has already lost.** Grouping by file happens here for the OUTPUT only, and the
 * pages inside it are collected per sheet.
 *
 * ⚠ **A run that finds its copy already there skips it and says so** (the owner,
 * 2026-08-13). A Set re-reads its revisions whenever files are added, so this runs
 * more than once; re-stamping would silently rewrite a file the user may have
 * annotated or issued since. Same reason `COPIED_FROM` exists.
 */

/** What the band says. One word: legible at any zoom, and it cannot go stale. */
export const SUPERSEDED_TEXT = "SUPERSEDED";

/** Appearance of the band (the owner: Revu's shape — red, diagonal, see-through). */
export const BAND = {
  /** Fraction of the page diagonal the word spans. */
  spanOfDiagonal: 0.86,
  /** ⚠ Low enough to read the drawing THROUGH it: a stamp that hides the sheet
   *  turns a superseded drawing into an unreadable one, and people need to read
   *  old revisions to understand what changed. */
  opacity: 0.22,
  color: { r: 0.85, g: 0.11, b: 0.11 },
} as const;

/** `…/A-101_Rev A.pdf` → `…/A-101_Rev A (Superseded).pdf`, extension preserved. */
export function supersededPathFor(path: string): string {
  const dot = path.lastIndexOf(".");
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  // A dot in a directory name is not an extension.
  if (dot > slash) return `${path.slice(0, dot)} (Superseded)${path.slice(dot)}`;
  return `${path} (Superseded)`;
}

/** One output file: which pages get banded, and which Set rows follow it. */
export interface SupersedeTarget {
  /** The previous revision's own file. Read, never written. */
  path: string;
  /** The copy to write beside it. */
  outPath: string;
  /** 0-based pages to band — the superseded SHEETS of this file, ascending. */
  pages: number[];
  /** The Set rows to repoint at `outPath` once it is written. */
  entries: SetEntry[];
}

export interface SupersedePlan {
  targets: SupersedeTarget[];
  /** Sheets that cannot be stamped, with why — never silently dropped. */
  skipped: { sheet: string; reason: string }[];
}

/** How a skip line names a sheet: the file plus the label that identifies it. */
const sheetLabel = (e: SetEntry): string =>
  `${e.fileName}${e.pageLabel?.trim() ? ` · ${e.pageLabel.trim()}` : ` · page ${e.pageIndex + 1}`}`;

/**
 * Group `plan.supersede` into one output file per source file.
 *
 * ⚠ An entry with no `path` is skipped by name. A Set survives a restart on its
 * paths, so a pathless entry is one that only ever existed in this session — there
 * is no file to copy, and pretending otherwise is how a count of what was ASKED
 * FOR becomes a count of what was DONE.
 */
export function planSupersedeStamps(supersede: readonly SetEntry[]): SupersedePlan {
  const byPath = new Map<string, SupersedeTarget>();
  const skipped: { sheet: string; reason: string }[] = [];
  for (const e of supersede) {
    if (!e.path) {
      skipped.push({ sheet: sheetLabel(e), reason: "this sheet has no file path, so there is nothing to copy" });
      continue;
    }
    const t = byPath.get(e.path);
    if (t) {
      if (!t.pages.includes(e.pageIndex)) t.pages.push(e.pageIndex);
      t.entries.push(e);
    } else {
      byPath.set(e.path, {
        path: e.path,
        outPath: supersededPathFor(e.path),
        pages: [e.pageIndex],
        entries: [e],
      });
    }
  }
  for (const t of byPath.values()) t.pages.sort((a, b) => a - b);
  return { targets: [...byPath.values()], skipped };
}

/**
 * Draw the band across exactly `pages` (0-based) and return the new bytes.
 *
 * ⚠ Sized from each page's OWN diagonal, so a portrait detail sheet and a 36x48
 * plan both get a band that spans their sheet rather than a fixed point size that
 * is either tiny or off the paper.
 *
 * ⚠ `page.getSize()` is the MediaBox and ignores `/Rotate`, so on a page whose
 * rotation is baked into the viewer the band runs corner-to-corner of the
 * unrotated box — still diagonal, still legible, but not necessarily the diagonal
 * the reader sees. Stated rather than silently approximated; the Sets path
 * flattens rotation on export, so this bites only a source file that carries its
 * own `/Rotate`.
 */
export async function stampSupersededPages(
  bytes: Uint8Array,
  pages: readonly number[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const unit = font.widthOfTextAtSize(SUPERSEDED_TEXT, 1);
  const all = doc.getPages();
  for (const index of pages) {
    const page = all[index];
    if (!page) continue; // a page index past the end of the file: nothing to band
    const { width, height } = page.getSize();
    const diag = Math.hypot(width, height);
    const size = (BAND.spanOfDiagonal * diag) / unit;
    const angle = Math.atan2(height, width);
    const textWidth = unit * size;
    // Centre the rotated word: step back along its own direction by half its
    // length, then down by half a cap height perpendicular to it, so the middle
    // of the glyphs sits on the middle of the sheet rather than the baseline.
    const cap = size * 0.35;
    const x = width / 2 - (textWidth / 2) * Math.cos(angle) + (cap / 2) * Math.sin(angle);
    const y = height / 2 - (textWidth / 2) * Math.sin(angle) - (cap / 2) * Math.cos(angle);
    page.drawText(SUPERSEDED_TEXT, {
      x,
      y,
      font,
      size,
      color: rgb(BAND.color.r, BAND.color.g, BAND.color.b),
      opacity: BAND.opacity,
      rotate: degrees((angle * 180) / Math.PI),
    });
  }
  return await doc.save();
}

/** The file work a run needs, injected — so the run itself can be measured
 *  without a Tauri backend or a real disk. */
export interface SupersedeIo {
  /** Resolves with the bytes, or REJECTS if the file is not there. ⚠ There is no
   *  `exists` in the IPC surface, and a read that fails is the same answer. */
  read(path: string): Promise<ArrayBuffer>;
  write(path: string, bytes: Uint8Array): Promise<void>;
}

/** What one row must become to follow its file to the stamped copy. */
export interface SupersedeRepoint {
  entry: SetEntry;
  path: string;
  fileName: string;
}

export interface SupersedeRun {
  /** Pages actually banded and written this time. */
  sheets: number;
  /** Sheets whose copy was already there — left alone, and counted. */
  existing: number;
  repoints: SupersedeRepoint[];
  skipped: { sheet: string; reason: string }[];
}

const baseName = (p: string): string =>
  p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);

/**
 * Write each target's stamped copy (or leave one that is already there), and say
 * which Set rows should follow.
 *
 * ⚠⚠ **DEFECT 36 — the "already stamped" branch used to `continue` before
 * repointing, and only a SECOND run could see it.** ✅ Measured on `:97`,
 * 2026-08-14, on the fixture the first run left behind: the copy was correctly
 * left byte-identical, the panel correctly reported *"3 already had a stamped
 * copy and were left alone."*, and **the Set rows still pointed at
 * `A-101_Rev A.pdf`** — the unstamped original. So a Set built after the copy
 * exists prints, packages and logs its previous revisions with **no band**,
 * while a Set built one run earlier prints them banded. **Two Sets over the same
 * files disagreeing**, on top of a report that reads as "you are covered".
 *
 * ⚠ The old guard's own reasoning is what argues against it: rows were withheld
 * because *"a row pointing at a copy that does not exist is worse than an
 * unstamped row"* — and in this branch the copy is **proven to exist**, because
 * reading it is the condition. Both branches now build the repoint the same way,
 * from {@link SupersedeTarget.outPath}, which is the property that was missing.
 *
 * ⚠ A failure is per FILE and the run continues: one unreadable revision must
 * not cost the other five their stamps.
 */
export async function runSupersedeTargets(
  plan: SupersedePlan,
  io: SupersedeIo,
  stamp: (bytes: Uint8Array, pages: readonly number[]) => Promise<Uint8Array> = stampSupersededPages,
): Promise<SupersedeRun> {
  const out: SupersedeRun = { sheets: 0, existing: 0, repoints: [], skipped: [...plan.skipped] };
  for (const t of plan.targets) {
    try {
      const present = await io.read(t.outPath).then(() => true).catch(() => false);
      if (!present) {
        const src = await io.read(t.path);
        await io.write(t.outPath, await stamp(new Uint8Array(src), t.pages));
        out.sheets += t.pages.length;
      } else {
        out.existing += t.entries.length;
      }
      // ⚠ BOTH branches. The copy exists either way by the time we get here —
      // written just above, or read just above. See defect 36.
      const fileName = baseName(t.outPath);
      for (const e of t.entries) out.repoints.push({ entry: e, path: t.outPath, fileName });
    } catch (e) {
      out.skipped.push({ sheet: t.path, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/** One sentence for the run's report, or null when nothing was stamped. */
export function describeSupersedeRun(
  stamped: number,
  skippedExisting: number,
  skipped: readonly { sheet: string; reason: string }[],
): string | null {
  const parts: string[] = [];
  if (stamped) parts.push(`${stamped} superseded sheet${stamped === 1 ? "" : "s"} stamped into copies`);
  if (skippedExisting)
    parts.push(
      `${skippedExisting} already had a stamped copy and ${skippedExisting === 1 ? "was" : "were"} left alone`,
    );
  if (skipped.length) parts.push(`${skipped.length} could not be stamped`);
  return parts.length ? parts.join("; ") + "." : null;
}
