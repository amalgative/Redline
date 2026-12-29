import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "../common/Select";
import { PanelTitle } from "./PanelTitle";
import { useT } from "../useT";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { computeVirtualWindow } from "../../engine/ui/virtualWindow";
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
import { validateFormFields } from "../../engine/forms/formValidation";
import { bus } from "../../ipc/bus";
import { EMPTY_FIELD_WARNINGS, useFormsUiStore } from "../../state/formsUiStore";
import { useSceneStore } from "../../state/sceneStore";
import {
  addFormFields,
  deleteFormField,
  moveResizeFormField,
  moveResizeFormFields,
  reorderPageFormTabOrder,
  renameFormField,
  setCalculationOrder,
  setFieldProperties,
  setPageTabOrder,
  type FieldProperties,
} from "../../engine/forms/formWrite";
import { detectFormFields, type DetectedField } from "../../engine/forms/formDetect";
import {
  computeFormAlignRects,
  computeFormDistributeRects,
  computeFormMatchSizeRects,
  reorderTabOrder,
  snapFormRectToGuides,
} from "../../engine/forms/formDesign";
import { armFieldPlacement, armRadioOptionPlacement } from "../../engine/forms/fieldPlacement";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import {
  FORM_EXPORT_FORMATS,
  FORM_EXPORT_MIME,
  formExportText,
  formJson,
  formXfdf,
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
import { setFieldValues, recalculateFormFieldsWithResult } from "../../engine/forms/formValues";
import { detectCalcOrderCycles, orderCalculatedFields, readDocCalcOrder, readFieldActions, type FieldActionSpec } from "../../engine/forms/formCalc";
import {
  readButtonActionJs,
  readDocTriggerJs,
  readDocumentScripts,
  writeButtonActionJs,
  writeDocTriggerJs,
  writeDocumentScripts,
  type DocTriggerKind,
  type DocumentScript,
} from "../../engine/forms/docScripts";
import { FormFieldProperties } from "./FormFieldProperties";
import { useShell } from "../shell/ShellContext";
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
  const tr = useT();
  const shell = useShell();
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
  const fieldWarnings = useFormsUiStore(
    (s) => (activeDocId ? s.fieldWarnings[activeDocId] : undefined) ?? EMPTY_FIELD_WARNINGS,
  );
  const showTabOrder = useFormsUiStore((s) => s.showTabOrder);
  const setShowTabOrder = useFormsUiStore((s) => s.setShowTabOrder);
  const warningEntries = useMemo(() => Object.entries(fieldWarnings), [fieldWarnings]);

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
  const [propsHeightPct, setPropsHeightPct] = useState(44);
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState<DetectedField[]>([]);
  const [selectedDetected, setSelectedDetected] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number; field: FormField } | null>(null);
  const [dataMenu, setDataMenu] = useState<{ x: number; y: number } | null>(null);
  const [docScripts, setDocScripts] = useState<DocumentScript[]>([]);
  const [buttonJsMap, setButtonJsMap] = useState<Record<string, string>>({});
  const [docScriptsOpen, setDocScriptsOpen] = useState(false);
  const [newScriptName, setNewScriptName] = useState("");
  const [newScriptBody, setNewScriptBody] = useState("");
  const [calcOrderNames, setCalcOrderNames] = useState<string[]>([]);
  const [fieldActionSpecs, setFieldActionSpecs] = useState<Map<string, FieldActionSpec>>(new Map());
  const [calcOrderOpen, setCalcOrderOpen] = useState(false);
  const [docTriggerKind, setDocTriggerKind] = useState<DocTriggerKind>("WillSave");
  const [docTriggerBody, setDocTriggerBody] = useState("");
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
      const [out, actions, dScripts, bJs, coOrder, trigJs] = await Promise.all([
        scanFormFields(activeDocId, pages),
        readFieldActions(rt.pdfBytes.slice(0)),
        readDocumentScripts(rt.pdfBytes.slice(0)).catch(() => [] as DocumentScript[]),
        readButtonActionJs(rt.pdfBytes.slice(0)).catch(() => ({} as Record<string, string>)),
        readDocCalcOrder(rt.pdfBytes.slice(0)).catch(() => [] as string[]),
        readDocTriggerJs(rt.pdfBytes.slice(0), docTriggerKind).catch(() => ""),
      ]);
      const enriched = out.map((field) => {
        const spec = actions.get(field.name);
        return spec
          ? {
              ...field,
              ...(spec.format ? { format: spec.format } : {}),
              ...(spec.calc ? { calc: spec.calc } : {}),
              ...(spec.keystrokeJs ? { keystrokeJs: spec.keystrokeJs } : {}),
              ...(spec.formatJs ? { formatJs: spec.formatJs } : {}),
              ...(spec.validateJs ? { validateJs: spec.validateJs } : {}),
              ...(spec.calculateJs ? { calculateJs: spec.calculateJs } : {}),
            }
          : field;
      });
      if (!cancelled) {
        setDocScripts(dScripts);
        setButtonJsMap(bJs);
        setCalcOrderNames(coOrder);
        setFieldActionSpecs(actions);
        setDocTriggerBody(trigJs);
        setFields(enriched);
        setBusy(false);
      }
    })();
    return () => { cancelled = true; };
  }, [activeDocId, pagesKey, reloadKey, docTriggerKind]);

  useEffect(() => {
    setDetected([]);
    setSelectedDetected(new Set());
  }, [activeDocId, currentPage]);

  /**
   * Scan the current page's vector subpaths and text runs to propose fillable
   * form fields (checkboxes, framed boxes, fill-in lines, signature lines).
   */
  const runAutoDetect = async () => {
    if (!activeDocId || busy || detecting || formsDenied) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    const entry = model.length > 0 ? resolvePageEntry(activeDocId, currentPage) : undefined;
    if (model.length > 0 && (!entry || entry.blank || entry.source !== SELF_SOURCE)) {
      setNote("Auto-detect works on original PDF pages — save first.");
      return;
    }
    const srcPage = entry?.sourceIndex ?? currentPage;
    setDetecting(true);
    setNote(null);
    try {
      const cachedSize = rt.pageSizes.get(currentPage);
      const [runs, subRes, size] = await Promise.all([
        rt.renderer.getPageTextRuns(srcPage),
        rt.renderer.getPageSubpaths ? rt.renderer.getPageSubpaths(srcPage) : Promise.resolve({ subpaths: [], truncated: false }),
        cachedSize ? Promise.resolve(cachedSize) : rt.renderer.pageSize(srcPage),
      ]);
      const found = detectFormFields({
        page: currentPage,
        pageWidth: size.width,
        pageHeight: size.height,
        textRuns: runs,
        subpaths: subRes.subpaths,
        existingFields: fields ?? [],
      });
      setDetected(found);
      setSelectedDetected(new Set(found.map((f) => f.id)));
      if (!found.length) {
        setNote("No empty checkboxes, fill-in lines, or form boxes detected on this page.");
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setDetecting(false);
    }
  };

  const commitDetected = async () => {
    if (!activeDocId || !detected.length) return;
    const picked = detected.filter((f) => selectedDetected.has(f.id));
    if (!picked.length) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    const entry = model.length > 0 ? resolvePageEntry(activeDocId, currentPage) : undefined;
    const srcPage = entry?.sourceIndex ?? currentPage;
    setBusy(true);
    setNote(null);
    try {
      const res = await addFormFields(
        rt.pdfBytes.slice(0),
        picked.map((f) => ({
          type: f.type,
          name: f.name,
          page: srcPage,
          x: f.x,
          y: f.y,
          width: f.width,
          height: f.height,
        })),
      );
      await applyBytes(res.bytes);
      setDetected([]);
      setSelectedDetected(new Set());
      setNote(`Added ${res.names.length} detected field${res.names.length === 1 ? "" : "s"}.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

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
      setNote(e.error ?? `Added ${e.name} (unsaved).`);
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
      let next = await setFieldProperties(rt.pdfBytes.slice(0), f.name, props);
      let alertTail = "";
      if (
        props.format !== undefined ||
        props.calc !== undefined ||
        props.formatJs !== undefined ||
        props.calculateJs !== undefined
      ) {
        const ab = next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer;
        const recalc = await recalculateFormFieldsWithResult(ab);
        next = recalc.bytes;
        if (Object.keys(recalc.uiPatches).length > 0) {
          useFormsUiStore.getState().applyFieldUiPatches(activeDocId, recalc.uiPatches);
        }
        if (recalc.alerts.length > 0) {
          alertTail = ` · ${recalc.alerts.join(" · ")}`;
        }
      }
      await applyBytes(next);
      setNote(`${what} on ${f.name} (unsaved).${alertTail}`);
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
        const reason = res.skipped[0].reason;
        useFormsUiStore.getState().setFieldWarning(activeDocId, f.name, { kind: "validation", message: reason });
        setNote(reason);
        return;
      }
      useFormsUiStore.getState().setFieldWarning(activeDocId, f.name, null);
      if (res.uiPatches && Object.keys(res.uiPatches).length > 0) {
        useFormsUiStore.getState().applyFieldUiPatches(activeDocId, res.uiPatches);
      }
      await applyBytes(res.bytes);
      const alertTail = res.alerts?.length ? ` · ${res.alerts.join(" · ")}` : "";
      setNote(`Updated ${f.name} (unsaved).${alertTail}`);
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
      setNote(`Renamed “${f.name}” to “${trimmed}” (unsaved).`);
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
      setNote(`Updated geometry for ${f.name} (unsaved).`);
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
      onClick: () => {
        setMenu(null);
        void removeField(f);
      },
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

  const exportExtraData = async (fmt: "xfdf" | "json") => {
    const doc = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
    const stem = (doc?.name ?? "form").replace(/\.pdf$/i, "");
    const content = fmt === "xfdf" ? formXfdf(shown, doc?.name) : formJson(shown);
    const mime = fmt === "xfdf" ? "application/vnd.adobe.xfdf" : "application/json";
    await saveTextViaPicker(`${stem}-form-data.${fmt}`, fmt, content, mime);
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
    const text = await pickTextFile(".fdf,.xfdf,application/vnd.fdf,application/vnd.adobe.xfdf");
    if (text == null) return;
    const isXfdf = /^\s*(<\?xml|<xfdf\b)/i.test(text) || /<fields\b/i.test(text);
    const parsed = isXfdf
      ? await import("../../engine/forms/formResponseExport").then(({ parseXfdfFormFields }) =>
          Object.entries(parseXfdfFormFields(text)).map(([name, value]) => ({ name, value, valueIsName: false })),
        )
      : parseFdf(text);
    if (parsed.length === 0) {
      setNote("No form data found. Choose a valid FDF or XFDF file.");
      return;
    }
    const docFields = await allDocFields();
    if (docFields.length === 0) {
      setNote("This document has no form fields to fill.");
      return;
    }
    const { values, unknown } = fdfToFieldValues(parsed, docFields);
    if (Object.keys(values).length === 0) {
      setNote(`None of the ${parsed.length} field(s) in that ${isXfdf ? "XFDF" : "FDF"} are in this document.`);
      return;
    }
    setBusy(true);
    try {
      const res = await setFieldValues(rt.pdfBytes.slice(0), values);
      await applyBytes(res.bytes);
      const parts = [`Imported ${res.applied.length} value(s).`];
      if (unknown.length) parts.push(`${unknown.length} not in this document.`);
      if (res.skipped.length) parts.push(`${res.skipped.length} refused: ${res.skipped[0].reason}`);
      setNote(`${parts.join(" ")} (unsaved)`);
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
      setNote(`${parts.join(" ")} (unsaved)`);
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
      setNote(`${parts.join(" ")} (unsaved)`);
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
      setNote(`${parts.join(" ")} (unsaved)`);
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
  ];

  const dataMenuItems: ContextMenuItem[] = [
    ...FORM_EXPORT_FORMATS.map((fmt) => ({
      label: `Export Data (${fmt.toUpperCase()})…`,
      disabled: !shown.length,
      title: shown.length ? `Export listed fields as ${fmt.toUpperCase()}` : "No form fields on shown pages",
      onClick: () => void exportData(fmt),
    })),
    {
      label: "Export Data (FDF)…",
      disabled: !shown.length,
      title: shown.length ? "Export listed fields as FDF" : "No form fields on shown pages",
      onClick: () => void exportFdf(),
    },
    {
      label: "Export Data (XFDF)…",
      disabled: !shown.length,
      title: shown.length ? "Export listed fields as XFDF" : "No form fields on shown pages",
      onClick: () => void exportExtraData("xfdf"),
    },
    {
      label: "Export Data (JSON)…",
      disabled: !shown.length,
      title: shown.length ? "Export listed fields as JSON" : "No form fields on shown pages",
      onClick: () => void exportExtraData("json"),
    },
    {
      label: "Collect Form Responses…",
      separatorBefore: true,
      title: "Collect form values across PDF, XFDF, or FDF files into CSV, XLSX, JSON, or XFDF",
      onClick: () => shell.collectFormData(),
    },
    {
      label: "Import Data (FDF / XFDF)…",
      separatorBefore: true,
      disabled: !!formsDenied,
      title: formsDenied ?? "Read an FDF or XFDF file and fill this form from it",
      onClick: () => void importFdf(),
    },
    {
      label: "Merge Data…",
      disabled: !!formsDenied,
      title: formsDenied ?? "Take form values from another PDF",
      onClick: () => void mergeData(),
    },
    {
      label: "Migrate Typewritten Text",
      disabled: !!formsDenied,
      title: formsDenied ?? "Move Typewriter text into the fields it covers",
      onClick: () => void migrateTypewritten(),
    },
    {
      label: "Reset Form…",
      separatorBefore: true,
      disabled: !!formsDenied,
      title: formsDenied ?? "Clear every form field in the document",
      onClick: () => void resetForm(),
    },
  ];

  const selectedField = shown.find((x) => x.id === selected) ?? null;

  const listScrollRef = useRef<HTMLDivElement>(null);
  const [listScrollTop, setListScrollTop] = useState(0);
  const [listViewportHeight, setListViewportHeight] = useState(420);
  const listScrollRafRef = useRef<number | null>(null);

  useEffect(() => {
    const el = listScrollRef.current;
    if (!el) return;
    const updateH = () => {
      if (el.clientHeight > 0) setListViewportHeight(el.clientHeight);
    };
    updateH();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateH);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (listScrollRafRef.current !== null) cancelAnimationFrame(listScrollRafRef.current);
    },
    [],
  );

  const selectedFieldIndex = useMemo(
    () => (selected ? shown.findIndex((f) => f.id === selected) : -1),
    [selected, shown],
  );

  const fieldsWin = useMemo(
    () =>
      computeVirtualWindow({
        totalCount: shown.length,
        scrollTop: listScrollTop,
        viewportHeight: listViewportHeight,
        rowHeight: 28,
        overscan: 16,
        threshold: 120,
        pinnedIndices: selectedFieldIndex >= 0 ? [selectedFieldIndex] : [],
      }),
    [shown.length, listScrollTop, listViewportHeight, selectedFieldIndex],
  );

  const fieldsOrderIndices = useMemo(
    () => [...fieldsWin.pinnedBefore, ...fieldsWin.indices, ...fieldsWin.pinnedAfter],
    [fieldsWin.pinnedBefore, fieldsWin.indices, fieldsWin.pinnedAfter],
  );

  const handleFieldsScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop;
    if (listScrollRafRef.current !== null) cancelAnimationFrame(listScrollRafRef.current);
    listScrollRafRef.current = requestAnimationFrame(() => {
      listScrollRafRef.current = null;
      setListScrollTop(top);
    });
  };

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.forms" /></span>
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
        <Select<FormField["type"]>
          className="pnl-inp"
          value={addType}
          ariaLabel="Field type"
          onChange={(v) => setAddType(v)}
          options={(Object.keys(TYPE_LABEL) as FormField["type"][]).map((t) => ({
            value: t,
            label: TYPE_LABEL[t],
          }))}
        />
        <button
          className="tool"
          disabled={!activeDocId || busy || !!formsDenied}
          title={formsDenied ?? "Pick a type, then drag a rectangle on the sheet"}
          onClick={placeField}
        >
          Add Field
        </button>
        <button
          className="tool"
          disabled={!activeDocId || busy || detecting || !!formsDenied}
          title={formsDenied ?? "Detect checkboxes, fill-in lines, and form boxes on this page"}
          onClick={() => void runAutoDetect()}
        >
          {detecting ? "Detecting…" : "Auto-Detect"}
        </button>
        <button
          className="tool"
          disabled={!activeDocId || busy}
          title={activeDocId ? "Import, export, merge, migrate, or reset form data" : "Open a document first"}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setDataMenu({ x: r.left, y: r.bottom });
          }}
        >
          Data ▾
        </button>
        <button
          type="button"
          className="pnl-btn2 pnl-btn2--sm"
          data-testid="forms-reset-btn"
          disabled={!activeDocId || busy || !!formsDenied}
          title={formsDenied ?? "Clear every form field in the document"}
          onClick={() => void resetForm()}
        >
          {tr("forms.reset")}
        </button>
        <label className="pnl-check" title="Highlight fillable form fields on the sheet">
          <input type="checkbox" checked={highlightFields} onChange={(e) => setHighlightFields(e.target.checked)} />
          Highlight
        </label>
        <label className="pnl-check" title="Select, drag, and resize form fields directly on the sheet">
          <input type="checkbox" checked={editFieldsMode} onChange={(e) => setEditFieldsMode(e.target.checked)} />
          {tr("forms.editFields")}
        </label>
      </div>

      <div className="pnl-toolbar">
        <input
          className="pnl-search-input"
          placeholder="Filter fields…"
          aria-label="Filter form fields"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <label className="pnl-check" title="List fields on all pages">
          <input type="checkbox" checked={showAllPages} onChange={(e) => setShowAllPages(e.target.checked)} />
          All pages
        </label>
        <span data-testid="forms-tab-order">
          <Select<typeof order>
            className="pnl-inp"
            ariaLabel="Order Tabs"
            title="List sort & PDF page /Tabs order"
            value={order}
            onChange={(nextOrder) => {
              setOrder(nextOrder);
              if (!activeDocId || formsDenied) return;
              const rt = docRegistry.get(activeDocId);
              if (!rt) return;
              const pdfTabs = nextOrder === "row" ? "R" : nextOrder === "column" ? "C" : null;
              void (async () => {
                try {
                  const nextBytes = await setPageTabOrder(rt.pdfBytes.slice(0), currentPage, pdfTabs);
                  await replaceDocumentBytes(activeDocId, nextBytes.buffer.slice(nextBytes.byteOffset, nextBytes.byteOffset + nextBytes.byteLength) as ArrayBuffer);
                } catch {
                  /* signed or read-only documents retain display sort only */
                }
              })();
            }}
            options={[
              { value: "unspecified", label: "Order: Default" },
              { value: "row", label: "Order: By Row (/Tabs /R)" },
              { value: "column", label: "Order: By Column (/Tabs /C)" },
            ]}
          />
        </span>
        <button
          type="button"
          className={`pnl-btn2 pnl-btn2--sm${showTabOrder ? " active on" : ""}`}
          data-testid="forms-tab-order-overlay"
          aria-pressed={showTabOrder}
          onClick={() => setShowTabOrder(!showTabOrder)}
          title="Show numbered tab-order badges on form fields"
        >
          Tab #
        </button>
      </div>

      {editFieldsMode && activeDocId && !formsDenied && (
        <div className="pnl-toolbar" data-testid="forms-design-bar">
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            onClick={() => {
              const selIds = useFormsUiStore.getState().selectedIds;
              const pageFields = (fields ?? []).filter((f) => f.page === currentPage && !f.hidden);
              const targets = selIds.length >= 2 ? pageFields.filter((f) => selIds.includes(f.id)) : pageFields;
              const rt = docRegistry.get(activeDocId);
              if (!rt || targets.length < 2) return;
              const aligned = computeFormAlignRects(targets, "left");
              const updates = [...aligned.entries()].flatMap(([fid, box]) => {
                const match = targets.find((f) => f.id === fid);
                return match?.name
                  ? [{ name: match.name, page: currentPage, x: box.x, y: box.y, width: box.width, height: box.height, widgetIndex: match.widgetIndex }]
                  : [];
              });
              if (!updates.length) return;
              void (async () => {
                const out = await moveResizeFormFields(new Uint8Array(rt.pdfBytes).buffer, updates);
                await replaceDocumentBytes(activeDocId, new Uint8Array(out).buffer);
              })();
            }}
          >
            Align L
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            onClick={() => {
              const selIds = useFormsUiStore.getState().selectedIds;
              const pageFields = (fields ?? []).filter((f) => f.page === currentPage && !f.hidden);
              const targets = selIds.length >= 3 ? pageFields.filter((f) => selIds.includes(f.id)) : pageFields;
              const rt = docRegistry.get(activeDocId);
              if (!rt || targets.length < 3) return;
              const dist = computeFormDistributeRects(targets, "v");
              const updates = [...dist.entries()].flatMap(([fid, box]) => {
                const match = targets.find((f) => f.id === fid);
                return match?.name
                  ? [{ name: match.name, page: currentPage, x: box.x, y: box.y, width: box.width, height: box.height, widgetIndex: match.widgetIndex }]
                  : [];
              });
              if (!updates.length) return;
              void (async () => {
                const out = await moveResizeFormFields(new Uint8Array(rt.pdfBytes).buffer, updates);
                await replaceDocumentBytes(activeDocId, new Uint8Array(out).buffer);
              })();
            }}
          >
            Dist V
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            onClick={() => {
              const selIds = useFormsUiStore.getState().selectedIds;
              const pageFields = (fields ?? []).filter((f) => f.page === currentPage && !f.hidden);
              const targets = selIds.length >= 2 ? pageFields.filter((f) => selIds.includes(f.id)) : pageFields;
              const rt = docRegistry.get(activeDocId);
              if (!rt || targets.length < 2) return;
              const matched = computeFormMatchSizeRects(targets, "both");
              const updates = [...matched.entries()].flatMap(([fid, box]) => {
                const match = targets.find((f) => f.id === fid);
                return match?.name
                  ? [{ name: match.name, page: currentPage, x: box.x, y: box.y, width: box.width, height: box.height, widgetIndex: match.widgetIndex }]
                  : [];
              });
              if (!updates.length) return;
              void (async () => {
                const out = await moveResizeFormFields(new Uint8Array(rt.pdfBytes).buffer, updates);
                await replaceDocumentBytes(activeDocId, new Uint8Array(out).buffer);
              })();
            }}
          >
            Match Size
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            onClick={() => {
              const pageFields = (fields ?? []).filter((f) => f.page === currentPage && !f.hidden);
              const rt = docRegistry.get(activeDocId);
              if (!rt || pageFields.length === 0) return;
              const updates = pageFields.flatMap((f) => {
                if (!f.name) return [];
                const snapped = snapFormRectToGuides(f, pageFields, { gridPt: 6 });
                return [{
                  name: f.name,
                  page: currentPage,
                  x: snapped.rect.x,
                  y: snapped.rect.y,
                  width: snapped.rect.width,
                  height: snapped.rect.height,
                  widgetIndex: f.widgetIndex,
                }];
              });
              if (!updates.length) return;
              void (async () => {
                const out = await moveResizeFormFields(new Uint8Array(rt.pdfBytes).buffer, updates);
                await replaceDocumentBytes(activeDocId, new Uint8Array(out).buffer);
              })();
            }}
          >
            Snap Grid
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            onClick={() => {
              const pageFields = (fields ?? []).filter((f) => f.page === currentPage && !f.hidden);
              const reorderedIds = reorderTabOrder(pageFields.map((f) => f.id), pageFields.length - 1, 0);
              const orderedNames = reorderedIds
                .map((id) => pageFields.find((f) => f.id === id)?.name ?? "")
                .filter(Boolean);
              const rt = docRegistry.get(activeDocId);
              if (orderedNames.length > 0 && rt) {
                void reorderPageFormTabOrder(new Uint8Array(rt.pdfBytes).buffer, currentPage, orderedNames).then((nextBytes) =>
                  replaceDocumentBytes(activeDocId, new Uint8Array(nextBytes).buffer),
                );
              }
            }}
          >
            Cycle Tab
          </button>
        </div>
      )}

      <div ref={listScrollRef} className="pnl-body pnl-scroll" onContextMenu={bgMenu.open} onScroll={handleFieldsScroll}>
        {detected.length > 0 && (
          <div className="pnl-detect-box">
            <div className="pnl-detect-head">
              <strong>Detected {detected.length} field{detected.length === 1 ? "" : "s"}</strong>
              <button
                type="button"
                className="tool"
                onClick={() =>
                  setSelectedDetected(
                    selectedDetected.size === detected.length ? new Set() : new Set(detected.map((d) => d.id)),
                  )
                }
              >
                {selectedDetected.size === detected.length ? "None" : "All"}
              </button>
            </div>
            <div className="pnl-detect-list">
              {detected.map((d) => (
                <div key={d.id} className="pnl-detect-row">
                  <input
                    type="checkbox"
                    checked={selectedDetected.has(d.id)}
                    aria-label={`Include ${d.name}`}
                    onChange={(e) => {
                      const next = new Set(selectedDetected);
                      if (e.target.checked) next.add(d.id);
                      else next.delete(d.id);
                      setSelectedDetected(next);
                    }}
                  />
                  <input
                    type="text"
                    className="pnl-inp"
                    value={d.name}
                    aria-label="Detected field name"
                    onChange={(e) =>
                      setDetected((prev) =>
                        prev.map((x) => (x.id === d.id ? { ...x, name: e.target.value } : x)),
                      )
                    }
                  />
                  <button
                    type="button"
                    className="pnl-detect-type"
                    title={`${d.hint} — jump to location`}
                    onClick={() =>
                      activeDocId &&
                      revealOnPage({
                        docId: activeDocId,
                        page: d.page,
                        rect: { minX: d.x, minY: d.y, maxX: d.x + d.width, maxY: d.y + d.height },
                        mode: "center",
                      })
                    }
                  >
                    {d.type === "checkbox" ? "Check" : d.type === "signature" ? "Sig" : "Text"}
                  </button>
                </div>
              ))}
            </div>
            <div className="pnl-actions">
              <button
                type="button"
                className="pnl-btn pnl-btn--sm"
                disabled={busy || selectedDetected.size === 0}
                onClick={() => void commitDetected()}
              >
                Add Selected ({selectedDetected.size})
              </button>
              <button
                type="button"
                className="tool"
                onClick={() => {
                  setDetected([]);
                  setSelectedDetected(new Set());
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {(() => {
          const val = validateFormFields(fields ?? []);
          if (!activeDocId || val.totalRequired === 0) return null;
          return (
            <div className="pnl-note" data-testid="forms-req-summary">
              <span>
                {val.missingRequired.length === 0
                  ? `All ${val.totalRequired} required field${val.totalRequired === 1 ? "" : "s"} filled.`
                  : `${val.filledRequired}/${val.totalRequired} required filled (${val.missingRequired.length} missing)`}
              </span>
              <span className="pnl-btnrow pnl-btnrow--wrap">
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="forms-validate-btn"
                  onClick={() => {
                    const ui = useFormsUiStore.getState();
                    ui.clearDocWarnings(activeDocId);
                    for (const mf of val.missingRequired) {
                      ui.setFieldWarning(activeDocId, mf.name, { kind: "required", message: "Required field is empty" });
                    }
                    ui.triggerRequiredPulse();
                    if (val.missingRequired[0]) {
                      const target = val.missingRequired[0];
                      ui.setSelectedField(activeDocId, target.id);
                      revealOnPage({
                        docId: activeDocId,
                        page: target.page,
                        rect: { minX: target.x, minY: target.y, maxX: target.x + target.width, maxY: target.y + target.height },
                        mode: "center",
                      });
                    }
                  }}
                >
                  Validate Form
                </button>
                {val.missingRequired[0] && (
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    onClick={() => {
                      const target = val.missingRequired[0]!;
                      useFormsUiStore.getState().setSelectedField(activeDocId, target.id);
                      revealOnPage({
                        docId: activeDocId,
                        page: target.page,
                        rect: { minX: target.x, minY: target.y, maxX: target.x + target.width, maxY: target.y + target.height },
                        mode: "center",
                      });
                    }}
                  >
                    Next Missing
                  </button>
                )}
              </span>
            </div>
          );
        })()}
        {warningEntries.length > 0 && (
          <div className="pnl-note err" data-testid="forms-warning-summary">
            <strong>{warningEntries.length} validation warning{warningEntries.length === 1 ? "" : "s"}:</strong>{" "}
            {warningEntries.map(([fname, w]) => `${fname}: ${w.message}`).join(" · ")}
          </div>
        )}
        {note && <p className="pnl-note" onClick={() => setNote(null)}>{note}</p>}
        {!activeDocId ? (
          <p className="pnl-note">Open a PDF to see its form fields.</p>
        ) : busy && fields === null ? (
          <p className="pnl-note">Reading form fields…</p>
        ) : !shown.length ? (
          <p className="pnl-note">
            {filter.trim() ? (
              "No form fields match that filter."
            ) : showAllPages ? (
              "This PDF has no interactive form fields."
            ) : (
              <>
                No fields on this page.{" "}
                <button type="button" className="pnl-linkbtn" onClick={() => setShowAllPages(true)}>
                  Show all pages
                </button>
              </>
            )}
          </p>
        ) : (
          <ul className="pnl-flags" role="list">
            {fieldsWin.virtualized && fieldsWin.topSpacerPx > 0 && (
              <li aria-hidden="true" style={{ height: fieldsWin.topSpacerPx }} />
            )}
            {fieldsOrderIndices.map((i) => {
              const f = shown[i]!;
              return (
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
                  <span className="pnl-row-idx">{i + 1}</span>
                  <span className="pnl-flag-label">
                    {f.name || "(unnamed)"}
                    {f.type === "radio" && f.buttonValue ? ` · ${f.buttonValue}` : ""}
                  </span>
                  {f.required && <span className="pnl-search-src" title="Required">req</span>}
                  {f.readOnly && <span className="pnl-search-src" title="Read-only">ro</span>}
                  {fieldWarnings[f.name] && (
                    <span className="pnl-search-src" title={fieldWarnings[f.name]!.message}>
                      warn
                    </span>
                  )}
                  {/* A field flagged hidden is exactly what someone opens this
                      panel to find, so it is listed and marked, not filtered out. */}
                  {f.hidden && <span className="pnl-search-src" title="Hidden on the sheet">hidden</span>}
                  <span className="pnl-flag-page">
                    {TYPE_LABEL[f.type]}
                    {showAllPages ? ` · p. ${resolvePageLabel(activeDocId, f.page, pageLabels)}` : ""}
                  </span>
                </button>
                <button
                  className="tool pnl-icon-x"
                  disabled={busy || !!formsDenied}
                  title={formsDenied ?? "Delete this field and its widget"}
                  onClick={() => void removeField(f)}
                >
                  ✕
                </button>
              </li>
              );
            })}
            {fieldsWin.virtualized && fieldsWin.bottomSpacerPx > 0 && (
              <li aria-hidden="true" style={{ height: fieldsWin.bottomSpacerPx }} />
            )}
          </ul>
        )}
        {/* ⚠ The tooltip alone is not enough: a user who never hovers sees only
            dead buttons. The reason is stated in the panel as well. */}
        {formsDenied && <p className="pnl-note err">{formsDenied}</p>}

        {activeDocId && (
          <div className="pnl-section" data-testid="forms-calc-order">
            <button
              type="button"
              className="pnl-linkbtn"
              onClick={() => setCalcOrderOpen((v) => !v)}
            >
              {calcOrderOpen ? `▾ Calculation Order (${calcOrderNames.length})` : `▸ Calculation Order (${calcOrderNames.length})`}
            </button>
            {calcOrderOpen && (() => {
              const calcCycles = detectCalcOrderCycles(fieldActionSpecs);
              const depSorted = orderCalculatedFields(fieldActionSpecs, calcOrderNames);
              const alreadySorted = depSorted.length === calcOrderNames.length && depSorted.every((nm, i) => nm === calcOrderNames[i]);
              return (
                <>
                  {calcCycles.length > 0 && (
                    <p className="hint warn" data-testid="forms-calc-cycles">
                      Circular calculation reference: {calcCycles.join(", ")}
                    </p>
                  )}
                  {calcOrderNames.length > 1 && (
                    <div className="pnl-btnrow">
                      <button
                        type="button"
                        className="tool"
                        data-testid="forms-calc-autosort"
                        disabled={busy || !!formsDenied || calcCycles.length > 0 || alreadySorted}
                        title={
                          calcCycles.length > 0
                            ? "Resolve circular calculation references before auto-sorting"
                            : alreadySorted
                              ? "Calculation order already follows dependencies"
                              : "Topologically sort /CO by field dependencies"
                        }
                        onClick={async () => {
                          const rt = docRegistry.get(activeDocId);
                          if (!rt) return;
                          setBusy(true);
                          try {
                            const coBytes = await setCalculationOrder(rt.pdfBytes.slice(0), depSorted);
                            const recalc = await recalculateFormFieldsWithResult(
                              coBytes.buffer.slice(coBytes.byteOffset, coBytes.byteOffset + coBytes.byteLength) as ArrayBuffer,
                            );
                            if (Object.keys(recalc.uiPatches).length > 0) {
                              useFormsUiStore.getState().applyFieldUiPatches(activeDocId, recalc.uiPatches);
                            }
                            await replaceDocumentBytes(activeDocId, recalc.bytes.buffer.slice(recalc.bytes.byteOffset, recalc.bytes.byteOffset + recalc.bytes.byteLength) as ArrayBuffer);
                            setCalcOrderNames(depSorted);
                            const alertTail = recalc.alerts.length ? ` · ${recalc.alerts.join(" · ")}` : "";
                            setNote(`Sorted /CO by dependencies & recalculated.${alertTail}`);
                          } catch (err) {
                            setNote(err instanceof Error ? err.message : String(err));
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        {tr("forms.sortByDeps")}
                      </button>
                    </div>
                  )}
                  {calcOrderNames.length === 0 ? (
                    <p className="hint">No calculated fields yet.</p>
                  ) : (
                    <div className="pnl-list">
                      {calcOrderNames.map((nm, idx) => (
                        <div className="pnl-detect-row" key={nm}>
                          <span className="pnl-flag-label">{idx + 1}. {nm}</span>
                          <button
                            type="button"
                            className="tool"
                            disabled={busy || !!formsDenied || idx === 0}
                            aria-label={`Move ${nm} up`}
                            onClick={async () => {
                              const rt = docRegistry.get(activeDocId);
                              if (!rt) return;
                              const nextList = [...calcOrderNames];
                              [nextList[idx - 1], nextList[idx]] = [nextList[idx]!, nextList[idx - 1]!];
                              setBusy(true);
                              try {
                                const coBytes = await setCalculationOrder(rt.pdfBytes.slice(0), nextList);
                                const recalc = await recalculateFormFieldsWithResult(
                                  coBytes.buffer.slice(coBytes.byteOffset, coBytes.byteOffset + coBytes.byteLength) as ArrayBuffer,
                                );
                                if (Object.keys(recalc.uiPatches).length > 0) {
                                  useFormsUiStore.getState().applyFieldUiPatches(activeDocId, recalc.uiPatches);
                                }
                                await replaceDocumentBytes(activeDocId, recalc.bytes.buffer.slice(recalc.bytes.byteOffset, recalc.bytes.byteOffset + recalc.bytes.byteLength) as ArrayBuffer);
                                setCalcOrderNames(nextList);
                                const alertTail = recalc.alerts.length ? ` · ${recalc.alerts.join(" · ")}` : "";
                                setNote(`Updated /CO calculation order & recalculated.${alertTail}`);
                              } catch (err) {
                                setNote(err instanceof Error ? err.message : String(err));
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className="tool"
                            disabled={busy || !!formsDenied || idx === calcOrderNames.length - 1}
                            aria-label={`Move ${nm} down`}
                            onClick={async () => {
                              const rt = docRegistry.get(activeDocId);
                              if (!rt) return;
                              const nextList = [...calcOrderNames];
                              [nextList[idx], nextList[idx + 1]] = [nextList[idx + 1]!, nextList[idx]!];
                              setBusy(true);
                              try {
                                const coBytes = await setCalculationOrder(rt.pdfBytes.slice(0), nextList);
                                const recalc = await recalculateFormFieldsWithResult(
                                  coBytes.buffer.slice(coBytes.byteOffset, coBytes.byteOffset + coBytes.byteLength) as ArrayBuffer,
                                );
                                if (Object.keys(recalc.uiPatches).length > 0) {
                                  useFormsUiStore.getState().applyFieldUiPatches(activeDocId, recalc.uiPatches);
                                }
                                await replaceDocumentBytes(activeDocId, recalc.bytes.buffer.slice(recalc.bytes.byteOffset, recalc.bytes.byteOffset + recalc.bytes.byteLength) as ArrayBuffer);
                                setCalcOrderNames(nextList);
                                const alertTail = recalc.alerts.length ? ` · ${recalc.alerts.join(" · ")}` : "";
                                setNote(`Updated /CO calculation order & recalculated.${alertTail}`);
                              } catch (err) {
                                setNote(err instanceof Error ? err.message : String(err));
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            ↓
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}

        {activeDocId && (
          <div className="pnl-section" data-testid="forms-doc-scripts">
            <button
              type="button"
              className="pnl-linkbtn"
              onClick={() => setDocScriptsOpen((v) => !v)}
            >
              {docScriptsOpen ? `▾ Document Scripts (${docScripts.length})` : `▸ Document Scripts (${docScripts.length})`}
            </button>
            {docScriptsOpen && (
              <>
                {docScripts.map((ds) => (
                  <div className="pnl-detect-row" key={ds.name}>
                    <span className="pnl-flag-label" title={ds.script}>{ds.name}</span>
                    <button
                      type="button"
                      className="tool"
                      disabled={busy || !!formsDenied}
                      onClick={() => {
                        setNewScriptName(ds.name);
                        setNewScriptBody(ds.script);
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="tool"
                      disabled={busy || !!formsDenied}
                      onClick={async () => {
                        const rt = docRegistry.get(activeDocId);
                        if (!rt) return;
                        setBusy(true);
                        try {
                          const next = await writeDocumentScripts(
                            rt.pdfBytes.slice(0),
                            docScripts.filter((x) => x.name !== ds.name),
                          );
                          await replaceDocumentBytes(activeDocId, next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer);
                          setNote(`Removed document script “${ds.name}”.`);
                        } catch (e) {
                          setNote(e instanceof Error ? e.message : String(e));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <input
                  type="text"
                  className="pnl-inp"
                  placeholder="Script name (e.g. Helpers)"
                  value={newScriptName}
                  disabled={busy || !!formsDenied}
                  onChange={(e) => setNewScriptName(e.target.value)}
                />
                <textarea
                  rows={2}
                  className="pnl-inp"
                  placeholder="function addTax(v) { return v * 1.1; }"
                  value={newScriptBody}
                  disabled={busy || !!formsDenied}
                  onChange={(e) => setNewScriptBody(e.target.value)}
                />
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  disabled={busy || !!formsDenied || !newScriptName.trim() || !newScriptBody.trim()}
                  onClick={async () => {
                    const rt = docRegistry.get(activeDocId);
                    if (!rt) return;
                    setBusy(true);
                    try {
                      const cleanName = newScriptName.trim();
                      const updated = [
                        ...docScripts.filter((x) => x.name !== cleanName),
                        { name: cleanName, script: newScriptBody.trim() },
                      ];
                      const next = await writeDocumentScripts(rt.pdfBytes.slice(0), updated);
                      await replaceDocumentBytes(activeDocId, next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer);
                      setNewScriptName("");
                      setNewScriptBody("");
                      setNote(`Saved document script “${cleanName}” — save PDF to keep.`);
                    } catch (e) {
                      setNote(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Save Document Script
                </button>
                <div className="pnl-kv">
                  <span>Trigger</span>
                  <span data-testid="forms-doc-trigger-select">
                    <Select<DocTriggerKind>
                      className="pnl-inp"
                      ariaLabel="Document lifecycle trigger"
                      value={docTriggerKind}
                      onChange={(v) => setDocTriggerKind(v)}
                      options={[
                        { value: "OpenAction", label: "Open Document (/OpenAction)" },
                        { value: "WillSave", label: "Will Save (/WS)" },
                        { value: "WillPrint", label: "Will Print (/WP)" },
                        { value: "DidSave", label: "Did Save (/DS)" },
                        { value: "DidPrint", label: "Did Print (/DP)" },
                      ]}
                    />
                  </span>
                </div>
                <textarea
                  rows={2}
                  className="pnl-inp"
                  placeholder={`Script for ${docTriggerKind} trigger…`}
                  value={docTriggerBody}
                  disabled={busy || !!formsDenied}
                  onChange={(e) => setDocTriggerBody(e.target.value)}
                />
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  disabled={busy || !!formsDenied}
                  onClick={async () => {
                    const rt = docRegistry.get(activeDocId);
                    if (!rt) return;
                    setBusy(true);
                    try {
                      const next = await writeDocTriggerJs(rt.pdfBytes.slice(0), docTriggerKind, docTriggerBody);
                      await replaceDocumentBytes(activeDocId, next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer);
                      setNote(docTriggerBody.trim() ? `Saved ${docTriggerKind} script.` : `Cleared ${docTriggerKind} script.`);
                    } catch (e) {
                      setNote(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Save Trigger Script
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {selectedField && (
        <>
          <div
            className="forms-splitter"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize form fields and properties"
            data-testid="forms-splitter"
            onPointerDown={(e) => {
              const container = wrapRef.current;
              if (!container) return;
              e.preventDefault();
              (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
              const rect = container.getBoundingClientRect();
              const onMove = (ev: PointerEvent) => {
                if (rect.height <= 0) return;
                const pct = ((rect.bottom - ev.clientY) / rect.height) * 100;
                setPropsHeightPct(Math.max(18, Math.min(78, pct)));
              };
              const onUp = () => {
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
              };
              window.addEventListener("pointermove", onMove);
              window.addEventListener("pointerup", onUp);
            }}
          />
          <div className="forms-props-pane" style={{ height: `${propsHeightPct}%` }}>
            <FormFieldProperties
            field={selectedField}
            allFields={fields ?? []}
            showAllPages={showAllPages}
            busy={busy}
            formsDenied={formsDenied}
            buttonJs={buttonJsMap[selectedField.name] ?? ""}
            docScripts={docScripts.map((d) => d.script)}
            onApplyValue={applyValue}
            onRename={renameField}
            onApplyProps={applyProps}
            onApplyButtonScript={async (bf, script) => {
              if (!activeDocId || !bf.name) return;
              const rt = docRegistry.get(activeDocId);
              if (!rt) return;
              setBusy(true);
              try {
                const next = await writeButtonActionJs(rt.pdfBytes.slice(0), bf.name, script);
                await replaceDocumentBytes(activeDocId, next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer);
                setNote(script ? `Updated Mouse Up script for ${bf.name}.` : `Cleared Mouse Up script for ${bf.name}.`);
              } catch (e) {
                setNote(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
            onMoveResize={moveResizeSelected}
            onAddRadioOption={(rf) => {
              if (!activeDocId || !rf.name) return;
              setNote(`Drag a rectangle on the sheet to add an option to ${rf.name}.`);
              armRadioOptionPlacement(activeDocId, rf.name);
              setActiveTool("formfield");
            }}
            onNote={setNote}
          />
          </div>
        </>
      )}
      {dataMenu && (
        <ContextMenu x={dataMenu.x} y={dataMenu.y} items={dataMenuItems} onClose={() => setDataMenu(null)} />
      )}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={rowMenuItems(menu.field)} onClose={() => setMenu(null)} />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
