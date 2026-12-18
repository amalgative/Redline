import { resolveDocId } from "./shared";
import { z } from "zod";
import { conductor } from "../conductor";
import { useDocumentsStore } from "../../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../../state/sceneStore";
import { useSettingsStore } from "../../../state/settingsStore";
import { docRegistry, exportSourcesFor, replaceDocumentBytes } from "../../documents/registry";
import { usePageModelStore, resolvePageLabel } from "../../../state/pageModelStore";
import { useCalibrationStore } from "../../../state/calibrationStore";
import { useLegendStore } from "../../../state/legendStore";
import { arrayBufferToBase64, hasTauri, readFileBytes, writeFileBytes, writeTextFile } from "../../../ipc/commands";
import type { MarkupsExportFormat } from "../../export/markupsExport";
import { countDegrades, summarizeDegrades } from "../../export/degradeSummary";
import { summarizeFontFallbacks } from "../../fonts/fontFallbackSummary";
import type { FontFallback } from "../../fonts/prepareFace";
import { exportFontsNow } from "../../../state/fontStore";
import type { AnnotDegrade } from "../../export/pdfAnnots";
import type { OptimizeOptions } from "../../documents/optimize";
import { unflattenable } from "../../flatten/flatten";
import { useFlattenStore } from "../../../state/flattenStore";
import { headerCtxFor, legendCtxFor, resolveExportLabels } from "../../export/exportContext";
import { useHeaderFooterStore } from "../../../state/headerFooterStore";
import { useWatermarkStore } from "../../../state/watermarkStore";
import { useXfdfVaultStore } from "../../../state/xfdfVaultStore";
import { useQuantityAuditStore } from "../../../state/quantityAuditStore";
import { useSpacesStore } from "../../../state/spacesStore";
import { useStitchStore } from "../../../state/stitchStore";
import { useModel3DStore } from "../../../state/model3dStore";
import { useFlagsStore } from "../../../state/flagsStore";
import { useLinksStore } from "../../../state/linksStore";

