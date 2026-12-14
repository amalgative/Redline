import { useEffect, useMemo, useRef, useState } from "react";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { usePermissions } from "./usePermissions";
import { SELF_SOURCE, resolvePageEntry, resolvePageLabel, usePageModelStore } from "../../state/pageModelStore";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { scanFormFields } from "../../engine/forms/formScan";
import {
  distinctFieldNames,
  orderByColumn,
  orderByRow,
  type FormField,
} from "../../engine/forms/forms";
import { bus } from "../../ipc/bus";
import { useFormsUiStore } from "../../state/formsUiStore";
import { useSceneStore } from "../../state/sceneStore";
import {
  deleteFormField,
  moveResizeFormField,
  renameFormField,
  setFieldProperties,
  type FieldProperties,
} from "../../engine/forms/formWrite";
import { armFieldPlacement, armRadioOptionPlacement } from "../../engine/forms/fieldPlacement";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import {
  FORM_EXPORT_FORMATS,
  FORM_EXPORT_MIME,
  formExportText,
  type FormExportFormat,
} from "../../engine/forms/formExport";
import { pickBinaryFile, pickTextFile, saveTextViaPicker } from "../../ipc/commands";
import { mergeConfirmMessage, mergePlan, readFormValues } from "../../engine/forms/formMerge";
import { fdfToFieldValues, formFdf, parseFdf } from "../../engine/forms/fdf";
import { resetConfirmMessage, resetFormFields, resetPlan } from "../../engine/forms/formReset";
import {
  migrationConfirmMessage,
  migrationValues,
  planMigration,
} from "../../engine/forms/typewriterMigrate";
import { conductor } from "../../engine/conductor/conductor";
import { setFieldValues } from "../../engine/forms/formValues";
import { confirmAction } from "../../state/confirmStore";

/**
 * Forms panel (Feature_list.md §1673-1706).
 *
 * Lists form fields on the active page (or all pages), supports inline value
 * editing, field renaming, geometry (X/Y/W/H) editing, per-type properties
 * (read-only, required, hidden, multiline, password, comb, maxLength,
 * multi-select, default value, choice options), placing new fields + radio
 * group options, FDF/CSV/XML export, FDF import, Merge Data, Typewriter
 * migration, and Reset.
 *
 * Fields are read from the PDF whenever the page or document changes so the
 * document stays the single source of truth.
 */
