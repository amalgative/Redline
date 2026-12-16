import { resolveDocId, currentPage } from "./shared";
import { z } from "zod";
import { conductor } from "../conductor";
import { useDocumentsStore } from "../../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../../state/sceneStore";
import { docRegistry, sourceRendererFor } from "../../documents/registry";
import { history } from "../../commands/history";
import { DeletePagesCommand, InsertBlankPageCommand, InsertExternalPagesCommand, ReorderPagesCommand, ReplacePagesCommand, CropPagesCommand, RotatePagesCommand, SetPageLabelsCommand, PastePagesCommand } from "../../commands/pageCommands";
import { buildClip, clipSources, rehomeClip, usePageClipboardStore } from "../../pages/pageClipboard";
import { adoptSource } from "../../documents/registry";
import { describePlan, planPageSetup } from "../../pages/pageSetup";
import { SHEET_SIZES, sheetSizeById } from "../../pages/sheetSizes";
import { normalizeCrop } from "../../pages/crop";
import { usePageModelStore } from "../../../state/pageModelStore";
import { useCalibrationStore } from "../../../state/calibrationStore";
import { bus } from "../../../ipc/bus";
import { writeClipboardImage } from "../../../ipc/commands";
import { isNearIdentity, registerFrom3Points } from "../../compare/registration";
import type { Point } from "../../scene/markup";