export function registerExportActions(): void {
  // ── §H1.8 export.* ─────────────────────────────────────────────────────────
  // ⚠ §H1.8 classifies these as `read`, "deliberately — they produce a file and
  // mutate no scene state". Registered as **`effect`** instead: under the kind
  // added alongside this audit, writing a file is exactly what `effect` means,
  // and the point of the kind is that a caller can see up front what the undo
  // stack will not bring back. Changing the four `kind` values back is a
  // one-word revert if the owner prefers the spec's wording.
  //
  // ⚠ **`export.pdf` composes the SAME document Save does**, key for key.
  // `exportAnnotatedPdf` takes an `ExportOptions` object and the dangerous
  // entries are the page labels, the header/footer context and the §141 legend
  // context: getting any of those wrong does not fail, it produces a PDF that
  // opens perfectly with them quietly missing. Those three now live in
  // `engine/export/exportContext` rather than in `App.tsx`, so there is one
  // assembly and not two. **If a new option is added to `exportAnnotatedPdf`,
  // it must be added HERE as well** — ⚠ the options object did NOT make this
  // compile-checked: every key is optional, so omitting one at this site still
  // compiles and silently exports a document missing it. That keeps this in the
  // same family as `markupPatch` and `TIER_A`, and the guard in
  // `actions.test.ts` is still the only thing linking the two sites.

  /** How much serialized text to return inline before truncating. */
  const EXPORT_TEXT_CAP = 200_000;

  /**
   * ⚠ `writeTextFile` SILENTLY RETURNS outside the desktop app
   * (`if (!hasTauri()) return;`), and `writeFileBytes` triggers a browser
   * download to the downloads folder rather than the path it was given. Either
   * way, reporting `writtenTo: <path>` from a dev-server session is a lie of
   * exactly the kind this codebase keeps finding: a call that looks like it
   * worked. Refuse the path instead, and say what to do.
   */
  function requireFileWrites(what: string, inlineAlternative = true): void {
    if (!hasTauri()) {
      throw new Error(
        `Writing ${what} to a path needs the desktop app; this session cannot write files.` +
          // ⚠ Only say this where it is TRUE. document.optimize and
          // document.repair have no inline form, and telling a caller to omit
          // `path` there sends them round a loop that cannot succeed.
          (inlineAlternative ? " Omit `path` to get the content back instead." : ""),
      );
    }
  }

  const textResult = (text: string, path: string | undefined) => ({
    bytes: text.length,
    ...(path ? { writtenTo: path } : {}),
    // ⚠ Truncation is REPORTED. A caller handed a clipped XFDF that says
    // nothing would produce a sidecar missing half the review.
    truncated: text.length > EXPORT_TEXT_CAP,
    content: path ? undefined : text.slice(0, EXPORT_TEXT_CAP),
  });

  conductor.register({
    name: "export.xfdf",
    title: "Export markups as XFDF",
    description:
      "Write the document's markups as an XFDF sidecar — the interchange format the established markup applications read, so use this whenever the user wants to send their markups to someone on another tool. Pass `path` to write a file, or omit it to get the XML back. ⚠ Read `skipped` before reporting success: XFDF has no representation for some markup types, and those are listed rather than dropped quietly. Use export.markupList with format 'json' when a complete round-trip matters more than interoperability.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      /** Absolute path to write. Omit to return the XML inline. */
      path: z.string().optional(),
    }),
    handler: async ({ docId, path }) => {
      const id = resolveDocId(docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      const scene = sceneOf(useSceneStore.getState(), id);
      // ⚠ Without pageSpace the file is well-formed and in the WRONG PLACE on
      // any page with a non-origin CropBox or a /Rotate (trap 3).
      const [{ exportXfdf }, { buildPageSpace }, pageSpace] = await Promise.all([
        import("../../export/xfdf"),
        import("../../export/pageSpace"),
        Promise.resolve(undefined),
      ]);
      void pageSpace;
      const space = await buildPageSpace(id, scene.markups);
      const res = exportXfdf(scene.markups, {
        pageSpace: space,
        href: doc?.name || undefined,
        // R5 — hand back what was imported but could not be modelled, so an
        // import→export cycle does not delete another reviewer's comments.
        foreign: useXfdfVaultStore.getState().ofDoc(id),
      });
      if (path) {
        requireFileWrites("an XFDF sidecar");
        await writeTextFile(path, res.xml);
      }
      const skippedTotal = res.skipped.reduce((n, x) => n + x.count, 0);
      return {
        ...textResult(res.xml, path),
        exported: scene.markups.length - skippedTotal,
        totalMarkups: scene.markups.length,
        /** ⚠ Types XFDF cannot carry. Never silently dropped. */
        skipped: res.skipped,
        skippedTotal,
      };
    },
  });

  conductor.register({
    name: "export.markupList",
    title: "Export the markup list",
    description:
      "Write the markups as data — JSON, CSV, Markdown or XML. Call this when the user wants a takeoff in a spreadsheet, a punch list to paste into a document, or the markups handed to another program. JSON is the only format that round-trips completely (it carries layers and calibration); CSV and Markdown are one row per markup for reading. Pass `path` to write a file, or omit it to get the text back.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      format: z.enum(["json", "csv", "markdown", "xml"]),
      path: z.string().optional(),
    }),
    handler: async ({ docId, format, path }) => {
      const id = resolveDocId(docId);
      const scene = sceneOf(useSceneStore.getState(), id);
      const { serializeMarkups, MARKUPS_EXPORT_META } = await import("../../export/markupsExport");
      // ⚠ "xfdf" is excluded from this action's enum on purpose: it needs the
      // pageSpace mapping, and `serializeMarkups` cannot report `skipped`.
      // export.xfdf exists precisely so neither is lost.
      // ⚠ The FULL payload, not just markups. JSON is the round-trip format:
      // dropping calibration, flags, links or spaces here would give a file
      // that imports cleanly and has quietly lost the measurement scale.
      const cal = useCalibrationStore.getState().ofDoc(id);
      const text = serializeMarkups(
        format as MarkupsExportFormat,
        {
          markups: scene.markups,
          layers: scene.layers,
          activeLayerId: scene.activeLayerId,
          calibration: cal,
          flags: useFlagsStore.getState().ofDoc(id),
          links: useLinksStore.getState().ofDoc(id),
          spaces: useSpacesStore.getState().ofDoc(id),
          // R5 — another reviewer's un-modelled annotations, carried verbatim so
          // an import→export cycle does not delete their comments.
          xfdfVault: useXfdfVaultStore.getState().ofDoc(id),
        },
        {
          customColumns: useSettingsStore.getState().settings.markupCustomColumns,
          calibration: cal,
        },
      );
      if (path) {
        requireFileWrites("the markup list");
        await writeTextFile(path, text);
      }
      return {
        ...textResult(text, path),
        format,
        extension: MARKUPS_EXPORT_META[format as MarkupsExportFormat]?.ext ?? format,
        markups: scene.markups.length,
      };
    },
  });

  conductor.register({
    name: "export.summaryReport",
    title: "Export a markups summary report",
    description:
      "Publish the markups as a printable PDF report (§402) — a numbered list of every markup with its page, author, comment and measurement. Call this when the user wants something to circulate or attach to a transmittal, rather than data to process. Requires a `path` to write to, because the result is a PDF. Set `onlyWithComments` to limit it to markups someone actually wrote on.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      path: z.string(),
      title: z.string().optional(),
      onlyWithComments: z.boolean().optional(),
      /** How the report is grouped (§402). */
      groupBy: z.enum(["page", "subject", "author", "none"]).optional(),
    }),
    handler: async ({ docId, path, title, onlyWithComments, groupBy = "page" }) => {
      const id = resolveDocId(docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      const scene = sceneOf(useSceneStore.getState(), id);
      const labels = docRegistry.get(id)?.pageLabels ?? null;
      const reportTitle = title ?? "Markups Summary";
      const { buildSummary, renderSummaryPdf } = await import("../../export/summaryReport");
      const summary = buildSummary(
        scene.markups,
        {
          title: reportTitle,
          onlyWithComments: onlyWithComments ?? false,
          groupBy,
          customColumns: useSettingsStore.getState().settings.markupCustomColumns,
          calibration: useCalibrationStore.getState().ofDoc(id),
        },
        (p) => resolvePageLabel(id, p, labels),
      );
      const bytes = await renderSummaryPdf(summary, {
        documentName: doc?.name || "Document",
        title: reportTitle,
        // ⚠ Stamped by the caller's clock, same as the dialog does.
        generated: new Date().toLocaleString(),
      });
      requireFileWrites("a summary report", false);
      await writeFileBytes(path, bytes);
      return {
        writtenTo: path,
        bytes: bytes.byteLength,
        rows: summary.total,
        groups: summary.groups.length,
        bySubject: summary.bySubject,
        totalMarkups: scene.markups.length,
        // ⚠ onlyWithComments silently excludes markups; say how many.
        excluded: scene.markups.length - summary.total,
      };
    },
  });


  conductor.register({
    name: "export.pdf",
    title: "Export the document as a PDF",
    description:
      "Write the document out as a PDF with the markups baked in — the same file Save produces, including page order, rotations, headers/footers, bookmarks and the §141 legend. Call this when the user wants a copy to issue, send or archive. ⚠ `markupOutput` decides what the markups BECOME: 'annotations' (the default) keeps them editable in other markup applications; 'content' draws them into the page so they cannot be edited or removed; 'both' does each. Choose 'content' only when the user explicitly wants them un-editable, because it cannot be undone in the exported file. ⚠ READ `degraded` in the result and tell the user if either count is non-zero: `unmeasurable` markups are NOT in the exported file at all, `noAppearance` ones are there but without an appearance stream, so some readers draw nothing for them. Both are normally zero.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      path: z.string(),
      /** Defaults to the user's own PDF export setting. */
      markupOutput: z.enum(["annotations", "content", "both"]).optional(),
    }),
    handler: async ({ docId, path, markupOutput }) => {
      const id = resolveDocId(docId);
      const rt = docRegistry.get(id);
      if (!rt) throw new Error(`Document ${id} has no runtime — it is not open.`);
      requireFileWrites("a PDF", false);
      // ⚠ An empty page model against a document that HAS pages exports a
      // one-page stub, silently. The app always seeds the model when a document
      // opens, so Save cannot hit this — but a programmatic caller can set up
      // state the UI never would, and a 1-page file where 86 were expected is
      // the kind of plausible-looking wrong output that is worst to debug.
      const pageModel = usePageModelStore.getState().modelOf(id);
      if (!pageModel.length && rt.renderer.pageCount() > 0) {
        throw new Error(
          `Document ${id} has no page model, which would export a single blank page instead of ` +
            `${rt.renderer.pageCount()}. Open it through the app rather than registering a runtime directly.`,
        );
      }
      const scene = sceneOf(useSceneStore.getState(), id);
      // ⚠ The same sink Save wires, and it MUST be here: the guard below
      // compares key sets, so adding it at one site only fails by design —
      // which is right, because an export that quietly drops a markup is the
      // same defect whether a human or a model asked for it.
      const degrades: { reason: AnnotDegrade }[] = [];
      const fontFallbacks: FontFallback[] = [];
      const onFontFallback = (f: FontFallback) => fontFallbacks.push(f);
      const fonts = await exportFontsNow();
      const { exportAnnotatedPdf } = await import("../../export/exportPdf");
      // ⚠ Key for key the same as `saveDocument` in App.tsx; see the note above.
      const out = await exportAnnotatedPdf(rt.pdfBytes.slice(0), scene.markups, {
        layers: scene.layers,
        activeLayerId: scene.activeLayerId,
        calibration: useCalibrationStore.getState().ofDoc(id),
        // ⚠ Repeated rather than passed as the `pageModel` local above: the
        // sync guard in actions.test.ts compares these argument EXPRESSIONS
        // against saveDocument's, and a local alias defeats it. A second store
        // read costs nothing; the guard is the thing worth keeping strict.
        pageModel: usePageModelStore.getState().modelOf(id),
        sources: exportSourcesFor(id),
        pageLabels: await resolveExportLabels(id),
        flags: useFlagsStore.getState().ofDoc(id),
        markupOutput: markupOutput ?? useSettingsStore.getState().settings.pdfMarkupOutput,
        links: useLinksStore.getState().ofDoc(id),
        spaces: useSpacesStore.getState().ofDoc(id),
        // ⚠ Added with the two Save call sites in `App.tsx`, and `actions.test.ts`
        // is what said so: it pins `export.pdf` against Save's ExportOptions
        // keys, and caught the half-fix that gave Save its stitching and left
        // the conductor — the AI, MCP and Action Wizard route — without it.
        stitch: useStitchStore.getState().ofDoc(id),
        model3d: useModel3DStore.getState().ofDoc(id),
        xfdfVault: useXfdfVaultStore.getState().ofDoc(id),
        quantitySnapshots: useQuantityAuditStore.getState().ofDoc(id),
        // Only when edited — see DocRuntime.outlineEdited.
        bookmarks: rt.outlineEdited ? rt.outline ?? [] : undefined,
        headerFooter: useHeaderFooterStore.getState().ofDoc(id),
        /**
         * ⚠⚠ **THE GUARD ABOVE CAUGHT THIS EXACT DEFECT, AGAIN.** The watermark
         * reached `saveDocument` and NOT this path, so a mark configured in the
         * dialog would appear on Save and vanish through `export.pdf` — the AI,
         * MCP and Action Wizard route. That is the same half-fix the stitching
         * comment four lines up records, repeated by someone who had just read
         * it. *A lesson recorded in one place is not a lesson applied.*
         */
        watermark: useWatermarkStore.getState().ofDoc(id),
        headerCtx: headerCtxFor(id),
        legend: useLegendStore.getState().ofDoc(id),
        legendCtx: legendCtxFor(id),
        onAnnotationDegrade: (_m, reason) => degrades.push({ reason }),
        // §62.3 — the same fonts a Save embeds; ⚠ a path that forgot them would export
        // StandardFonts through the AI/MCP route while Save embedded the real ones.
        fonts: fonts && { ...fonts, onFallback: onFontFallback },
      });
      await writeFileBytes(path, out);
      const degraded = summarizeDegrades(degrades);
      const fontNote = summarizeFontFallbacks(fontFallbacks);
      return {
        writtenTo: path,
        bytes: out.byteLength,
        markups: scene.markups.length,
        /**
         * ⚠ Markups that did NOT survive the export intact, split by severity
         * because they are not the same thing: `unmeasurable` never reached
         * the file, `noAppearance` is there without an `/AP`. Reported in the
         * RESULT, not only in the description, so a model that skipped the
         * description still cannot say the export was clean when it was not.
         * ⚠ The counts are always present; `degradedNote` only when non-zero,
         * so the ordinary case says nothing.
         */
        degraded: countDegrades(degrades),
        ...(degraded ? { degradedNote: degraded } : {}),
        ...(fontNote ? { fontNote } : {}),
        // ⚠ §H7.2: "a decrypted-in-memory document must NOT be re-saved
        // unencrypted without saying so." This is that saying-so. Writing an
        // unprotected copy of a document someone password-protected is a
        // disclosure, and it must never be silent.
        ...(rt.renderer.passwordProtected
          ? {
              encryptionLost: true,
              warning:
                "The source document was password-protected. This exported copy is NOT — it can be " +
                "opened by anyone. Tell the user before they send it.",
            }
          : {}),
        markupOutput: markupOutput ?? useSettingsStore.getState().settings.pdfMarkupOutput,
        pages: usePageModelStore.getState().modelOf(id).length || rt.renderer.pageCount(),
      };
    },
  });


  // ── §H1.8 document.* ───────────────────────────────────────────────────────
  // ⚠ All `effect`, and the command question gives that answer rather than
  // laziness: none of this is scene state. `setProperties` swaps the open
  // document's PDF BYTES and reloads the renderer — not representable on a
  // scene-oriented undo stack — and `optimize`/`repair` produce a NEW FILE and
  // leave the open document alone entirely.

  conductor.register({
    name: "document.getProperties",
    title: "Get document properties",
    description:
      "The document's title, author, subject, keywords, creator, producer and dates, plus its page count, file size and whether it is encrypted (§237). Call this when the user asks who produced a drawing, when it was issued, or to check metadata before sending a set out. `creator` and `producer` are read-only facts about how the file was made; the first four are the ones document.setProperties can change.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: async ({ docId }) => {
      const id = resolveDocId(docId);
      const rt = docRegistry.get(id);
      if (!rt) throw new Error(`Document ${id} has no runtime — it is not open.`);
      const { readProperties, EDITABLE_FIELDS } = await import("../../documents/properties");
      const { props, security } = await readProperties(rt.pdfBytes.slice(0));
      return {
        ...props,
        ...security,
        editableFields: EDITABLE_FIELDS,
        /**
         * ⚠ True when this document needed a PASSWORD to open (§H7). It is
         * decrypted in memory, so anything exported or saved from it is
         * UNENCRYPTED — say so before the user sends it anywhere.
         */
        openedWithPassword: rt.renderer.passwordProtected,
        ...(rt.renderer.passwordProtected
          ? {
              encryptionWarning:
                "This document was opened with a password. It is decrypted in memory, so any file " +
                "exported or saved from it will NOT be password-protected.",
            }
          : {}),
      };
    },
  });

  conductor.register({
    name: "document.setProperties",
    title: "Set document properties",
    description:
      "Change the document's title, author, subject or keywords. Call this when preparing a set for issue — setting the title, or clearing the author before sending drawings outside the office. ⚠ An empty string CLEARS a field rather than leaving it alone, which is how 'remove the author' is expressed. ⚠ This changes the OPEN document in memory only: nothing reaches disk until the document is saved or exported with export.pdf. Fields omitted keep their current value.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      title: z.string().optional(),
      author: z.string().optional(),
      subject: z.string().optional(),
      keywords: z.string().optional(),
    }),
    handler: async ({ docId, ...fields }) => {
      const id = resolveDocId(docId);
      const rt = docRegistry.get(id);
      if (!rt) throw new Error(`Document ${id} has no runtime — it is not open.`);
      const given = Object.entries(fields).filter(([, v]) => v !== undefined);
      if (!given.length) {
        throw new Error("Nothing to change — pass at least one of title, author, subject or keywords.");
      }
      const { readProperties, writeProperties } = await import("../../documents/properties");
      const { props } = await readProperties(rt.pdfBytes.slice(0));
      // ⚠ Merge onto the CURRENT values: writeProperties sets all four, so
      // sending only `title` with the rest defaulted would blank the others.
      const next = {
        title: fields.title ?? props.title,
        author: fields.author ?? props.author,
        subject: fields.subject ?? props.subject,
        keywords: fields.keywords ?? props.keywords,
      };
      const out = await writeProperties(rt.pdfBytes.slice(0), next);
      const bytes = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
      // Same sequence the panel uses: reload the renderer off the new bytes,
      // then drop the caches that were built from the old ones.
      await replaceDocumentBytes(id, bytes);
      return {
        ...next,
        changed: given.map(([k]) => k),
        /** ⚠ In memory only. Say so every time. */
        savedToDisk: false,
        note: "Properties updated in the open document. Save or export it to keep them.",
      };
    },
  });

  conductor.register({
    name: "document.optimize",
    title: "Reduce file size",
    description:
      "Rewrite the PDF smaller by dropping what it does not need to render (§289) — object streams, page thumbnails, JavaScript, private editor data. Call this when a drawing set is too large to email or upload. Pass `analyzeOnly: true` first to see what is present and roughly what each part costs, without writing anything. ⚠ Accessibility tags (`structureTree`) and XMP `metadata` are NOT removed by default: both are content somebody deliberately added. ⚠ Lossless only — images are not recompressed. ⚠ Writes a NEW file and never modifies the open document.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      /** Report what could be removed and stop. No file is written. */
      analyzeOnly: z.boolean().optional(),
      /** Required unless analyzeOnly. */
      path: z.string().optional(),
      objectStreams: z.boolean().optional(),
      attachments: z.boolean().optional(),
      javascript: z.boolean().optional(),
      thumbnails: z.boolean().optional(),
      metadata: z.boolean().optional(),
      structureTree: z.boolean().optional(),
      pieceInfo: z.boolean().optional(),
    }),
    handler: async ({ docId, analyzeOnly, path, ...flags }) => {
      const id = resolveDocId(docId);
      const rt = docRegistry.get(id);
      if (!rt) throw new Error(`Document ${id} has no runtime — it is not open.`);
      const { analyzeDocument, reduceFileSize, DEFAULT_OPTIMIZE_OPTIONS, savedPercent } = await import("../../documents/optimize");
      if (analyzeOnly) {
        const candidates = await analyzeDocument(rt.pdfBytes.slice(0));
        return {
          analyzeOnly: true,
          size: rt.pdfBytes.byteLength,
          candidates: candidates.map((c) => ({
            id: c.id,
            label: c.label,
            note: c.note,
            present: c.present,
            /** 0 means present but unmeasured, not absent — `present` says which. */
            bytes: c.bytes,
          })),
        };
      }
      if (!path) throw new Error("A `path` is required unless `analyzeOnly` is set.");
      requireFileWrites("an optimized PDF", false);
      const options: OptimizeOptions = {
        ...DEFAULT_OPTIMIZE_OPTIONS,
        ...Object.fromEntries(Object.entries(flags).filter(([, v]) => v !== undefined)),
      };
      const r = await reduceFileSize(rt.pdfBytes.slice(0), options);
      // ⚠ `grew` is not advisory — the engine's own comment says a caller must
      // not overwrite on it. A "reduce file size" that produced a BIGGER file
      // and wrote it anyway is the worst possible outcome of the feature.
      if (r.grew) {
        return {
          written: false,
          grew: true,
          before: r.before,
          after: r.after,
          removed: r.removed,
          note:
            `Rewriting this file made it larger (${r.before} → ${r.after} bytes), so nothing was ` +
            `written. It is already well optimized.`,
        };
      }
      await writeFileBytes(path, r.bytes);
      return {
        written: true,
        writtenTo: path,
        grew: false,
        before: r.before,
        after: r.after,
        saved: r.saved,
        savedPercent: savedPercent(r.before, r.after),
        removed: r.removed,
      };
    },
  });

  /**
   * §H4d's read action — *"pages lacking text"*.
   *
   * ⚠⚠ **A READ, and the whole point is that it answers BEFORE the run.** OCR
   * refuses an already-text page (§H4's gate), so on a set where most sheets are
   * already text — a scanned drawings section bound into a text specification —
   * "recognise 50 pages" is true of nothing: 40 are refused and 10 run. Asking
   * afterwards is a report; asking first is a decision.
   *
   * ⚠ It reads the page text and NOTHING else — no raster, no engine, no
   * Tauri — so it answers in the browser preview, where `ocr.run` cannot.
   */
  conductor.register({
    name: "ocr.estimate",
    title: "Estimate what OCR would do",
    description:
      "Which pages Recognise Text (OCR) would actually recognise, and which it would refuse because they already carry selectable text (§H4d). Returns a per-page character count and the refusal sentence for each page it would skip, plus `willRun`/`willSkip` totals. Call this BEFORE running OCR on a set — a scanned drawing bound into a text specification means most of a page range is refused, and the number of pages selected is not the number anything happens to. ⚠ It reads text only: no rasterizing, no recognition engine, so it is cheap and works where OCR itself is unavailable.",
    kind: "read",
    params: z.object({
      docId: z.string().optional(),
      /** 0-based. Omitted = every page. */
      pages: z.array(z.number().int().nonnegative()).optional(),
    }),
    handler: async ({ docId, pages }) => {
      const id = resolveDocId(docId);
      const rt = docRegistry.get(id);
      if (!rt) throw new Error(`Document ${id} has no runtime — it is not open.`);
      /* ⚠ The page MODEL's length, not the renderer's: inserted, extracted and
         blank pages make the two disagree, and this must answer for the pages a
         run would visit. Same source `document.getProperties` uses. */
      const { estimateOcr, trimmedChars } = await import("../../ocr/pipeline");
      const count = usePageModelStore.getState().modelOf(id).length || rt.renderer.pageCount();
      const wanted = pages?.length ? pages.filter((p) => p >= 0 && p < count) : Array.from({ length: count }, (_, i) => i);
      const counts: { page: number; chars: number }[] = [];
      /**
       * ⚠⚠ **A page whose text cannot be read is OMITTED, never counted as
       * zero.** Zero characters means "scanned, and OCR would recognise it" —
       * the opposite of "we could not tell". Reporting an unreadable page as
       * recognisable is how an estimate promises a run that then refuses.
       */
      const unreadable: number[] = [];
      for (const p of wanted) {
        try {
          counts.push({ page: p, chars: trimmedChars(await rt.renderer.getPageText(p)) });
        } catch {
          unreadable.push(p);
        }
      }
      const est = estimateOcr(counts);
      return {
        willRun: est.willRun,
        willSkip: est.willSkip,
        pages: est.pages,
        ...(unreadable.length ? { unreadable, unreadableNote: "these pages' text could not be read, so they are in no total above" } : {}),
      };
    },
  });

  conductor.register({
    name: "document.repair",
    title: "Repair a PDF",
    description:
      "Rebuild a damaged file's structure to fix display problems (§291) — a broken cross-reference table, dangling objects, a page tree missing inherited attributes. Call this when a drawing renders wrongly, pages appear blank, or another tool refuses to open it. ⚠ It CANNOT recover content that is genuinely gone: a truncated file comes back valid and still missing those pages, and `notes` says what was actually found rather than implying a rescue. Read them. ⚠ Writes a NEW file and never modifies the open document.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      path: z.string(),
    }),
    handler: async ({ docId, path }) => {
      const id = resolveDocId(docId);
      const rt = docRegistry.get(id);
      if (!rt) throw new Error(`Document ${id} has no runtime — it is not open.`);
      requireFileWrites("a repaired PDF", false);
      const { repairPdf } = await import("../../documents/optimize");
      const r = await repairPdf(rt.pdfBytes.slice(0));
      await writeFileBytes(path, r.bytes);
      return {
        writtenTo: path,
        before: r.before,
        after: r.after,
        /** ⚠ What was found, not what was rescued. */
        notes: r.notes,
        /** A repaired file that shrank a lot probably LOST something. */
        shrankBy: r.before - r.after,
      };
    },
  });


  // ── §H1.8 flatten.* ────────────────────────────────────────────────────────
  // ⚠ `effect`, not `mutate`. Flatten changes the scene AND the document bytes,
  // but it does not route the command bus — it carries its OWN inverse
  // (`flatten.revert`, §297) because the only exact way back is the pre-flatten
  // bytes. Calling it `mutate` would promise a ⌘Z that does not exist.

  conductor.register({
    name: "preflight.check",
    title: "Check a document against PDF/A, PDF/X or PDF/E",
    description:
      "Report whether the open document conforms to an archiving or print-exchange standard (§H9.3) — embedded fonts, output intent, encryption, JavaScript, transparency and device-dependent colour. Call this when the user asks whether a file is print-ready, archive-ready, or will be accepted by a client's submission portal. ⚠⚠ It REPORTS and never rewrites: converting a file to PDF/A is a separate job that can damage it. ⚠⚠ Read `notChecked` before reporting a pass — this build cannot evaluate image effective resolution or subset completeness, both of which need content-stream parsing, so `conformant` is never true and a clean findings list is NOT a clean bill of health.",
    kind: "read",
    params: z.object({
      docId: z.string().optional(),
      standard: z.enum(["pdfa1b", "pdfx1a", "pdfe1"]).optional(),
    }),
    handler: async ({ docId, standard }) => {
      const id = resolveDocId(docId);
      const rt = docRegistry.get(id);
      if (!rt) throw new Error(`Document ${id} has no runtime — it is not open.`);
      const { preflight, describePreflight } = await import("../../preflight/rules");
      const r = await preflight(rt.pdfBytes.slice(0), standard ?? "pdfx1a");
      return { ...r, summary: describePreflight(r) };
    },
  });

  conductor.register({
    name: "document.combine",
    title: "Combine PDFs into one",
    description:
      "COMBINE: staple several PDF files into ONE document, in the order given (§438, §758). Call this when the user wants loose files merged — a bid set assembled from separate drawings, or an addendum appended to a base set. ⚠⚠ NOT set.combine, which writes the open SET; this takes arbitrary paths and needs no Set. ⚠⚠ THE ORDER OF `paths` IS THE RESULT'S ORDER and nothing re-sorts it. ⚠ Carry-throughs are opt-in except form fields, which are ALWAYS rebuilt because copyPages drops /AcroForm and the loss is invisible from inside this app. ⚠ A file that cannot be read is NAMED in the result rather than silently dropped, so a short combine is visible. ⚠ Omit outputPath to get the bytes back instead of writing anywhere.",
    kind: "effect",
    params: z.object({
      /** ⚠ In THIS order. */
      paths: z.array(z.string()).min(1),
      outputPath: z.string().optional(),
      bookmarks: z.boolean().optional(),
      attachments: z.boolean().optional(),
      layers: z.boolean().optional(),
    }),
    handler: async ({ paths, outputPath, bookmarks, attachments, layers }) => {
      const sources: { name: string; bytes: Uint8Array }[] = [];
      for (const path of paths) {
        const bytes = await readFileBytes(path);
        sources.push({ name: path.split(/[\\/]/).pop() ?? path, bytes: new Uint8Array(bytes) });
      }
      const { combineDocuments } = await import("../../documents/combine");
      const r = await combineDocuments(sources, { bookmarks, attachments, layers });
      const report = {
        pages: r.pages,
        sources: r.sources,
        layers: r.layers,
        attachments: r.attachments,
        notes: r.notes,
      };
      if (outputPath) {
        /* ⚠ Matches `set.combine` exactly: no `requireFileWrites` gate, because
           the caller passed a path deliberately and the sibling operation makes
           the same judgement. Two write paths disagreeing about the gate is how
           one of them ends up wrong. */
        await writeFileBytes(outputPath, r.bytes);
        return { ...report, target: outputPath };
      }
      return {
        ...report,
        bytesBase64: arrayBufferToBase64(
          r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer,
        ),
      };
    },
  });

  conductor.register({
    name: "flatten.apply",
    title: "Flatten markups into the page",
    description:
      "Bake markups into the page content so they can no longer be selected, edited or removed (§295). Call this when the user wants markups made permanent before issuing a set, or wants a drawing nobody can alter. ⚠ This is NOT undoable with ⌘Z. With `allowRecovery` (the default) recovery metadata is saved in the PDF so flatten.revert can restore the markups even after saving and reopening; with `allowRecovery: false` it is permanent immediately and strips prior recovery.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      /** Everything, one page, or specific markups. Defaults to everything. */
      scope: z
        .discriminatedUnion("kind", [
          z.object({ kind: z.literal("all") }),
          z.object({ kind: z.literal("page"), page: z.number().int().min(0) }),
          z.object({ kind: z.literal("selection"), ids: z.array(z.string()).min(1) }),
        ])
        .optional(),
      /** Keep the pre-flatten bytes so flatten.revert can restore them. */
      allowRecovery: z.boolean().optional(),
    }),
    handler: async ({ docId, scope, allowRecovery }) => {
      const id = resolveDocId(docId);
      const recover = allowRecovery ?? true;
      const { flattenDocument } = await import("../../flatten/flattenRun");
      const r = await flattenDocument(id, scope ?? { kind: "all" }, recover);
      if (!r.flattened) {
        // ⚠ Nothing matched is a legitimate answer and must not read as
        // "flattened successfully" — the caller would report work that did not
        // happen, on an operation that cannot be checked by looking.
        return {
          flattened: 0,
          remaining: r.remaining,
          recoverable: false,
          note: "No markups matched that scope, so nothing was flattened.",
        };
      }
      const base = recover
        ? "flatten.revert can restore these markups (saved in the PDF so recovery persists across reopen when saved)."
        : "Flattened permanently — there is no way back to the editable markups.";
      // ⚠⚠ A markup the draw path could not bake has left the scene and is NOT
      // in the page either, so silence here would report a clean flatten over
      // real loss — on the one operation whose evidence is gone afterwards.
      const lost = r.undrawable.length
        ? ` ⚠ ${r.undrawable.length} markup${r.undrawable.length === 1 ? "" : "s"} could not be drawn ` +
          `and ${r.undrawable.length === 1 ? "is" : "are"} missing from the flattened page: ` +
          `${r.undrawable.join(", ")}.`
        : "";
      return { ...r, note: base + lost };
    },
  });

  conductor.register({
    name: "flatten.revert",
    title: "Unflatten",
    description:
      "Put back exactly what recoverable flattens took (§297) — the markups become editable again and the flattened page streams are removed. Call this when the user regrets a flatten. Works both in-session and after saving and reopening when `allowRecovery` was enabled. Returns `restored: null` when there is nothing to undo, which means the document was never flattened OR was flattened without recovery — those are different situations and neither is an error.",
    kind: "effect",
    params: z.object({ docId: z.string().optional() }),
    handler: async ({ docId }) => {
      const id = resolveDocId(docId);
      const { unflattenDocument } = await import("../../flatten/flattenRun");
      const available = unflattenable(useFlattenStore.getState().ofDoc(id));
      const restored = await unflattenDocument(id);
      return {
        restored,
        ...(restored === null
          ? {
              note:
                "Nothing to unflatten — this document has no persisted or session flatten recovery, " +
                "or was flattened with recovery turned off.",
            }
          : { expected: available }),
      };
    },
  });

  conductor.register({
    name: "export.docx",
    title: "Export document as Word DOCX",
    description:
      "Export pages from the open PDF into a Word DOCX document with extracted text headings, optional sheet raster images, detected schedule tables, and a markups appendix. Use this when sharing editable specifications, punch narratives, or sheet tables for review in Word.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      path: z.string(),
      pages: z.array(z.number().int().min(0)).optional(),
      includeImages: z.boolean().optional(),
      includeTables: z.boolean().optional(),
      includeMarkupsAppendix: z.boolean().optional(),
    }),
    handler: async ({ docId, path, pages, includeImages = false, includeTables = true, includeMarkupsAppendix = true }) => {
      const id = resolveDocId(docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      const pageCount = doc?.pageCount ?? 0;
      const targetPages = pages?.length ? pages : Array.from({ length: pageCount }, (_, i) => i);
      const { exportPagesAsDocx } = await import("../../export/exportOffice");
      const r = await exportPagesAsDocx(id, targetPages, {
        title: doc?.name || "Document",
        includeImages,
        includeTables,
        includeMarkupsAppendix,
      });
      requireFileWrites("a Word document", false);
      await writeFileBytes(path, r.bytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      return { writtenTo: path, bytes: r.bytes.byteLength, pageCount: r.pageCount, pagesWithText: r.pagesWithText };
    },
  });

  conductor.register({
    name: "export.pptx",
    title: "Export document as Presentation (.pptx)",
    description:
      "Render pages from the open PDF into a widescreen or standard Presentation (.pptx) deck with optional cover slide, speaker notes, markup comments, and summary table slide. Use this when preparing OAC coordination decks or owner slide presentations.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      path: z.string(),
      pages: z.array(z.number().int().min(0)).optional(),
      aspectRatio: z.enum(["16:9", "4:3"]).optional(),
      includeCoverSlide: z.boolean().optional(),
      includeNotes: z.boolean().optional(),
      includeSummarySlide: z.boolean().optional(),
    }),
    handler: async ({
      docId,
      path,
      pages,
      aspectRatio = "16:9",
      includeCoverSlide = true,
      includeNotes = true,
      includeSummarySlide = true,
    }) => {
      const id = resolveDocId(docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      const pageCount = doc?.pageCount ?? 0;
      const targetPages = pages?.length ? pages : Array.from({ length: pageCount }, (_, i) => i);
      const { exportPagesAsPptx } = await import("../../export/exportOffice");
      const r = await exportPagesAsPptx(id, targetPages, {
        scale: 2,
        quality: 0.85,
        includeMarkups: true,
        baseName: doc?.name || "Presentation",
        title: doc?.name || "Presentation",
        includeCoverSlide,
        includeNotes,
        includeMarkupNotes: includeNotes,
        includeSummarySlide,
        aspectRatio,
      });
      requireFileWrites("a .pptx presentation", false);
      await writeFileBytes(path, r.bytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation");
      return { writtenTo: path, bytes: r.bytes.byteLength, slideCount: r.slideCount, skippedCount: r.skippedCount };
    },
  });

  conductor.register({
    name: "export.xlsx",
    title: "Export markups and takeoff as Spreadsheet (.xlsx)",
    description:
      "Build a Spreadsheet (.xlsx) workbook containing individual markups, calibrated Takeoff Summary formulas, Assembly BOM rollups, and custom quantity columns. Use this whenever a cost estimator needs live .xlsx spreadsheets and formulas for quantity takeoffs.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      path: z.string(),
    }),
    handler: async ({ docId, path }) => {
      const id = resolveDocId(docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      const scene = sceneOf(useSceneStore.getState(), id);
      const cal = useCalibrationStore.getState().ofDoc(id);
      const settings = useSettingsStore.getState().settings;
      const [{ buildMarkupsXlsx }, { resolveAssemblies, rollupAssemblies }] = await Promise.all([
        import("../../export/exportXlsx"),
        import("../../measure/assemblies"),
      ]);
      const assemblyRollup = rollupAssemblies(scene.markups, resolveAssemblies(settings.takeoffAssemblies), cal);
      const bytes = buildMarkupsXlsx({
        markups: scene.markups,
        calibration: cal,
        spaces: useSpacesStore.getState().ofDoc(id).spaces,
        customColumns: settings.markupCustomColumns,
        assemblyRollup,
        title: doc?.name || "Takeoff",
      });
      requireFileWrites("a Spreadsheet (.xlsx) workbook", false);
      await writeFileBytes(path, bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      return { writtenTo: path, bytes: bytes.byteLength, markups: scene.markups.length };
    },
  });
}