export function FormsPanel({ api }: { api: DockviewPanelApi }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  /**
   * §H7 Phase 2 — the author's `/P`. ⚠ `fillForms` is one of Table 22's two
   * SECOND DOORS: bit 6 (annotate) permits form filling as well, so `allows`
   * is the check and reading the `fillForms` bit alone would disable the panel
   * on documents the author actually allowed.
   */
  const perms = usePermissions(activeDocId);
  const formsDenied = perms.reasonFor("fillForms");
  const currentPage = useDocumentsStore(
    (s) => s.documents.find((d) => d.id === s.activeDocId)?.currentPage ?? 0,
  );
  // ⚠⚠ NO `: []` FALLBACK HERE. This selector used to read
  // `activeDocId ? s.modelOf(activeDocId) : []`, and both branches returned a
  // FRESH array — so `useSyncExternalStore` never saw a stable snapshot and
  // looped until React unmounted the entire app. Opening this panel with no
  // document open blanked the window. `modelOf` now returns one shared
  // `EMPTY_MODEL`, and it already handles a null id, so the fallback is not
  // just unnecessary — reinstating it would reintroduce the crash.
  const model = usePageModelStore((s) => s.modelOf(activeDocId));

  const [showAllPages, setShowAllPages] = useState(false);
  const [order, setOrder] = useState<"unspecified" | "row" | "column">("unspecified");
  const [fields, setFields] = useState<FormField[] | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  /**
   * ⚠⚠ Re-scan when ANYTHING replaces the document's bytes, not only when this
   * panel does. Measured on `BB_test.pdf`: `form.addField` dispatched from the
   * conductor created `ProbeField` — `form.listFields` returned it — while this
   * panel went on reading "No form fields on this page." `form.setValue` is the
   * same shape, and since §H1.8 both are what the AI, the MCP bridge and Action
   * Wizard macros call. No error anywhere; it reads as the assistant doing
   * nothing.
   */
  useEffect(
    () => bus.on("document:bytesChanged", (e) => { if (e.docId === activeDocId) setReloadKey((k) => k + 1); }),
    [activeDocId],
  );
  const highlightFields = useFormsUiStore((s) => s.highlightFields);
  const editFieldsMode = useFormsUiStore((s) => s.editFieldsMode);
  const storeSelected = useFormsUiStore((s) => s.selected);
  const setHighlightFields = useFormsUiStore((s) => s.setHighlightFields);
  const setEditFieldsMode = useFormsUiStore((s) => s.setEditFieldsMode);
  const setSelectedField = useFormsUiStore((s) => s.setSelectedField);
  const selected = storeSelected?.docId === activeDocId ? storeSelected.id : null;
  const setSelected = (id: string | null) => setSelectedField(activeDocId, id);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [addType, setAddType] = useState<FormField["type"]>("text");
  const [note, setNote] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; field: FormField } | null>(null);
  const [dataMenuOpen, setDataMenuOpen] = useState(false);
  const setActiveTool = useSceneStore((st) => st.setActiveTool);
  // The source PDF's own labels, so a row names the sheet the way the Pages
  // panel does rather than showing a raw index.
  const pageLabels = activeDocId ? docRegistry.get(activeDocId)?.pageLabels ?? null : null;

  const pages = useMemo(
    () => (showAllPages ? model.map((_, i) => i) : [currentPage]),
    [showAllPages, model, currentPage],
  );
  const pagesKey = pages.join(",");

  useEffect(() => {
    if (!activeDocId) { setFields(null); return; }
    const rt = docRegistry.get(activeDocId);
    if (!rt) { setFields(null); return; }
    let cancelled = false;
    setBusy(true);
    (async () => {
      // ⚠ The scan lives in `engine/forms/formScan` so the conductor's
      // `form.listFields` cannot read different fields from this panel.
      const out = await scanFormFields(activeDocId, pages);
      if (!cancelled) { setFields(out); setBusy(false); }
    })();
    return () => { cancelled = true; };
  }, [activeDocId, pagesKey, reloadKey]);

  /**
   * Rewrite the document's bytes and re-read, the way attachments and Flatten
   * do. ⚠ The renderer must reload and the page caches drop, or a deleted
   * field's widget keeps being drawn from the stale raster.
   */
  const applyBytes = async (next: Uint8Array) => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    const bytes = next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer;
    // ⚠ ONE refresh path: this emits `document:bytesChanged` and the
    // subscription above bumps `reloadKey`. See File Properties for why the
    // panel no longer refreshes itself as well.
    await replaceDocumentBytes(activeDocId, bytes);
  };

  /**
   * §587-599 — the outcome of a drag.
   *
   * ⚠⚠ **The WRITE moved to `engine/forms/fieldPlacement.ts`, and that is not
   * tidying.** The Signatures panel places a signature field too, and while
   * both panels subscribed to `forms:fieldPicked` themselves, one drag with
   * both open wrote TWO fields. There is now one armed type and one subscriber;
   * this panel only reports what happened.
   */
  useEffect(() => {
    const off = bus.on("forms:fieldPlaced", (e) => {
      if (e.docId !== activeDocId) return;
      setBusy(false);
      // ⚠ The §H6 signed-document refusal arrives here. Shown, never swallowed.
      setNote(e.error ?? `Added ${e.name}. Save the document to keep it.`);
    });
    return off;
  }, [activeDocId]);

  const removeField = async (f: FormField) => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    // Rewrites the document's bytes rather than the scene, so the command stack
    // cannot undo it.
    if (!(await confirmAction({
      message: `Delete the form field “${f.name || "(unnamed)"}”?`,
      confirmLabel: "Delete",
    }))) return;
    setBusy(true);
    try {
      await applyBytes(await deleteFormField(rt.pdfBytes.slice(0), f.name));
      setNote(`Deleted ${f.name}.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /**
   * §1688 — write one or more properties of a field.
   *
   * ⚠⚠ Sends ONLY the keys that changed. `setFieldProperties` treats an absent
   * key as "leave alone", so a partial patch is the whole safety property: a
   * dialog that posted its full state would wipe settings the user never
   * touched, on every edit.
   */
  const applyProps = async (f: FormField, props: FieldProperties, what: string) => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    setBusy(true);
    try {
      await applyBytes(await setFieldProperties(rt.pdfBytes.slice(0), f.name, props));
      setNote(`${what} on ${f.name}. Save the document to keep it.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const applyValue = async (f: FormField, value: string) => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    setBusy(true);
    try {
      const res = await setFieldValues(rt.pdfBytes.slice(0), { [f.name]: value });
      if (res.skipped.length) {
        setNote(res.skipped[0].reason);
        return;
      }
      await applyBytes(res.bytes);
      setNote(`Updated ${f.name}. Save the document to keep it.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const renameField = async (f: FormField, nextName: string) => {
    const trimmed = nextName.trim();
    if (!activeDocId || !trimmed || trimmed === f.name) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    setBusy(true);
    try {
      await applyBytes(await renameFormField(rt.pdfBytes.slice(0), f.name, trimmed));
      setNote(`Renamed “${f.name}” to “${trimmed}”. Save the document to keep it.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const moveResizeSelected = async (
    f: FormField,
    patch: Partial<{ x: number; y: number; width: number; height: number }>,
  ) => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    const next = {
      x: patch.x ?? f.x,
      y: patch.y ?? f.y,
      width: patch.width ?? f.width,
      height: patch.height ?? f.height,
    };
    if (next.width <= 1 || next.height <= 1) {
      setNote("Field width and height must be greater than 1 pt.");
      return;
    }
    const hasModel = usePageModelStore.getState().countOf(activeDocId) > 0;
    const entry = hasModel ? resolvePageEntry(activeDocId, f.page) : undefined;
    if (hasModel && (!entry || entry.blank || entry.source !== SELF_SOURCE)) {
      setNote("Cannot move or resize fields on an unsaved inserted/blank page — save first.");
      return;
    }
    setBusy(true);
    try {
      await applyBytes(
        await moveResizeFormField(rt.pdfBytes.slice(0), f.name, {
          page: entry?.sourceIndex ?? f.page,
          ...next,
          widgetIndex: f.widgetIndex,
        }),
      );
      setNote(`Updated geometry for ${f.name}. Save the document to keep it.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** Always scan every logical page for document-wide Form Data commands (Import / Merge / Migrate / Reset). */
  const allDocFields = async (): Promise<FormField[]> => {
    if (!activeDocId) return [];
    if (showAllPages && fields) return fields;
    return await scanFormFields(
      activeDocId,
      model.map((_, i) => i),
    );
  };

  const shown = useMemo(() => {
    let list = fields ?? [];
    const q = filter.trim().toLowerCase();
    if (q) list = list.filter((f) => f.name.toLowerCase().includes(q) || f.value.toLowerCase().includes(q));
    if (order === "row") return orderByRow(list);
    if (order === "column") return orderByColumn(list);
    return list;
  }, [fields, filter, order]);

  /** §1688 — selecting a field jumps to it on the sheet. */
  const goTo = (f: FormField) => {
    if (!activeDocId) return;
    setSelected(f.id);
    revealOnPage({
      docId: activeDocId,
      page: f.page,
      rect: { minX: f.x, minY: f.y, maxX: f.x + f.width, maxY: f.y + f.height },
      mode: "center",
    });
  };

  /**
   * The row menu.
   *
   * ⚠ Delete carries `formsDenied` — the document's own permission bits — as its
   * disabled REASON, the same way the row's ✕ does. A menu item that silently
   * did nothing on a permission-restricted PDF would look like a bug in the
   * panel rather than a restriction in the file.
   */
  /**
   * §1682 Add Field — arm placement for the type the toolbar's select is showing,
   * then switch to the placement tool. Named so the toolbar button and the
   * background menu are one definition rather than two identical inline arrows.
   */
  const placeField = () => {
    if (!activeDocId) return;
    setNote("Drag a rectangle on the sheet to place the field.");
    armFieldPlacement(activeDocId, addType);
    setActiveTool("formfield");
  };

  const rowMenuItems = (f: FormField): ContextMenuItem[] => [
    { label: "Go to field", onClick: () => goTo(f) },
    {
      label: "Delete field",
      separatorBefore: true,
      onClick: () => void removeField(f),
      disabled: busy || !!formsDenied,
    },
    {
      label: `Place a new ${TYPE_LABEL[addType]}`,
      separatorBefore: true,
      onClick: placeField,
      disabled: busy || !!formsDenied || !activeDocId,
    },
  ];

  const TYPE_LABEL: Record<FormField["type"], string> = {
    text: "Text Box",
    checkbox: "Check Box",
    radio: "Radio Button",
    button: "Button",
    dropdown: "Dropdown",
    listbox: "List Box",
    signature: "Digital Signature",
  };

/**
   * The BACKGROUND menu — and on a PDF with no AcroForm this panel is nothing
   * BUT background.
   *
   * ⚠ The label names the type the toolbar's select is showing, exactly as the
   * row menu's own "Place a new …" does. A bare "Add Field" would leave the
   * drafter to guess which of eight types they were about to place.
   *
   * ⚠ Auto Create is carried DISABLED with the toolbar's sentence, for the same
   * reason Redaction's Apply is: a background menu that silently drops the
   * unbuilt half stops matching the toolbar it is meant to mirror.
   */
  /**
   * §603 — write the listed fields out.
   *
   * ⚠ The document's NAME seeds the filename, so a set of exports from several
   * drawings do not all land as `form-data.csv` in one folder.
   */
  const exportData = async (fmt: FormExportFormat) => {
    const doc = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
    const stem = (doc?.name ?? "form").replace(/\.pdf$/i, "");
    await saveTextViaPicker(
      `${stem}-form-data.${fmt}`,
      fmt,
      formExportText(shown, fmt),
      FORM_EXPORT_MIME[fmt],
    );
  };

  /**
   * §601 **Import Data** — read an FDF and apply its values.
   *
   * ⚠⚠ Every outcome is REPORTED, never swallowed: names the document does not
   * have (the user picked a file for another form — one count, not thirty
   * separate skips), values `setFieldValues` refused, and the §H6 signed
   * refusal. A form fill that quietly skipped a field looks exactly like one
   * that worked, which is `setFieldValues`' own note.
   */
  const importFdf = async () => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    const text = await pickTextFile(".fdf,application/vnd.fdf");
    if (text == null) return;
    const parsed = parseFdf(text);
    if (parsed.length === 0) {
      setNote("That file carries no form data — §601 reads an FDF.");
      return;
    }
    const docFields = await allDocFields();
    if (docFields.length === 0) {
      setNote("This document has no form fields to fill.");
      return;
    }
    const { values, unknown } = fdfToFieldValues(parsed, docFields);
    if (Object.keys(values).length === 0) {
      setNote(`None of the ${parsed.length} field(s) in that FDF are in this document.`);
      return;
    }
    setBusy(true);
    try {
      const res = await setFieldValues(rt.pdfBytes.slice(0), values);
      await applyBytes(res.bytes);
      const parts = [`Imported ${res.applied.length} value(s).`];
      if (unknown.length) parts.push(`${unknown.length} not in this document.`);
      if (res.skipped.length) parts.push(`${res.skipped.length} refused: ${res.skipped[0].reason}`);
      setNote(`${parts.join(" ")} Save the document to keep it.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** §603 — the FDF output. ⚠ Needs the FIELD LIST, not the rows, because a
   *  checkbox's value is a NAME and only the type says which fields those are. */
  const exportFdf = async () => {
    const doc = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
    const name = doc?.name ?? "form.pdf";
    await saveTextViaPicker(
      `${name.replace(/\.pdf$/i, "")}-form-data.fdf`,
      "fdf",
      formFdf(shown, name),
      "application/vnd.fdf",
    );
  };

  /**
   * §611 Reset.
   *
   * ⚠⚠ Behind a confirm, and the confirm's WORDING comes from `formReset.ts`
   * so it can be tested: it counts the fields, names how many are read-only —
   * the ones a user cannot retype — and says the thing that is true and matters
   * most, that this rewrites the document and **cannot be undone**.
   */
  const resetForm = async () => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    const docFields = await allDocFields();
    const plan = resetPlan(docFields);
    if (plan.clear.length === 0) {
      setNote("Nothing to clear — this document has no resettable fields.");
      return;
    }
    if (!(await confirmAction({
      message: resetConfirmMessage(plan),
      confirmLabel: "Clear",
    }))) return;
    setBusy(true);
    try {
      const res = await resetFormFields(rt.pdfBytes.slice(0));
      await applyBytes(res.bytes);
      const parts = [`Cleared ${res.reset.length} field(s).`];
      // ⚠ Restoring a default is NOT the same as clearing, so it is reported
      // rather than folded into the count — otherwise a field that came back
      // holding text reads as a Reset that did not work.
      if (res.toDefault.length) {
        parts.push(`${res.toDefault.length} returned to their default value.`);
      }
      if (res.skipped.length) parts.push(`${res.skipped.length} refused: ${res.skipped[0].reason}`);
      setNote(`${parts.join(" ")} Save the document to keep it.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /**
   * §607 Migrate Typewritten Text.
   *
   * ⚠⚠ The VALUES go through `setFieldValues` (which rewrites the bytes and is
   * not undoable) and the MARKUP REMOVAL goes through the conductor (which is).
   * Two different mechanisms, so the confirm says plainly that it cannot be
   * undone — the weaker of the two guarantees is the one that matters.
   */
  const migrateTypewritten = async () => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    const scene = useSceneStore.getState().scenes[activeDocId];
    const docFields = await allDocFields();
    if (docFields.length === 0) {
      setNote("This document has no form fields to migrate into.");
      return;
    }
    const plan = planMigration(scene?.markups ?? [], docFields);
    if (plan.migrate.length === 0) {
      setNote(
        plan.skipped.length
          ? `Nothing to migrate: ${plan.skipped[0].reason}.`
          : "No Typewriter markups are sitting on a form field.",
      );
      return;
    }
    if (!(await confirmAction({
      message: migrationConfirmMessage(plan),
      confirmLabel: "Migrate",
    }))) return;
    setBusy(true);
    try {
      const res = await setFieldValues(rt.pdfBytes.slice(0), migrationValues(plan));
      await applyBytes(res.bytes);
      // ⚠ Only the markups whose value actually LANDED are removed. Deleting one
      // whose field was refused would destroy the text with nothing to show for
      // it — the single worst outcome this feature has available.
      const landed = new Set(res.applied);
      const remove = plan.migrate.filter((p) => landed.has(p.fieldName)).map((p) => p.markupId);
      let removed = 0;
      if (remove.length) {
        /**
         * ⚠⚠ `conductor.dispatch` NEVER THROWS — it returns a `DispatchResult`.
         * Ignoring it would leave the values written and the markups still on
         * the sheet, showing every migrated value TWICE, while the note said the
         * migration succeeded. (The same mistake a `try/catch` around a dispatch
         * made in `PageSetupDialog`.)
         */
        const r = await conductor.dispatch("markup.delete", { docId: activeDocId, ids: remove });
        if (r.ok) removed = remove.length;
        else setNote(`Values written, but the markups could not be removed: ${r.error}`);
      }
      const parts = [`Migrated ${res.applied.length} markup(s) into form fields.`];
      if (removed !== remove.length) {
        parts.push(`⚠ ${remove.length - removed} markup(s) are still on the sheet.`);
      }
      if (plan.skipped.length) parts.push(`${plan.skipped.length} left alone.`);
      if (res.skipped.length) parts.push(`${res.skipped.length} refused: ${res.skipped[0].reason}`);
      setNote(`${parts.join(" ")} Save the document to keep it.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /**
   * §605 Merge Data.
   *
   * ⚠ The source PDF is READ ONLY and never enters the registry — it is a file
   * the user pointed at, not a document they opened, so `formScan` cannot see
   * it and `readFormValues` reads the bytes directly.
   */
  const mergeData = async () => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    const src = await pickBinaryFile("application/pdf,.pdf");
    if (!src) return;
    setBusy(true);
    try {
      const source = await readFormValues(src);
      if (source.length === 0) {
        setNote("That PDF has no form fields to take data from.");
        return;
      }
      const docFields = await allDocFields();
      if (docFields.length === 0) {
        setNote("This document has no form fields to merge into.");
        return;
      }
      const plan = mergePlan(source, docFields);
      if (Object.keys(plan.values).length === 0) {
        setNote(
          `Nothing to merge: ${plan.unknown.length} field(s) are not in this document, ` +
            `${plan.empty.length} are empty there.`,
        );
        return;
      }
      // ⚠ setBusy is released around the confirm so the dialog is not shown
      // over a panel that looks frozen.
      setBusy(false);
      if (!(await confirmAction({
        message: mergeConfirmMessage(plan),
        confirmLabel: "Merge",
      }))) return;
      setBusy(true);
      const res = await setFieldValues(rt.pdfBytes.slice(0), plan.values);
      await applyBytes(res.bytes);
      const parts = [`Merged ${res.applied.length} value(s).`];
      if (plan.overwrites.length) parts.push(`${plan.overwrites.length} replaced.`);
      if (plan.unknown.length) parts.push(`${plan.unknown.length} not in this document.`);
      if (res.skipped.length) parts.push(`${res.skipped.length} refused: ${res.skipped[0].reason}`);
      setNote(`${parts.join(" ")} Save the document to keep it.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    uiItem(
      `Place a new ${TYPE_LABEL[addType]}`,
      "`placeField` ARMS placement — the panel's note, `armFieldPlacement`, then the " +
        "tool — and `form.addField` takes a rectangle it does not have yet. The " +
        "conductor action is the scriptable form; this is the interactive one.",
      placeField,
      {
        disabled: !activeDocId || busy || !!formsDenied,
        title: formsDenied ?? "Pick a type in the toolbar, then drag a rectangle on the sheet",
      },
    ),
    /**
     * §603 **Export Data** — CSV and XML.
     *
     * ⚠⚠ There is no matching IMPORT here, and that is §601, not an omission:
     * Import Data reads *"an existing **FDF** file"*, so CSV and XML are
     * REPORTS. `formExport.ts`'s header records the two decisions that follow
     * from it — 1-based pages, and neutralised spreadsheet formulas.
     *
     * ⚠ Exports what the panel is SHOWING (`shown`), not every field in the
     * document: the panel has a page filter, and exporting past it would
     * silently hand back more than the user is looking at.
     */
    ...FORM_EXPORT_FORMATS.map((fmt): ContextMenuItem =>
      uiItem(
        `Export Data (${fmt.toUpperCase()})…`,
        "§603 Export Data. CSV and XML are reports — §601 imports FDF, so nothing " +
          "reads these back, which is why pages are 1-based and formula-leading " +
          "values are neutralised for spreadsheets.",
        () => void exportData(fmt),
        {
          separatorBefore: fmt === FORM_EXPORT_FORMATS[0],
          disabled: !activeDocId || busy || shown.length === 0,
          title:
            shown.length === 0
              ? "No form fields on the pages this panel is showing"
              : `Write the ${shown.length} listed field(s) to a ${fmt.toUpperCase()} file`,
        },
      ),
    ),
    uiItem(
      "Export Data (FDF)…",
      "§603's FDF output. ⚠ Unlike CSV and XML this format HAS a reader — §601 " +
        "imports it — so it carries checkbox values as NAMES and round-trips.",
      () => void exportFdf(),
      {
        disabled: !activeDocId || busy || shown.length === 0,
        title:
          shown.length === 0
            ? "No form fields on the pages this panel is showing"
            : "Write the listed field(s) to an FDF file",
      },
    ),
    uiItem(
      "Import Data (FDF)…",
      "§601 Import Data. Reads an FDF and applies its values through " +
        "`setFieldValues`, which refuses outright on a signed document (§H6).",
      () => void importFdf(),
      {
        disabled: !activeDocId || busy || !!formsDenied,
        title: formsDenied ?? "Read an FDF and fill this form from it",
      },
    ),
    uiItem(
      "Reset",
      "§611 Reset. ⚠ Restores each field's /DV where the author set one and " +
        "clears it where they did not — PDF's own ResetForm semantics; see " +
        "`engine/forms/formReset.ts` for why that beats blanking.",
      () => void resetForm(),
      {
        separatorBefore: true,
        disabled: !activeDocId || busy || !!formsDenied,
        title: formsDenied ?? "Clear every form field in the document",
      },
    ),
    uiItem(
      "Merge Data…",
      "§605 Merge Data. Reads another PDF's form values and writes the ones this " +
        "document also has. ⚠ Unlike §601 and §607 this OVERWRITES — the user " +
        "pointed at another copy of the same form — so the confirm counts it.",
      () => void mergeData(),
      {
        disabled: !activeDocId || busy || !!formsDenied,
        title: formsDenied ?? "Take form values from another PDF",
      },
    ),
    uiItem(
      "Migrate Typewritten Text",
      "§607. Moves the text of Typewriter markups ON TOP OF a form field into " +
        "that field. ⚠ 'Above' means overlapping, not higher up the page — the " +
        "vertical reading would copy each field's printed LABEL into it.",
      () => void migrateTypewritten(),
      {
        disabled: !activeDocId || busy || !!formsDenied,
        title: formsDenied ?? "Move Typewriter text into the fields it covers",
      },
    ),
    {
      label: "Auto Create",
      separatorBefore: true,
      disabled: true,
      onClick: () => {},
      title: "Auto Create builds fields from the page's content — a detection problem, not a placement one",
    },
  ];

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title">Forms</span>
        {/* Widgets vs FIELDS: a radio group is several widgets and one question,
            and the count a user filling the form recognises is the question. */}
        <span className="pnl-count">
          {shown.length}
          {distinctFieldNames(shown) !== shown.length ? ` · ${distinctFieldNames(shown)}` : ""}
        </span>
      </div>

      <div className="pnl-toolbar">
        {/* §1682 — the placement toolbar. Every button is disabled with its
            reason: these WRITE an AcroForm, which export and the XFDF field half
            must agree about. Listed rather than hidden so the gap is visible. */}
        {/* ⚠ `pnl-inp` — a bare <select> in a panel has NO styling: `tokens.css`
            reaches controls only through explicit selectors, and `.pnl-toolbar
            select` does not exist. It rendered light-on-dark. The same class
            the panel inputs use covers a select too, so this needs no CSS —
            which matters, because `tokens.css` is shared byte-for-byte with
            `amalgative_draft` and a new rule would mean a second commit there. */}
        <select
          className="pnl-inp"
          value={addType}
          aria-label="Field type"
          onChange={(e) => setAddType(e.target.value as FormField["type"])}
        >
          {(Object.keys(TYPE_LABEL) as FormField["type"][]).map((t) => (
            <option key={t} value={t}>{TYPE_LABEL[t]}</option>
          ))}
        </select>
        <button
          className="tool"
          disabled={!activeDocId || busy || !!formsDenied}
          /* ⚠ §H7.2: greyed WITH A STATED REASON, never a silent no-op. The
             title is the same sentence the engine's refusal carries, so the
             tooltip and the error can never tell the user different stories. */
          title={formsDenied ?? "Pick a type, then drag a rectangle on the sheet"}
          onClick={placeField}
        >
          Add Field
        </button>
        <div className="pnl-menu-wrap">
          <button
            className="tool"
            disabled={!activeDocId || busy}
            title={activeDocId ? "Import, export, merge, migrate, or clear form data" : "Open a document first"}
            onClick={() => setDataMenuOpen((v) => !v)}
          >
            Data ▾
          </button>
          {dataMenuOpen && (
            <div className="pnl-menu" role="menu">
              {FORM_EXPORT_FORMATS.map((fmt) => (
                <button
                  key={fmt}
                  className="menu-item"
                  role="menuitem"
                  disabled={!shown.length}
                  title={shown.length ? `Export listed fields as ${fmt.toUpperCase()}` : "No form fields on shown pages"}
                  onClick={() => {
                    setDataMenuOpen(false);
                    void exportData(fmt);
                  }}
                >
                  Export Data ({fmt.toUpperCase()})…
                </button>
              ))}
              <button
                className="menu-item"
                role="menuitem"
                disabled={!shown.length}
                title={shown.length ? "Export listed fields as FDF" : "No form fields on shown pages"}
                onClick={() => {
                  setDataMenuOpen(false);
                  void exportFdf();
                }}
              >
                Export Data (FDF)…
              </button>
              <button
                className="menu-item"
                role="menuitem"
                disabled={!!formsDenied}
                title={formsDenied ?? "Read an FDF and fill this form from it"}
                onClick={() => {
                  setDataMenuOpen(false);
                  void importFdf();
                }}
              >
                Import Data (FDF)…
              </button>
              <button
                className="menu-item"
                role="menuitem"
                disabled={!!formsDenied}
                title={formsDenied ?? "Take form values from another PDF"}
                onClick={() => {
                  setDataMenuOpen(false);
                  void mergeData();
                }}
              >
                Merge Data…
              </button>
              <button
                className="menu-item"
                role="menuitem"
                disabled={!!formsDenied}
                title={formsDenied ?? "Move Typewriter text into the fields it covers"}
                onClick={() => {
                  setDataMenuOpen(false);
                  void migrateTypewritten();
                }}
              >
                Migrate Typewritten Text
              </button>
              <button
                className="menu-item"
                role="menuitem"
                disabled={!!formsDenied}
                title={formsDenied ?? "Clear every form field in the document"}
                onClick={() => {
                  setDataMenuOpen(false);
                  void resetForm();
                }}
              >
                Reset Form…
              </button>
            </div>
          )}
        </div>
        <button className="tool" disabled title="Auto Create builds fields from the page's content — a detection problem, not a placement one">
          Auto Create
        </button>
      </div>

      <div className="pnl-toolbar">
        <label className="pnl-check" title="List fields on every page, not just this one">
          <input type="checkbox" checked={showAllPages} onChange={(e) => setShowAllPages(e.target.checked)} />
          Show All Pages
        </label>
        <label className="pnl-check" title="Highlight fillable form fields on the sheet">
          <input type="checkbox" checked={highlightFields} onChange={(e) => setHighlightFields(e.target.checked)} />
          Highlight
        </label>
        <label className="pnl-check" title="Select, drag, and resize form fields directly on the sheet">
          <input type="checkbox" checked={editFieldsMode} onChange={(e) => setEditFieldsMode(e.target.checked)} />
          Edit Fields
        </label>
        <label className="pnl-check" title="The list order IS the tab order">
          Order Tabs
          <select className="pnl-inp" value={order} onChange={(e) => setOrder(e.target.value as typeof order)}>
            <option value="unspecified">Unspecified</option>
            <option value="row">By Row</option>
            <option value="column">By Column</option>
          </select>
        </label>
      </div>

      <div className="pnl-toolbar">
        <input
          className="pnl-search-input"
          placeholder="Filter fields…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {!activeDocId ? (
          <p className="pnl-note">Open a PDF to see its form fields.</p>
        ) : busy && fields === null ? (
          <p className="pnl-note">Reading form fields…</p>
        ) : !shown.length ? (
          <p className="pnl-note">
            {filter.trim()
              ? "No form fields match that filter."
              : showAllPages
                ? "This PDF has no interactive form fields."
                : "No form fields on this page. Try Show All Pages."}
          </p>
        ) : (
          <ul className="pnl-flags" role="list">
            {shown.map((f, i) => (
              <li key={f.id}>
                <button
                  className={`pnl-flag-row${selected === f.id ? " sel" : ""}`}
                  onClick={() => goTo(f)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelected(f.id);
                    setMenu({ x: e.clientX, y: e.clientY, field: f });
                  }}
                  title={`${TYPE_LABEL[f.type]}${f.value ? ` · ${f.value}` : ""} · p. ${resolvePageLabel(activeDocId, f.page, pageLabels)}`}
                >
                  <span className="pnl-num">{i + 1}</span>
                  <span className="pnl-flag-label">{f.name || "(unnamed)"}</span>
                  {f.required && <span className="pnl-search-src" title="Required">req</span>}
                  {f.readOnly && <span className="pnl-search-src" title="Read-only">ro</span>}
                  {/* A field flagged hidden is exactly what someone opens this
                      panel to find, so it is listed and marked, not filtered out. */}
                  {f.hidden && <span className="pnl-search-src" title="Hidden on the sheet">hidden</span>}
                  <span className="pnl-flag-page">
                    {TYPE_LABEL[f.type]}
                    {showAllPages ? ` · p. ${resolvePageLabel(activeDocId, f.page, pageLabels)}` : ""}
                  </span>
                </button>
                <button
                  className="tool"
                  disabled={busy || !!formsDenied}
                  title={formsDenied ?? "Delete this field and its widget"}
                  onClick={() => void removeField(f)}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        {!!shown.length && order !== "unspecified" && (
          <p className="pnl-note">
            Tab order is a VIEW of this list — it is not written back to the PDF yet.
          </p>
        )}
        {/* §1688 — properties of the SELECTED field.
            ⚠ Rendered from `shown`, so it disappears when the field is filtered
            away rather than editing something off-screen. */}
        {(() => {
          const f = shown.find((x) => x.id === selected);
          if (!f) return null;
          const isText = f.type === "text";
          const isChoice = f.type === "dropdown" || f.type === "listbox";
          const isRadio = f.type === "radio";
          const isCheckbox = f.type === "checkbox";
          const isSig = f.type === "signature";
          const isButton = f.type === "button";
          const dis = busy || !!formsDenied;
          const disReason = formsDenied ?? "Field updates are in progress";
          const radioOpts = isRadio
            ? [...new Set((fields ?? []).filter((x) => x.name === f.name).map((x) => x.buttonValue).filter((v): v is string => !!v))]
            : [];
          const radioCurrent = isRadio
            ? ((fields ?? []).find((x) => x.name === f.name && x.value)?.value ?? f.value)
            : f.value;
          const fmtPt = (n: number) => Number(n.toFixed(1));
          return (
            <div className="pnl-section">
              <h4>Properties — {f.name || "(unnamed)"}</h4>

              {!isSig && !isButton && isCheckbox ? (
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    checked={/^(true|yes|on|1|checked)$/i.test(f.value.trim())}
                    disabled={dis}
                    title={dis ? disReason : "Toggle checkbox value"}
                    onChange={(e) => void applyValue(f, e.target.checked ? "true" : "false")}
                  />
                  Value: {/^(true|yes|on|1|checked)$/i.test(f.value.trim()) ? "Checked" : "Unchecked"}
                </label>
              ) : !isSig && !isButton ? (
                <label className="pnl-ctl">
                  Value
                  {isRadio ? (
                    <select
                      key={`${f.id}-rad-${radioCurrent}`}
                      className="pnl-inp"
                      value={radioCurrent}
                      disabled={dis || radioOpts.length === 0}
                      title={dis ? disReason : radioOpts.length === 0 ? "No radio option names found" : "Pick selected radio option"}
                      onChange={(e) => void applyValue(f, e.target.value)}
                    >
                      <option value="">(cleared)</option>
                      {radioOpts.map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                      {radioCurrent && !radioOpts.includes(radioCurrent) && (
                        <option value={radioCurrent}>{radioCurrent}</option>
                      )}
                    </select>
                  ) : isChoice ? (
                    <select
                      key={`${f.id}-ch-${f.value}`}
                      className="pnl-inp"
                      value={f.value}
                      disabled={dis || !(f.options?.length)}
                      title={dis ? disReason : !(f.options?.length) ? "Add options below first" : "Pick selected option"}
                      onChange={(e) => void applyValue(f, e.target.value)}
                    >
                      <option value="">(cleared)</option>
                      {(f.options ?? []).map((opt) => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                      {f.value && !(f.options ?? []).includes(f.value) && (
                        <option value={f.value}>{f.value}</option>
                      )}
                    </select>
                  ) : f.multiline ? (
                    <textarea
                      key={`${f.id}-val-${f.value}`}
                      rows={3}
                      className="pnl-inp"
                      defaultValue={f.value}
                      disabled={dis}
                      title={dis ? disReason : "Edit field value"}
                      onBlur={(e) => {
                        if (e.target.value !== f.value) void applyValue(f, e.target.value);
                      }}
                    />
                  ) : (
                    <input
                      key={`${f.id}-val-${f.value}`}
                      className="pnl-inp"
                      type={f.password ? "password" : "text"}
                      defaultValue={f.value}
                      disabled={dis}
                      title={dis ? disReason : "Edit field value (Enter or blur to apply)"}
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                      onBlur={(e) => {
                        if (e.target.value !== f.value) void applyValue(f, e.target.value);
                      }}
                    />
                  )}
                </label>
              ) : null}

              <label className="pnl-ctl">
                Field name
                <input
                  key={`${f.id}-name-${f.name}`}
                  className="pnl-inp"
                  defaultValue={f.name}
                  disabled={dis || !f.name}
                  title={dis ? disReason : !f.name ? "Unnamed fields cannot be renamed" : "Rename this field (Enter or blur)"}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  onBlur={(e) => {
                    if (e.target.value.trim() && e.target.value.trim() !== f.name) {
                      void renameField(f, e.target.value);
                    }
                  }}
                />
              </label>

              {isRadio && (
                <div>
                  <button
                    className="tool"
                    disabled={dis || !f.name}
                    title={dis ? disReason : "Drag another button for this radio group on the sheet"}
                    onClick={() => {
                      if (!activeDocId || !f.name) return;
                      setNote(`Drag a rectangle on the sheet to add an option to ${f.name}.`);
                      armRadioOptionPlacement(activeDocId, f.name);
                      setActiveTool("formfield");
                    }}
                  >
                    + Add Radio Option
                  </button>
                </div>
              )}

              <label className="pnl-check">
                <input type="checkbox" checked={f.readOnly} disabled={dis}
                  title={dis ? disReason : "Disallow typing or picking a new value"}
                  onChange={(e) => void applyProps(f, { readOnly: e.target.checked }, "Read-only set")} />
                Read-only
              </label>
              <label className="pnl-check">
                <input type="checkbox" checked={f.required} disabled={dis}
                  title={dis ? disReason : "Mark field as required before submission"}
                  onChange={(e) => void applyProps(f, { required: e.target.checked }, "Required set")} />
                Required
              </label>
              <label className="pnl-check">
                <input type="checkbox" checked={f.hidden} disabled={dis}
                  title={dis ? disReason : "Hide widget on screen and print"}
                  onChange={(e) => void applyProps(f, { hidden: e.target.checked }, "Visibility set")} />
                Hidden
              </label>
              {isText && (
                <>
                  <label className="pnl-check">
                    <input type="checkbox" checked={!!f.multiline} disabled={dis}
                      title={dis ? disReason : "Allow multiple lines of text"}
                      onChange={(e) => void applyProps(f, { multiline: e.target.checked }, "Multiline set")} />
                    Multiline
                  </label>
                  <label className="pnl-check">
                    <input type="checkbox" checked={!!f.password} disabled={dis}
                      title={dis ? disReason : "Mask entered characters as password"}
                      onChange={(e) => void applyProps(f, { password: e.target.checked }, "Password set")} />
                    Password
                  </label>
                  <label className="pnl-check">
                    <input type="checkbox" checked={!!f.comb} disabled={dis}
                      title={dis ? disReason : "Split text into fixed character boxes (requires Max length)"}
                      onChange={(e) => void applyProps(f, { comb: e.target.checked }, "Comb set")} />
                    Comb
                  </label>
                  <label className="pnl-ctl">
                    Max length
                    <input
                      key={`${f.id}-maxlen-${f.maxLength ?? ""}`}
                      className="pnl-inp pnl-num"
                      type="number"
                      min={0}
                      defaultValue={f.maxLength != null ? String(f.maxLength) : ""}
                      disabled={dis}
                      title={dis ? disReason : "Maximum characters allowed (blank removes limit)"}
                      placeholder="none"
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                      onBlur={(e) => {
                        const raw = e.target.value.trim();
                        const next = raw === "" ? null : Math.max(0, Math.floor(Number(raw)));
                        const cur = f.maxLength ?? null;
                        if (next !== cur) {
                          void applyProps(f, { maxLength: next }, "Max length set");
                        }
                      }}
                    />
                  </label>
                </>
              )}
              {f.type === "listbox" && (
                <label className="pnl-check">
                  <input type="checkbox" checked={!!f.multiSelect} disabled={dis}
                    title={dis ? disReason : "Allow selecting multiple list items"}
                    onChange={(e) => void applyProps(f, { multiSelect: e.target.checked }, "Multi-select set")} />
                  Multi-select
                </label>
              )}
              {!isSig && !isButton && (
                <label className="pnl-ctl">
                  Default value
                  <input
                    key={`${f.id}-dv-${f.defaultValue ?? ""}`}
                    className="pnl-inp"
                    defaultValue={f.defaultValue ?? ""}
                    disabled={dis}
                    title={dis ? disReason : "Default value restored on Reset"}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    onBlur={(e) => {
                      const raw = e.target.value.trim();
                      const next = raw === "" ? null : raw;
                      const cur = f.defaultValue ?? null;
                      if (next !== cur) {
                        void applyProps(f, { defaultValue: next }, "Default value set");
                      }
                    }}
                  />
                </label>
              )}
              {isChoice && (
                <label className="pnl-ctl">
                  Options (one per line)
                  <textarea
                    key={`${f.id}-opts-${(f.options ?? []).join("\n")}`}
                    rows={4}
                    className="pnl-inp"
                    defaultValue={(f.options ?? []).join("\n")}
                    disabled={dis}
                    title={dis ? disReason : "Options shown in the list (one per line)"}
                    onBlur={(e) => {
                      const opts = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean);
                      if (JSON.stringify(opts) !== JSON.stringify(f.options ?? [])) {
                        void applyProps(f, { options: opts }, "Options set");
                      }
                    }}
                  />
                </label>
              )}

              <div className="pnl-subhead">Position &amp; Size (pt)</div>
              <label className="pnl-field">
                <span>X</span>
                <input
                  key={`${f.id}-x-${fmtPt(f.x)}`}
                  className="pnl-inp pnl-num"
                  type="number"
                  step={1}
                  defaultValue={fmtPt(f.x)}
                  disabled={dis || !f.name}
                  title={dis ? disReason : "Horizontal offset from left crop edge (pt)"}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && Math.abs(v - fmtPt(f.x)) > 0.05) {
                      void moveResizeSelected(f, { x: v });
                    }
                  }}
                />
              </label>
              <label className="pnl-field">
                <span>Y</span>
                <input
                  key={`${f.id}-y-${fmtPt(f.y)}`}
                  className="pnl-inp pnl-num"
                  type="number"
                  step={1}
                  defaultValue={fmtPt(f.y)}
                  disabled={dis || !f.name}
                  title={dis ? disReason : "Vertical offset from bottom crop edge (pt)"}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && Math.abs(v - fmtPt(f.y)) > 0.05) {
                      void moveResizeSelected(f, { y: v });
                    }
                  }}
                />
              </label>
              <label className="pnl-field">
                <span>Width</span>
                <input
                  key={`${f.id}-w-${fmtPt(f.width)}`}
                  className="pnl-inp pnl-num"
                  type="number"
                  min={2}
                  step={1}
                  defaultValue={fmtPt(f.width)}
                  disabled={dis || !f.name}
                  title={dis ? disReason : "Field width (pt)"}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && Math.abs(v - fmtPt(f.width)) > 0.05) {
                      void moveResizeSelected(f, { width: v });
                    }
                  }}
                />
              </label>
              <label className="pnl-field">
                <span>Height</span>
                <input
                  key={`${f.id}-h-${fmtPt(f.height)}`}
                  className="pnl-inp pnl-num"
                  type="number"
                  min={2}
                  step={1}
                  defaultValue={fmtPt(f.height)}
                  disabled={dis || !f.name}
                  title={dis ? disReason : "Field height (pt)"}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && Math.abs(v - fmtPt(f.height)) > 0.05) {
                      void moveResizeSelected(f, { height: v });
                    }
                  }}
                />
              </label>

              {/* ⚠⚠ Stated, not hidden — this panel's own convention. */}
              <p className="pnl-note">
                Formatting, validation and calculation scripts are not offered:
                they are PDF JavaScript, which needs the interpreter this app does not
                have. Writing one it cannot run would make the field behave differently
                here and in any viewer that does run them. Border and background
                appearance are not offered either.
              </p>
            </div>
          );
        })()}
        {/* ⚠ The tooltip alone is not enough: a user who never hovers sees only
            dead buttons. The reason is stated in the panel as well. */}
        {formsDenied && <p className="pnl-note err">{formsDenied}</p>}
        {note && <p className="pnl-note" onClick={() => setNote(null)}>{note}</p>}
      </div>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={rowMenuItems(menu.field)} onClose={() => setMenu(null)} />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
