import { parseAiRfiDraft } from "../engine/ai/rfiDraftParser";
import { formatFindingAsDraftText, type SpecFinding } from "../engine/ai/specCrossCheck";
import { docRegistry } from "../engine/documents/registry";
import { history } from "../engine/commands/history";
import { AddMarkupsCommand } from "../engine/commands/markupCommands";
import { FLAG_HEIGHT, FLAG_WIDTH, newId, type FlagMarkup } from "../engine/scene/markup";
import { FLAG_DEFAULT_COLOR } from "../engine/flags/flags";
import { currentAuthor } from "./authorStore";
import { useDocumentsStore } from "./documentsStore";
import { resolvePageLabel } from "./pageModelStore";
import { useRfiLogStore } from "./rfiLogStore";
import { useSceneStore } from "./sceneStore";
import { bus } from "../ipc/bus";

/** Upsert a structured RFI entry in the RFI Log from an AI assistant Markdown draft. */
export function createRfiFromAiDraft(text: string): void {
  const parsed = parseAiRfiDraft(text);
  const docs = useDocumentsStore.getState();
  const doc = docs.documents.find((d) => d.id === docs.activeDocId) ?? null;
  const page = doc?.currentPage ?? 0;
  const sheetLabel = doc ? resolvePageLabel(doc.id, page, null) ?? String(page + 1) : "";
  const count = useRfiLogStore.getState().entries.length;
  const rfiNumber = `RFI-${String(count + 1).padStart(3, "0")}`;
  useRfiLogStore.getState().upsert({
    id: newId(),
    rfiNumber,
    punchId: "",
    punchNumber: "",
    title: parsed.title,
    sheetLabel,
    trade: parsed.trade,
    assignee: "",
    dueDate: "",
    status: "draft",
    responseNotes: [
      parsed.specSection ? `Spec: ${parsed.specSection}` : "",
      parsed.question,
      parsed.suggestedResolution ? `Suggested: ${parsed.suggestedResolution}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  });
  bus.emit("panel:open", { id: "flags" });
}

/** Place a Punch List flag markup on the active page from an AI assistant Markdown draft. */
export function createPunchFromAiDraft(text: string): boolean {
  const docId = useDocumentsStore.getState().activeDocId;
  if (!docId) return false;
  const parsed = parseAiRfiDraft(text);
  const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
  const page = doc?.currentPage ?? 0;
  const sz = docRegistry.get(docId)?.pageSizes.get(page);
  const activeLayerId = useSceneStore.getState().scenes[docId]?.activeLayerId ?? null;
  const num = `P-${String(Date.now() % 1000).padStart(3, "0")}`;
  const m: FlagMarkup = {
    id: newId(),
    type: "flag",
    page,
    layerId: activeLayerId,
    author: currentAuthor(),
    createdAt: Date.now(),
    subject: "Punch Item",
    strokeColor: FLAG_DEFAULT_COLOR,
    fillColor: FLAG_DEFAULT_COLOR,
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    x: (sz?.width ?? 612) * 0.45,
    y: (sz?.height ?? 792) * 0.55,
    width: FLAG_WIDTH,
    height: FLAG_HEIGHT,
    label: `${num} ${parsed.title}`.slice(0, 80),
    comments: parsed.question.slice(0, 500),
    punch: {
      number: num,
      trade: parsed.trade || "General",
      priority: "medium",
      punchStatus: "open",
    },
  };
  history.execute(new AddMarkupsCommand(docId, [m], "Add AI punch pin"));
  useSceneStore.getState().setSelection(docId, [m.id]);
  bus.emit("panel:open", { id: "flags" });
  return true;
}

/** Bulk-create draft RFI log entries from a list of spec cross-check findings. */
export function createRfisFromSpecFindings(findings: readonly SpecFinding[]): number {
  const actionable = findings.filter((f) => f.severity !== "info");
  if (actionable.length === 0) return 0;
  const docs = useDocumentsStore.getState();
  let count = useRfiLogStore.getState().entries.length;
  for (const f of actionable) {
    const parsed = parseAiRfiDraft(formatFindingAsDraftText(f));
    const docId = f.docId ?? docs.activeDocId ?? "";
    const page = f.page ?? docs.documents.find((d) => d.id === docId)?.currentPage ?? 0;
    const sheetLabel = f.sheetLabel || (docId ? resolvePageLabel(docId, page, null) ?? String(page + 1) : "");
    count += 1;
    useRfiLogStore.getState().upsert({
      id: newId(),
      rfiNumber: `RFI-${String(count).padStart(3, "0")}`,
      punchId: "",
      punchNumber: "",
      title: parsed.title,
      sheetLabel,
      trade: f.trade || parsed.trade,
      assignee: "",
      dueDate: "",
      status: "draft",
      responseNotes: [
        f.specSection ? `Spec: ${f.specSection}` : "",
        parsed.question,
        parsed.suggestedResolution ? `Suggested: ${parsed.suggestedResolution}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    });
  }
  bus.emit("panel:open", { id: "flags" });
  return actionable.length;
}