export function registerPageActions(): void {
  // ── Page management (order / rotation / insert / delete) ───────────────────
  conductor.register({
    name: "page.list",
    title: "List pages",
    description:
      "PAGE_LIST: the document's logical page order/rotation model (source page, rotation, blank flag per logical page). Call this before reordering, deleting or labelling pages, since every page action indexes into this logical order rather than the file's own.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: ({ docId }) => {
      const id = resolveDocId(docId);
      const model = usePageModelStore.getState().modelOf(id);
      return {
        docId: id,
        pageCount: model.length,
        pages: model.map((e, i) => ({
          index: i,
          source: e.source,
          sourceIndex: e.sourceIndex,
          rotate: e.rotate,
          blank: !!e.blank,
        })),
      };
    },
  });

  conductor.register({
    name: "page.rotate",
    title: "Rotate pages",
    description:
      "PAGE_ROTATE: rotate pages by a multiple of 90° (positive = clockwise; default +90°). Targets `pages` if given, else EVERY page when `all` is true, else the current page. Undoable.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      pages: z.array(z.number().int().nonnegative()).optional(),
      all: z.boolean().optional(),
      deltaDeg: z.number().int().optional(),
    }),
    handler: ({ docId, pages, all, deltaDeg }) => {
      const id = resolveDocId(docId);
      const idx =
        pages && pages.length
          ? pages
          : all
            ? usePageModelStore.getState().modelOf(id).map((_, i) => i)
            : [currentPage(id)];
      if (!idx.length) throw new Error("page.rotate: no pages to rotate");
      history.execute(new RotatePagesCommand(id, idx, deltaDeg ?? 90));
      return { ok: true, rotated: idx };
    },
  });

  conductor.register({
    name: "page.crop",
    title: "Crop pages",
    description:
      "PAGE_CROP: set the visible sub-rectangle of pages (Feature_list §261), in the page's own display space (PDF points, Y-up). Omit `rect` to REMOVE the crop. Targets `pages` if given, else every page when `all` is true, else the current page. Markups shift with the crop origin so they stay on their content. Undoable.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      pages: z.array(z.number().int().nonnegative()).optional(),
      all: z.boolean().optional(),
      rect: z
        .object({
          x0: z.number(),
          y0: z.number(),
          x1: z.number(),
          y1: z.number(),
        })
        .optional(),
    }),
    handler: ({ docId, pages, all, rect }) => {
      const id = resolveDocId(docId);
      const idx =
        pages && pages.length
          ? pages
          : all
            ? usePageModelStore.getState().modelOf(id).map((_, i) => i)
            : [currentPage(id)];
      if (!idx.length) throw new Error("page.crop: no pages to crop");
      // A crop is refused rather than silently shrunk to a sliver, so a stray
      // drag can't leave a page cropped to nothing.
      const crop = rect ? normalizeCrop(rect, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) : null;
      if (rect && !crop) throw new Error("page.crop: that rectangle is too small to crop to");
      history.execute(new CropPagesCommand(id, idx, crop));
      return { ok: true, cropped: idx, cleared: !rect };
    },
  });

  conductor.register({
    name: "page.insertBlank",
    title: "Insert blank page",
    description:
      "PAGE_INSERT_BLANK: insert a synthesized blank sheet at a logical index (default: after the current page). Size in PDF points; defaults to the current page's size. Undoable. Call this when the user wants a spacer sheet, a placeholder for a drawing not yet issued, or somewhere to draw that is not on an existing page.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      at: z.number().int().nonnegative().optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
    }),
    handler: ({ docId, at, width, height }) => {
      const id = resolveDocId(docId);
      const cur = currentPage(id);
      const rt = docRegistry.get(id);
      const ref = rt?.pages.get(cur);
      const size =
        width && height
          ? { width, height }
          : ref
            ? { width: ref.width, height: ref.height }
            : { width: 612, height: 792 };
      const dest = at ?? cur + 1;
      history.execute(new InsertBlankPageCommand(id, dest, size));
      return { ok: true, at: dest };
    },
  });

  conductor.register({
    name: "page.delete",
    title: "Delete pages",
    description:
      "PAGE_DELETE: remove one or more logical pages (default the current page). Their markups are removed; the last remaining page is never deleted. Undoable. Call this when the user wants sheets removed from the document.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      pages: z.array(z.number().int().nonnegative()).optional(),
    }),
    handler: ({ docId, pages }) => {
      const id = resolveDocId(docId);
      const idx = pages && pages.length ? pages : [currentPage(id)];
      history.execute(new DeletePagesCommand(id, idx));
      return { ok: true, deleted: idx };
    },
  });

  conductor.register({
    name: "page.reorder",
    title: "Reorder page",
    description: "PAGE_REORDER: move a logical page from index `from` to index `to`. Undoable. Call this when the user wants sheets in a different order — a drawing set assembled by discipline, or a page moved to the front.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      from: z.number().int().nonnegative(),
      to: z.number().int().nonnegative(),
    }),
    handler: ({ docId, from, to }) => {
      const id = resolveDocId(docId);
      history.execute(new ReorderPagesCommand(id, from, to));
      return { ok: true, from, to };
    },
  });

  conductor.register({
    name: "page.insertExternal",
    title: "Insert external pages",
    description:
      "PAGE_INSERT_EXTERNAL: insert pages from an already-registered external source (combine) at a logical index (default: after the current page). `source` is a source id from registerAuxSource; `pages` are that source's 0-based page indices (default: all). Undoable. Call this when pages from another PDF should be added to this one.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      at: z.number().int().nonnegative().optional(),
      source: z.string(),
      pages: z.array(z.number().int().nonnegative()).optional(),
      sourcePageCount: z.number().int().positive().optional(),
    }),
    handler: ({ docId, at, source, pages, sourcePageCount }) => {
      const id = resolveDocId(docId);
      const rt = docRegistry.get(id);
      const count = sourcePageCount ?? rt?.sources?.get(source)?.renderer.pageCount() ?? 0;
      const idx = pages && pages.length ? pages : Array.from({ length: count }, (_, i) => i);
      if (!idx.length) throw new Error("page.insertExternal: source has no pages");
      const dest = at ?? currentPage(id) + 1;
      history.execute(new InsertExternalPagesCommand(id, dest, source, idx));
      return { ok: true, at: dest, inserted: idx.length };
    },
  });

  conductor.register({
    name: "page.replace",
    title: "Replace pages",
    description:
      "PAGE_REPLACE: replace the CONTENT of logical pages with pages from a registered external source, KEEPING each page's markups, calibration and label (slip-sheeting a revision). `targets` are 0-based logical page indices; `sourcePages` are the source's 0-based page indices, paired in order. Undoable. Call this when a sheet has been reissued and its content should be swapped while keeping its position in the set.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      source: z.string(),
      targets: z.array(z.number().int().nonnegative()).min(1),
      sourcePages: z.array(z.number().int().nonnegative()).min(1),
    }),
    handler: ({ docId, source, targets, sourcePages }) => {
      const id = resolveDocId(docId);
      if (targets.length !== sourcePages.length) {
        throw new Error(
          `page.replace: ${targets.length} target pages but ${sourcePages.length} source pages — they pair in order.`,
        );
      }
      const replacements = targets.map((index, i) => ({ index, source, sourceIndex: sourcePages[i] }));
      history.execute(new ReplacePagesCommand(id, replacements));
      return { ok: true, replaced: replacements.length };
    },
  });

  /* ── the page clipboard, §1875-1881 ──────────────────────────────────────
   *
   * ⚠ Cut is Copy + Delete rather than a command of its own: the delete is
   * already undoable and already the right undo entry, and a "cut" that undid
   * to a different state than a delete would be two answers to one question.
   * ⚠ Undoing a cut does NOT empty the clipboard — the pages come back and the
   * clip stays, which is what lets a mis-aimed cut be undone and re-pasted.
   */
  conductor.register({
    name: "page.copy",
    title: "Copy pages",
    description:
      "PAGE_COPY: put one or more logical pages (default the current page) on the page clipboard, with their markups and per-page scale. Copies a REFERENCE to the source content, so it is cheap on a large drawing set. Not undoable (it touches the clipboard, not the document). Call this when the user wants sheets duplicated or moved to another open document — pair it with page.paste.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      pages: z.array(z.number().int().nonnegative()).optional(),
    }),
    handler: ({ docId, pages }) => {
      const id = resolveDocId(docId);
      const model = usePageModelStore.getState().modelOf(id);
      const idx = pages && pages.length ? pages : [currentPage(id)];
      const clip = buildClip(
        id,
        idx,
        model,
        sceneOf(useSceneStore.getState(), id).markups,
        useCalibrationStore.getState().ofDoc(id).pages,
        "copy",
        useCalibrationStore.getState().ofDoc(id).origins ?? {},
      );
      if (!clip.pages.length) throw new Error("page.copy: no such pages");
      usePageClipboardStore.getState().set(clip);
      return { ok: true, copied: clip.pages.length };
    },
  });

  conductor.register({
    name: "page.cut",
    title: "Cut pages",
    description:
      "PAGE_CUT: put one or more logical pages (default the current page) on the page clipboard AND remove them from the document. The last remaining page is never removed. The removal is undoable; undoing it leaves the clipboard loaded, so a cut aimed at the wrong sheets can be undone and re-pasted. Call this when the user wants sheets MOVED rather than duplicated.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      pages: z.array(z.number().int().nonnegative()).optional(),
    }),
    handler: ({ docId, pages }) => {
      const id = resolveDocId(docId);
      const model = usePageModelStore.getState().modelOf(id);
      const asked = pages && pages.length ? pages : [currentPage(id)];
      /**
       * ⚠ The delete acts on the SAME validated set the clip was built from.
       * `buildClip` sorts, deduplicates and drops indices the model has no page
       * for; handing the raw request to `DeletePagesCommand` instead would let a
       * cut remove a page it did not copy, or count a duplicate index twice.
       */
      const valid = [...new Set(asked)].sort((a, b) => a - b).filter((p) => model[p]);
      const clip = buildClip(
        id,
        valid,
        model,
        sceneOf(useSceneStore.getState(), id).markups,
        useCalibrationStore.getState().ofDoc(id).pages,
        "cut",
        useCalibrationStore.getState().ofDoc(id).origins ?? {},
      );
      if (!clip.pages.length) throw new Error("page.cut: no such pages");
      // ⚠ The clipboard is loaded BEFORE the delete, so a delete that refuses
      // (the last remaining page) still leaves the user holding the pages
      // rather than nothing at all.
      usePageClipboardStore.getState().set(clip);
      history.execute(new DeletePagesCommand(id, valid));
      return { ok: true, cut: clip.pages.length };
    },
  });

  conductor.register({
    name: "page.paste",
    title: "Paste pages",
    description:
      "PAGE_PASTE: insert the page clipboard's pages at a logical index (default: after the current page), with the markups and per-page scale they were copied with. Pasting does NOT consume the clipboard, so the same sheets can be pasted repeatedly. Undoable. Call this when the user wants sheets they have copied or cut put into a document — duplicating a detail sheet, moving a drawing to another position, or bringing pages across from another open drawing. ⚠ Pasting into a DIFFERENT document than the pages came from registers the origin's content as a source of this one; if that origin has since been closed the paste is refused rather than inserting a page that cannot be drawn.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      at: z.number().int().nonnegative().optional(),
    }),
    handler: async ({ docId, at }) => {
      const id = resolveDocId(docId);
      const clip = usePageClipboardStore.getState().clip;
      if (!clip || !clip.pages.length) throw new Error("page.paste: the page clipboard is empty");

      /**
       * ⚠⚠ Re-home every source the clip names BEFORE touching the document.
       * `self` means "the document asking", so pasting drawing A's page 4 into
       * drawing B without this renders B's OWN page 4 under A's label and A's
       * markups — no error, no blank, just the wrong sheet.
       */
      let toInsert = clip;
      if (clip.docId !== id) {
        const map = new Map<string, string>();
        for (const src of clipSources(clip)) {
          const adopted = await adoptSource(id, clip.docId, src);
          if (!adopted) {
            throw new Error(
              "page.paste: the document these pages were copied from has been closed, so their content can no longer be read. Reopen it and copy again.",
            );
          }
          map.set(src, adopted);
        }
        toInsert = rehomeClip(clip, (src) => map.get(src) ?? src);
      }

      const dest = at ?? currentPage(id) + 1;
      history.execute(new PastePagesCommand(id, toInsert, dest));
      return { ok: true, at: dest, pasted: toInsert.pages.length };
    },
  });

  conductor.register({
    name: "page.copyToSnapshot",
    title: "Copy page to Snapshot",
    description:
      "PAGE_COPY_TO_SNAPSHOT: copy a whole logical page (default the current page) to the system clipboard as a PNG image, so it can be pasted into a Snapshot markup or another program (§1879, §330). `includeMarkups` defaults to true; false is §336's Snapshot Content — the PDF content only. Not undoable (it touches the clipboard, not the document). ⚠ This is the Snapshot that COPIES A PICTURE, not a Snapshot View (a flag/link action that zooms to a rectangle) — see link.create for that one. Call this when the user wants a picture of a sheet to paste somewhere else — into an email, a report, or a Snapshot markup on another page. ⚠ Rendered off-screen at a fixed scale, so the result does not depend on the current zoom or on which part of the page is scrolled into view.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().nonnegative().optional(),
      includeMarkups: z.boolean().optional(),
    }),
    handler: async ({ docId, page, includeMarkups }) => {
      const id = resolveDocId(docId);
      const p = page ?? currentPage(id);
      const { pageSnapshotDataUrl } = await import("../../pages/pageSnapshot");
      const dataUrl = await pageSnapshotDataUrl(id, p, { includeMarkups });
      if (!dataUrl) throw new Error(`page.copyToSnapshot: page ${p + 1} could not be rendered`);
      const ok = await writeClipboardImage(dataUrl);
      if (!ok) {
        throw new Error("page.copyToSnapshot: the clipboard refused the image (permission or unsupported)");
      }
      return { ok: true, page: p };
    },
  });

  conductor.register({
    name: "page.setup",
    title: "Page Setup",
    description:
      "PAGE_SETUP: set the SIZE and/or rotation of a range of logical pages (§1873). Give `sizeId` (one of the standard sheets — page.sizes lists them) or an explicit `width`/`height` in points, plus `orientation`; and/or `rotate` (0/90/180/270, absolute). Undoable as ONE entry. ⚠⚠ A page can only be made SMALLER: resizing is applied as a centred crop of the source sheet, and this editor has no way to enlarge a page or scale its content. Pages whose requested size is larger than their source are REFUSED and returned in `refused` with the reason and their current size — they are never silently skipped. Call this when the user wants sheets trimmed to a standard size, or a range of pages turned. ⚠ Pass `dryRun` to get the plan back without changing anything. ⚠ Use page.crop for an arbitrary rectangle and page.rotate for rotation alone.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      pages: z.array(z.number().int().nonnegative()).optional(),
      all: z.boolean().optional(),
      sizeId: z.string().optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional(),
      orientation: z.enum(["portrait", "landscape"]).optional(),
      rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
      /**
       * Plan the operation and return what it WOULD do, changing nothing.
       *
       * ⚠ The dialog previews through this rather than computing its own plan.
       * The refusal decision depends on each page's source size, resolved
       * through the renderer when the panel's lazy cache is cold — a second
       * implementation in the UI would be a second answer to "will this fit",
       * and the two would disagree exactly on the uncached pages.
       */
      dryRun: z.boolean().optional(),
    }),
    handler: async ({ docId, pages, all, sizeId, width, height, orientation, rotate, dryRun }) => {
      const id = resolveDocId(docId);
      const model = usePageModelStore.getState().modelOf(id);
      const idx =
        pages && pages.length ? pages : all ? model.map((_, i) => i) : [currentPage(id)];
      if (!idx.length) throw new Error("page.setup: no pages named");

      // The size, if one was asked for. ⚠ A named sheet stores its PORTRAIT
      // dimensions, so orientation is applied here rather than by each caller.
      let size: { width: number; height: number } | null = null;
      if (sizeId) {
        const sheet = sheetSizeById(sizeId);
        if (!sheet) {
          throw new Error(
            `page.setup: "${sizeId}" is not a standard sheet — try one of ${SHEET_SIZES.map((x) => x.id).join(", ")}`,
          );
        }
        size = { width: sheet.width, height: sheet.height };
      } else if (width && height) {
        size = { width, height };
      } else if (width || height) {
        throw new Error("page.setup: give BOTH width and height, or a sizeId");
      }
      if (size && orientation === "landscape") size = { width: size.height, height: size.width };
      if (!size && rotate === undefined) throw new Error("page.setup: nothing to change — give a size, a rotation, or both");

      /**
       * ⚠ The page's INTRINSIC display size, resolved through the renderer when
       * the Pages panel's lazy cache has not been filled. Falling back to a
       * guess would make the refusal decision — the one thing this action must
       * get right — depend on whether a panel happened to be open.
       */
      const rt = docRegistry.get(id);
      const sizes = new Map<number, { width: number; height: number }>();
      for (const p of new Set(idx)) {
        const entry = model[p];
        if (!entry) continue;
        if (entry.blank) {
          sizes.set(p, { width: entry.blank.width, height: entry.blank.height });
          continue;
        }
        const cached = rt?.pageSizes.get(p);
        if (cached) {
          sizes.set(p, cached);
          continue;
        }
        const renderer = rt && sourceRendererFor(rt, entry);
        if (!renderer) continue;
        try {
          const s = await renderer.pageSize(entry.sourceIndex);
          if (s) sizes.set(p, { width: s.width, height: s.height });
        } catch {
          // Absent from the map — planPageSetup skips a page it cannot size,
          // rather than acting on a number it does not have.
        }
      }

      const plan = planPageSetup({
        pages: idx,
        size,
        rotate: rotate ?? null,
        pageInfo: (p) => {
          const entry = model[p];
          const s = sizes.get(p);
          if (!entry || !s) return null;
          return { width: s.width, height: s.height, crop: entry.crop, rotate: entry.rotate };
        },
      });

      /**
       * ⚠ ONE undo entry for the whole dialog. Without the batch a Page Setup
       * over 20 sheets leaves 20+ rows in the history and takes 20 presses of
       * Ctrl+Z to reverse — the user performed one action.
       */
      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          resized: plan.resize.length,
          rotated: plan.rotate.length,
          unchanged: plan.unchanged.length,
          refused: plan.refused,
          summary: describePlan(plan),
        };
      }

      history.batch("Page Setup", () => {
        // Pages sharing a crop go in one command; a mixed-size set needs several.
        const byCrop = new Map<string, { crop: typeof plan.resize[number]["crop"]; pages: number[] }>();
        for (const r of plan.resize) {
          const key = r.crop ? `${r.crop.x0},${r.crop.y0},${r.crop.x1},${r.crop.y1}` : "clear";
          const hit = byCrop.get(key);
          if (hit) hit.pages.push(r.page);
          else byCrop.set(key, { crop: r.crop, pages: [r.page] });
        }
        for (const { crop, pages: ps } of byCrop.values()) {
          history.execute(new CropPagesCommand(id, ps, crop));
        }
        // Rotation is absolute here and RotatePagesCommand takes a delta.
        const byDelta = new Map<number, number[]>();
        for (const r of plan.rotate) {
          const cur = model[r.page]?.rotate ?? 0;
          const delta = ((r.to - cur) % 360 + 360) % 360;
          if (!delta) continue;
          byDelta.set(delta, [...(byDelta.get(delta) ?? []), r.page]);
        }
        for (const [delta, ps] of byDelta) history.execute(new RotatePagesCommand(id, ps, delta));
      }, describePlan(plan));

      return {
        ok: true,
        resized: plan.resize.length,
        rotated: plan.rotate.length,
        unchanged: plan.unchanged.length,
        refused: plan.refused,
        summary: describePlan(plan),
      };
    },
  });

  conductor.register({
    name: "page.sizes",
    title: "List standard sheet sizes",
    description:
      "PAGE_SIZES: the standard sheet sizes page.setup accepts by id (Letter, ARCH D, A1 and so on), each with its portrait size in points. Read-only. Call this when the user names a sheet size and you need its id, or to tell them what sizes are on offer.",
    kind: "read",
    params: z.object({}),
    handler: () => ({
      sizes: SHEET_SIZES.map((s) => ({ id: s.id, name: s.name, label: s.label, width: s.width, height: s.height })),
    }),
  });

  conductor.register({
    name: "page.setLabels",
    title: "Set page labels",
    description:
      "PAGE_SET_LABELS: set or clear per-page label overrides (Number Pages / Create Page Labels). `labels` maps a 0-based logical page index to its label; a null/empty label clears the override (reverts to the source label). Overrides ride with the sheet through reorder/insert/delete and bake into /PageLabels on export. Undoable. Call this when the user wants sheet numbers that differ from the page order — A-101, A-102 rather than 1, 2.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      labels: z.array(z.object({ page: z.number().int().nonnegative(), label: z.string().nullable() })),
    }),
    handler: ({ docId, labels }) => {
      const id = resolveDocId(docId);
      const map = new Map<number, string | undefined>();
      for (const { page, label } of labels) map.set(page, label ?? undefined);
      if (!map.size) return { ok: true, changed: 0 };
      history.execute(new SetPageLabelsCommand(id, map));
      return { ok: true, changed: map.size };
    },
  });

  // ── Compare / Overlay (§171, §277) ────────────────────────────────────────
  //
  // ⚠ These exist so the features SHIPPED for the GUI are reachable from the
  // conductor too — which is what makes them MCP tools (`doc_register`,
  // `doc_overlay`), since the manifest is generated from what is registered
  // here. A feature wired only into a dialog is invisible to that surface, and
  // nothing warns you: the tool list is simply shorter than the app.
  conductor.register({
    name: "doc.register",
    title: "3-point registration",
    description:
      "Compute the affine that aligns one sheet onto another from three corresponding point pairs (§171). Returns the transform plus the scale, rotation and shear it represents. Pure — changes nothing. Call this before compare.run or doc.overlay when two sheets do not line up — plotted at different scales, or scanned skewed. Its transform is what the other two take.",
    kind: "read",
    params: z.object({
      /** ⚠ Same place on the drawing, same order, on both sheets. */
      base: z.array(z.object({ x: z.number(), y: z.number() })).length(3),
      over: z.array(z.object({ x: z.number(), y: z.number() })).length(3),
    }),
    handler: ({ base, over }) => {
      const r = registerFrom3Points(
        over as [Point, Point, Point],
        base as [Point, Point, Point],
      );
      // ⚠ Reported, not thrown. "Those three points lie on a line" is an answer
      // the caller can act on; an exception is just a failure.
      if (!r.ok) return { ok: false as const, failure: r.failure };
      return {
        ok: true as const,
        transform: r.result.transform,
        scaleX: r.result.scaleX,
        scaleY: r.result.scaleY,
        rotationDeg: r.result.rotationDeg,
        shearDeg: r.result.shearDeg,
        nearIdentity: isNearIdentity(r.result),
      };
    },
  });

  conductor.register({
    name: "doc.overlay",
    title: "Overlay pages",
    description:
      "Layer the pages of two open documents into one new document, each source a named PDF layer (§277). Optionally aligns the top sheet with a §171 transform. Opens the result as a new untitled document; neither original is modified. Call this when the user wants to see two drawings on top of one another as toggleable layers, rather than a list of differences; use compare.run for the differences.",
    kind: "effect",
    params: z.object({
      baseDocId: z.string(),
      overDocId: z.string(),
      /** A transform from `doc.register`, applied to the TOP layer only. */
      transform: z
        .object({ a: z.number(), b: z.number(), c: z.number(), d: z.number(), e: z.number(), f: z.number() })
        .optional(),
    }),
    handler: async ({ baseDocId, overDocId, transform }) => {
      if (baseDocId === overDocId) {
        throw new Error("Overlaying a document with itself produces identical layers.");
      }
      const a = docRegistry.get(baseDocId);
      const b = docRegistry.get(overDocId);
      if (!a || !b) throw new Error("Document runtime not found.");
      const nameOf = (id: string) =>
        useDocumentsStore.getState().documents.find((d) => d.id === id)?.name ?? "Document";
      // ⚠ SOURCE bytes, not an export of the live scene — baking each document's
      // markups in would layer the reviewers' clouds too, and a reader could not
      // tell a drawing change from someone's comment.
      const { buildOverlayPdf } = await import("../../pages/overlay");
      const res = await buildOverlayPdf([
        {
          name: nameOf(baseDocId),
          bytes: new Uint8Array(a.pdfBytes),
          pages: Array.from({ length: a.renderer.pageCount() }, (_, i) => i),
        },
        {
          name: nameOf(overDocId),
          bytes: new Uint8Array(b.pdfBytes),
          pages: Array.from({ length: b.renderer.pageCount() }, (_, i) => i),
          ...(transform ? { transform } : {}),
        },
      ]);
      bus.emit("document:openBytes", {
        name: `${nameOf(baseDocId).replace(/\.pdf$/i, "")} + ${nameOf(overDocId).replace(/\.pdf$/i, "")} (overlay).pdf`,
        bytes: res.bytes.buffer.slice(
          res.bytes.byteOffset,
          res.bytes.byteOffset + res.bytes.byteLength,
        ) as ArrayBuffer,
      });
      // ⚠ `shortLayers` is returned, not swallowed: one issue having sheets the
      // other does not is a real asymmetry, and an output that looks complete
      // hides it.
      return {
        pageCount: res.pageCount,
        layers: res.layers,
        shortLayers: res.shortLayers,
      };
    },
  });
}
