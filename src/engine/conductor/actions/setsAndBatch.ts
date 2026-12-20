import { resolveDocId, readBatchInputs, writeBatchOutputs } from "./shared";
import { z } from "zod";
import { conductor } from "../conductor";
import { useDocumentsStore } from "../../../state/documentsStore";
import { newId } from "../../scene/markup";
import { arrayBufferToBase64, hasTauri, readTextFile, writeFileBytes } from "../../../ipc/commands";
import { MEDIA, defaultPrintJob, type MediaSize, type PrintJob } from "../../print/job";
import { useSetsStore } from "../../../state/setsStore";
import { useProjectWorkspaceStore } from "../../../state/projectWorkspaceStore";
import { DEFAULT_SET_OPTIONS, parseSet, sortSetEntries, type SetEntry } from "../../sets/sets";
import { resolvePageLabel } from "../../../state/pageModelStore";
import { currentAuthor } from "../../../state/authorStore";

export function registerSetsAndBatchActions(): void {
  // ── Batch over files on disk (§380, §382) ─────────────────────────────────
  //
  // ⚠ **These take ABSOLUTE PATHS, which nothing else on this surface does.** A
  // batch runs over files that were never opened — that is the whole definition
  // (§364-390, "…of multiple PDFs") — so there is no docId to name them by. The
  // caller supplies paths and an output directory; this never opens a picker,
  // because an action that popped a dialog would hang an MCP client waiting for
  // a human who cannot see it.
  //
  // ⚠ **Desktop only.** The web build has no filesystem, and these say so rather
  // than failing obscurely three steps later.
  conductor.register({
    name: "batch.compare",
    title: "Batch compare documents",
    description:
      "Compare two groups of PDFs on disk, pairing sheets by name once a revision suffix is stripped, and write a copy of each revised sheet with the differences clouded as real markups (§380). Call this when a resubmittal arrives and the user wants to see what changed across a whole set — use compare.run instead for two documents that are already open. Never modifies an input. ⚠ Read the summary for regions that were dropped: more differences can be FOUND than are clouded.",
    kind: "effect",
    params: z.object({
      /** Absolute paths. */
      originals: z.array(z.string()).min(1),
      revised: z.array(z.string()).min(1),
      outputDir: z.string(),
      suffix: z.string().optional(),
    }),
    handler: async ({ originals, revised, outputDir, suffix }) => {
      const [{ runBatchCompare, summarizeCompare }, inputs] = await Promise.all([
        import("../../batch/batchCompare"),
        readBatchInputs([...originals, ...revised]),
      ]);
      const o = inputs.slice(0, originals.length);
      const r = inputs.slice(originals.length);
      const run = runBatchCompare(o, r, {
        author: currentAuthor(),
        ...(suffix ? { suffix } : {}),
      });
      const res = await run.done;
      const written = await writeBatchOutputs(outputDir, res.files);
      return {
        written,
        summary: summarizeCompare(res),
        results: res.results,
        unmatchedOriginals: res.unmatchedOriginals,
        unusedRevised: res.unusedRevised,
      };
    },
  });

  conductor.register({
    name: "batch.overlay",
    title: "Batch overlay pages",
    description:
      "Layer several PDFs on disk into one, page by page — or, given a single multi-page PDF, layer its own pages onto one sheet (§382). Each source becomes a named PDF layer that can be toggled. Call this when the user wants to see trades or disciplines on top of one another, or to check one drawing against another without comparing them. Writes one file and never modifies an input. ⚠ Read `shortLayers`: a source with fewer pages than the others contributes nothing to the sheets it lacks.",
    kind: "effect",
    params: z.object({
      /** Absolute paths. Two or more files, or one multi-page file. */
      files: z.array(z.string()).min(1),
      outputDir: z.string(),
      name: z.string().optional(),
    }),
    handler: async ({ files, outputDir, name }) => {
      const [{ runBatchOverlay, summarizeOverlay }, inputs] = await Promise.all([
        import("../../batch/batchOverlay"),
        readBatchInputs(files),
      ]);
      const res = await runBatchOverlay(inputs, name ? { name } : {});
      const written = await writeBatchOutputs(outputDir, res.files);
      return {
        written,
        summary: summarizeOverlay(res),
        mode: res.mode,
        layers: res.layers,
        pageCount: res.pageCount,
        failed: res.failed,
        shortLayers: res.shortLayers,
      };
    },
  });

  conductor.register({
    name: "set.list",
    title: "List the open Set",
    description:
      "The open Set — how a multi-sheet job is actually navigated (§1306). Returns its entries in the Set's own sort order, each naming the file and page it points at and whether that document is currently open. Call this before searching or comparing across a job, and to answer 'which sheets are in this set'. Returns `open: false` when no Set is open, which is different from an empty Set.",
    kind: "read",
    params: z.object({}),
    handler: () => {
      const st = useSetsStore.getState();
      const set = st.set;
      if (!set) {
        return {
          open: false,
          note: "No Set is open. A Set is a saved list of sheets; this is not the same as an empty Set.",
          entries: [],
          total: 0,
        };
      }
      const entries = sortSetEntries(set.entries, set.options);
      return {
        open: true,
        name: set.name,
        path: set.path ?? null,
        dirty: st.dirty,
        cursor: st.cursor,
        entries: entries.map((e) => ({
          fileName: e.fileName,
          /** The sheet number for a drawing — what a user actually calls it. */
          pageLabel: e.pageLabel,
          sheetName: e.sheetName ?? null,
          path: e.path,
          pageIndex: e.pageIndex,
          /** ⚠ A Set references FILES; an entry with no docId is not loaded, and
           *  a search or compare over the Set silently skips it. */
          loaded: Boolean(e.docId),
          docId: e.docId ?? null,
        })),
        total: entries.length,
        loadedCount: entries.filter((e) => e.docId).length,
      };
    },
  });

  // ── §H1.8 set mutations ────────────────────────────────────────────────────
  // ⚠ These are `effect`, NOT `mutate`, and the reason is not "no command was
  // written". A Set is a DOCUMENT-LIKE object: it has its own save lifecycle
  // (`dirty`, `markSaved(path)`), it lives in a file, and it spans documents.
  // The undo stack is scene-oriented. You do not ⌘Z "opened a file", and
  // putting "added 12 sheets to the Set" between two rectangle edits in the
  // Undo History panel would be worse than leaving it out.
  //
  // ⚠ This is a DIFFERENT conclusion from Spaces in the same session, on
  // purpose. Spaces are per-document panel state exactly like Flags, which had
  // a command; Spaces not having one was an inconsistency and was fixed. Sets
  // are not that. The test is "is this scene state with a peer that routes the
  // bus", not "would undo be nice".

  conductor.register({
    name: "set.new",
    title: "Start a new Set",
    description:
      "Create an empty Set (§1172 — only one can be open at a time, so this replaces any open Set). Call this before set.addDocument when the user wants to start collecting sheets into a job. ⚠ Refuses when the open Set has unsaved edits, rather than discarding them.",
    kind: "effect",
    params: z.object({ name: z.string().optional() }),
    handler: ({ name }) => {
      const st = useSetsStore.getState();
      // ⚠ A Set is file-backed. Silently replacing an unsaved one loses work,
      // and the caller has no way to know that happened.
      if (st.set && st.dirty) {
        throw new Error(
          `The open Set "${st.set.name}" has unsaved changes. Save or close it before starting a new one.`,
        );
      }
      st.newSet(name);
      const next = useSetsStore.getState().set;
      return { name: next?.name ?? null, entries: 0 };
    },
  });

  conductor.register({
    name: "set.addDocument",
    title: "Add a document's pages to the Set",
    description:
      "Add every page of an OPEN document to the Set as sheets (§1302 Add Files to Set). Call this to build up a multi-sheet job the user can then navigate, search or compare across. Starts a Set automatically if none is open. ⚠ Takes a docId, not a path: the Set records the page labels, which are only known once the document is open. Open the file first.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
    }),
    handler: ({ docId }) => {
      const id = resolveDocId(docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      if (!doc) throw new Error(`Document ${id} is not open.`);
      const st = useSetsStore.getState();
      if (!st.set) st.newSet(doc.name.replace(/\.pdf$/i, "") + " Set");
      // ⚠ Same construction as the Sets panel's own Add Files (§1302): every
      // page becomes an entry, and the page LABEL is resolved now, because a
      // sheet number is what the user navigates by.
      const added: SetEntry[] = Array.from({ length: doc.pageCount }, (_, i) => ({
        docId: doc.id,
        path: doc.path,
        fileName: doc.name,
        pageIndex: i,
        pageLabel: resolvePageLabel(doc.id, i, null) ?? String(i + 1),
      }));
      useSetsStore.getState().addEntries(added);
      const set = useSetsStore.getState().set;
      return {
        setName: set?.name ?? null,
        added: added.length,
        total: set?.entries.length ?? 0,
      };
    },
  });

  conductor.register({
    name: "set.sort",
    title: "Sort the Set",
    description:
      "Change how the Set's sheets are ordered (§1203-1216) — by sheet label, by file name, or manually — and the direction. Call this when the user wants the sheets in drawing-number order, or complains the sheets are in the wrong order. Returns the resulting order so the caller can confirm it is what was wanted.",
    kind: "effect",
    params: z.object({
      sortBy: z.enum(["pageLabel", "fileNameThenLabel", "fileNameThenIndex", "manual"]).optional(),
      sortOrder: z
        .enum(["alphabeticAscending", "alphabeticDescending", "alphanumericAscending", "alphanumericDescending"])
        .optional(),
      /** §1228 — stack a multi-page document by ascending page index. */
      stackMultiPage: z.boolean().optional(),
    }),
    handler: ({ sortBy, sortOrder, stackMultiPage }) => {
      const st = useSetsStore.getState();
      if (!st.set) throw new Error("No Set is open.");
      const patch = Object.fromEntries(
        Object.entries({ sortBy, sortOrder, stackMultiPage }).filter(([, v]) => v !== undefined),
      );
      if (!Object.keys(patch).length) throw new Error("Nothing to change — pass at least one option.");
      st.setOptions(patch);
      const set = useSetsStore.getState().set;
      const options = set?.options ?? DEFAULT_SET_OPTIONS;
      const ordered = set ? sortSetEntries(set.entries, options) : [];
      return {
        sortBy: options.sortBy,
        sortOrder: options.sortOrder,
        stackMultiPage: options.stackMultiPage,
        // ⚠ The resulting ORDER, not just the setting. "Sorted by sheet label"
        // is not verifiable; a list is.
        order: ordered.map((e) => e.pageLabel || e.fileName),
        total: ordered.length,
      };
    },
  });

  /* ── Print (§H3) ──────────────────────────────────────────────────────────
   * ⚠ `print.compose` is a READ action and that is deliberate: it returns the
   * print-ready bytes without sending them anywhere, so an Action Wizard macro
   * can produce print-ready PDFs headlessly and a preview can render the exact
   * artifact. Spooling is `print.job`.
   */

  /**
   * ⚠ `pages: "selected"` is NOT offered here, deliberately. There is no page
   * SELECTION outside the Pages panel's own component state, so a headless
   * caller has nothing to select with and the mode could only ever resolve
   * empty. An action whose only outcome is a refusal is worse than one that
   * does not offer the option. The dialog still uses it.
   */
  const PRINT_JOB_PARAMS = z.object({
    pages: z.union([
      z.literal("all"),
      z.literal("current"),
      z.object({ ranges: z.string().min(1) }),
    ]).optional(),
    copies: z.number().int().min(1).max(999).optional(),
    collate: z.boolean().optional(),
    duplex: z.enum(["none", "long", "short"]).optional(),
    scaling: z.union([
      z.object({ mode: z.literal("actual") }),
      z.object({ mode: z.literal("fit"), media: z.string() }),
      z.object({ mode: z.literal("custom"), percent: z.number().positive().max(1000) }),
      z.object({
        mode: z.literal("tile"),
        media: z.string(),
        overlapPt: z.number().min(0).max(144).optional(),
        marks: z.boolean().optional(),
      }),
    ]).optional(),
    orientation: z.enum(["auto", "portrait", "landscape"]).optional(),
    centerOnSheet: z.boolean().optional(),
    markups: z.boolean().optional(),
    formFields: z.boolean().optional(),
    comments: z.enum(["none", "summary-appendix"]).optional(),
    grayscale: z.boolean().optional(),
    banner: z.object({
      text: z.string(),
      position: z.enum(["top-left", "top-right", "bottom-left", "bottom-right"]).optional(),
      fontSize: z.number().positive().max(72).optional(),
    }).optional(),
    /** Printer queue name; omit for the system default. */
    printer: z.string().optional(),
    /** Write a print-ready PDF here instead of spooling. */
    savePdf: z.string().optional(),
  });

  type PrintJobParams = z.infer<typeof PRINT_JOB_PARAMS>;

  /** Media by name, so an action takes `"ARCH D"` rather than a size object. */
  const mediaByName = (name: string): MediaSize => {
    const m = MEDIA.find((x) => x.name.toLowerCase() === name.toLowerCase());
    // ⚠ Named rather than silently defaulted: printing an ARCH D drawing onto a
    // Letter the user never asked for is a wasted plot, and a typo should say so.
    if (!m) throw new Error(`Unknown media "${name}". Try one of: ${MEDIA.map((x) => x.name).join(", ")}.`);
    return m;
  };

  /** Merge an action's partial job onto the defaults. */
  const printJobFrom = (p: PrintJobParams | undefined, docId: string): PrintJob => {
    const base = defaultPrintJob(docId);
    if (!p) return base;
    const scaling =
      !p.scaling ? base.scaling
      : p.scaling.mode === "fit" ? { mode: "fit" as const, media: mediaByName(p.scaling.media) }
      : p.scaling.mode === "tile" ? {
          mode: "tile" as const,
          media: mediaByName(p.scaling.media),
          overlapPt: p.scaling.overlapPt ?? 18,
          marks: p.scaling.marks ?? true,
        }
      : p.scaling;
    return {
      ...base,
      pages: p.pages ?? base.pages,
      copies: p.copies ?? base.copies,
      collate: p.collate ?? base.collate,
      duplex: p.duplex ?? base.duplex,
      scaling,
      orientation: p.orientation ?? base.orientation,
      centerOnSheet: p.centerOnSheet ?? base.centerOnSheet,
      content: {
        markups: p.markups ?? base.content.markups,
        hiddenLayers: false,
        formFields: p.formFields ?? base.content.formFields,
        comments: p.comments ?? base.content.comments,
      },
      grayscale: p.grayscale ?? base.grayscale,
      ...(p.banner
        ? { banner: { text: p.banner.text, position: p.banner.position ?? "bottom-right", fontSize: p.banner.fontSize ?? 8 } }
        : {}),
      target: p.savePdf ? { savePdf: p.savePdf } : { printer: p.printer ?? "" },
    };
  };

  /** ⚠ `selected` is always empty here — see `PRINT_JOB_PARAMS`. */
  const printCtxFor = (docId: string) => ({
    current: useDocumentsStore.getState().documents.find((d) => d.id === docId)?.currentPage ?? 0,
    selected: [] as number[],
  });

  conductor.register({
    name: "print.compose",
    title: "Compose a print-ready PDF",
    description:
      "Build the exact PDF a print job would send to the printer — page range, scaling, tiling, banner and the markup summary appendix — WITHOUT printing it. Call this whenever the user wants a print-ready or plot-ready file rather than paper, when they want to check what would print before spending it, or to produce tiled sheets of a large drawing. ⚠ Scaling defaults to `actual` (1:1), because fitting a scaled construction drawing to the page silently makes every printed dimension wrong; pass `fit` only when the user asked to fit. ⚠ Markups on hidden or no-print layers are left off and reported in `excluded`.",
    kind: "read",
    params: z.object({
      docId: z.string().optional(),
      job: PRINT_JOB_PARAMS.optional(),
    }),
    handler: async ({ docId, job }) => {
      const id = resolveDocId(docId);
      const { composeDocumentForPrint } = await import("../../print/printRun");
      const r = await composeDocumentForPrint(id, printJobFrom(job, id), printCtxFor(id));
      // ⚠ Bytes as base64, not a raw array: a 90-sheet plot through the MCP
      // bridge as a JSON number-per-byte array is orders of magnitude larger
      // than the PDF it describes.
      return {
        sheets: r.sheets,
        sourcePages: r.sourcePages,
        tiled: r.tiled,
        excluded: r.excluded,
        bytesBase64: arrayBufferToBase64(
          r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer,
        ),
      };
    },
  });

  conductor.register({
    name: "print.job",
    title: "Print a document",
    description:
      "Compose and SPOOL a document to a printer (§H3). Call this when the user asks to print, plot or send something to a printer. Omit the printer name to use the system default. ⚠ Scaling defaults to `actual` (1:1) — a scaled drawing printed to fit is one somebody measures with a ruler and gets a wrong answer from. ⚠ This spends paper and is NOT undoable. ⚠ Use print.compose instead when the user wants a file rather than paper.",
    // ⚠ `effect`, not `mutate`: it changes nothing in the document, and paper
    // is not something ⌘Z can take back. Calling it `mutate` would promise an
    // undo that cannot exist.
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      job: PRINT_JOB_PARAMS.optional(),
    }),
    handler: async ({ docId, job }) => {
      const id = resolveDocId(docId);
      const { runPrintJob } = await import("../../print/printRun");
      return runPrintJob(id, printJobFrom(job, id), printCtxFor(id));
    },
  });

  conductor.register({
    name: "set.print",
    title: "Print the open Set",
    description:
      "Collate the open Set into one document in Set order and print it, or save it as a print-ready PDF (§1194). Call this when the user wants the whole sheet set on paper or as a single plot file, rather than one document. ⚠⚠ SUPERSEDED sheets are LEFT OUT by default — a printed set is what somebody builds from, and a superseded sheet beside the revision replacing it is a site error; pass includeSuperseded to override. ⚠ Everything left out is named in the result, so a stack that is short is visible before the paper is spent. ⚠ Scaling defaults to actual (1:1). ⚠ Use print.job instead for a single open document.",
    kind: "effect",
    params: z.object({
      job: PRINT_JOB_PARAMS.optional(),
      /** ⚠ Off by default — see the description. */
      includeSuperseded: z.boolean().optional(),
    }),
    handler: async ({ job, includeSuperseded }) => {
      const set = useSetsStore.getState().set;
      if (!set) throw new Error("No Set is open. Use set.open or set.new first.");
      // ⚠ A Set has no docId, so the job's defaults are seeded from the ACTIVE
      // document only to get a target; the sheets come from the Set.
      const resolved = printJobFrom(job, useDocumentsStore.getState().activeDocId ?? "");
      const [{ composeSetForPrint, spoolComposedFiles }, { describeCollation }] = await Promise.all([
        import("../../print/printRun"),
        import("../../sets/printSet"),
      ]);
      const r = await composeSetForPrint(set, resolved, {
        includeSuperseded: includeSuperseded ?? false,
      });
      const collation = describeCollation(r.collation);
      if ("printer" in resolved.target && resolved.target.printer) {
        const [spooled] = await spoolComposedFiles(
          [{ name: `${set.name}.pdf`, bytes: r.bytes }], resolved.target.printer, resolved,
        );
        if (!spooled.ok) throw new Error(spooled.error ?? "Spooling failed.");
        return {
          sheets: r.sheets, printed: r.collation.printed.length,
          skipped: r.collation.skipped, target: resolved.target.printer, collation,
        };
      }
      if ("savePdf" in resolved.target && resolved.target.savePdf) {
        await writeFileBytes(resolved.target.savePdf, r.bytes);
        return {
          sheets: r.sheets, printed: r.collation.printed.length,
          skipped: r.collation.skipped, target: resolved.target.savePdf, collation,
        };
      }
      // ⚠ Neither a printer nor a path: return the BYTES rather than guessing.
      // A macro that wanted a file gets one; nothing is sent anywhere by
      // accident, which is the failure mode that costs paper.
      return {
        sheets: r.sheets, printed: r.collation.printed.length,
        skipped: r.collation.skipped, collation,
        bytesBase64: arrayBufferToBase64(
          r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer,
        ),
      };
    },
  });

  conductor.register({
    name: "set.combine",
    title: "Combine the open Set into one PDF",
    description:
      "Write the open Set as ONE PDF with the sheets in Set order (§1188). Call this when the user wants the whole set as a single file to send or archive, rather than one document per sheet. ⚠⚠ SUPERSEDED sheets are INCLUDED by default — the opposite of set.print, and deliberately: printing excludes them because paper is spent and a stack is what somebody builds from, while a combined file is an archive of the Set as it stands. Pass includeSuperseded: false to drop them. ⚠ Everything left out is named in the result, so a file that is short is visible rather than silently incomplete. ⚠ Omit outputPath to get the bytes back instead of writing anywhere.",
    kind: "effect",
    params: z.object({
      /** ⚠ Absent = return bytes rather than write. Nothing is written by guess. */
      outputPath: z.string().optional(),
      /** ⚠ ON by default here — see the description. */
      includeSuperseded: z.boolean().optional(),
    }),
    handler: async ({ outputPath, includeSuperseded }) => {
      const set = useSetsStore.getState().set;
      if (!set) throw new Error("No Set is open. Use set.open or set.new first.");
      const [{ collateSet, describeCollation }, { readSetEntrySource }] = await Promise.all([
        import("../../sets/printSet"),
        import("../../print/printRun"),
      ]);
      // ⚠ The SAME collator Print Set uses. §1188 is not a second combiner —
      // see sets/publish.ts for the near-duplicate that was written and deleted.
      const r = await collateSet(set, readSetEntrySource, {
        includeSuperseded: includeSuperseded ?? true,
      });
      if (!r.printed.length) {
        throw new Error(`Nothing in this Set could be combined (${describeCollation(r)}).`);
      }
      const collation = describeCollation(r);
      if (outputPath) {
        await writeFileBytes(outputPath, r.bytes);
        return { pages: r.printed.length, skipped: r.skipped, target: outputPath, collation };
      }
      return {
        pages: r.printed.length, skipped: r.skipped, collation,
        bytesBase64: arrayBufferToBase64(
          r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer,
        ),
      };
    },
  });

  conductor.register({
    name: "set.package",
    title: "Package the open Set as a PDF Portfolio",
    description:
      "Write the open Set as a PDF Portfolio, keeping every source document WHOLE (§1190). Call this when the recipient should still get the original files — set.combine flattens them into one document instead, which is what you want for a single readable file. ⚠ Sources are embedded byte-identical, so nothing this editor does not model is lost. ⚠ A Set is a list of PAGES, so sources are deduplicated: a document contributing forty sheets is embedded ONCE. ⚠ The portfolio carries a cover page listing the contents, because a viewer that does not implement portfolios shows pages rather than files. ⚠ Omit outputPath to get the bytes back instead of writing anywhere.",
    kind: "effect",
    params: z.object({
      outputPath: z.string().optional(),
    }),
    handler: async ({ outputPath }) => {
      const set = useSetsStore.getState().set;
      if (!set) throw new Error("No Set is open. Use set.open or set.new first.");
      const [{ packageSet, packageSources }, { readSetEntrySource }] = await Promise.all([
        import("../../sets/publish"),
        import("../../print/printRun"),
      ]);
      // ⚠ In the Set's order and by SOURCE, not by entry — see `packageSources`,
      // which the panel's Package uses too so the two cannot drift.
      const files: { fileName: string; bytes: Uint8Array }[] = [];
      const unreadable: string[] = [];
      for (const e of packageSources(set)) {
        const bytes = await readSetEntrySource(e);
        if (bytes) files.push({ fileName: e.fileName, bytes });
        else unreadable.push(e.fileName);
      }
      if (!files.length) throw new Error("None of this Set's source files could be read.");
      const r = await packageSet(files, { title: set.name });
      const skipped = [...r.skipped, ...unreadable.map((fileName) => ({ fileName, reason: "unreadable" }))];
      if (outputPath) {
        await writeFileBytes(outputPath, r.bytes);
        return { documents: r.fileCount, skipped, target: outputPath };
      }
      return {
        documents: r.fileCount, skipped,
        bytesBase64: arrayBufferToBase64(
          r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer,
        ),
      };
    },
  });

  conductor.register({
    name: "print.batch",
    title: "Batch print documents",
    description:
      "Print several open documents with the same settings (Batch Print, §404). Call this when the user wants a whole set or several drawings printed in one go. ⚠ Reports PER FILE — a document that failed is named with its reason and never skipped silently, so a partial run is visible rather than looking like a success. ⚠ Spends paper and is not undoable.",
    kind: "effect",
    params: z.object({
      docIds: z.array(z.string()).min(1).optional(),
      job: PRINT_JOB_PARAMS.optional(),
    }),
    handler: async ({ docIds, job }) => {
      const ids = docIds?.length
        ? docIds
        : useDocumentsStore.getState().documents.map((d) => d.id);
      const { runPrintJob } = await import("../../print/printRun");
      const results: { docId: string; ok: boolean; sheets?: number; error?: string }[] = [];
      for (const id of ids) {
        try {
          const r = await runPrintJob(id, printJobFrom(job, id), printCtxFor(id));
          results.push({ docId: id, ok: true, sheets: r.sheets });
        } catch (e) {
          // ⚠⚠ CAUGHT PER FILE, and this is the whole point of the action.
          // `ROADMAP.md:267` — one encrypted PDF used to fail a whole batch
          // run. A print batch that stops at the first bad document leaves the
          // rest unprinted with nothing said about them.
          results.push({ docId: id, ok: false, error: e instanceof Error ? e.message : String(e) });
        }
      }
      const failed = results.filter((r) => !r.ok);
      return {
        printed: results.length - failed.length,
        failed: failed.length,
        results,
        // ⚠ A summary line the caller can show verbatim: "3 printed, 1 failed"
        // is what a user needs, and building it here keeps every caller honest.
        note: failed.length
          ? `${results.length - failed.length} printed, ${failed.length} failed.`
          : `${results.length} printed.`,
      };
    },
  });

  // ── §H1.8 set.open and attachment.add ──────────────────────────────────────
  // ⚠ These two complete the wireable part of §H1.8's table. The remaining
  // entries — `form.setValue`, `form.addField` and `edit.eraseContent` — are
  // NOT wiring jobs: `formWrite` implements only add and delete (there is no
  // value writer at all), and `engine/edit` is a content SCANNER with no erase.
  // §H1.8's premise, that these engines are "built, tested and shipped — and
  // unreachable", does not hold for them. Recorded so nobody starts one
  // expecting an afternoon.

  conductor.register({
    name: "set.open",
    title: "Open a saved Set",
    description:
      "Open a Set file from disk (§1172 — only one can be open at a time, so this replaces any open Set). Call this when the user names a saved job or asks to work on a sheet set they made earlier. ⚠ A Set references FILES: entries whose document is already open are linked automatically, the rest come back `loaded: false` and are skipped by anything that searches or compares across the Set. Open those documents too if the user expects full coverage. ⚠ Refuses when the open Set has unsaved edits, rather than discarding them.",
    kind: "effect",
    params: z.object({ path: z.string() }),
    handler: async ({ path }) => {
      const st = useSetsStore.getState();
      // ⚠ Same protection as set.new. A Set is file-backed; replacing an
      // unsaved one loses work the caller has no way to know about.
      if (st.set && st.dirty) {
        throw new Error(
          `The open Set "${st.set.name}" has unsaved changes. Save or close it before opening another.`,
        );
      }
      if (!hasTauri()) throw new Error("Reading a Set from disk needs the desktop app.");
      const raw = await readTextFile(path);
      const parsed = parseSet(raw, newId(), path);
      // ⚠ `parseSet` returns null for anything that is not a Set. Opening
      // nothing while reporting success would leave the user looking at their
      // previous Set and believing it is the new one.
      if (!parsed) throw new Error(`That file is not a Set: ${path}`);
      // Re-link entries to whichever documents happen to be open, exactly as
      // the panel does — matching on path first, then file name.
      const docs = useDocumentsStore.getState().documents;
      parsed.entries = parsed.entries.map((e) => ({
        ...e,
        docId: docs.find((d) => d.path === e.path || d.name === e.fileName)?.id ?? null,
      }));
      st.openSet(parsed);
      const loaded = parsed.entries.filter((e) => e.docId).length;
      return {
        name: parsed.name,
        path,
        total: parsed.entries.length,
        loaded,
        /** ⚠ Sheets whose file is not open. Anything Set-scoped skips these. */
        unloaded: parsed.entries.length - loaded,
      };
    },
  });

  conductor.register({
    name: "project.getManifest",
    title: "Get active .amproj project workspace",
    description:
      "Return the active `.amproj` shared project workspace manifest linking Redline Sets, PDFs, Draft `.ambd`/`.amdr`, Sequence `.amsq`, Record/Build packages, and Cloud Plan Room / Huddle links. Call this when checking what files or Cloud rooms belong to the current project.",
    kind: "read",
    params: z.object({}),
    handler: () => {
      const st = useProjectWorkspaceStore.getState();
      if (!st.manifest) {
        return { open: false, filePath: null, dirty: false, manifest: null };
      }
      return {
        open: true,
        filePath: st.filePath,
        dirty: st.dirty,
        manifest: JSON.parse(JSON.stringify(st.manifest)),
      };
    },
  });

  conductor.register({
    name: "project.linkAsset",
    title: "Link an asset into the .amproj workspace",
    description:
      "Add or update an asset link inside the active `.amproj` workspace manifest (creating a new workspace if none is open). Call this when associating a PDF, Set, Draft model, Sequence schedule, or Cloud room with the project.",
    kind: "effect",
    params: z.object({
      kind: z.enum([
        "redline-set",
        "redline-pdf",
        "draft-bim",
        "draft-cad",
        "sequence-schedule",
        "record-doc",
        "build-package",
        "cloud-planroom",
        "cloud-huddle",
      ]),
      name: z.string().min(1),
      path: z.string().optional(),
      url: z.string().optional(),
      roomId: z.string().optional(),
      code: z.string().optional(),
      serverUrl: z.string().optional(),
      projectName: z.string().optional(),
    }),
    handler: ({ kind, name, path, url, roomId, code, serverUrl, projectName }) => {
      const st = useProjectWorkspaceStore.getState();
      if (!st.manifest) {
        st.newProject({ name: projectName?.trim() || "Project Workspace", serverUrl });
      }
      st.addAsset({
        kind,
        name,
        ...(path ? { path } : {}),
        ...(url ? { url } : {}),
        ...(roomId ? { roomId } : {}),
        ...(code ? { code } : {}),
        ...(serverUrl ? { serverUrl } : {}),
      });
      const updated = useProjectWorkspaceStore.getState().manifest!;
      return {
        projectName: updated.name,
        assetCount: updated.assets.length,
        updatedAt: updated.updatedAt,
      };
    },
  });
}