/** Bulk-place Punch List flag markups grouped by document from spec cross-check findings. */
export function createPunchesFromSpecFindings(findings: readonly SpecFinding[]): number {
  const actionable = findings.filter((f) => f.severity !== "info");
  if (actionable.length === 0) return 0;
  const docs = useDocumentsStore.getState();
  const byDoc = new Map<string, SpecFinding[]>();
  for (const f of actionable) {
    const docId = f.docId ?? docs.activeDocId;
    if (!docId) continue;
    const list = byDoc.get(docId) ?? [];
    list.push(f);
    byDoc.set(docId, list);
  }
  let created = 0;
  for (const [docId, items] of byDoc) {
    const activeLayerId = useSceneStore.getState().scenes[docId]?.activeLayerId ?? null;
    const flags: FlagMarkup[] = items.map((f, idx) => {
      const page = f.page ?? docs.documents.find((d) => d.id === docId)?.currentPage ?? 0;
      const sz = docRegistry.get(docId)?.pageSizes.get(page);
      const num = `P-${String((Date.now() + idx) % 1000).padStart(3, "0")}`;
      const col = idx % 4;
      const row = Math.floor(idx / 4);
      return {
        id: newId(),
        type: "flag",
        page,
        layerId: activeLayerId,
        author: currentAuthor(),
        createdAt: Date.now(),
        subject: "Punch Item",
        strokeColor: FLAG_DEFAULT_COLOR,
        fillColor: FLAG_DEFAULT_COLOR,
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillOpacity: 1,
        lineStyle: "solid",
        x: Math.min((sz?.width ?? 612) - 48, (sz?.width ?? 612) * 0.35 + col * 36),
        y: Math.max(48, (sz?.height ?? 792) * 0.65 - row * 36),
        width: FLAG_WIDTH,
        height: FLAG_HEIGHT,
        label: `${num} ${f.title}`.slice(0, 80),
        comments: `${f.requirement} ${f.drawingEvidence}`.slice(0, 500),
        punch: {
          number: num,
          trade: f.trade || "General",
          priority: f.severity === "critical" ? "high" : "medium",
          punchStatus: "open",
        },
      };
    });
    if (flags.length > 0) {
      history.execute(new AddMarkupsCommand(docId, flags, "Add AI spec punch pins"));
      created += flags.length;
    }
  }
  if (created > 0) bus.emit("panel:open", { id: "flags" });
  return created;
}

/** Build and save an enriched RFI PDF (with CSI/sheet citations) from an AI answer. */
export async function exportEnrichedRfiPdfFromAiDraft(text: string): Promise<string | null> {
  const { buildEnrichedRfiDraft } = await import("../engine/ai/rfiCopilot");
  const { buildRfiPdf } = await import("../engine/flags/rfiBuilder");
  const { pickSavePdf, writeFileBytes } = await import("../ipc/commands");
  const docs = useDocumentsStore.getState();
  const doc = docs.documents.find((d) => d.id === docs.activeDocId) ?? null;
  const page = doc?.currentPage ?? 0;
  const pageLabel = doc ? resolvePageLabel(doc.id, page, null) ?? String(page + 1) : "1";
  const count = useRfiLogStore.getState().entries.length;
  const rfiNumber = `RFI-${String(count + 1).padStart(3, "0")}`;
  const enriched = buildEnrichedRfiDraft({
    aiText: text,
    rfiNumber,
    activeDocName: doc?.name ?? "Drawing.pdf",
    pageLabel,
    author: currentAuthor() || "Redline User",
  });
  const target = await pickSavePdf(`${rfiNumber}.pdf`);
  if (!target) return null;
  const { bytes: pdfBytes } = await buildRfiPdf(enriched);
  await writeFileBytes(target, pdfBytes, "application/pdf");
  return target;
}
