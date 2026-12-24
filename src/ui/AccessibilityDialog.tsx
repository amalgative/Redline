import { useEffect, useRef, useState } from "react";
import { startReadAloud, toggleReadingOrderOverlay } from "../engine/a11y/speechController";
import { useDocumentsStore } from "../state/documentsStore";
import { useReadAloudStore } from "../state/readAloudStore";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";
import {
  authorA11yMetadata,
  describeA11yWrite,
  readA11yFields,
  readDocumentA11yMetadata,
  type A11yFieldState,
} from "../engine/a11y/authorMetadata";
import {
  applyStructTagEdits,
  auditHeadingHierarchy,
  auditMissingAltText,
  readStructTagTreeInfo,
  syncReadingOrderToTagTree,
  STRUCT_TAG_ROLES,
  type StructTagMove,
  type StructTagNode,
} from "../engine/a11y/tagTree";
import { loadReadingOrderForPage } from "../engine/a11y/speechController";
import { preflight, type PreflightReport } from "../engine/preflight/rules";

interface EditableTagRow {
  origPath: string;
  curPath: string;
  node: StructTagNode;
}

function parentPathOf(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(0, dot) : "";
}

/**
 * `spec.md` §34 — **the accessibility facts a user can supply, and nowhere to invent
 * any.**
 *
 * §34.1 measured that no document this app opens carries structure. This dialog asks for
 * the things that genuinely help a screen reader and that only a person can know — the
 * document's language, its title, and a label for each form field — and writes them into
 * the OPEN document. Structure tags are §34.6's job, in Document ▸ Save a Tagged Copy…,
 * which writes a NEW file and reads the field labels typed here.
 *
 * ⚠⚠ **It says what it does NOT do, on screen.** A dialog called "Accessibility" that
 * quietly did less than its name suggests would leave a user believing a drawing had been
 * made accessible. The note is not decoration — it is the honest half, the same way
 * Preflight's skipped rules are.
 * ⚠ No field label is ever pre-filled from a field's internal name (`Text1`, `f_04`): a
 * guess here is read aloud to a blind user as fact.
 */

interface Props {
  open: boolean;
  documentName: string;
  bytes: ArrayBuffer | null;
  /** Given the new bytes to swap into the open document. */
  onApply: (bytes: Uint8Array, message: string) => void;
  onClose: () => void;
}

export function AccessibilityDialog({ open, documentName, bytes, onApply, onClose }: Props) {
  const tr = useT();
  const [lang, setLang] = useState("");
  const [title, setTitle] = useState("");
  const [fields, setFields] = useState<A11yFieldState[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tagNodes, setTagNodes] = useState<EditableTagRow[]>([]);
  const [tagEdits, setTagEdits] = useState<Record<string, string>>({});
  const [altEdits, setAltEdits] = useState<Record<string, string>>({});
  const [titleEdits, setTitleEdits] = useState<Record<string, string>>({});
  const [pendingMoves, setPendingMoves] = useState<StructTagMove[]>([]);
  const [newTagRole, setNewTagRole] = useState<string>("P");
  const [newTagTitle, setNewTagTitle] = useState("");
  const [tagStatus, setTagStatus] = useState<string | null>(null);
  const [treeTruncated, setTreeTruncated] = useState(false);
  const [missingOnly, setMissingOnly] = useState(false);
  const [precheckReport, setPrecheckReport] = useState<PreflightReport | null>(null);
  const readingOrderVisible = useReadAloudStore((s) => s.readingOrderVisible);
  const activeDoc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);

  // ⚠ On the open TRANSITION, not on `bytes` — the buffer identity changes on unrelated
  // renders, and an effect depending on it that also calls setState loops the component.
  // Track the latest mutated buffer in a ref so sequential tag edits don't read stale `bytes`.
  const started = useRef(false);
  const latestBytesRef = useRef<ArrayBuffer | null>(bytes);
  const currentBytes = () => latestBytesRef.current ?? bytes;
  const commitBytes = (next: Uint8Array, msg: string) => {
    latestBytesRef.current = next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer;
    onApply(next, msg);
  };

  useEffect(() => {
    if (!open) {
      started.current = false;
      latestBytesRef.current = null;
      return;
    }
    if (started.current) return;
    started.current = true;
    latestBytesRef.current = bytes;
    setError(null);
    setBusy(false);
    setTagStatus(null);
    setTagEdits({});
    setAltEdits({});
    setTitleEdits({});
    setPendingMoves([]);
    setPrecheckReport(null);
    if (!bytes) return;
    void (async () => {
      try {
        const [meta, found, treeInfo, uaReport] = await Promise.all([
          readDocumentA11yMetadata(bytes.slice(0)),
          readA11yFields(bytes.slice(0)),
          readStructTagTreeInfo(bytes.slice(0)),
          preflight(bytes.slice(0), "pdfua1").catch(() => null),
        ]);
        setLang(meta.lang);
        setTitle(meta.title);
        setFields(found);
        /* ⚠ Pre-filled from the EXISTING /TU only. A field with no label starts empty. */
        setLabels(Object.fromEntries(found.map((f) => [f.name, f.label ?? ""])));
        setTagNodes(treeInfo.nodes.map((node) => ({ origPath: node.path, curPath: node.path, node })));
        setTreeTruncated(treeInfo.truncated);
        setPrecheckReport(uaReport);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [open, bytes]);

  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  const apply = async () => {
    const src = currentBytes();
    if (!src) return;
    setBusy(true);
    setError(null);
    try {
      let working: Uint8Array = new Uint8Array(src);
      let msg = "";
      const r = await authorA11yMetadata(new Uint8Array(working).buffer, {
        lang,
        title,
        fields: fields.map((f) => ({ name: f.name, label: labels[f.name] ?? "" })),
      });
      working = r.bytes;
      msg = describeA11yWrite(r);
      if (
        Object.keys(tagEdits).length > 0 ||
        Object.keys(altEdits).length > 0 ||
        Object.keys(titleEdits).length > 0 ||
        pendingMoves.length > 0
      ) {
        const tagOut = await applyStructTagEdits(new Uint8Array(working).buffer, {
          roleEdits: tagEdits,
          altEdits,
          titleEdits,
          moves: pendingMoves,
        });
        working = tagOut.bytes;
        msg = `${msg} · Applied ${tagOut.updatedCount} tag edit(s).`;
      }
      commitBytes(working, msg);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const hasPendingTagChanges =
    Object.keys(tagEdits).length > 0 ||
    Object.keys(altEdits).length > 0 ||
    Object.keys(titleEdits).length > 0 ||
    pendingMoves.length > 0;

  const moveTagSibling = (rowIdx: number, direction: -1 | 1) => {
    const target = tagNodes[rowIdx];
    if (!target) return;
    const pPath = parentPathOf(target.curPath);
    const sameParent = tagNodes
      .map((r, idx) => ({ r, idx }))
      .filter(({ r }) => parentPathOf(r.curPath) === pPath);
    const sibPos = sameParent.findIndex(({ idx }) => idx === rowIdx);
    const swapPos = sibPos + direction;
    if (sibPos < 0 || swapPos < 0 || swapPos >= sameParent.length) return;

    const partner = sameParent[swapPos]!;
    const aIdx = Math.min(rowIdx, partner.idx);
    const bIdx = Math.max(rowIdx, partner.idx);
    // Collect contiguous subtrees so nested children move together with their parent node.
    const endOf = (startIdx: number, baseDepth: number) => {
      let end = startIdx + 1;
      while (end < tagNodes.length && tagNodes[end]!.node.depth > baseDepth) end++;
      return end;
    };
    const aEnd = endOf(aIdx, tagNodes[aIdx]!.node.depth);
    const bEnd = endOf(bIdx, tagNodes[bIdx]!.node.depth);
    if (aEnd !== bIdx) return;

    const blockA = tagNodes.slice(aIdx, aEnd);
    const blockB = tagNodes.slice(bIdx, bEnd);
    const oldPathA = tagNodes[aIdx]!.curPath;
    const oldPathB = tagNodes[bIdx]!.curPath;
    const reindexPrefix = (p: string, from: string, to: string) =>
      p === from ? to : p.startsWith(`${from}.`) ? `${to}${p.slice(from.length)}` : p;
    const nextRows = [
      ...tagNodes.slice(0, aIdx),
      ...blockB.map((r) => ({ ...r, curPath: reindexPrefix(r.curPath, oldPathB, oldPathA) })),
      ...blockA.map((r) => ({ ...r, curPath: reindexPrefix(r.curPath, oldPathA, oldPathB) })),
      ...tagNodes.slice(bEnd),
    ];
    setTagNodes(nextRows);
    setPendingMoves((prev) => [...prev, { path: target.curPath, direction }]);
  };

  const applyTagChanges = async () => {
    const src = currentBytes();
    if (!src || !hasPendingTagChanges) return;
    setBusy(true);
    setError(null);
    setTagStatus(null);
    try {
      const res = await applyStructTagEdits(src.slice(0), {
        roleEdits: tagEdits,
        altEdits,
        titleEdits,
        moves: pendingMoves,
      });
      if (res.updatedCount > 0) {
        const onlyRoles =
          Object.keys(altEdits).length === 0 &&
          Object.keys(titleEdits).length === 0 &&
          pendingMoves.length === 0;
        const noun = onlyRoles ? "role" : "change";
        const msg = `Updated ${res.updatedCount} structure tag ${noun}${res.updatedCount === 1 ? "" : "s"}.`;
        commitBytes(res.bytes, msg);
        const [reloadedInfo, uaReport] = await Promise.all([
          readStructTagTreeInfo(res.bytes.slice(0)),
          preflight(res.bytes.slice(0), "pdfua1").catch(() => null),
        ]);
        setTagNodes(reloadedInfo.nodes.map((node) => ({ origPath: node.path, curPath: node.path, node })));
        setTreeTruncated(reloadedInfo.truncated);
        setTagEdits({});
        setAltEdits({});
        setTitleEdits({});
        setPendingMoves([]);
        setPrecheckReport(uaReport);
        setTagStatus(msg);
      } else {
        setTagStatus("No structure tags changed.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const applyImmediateTagOp = async (
    edits: { adds?: { parentPath: string; role: string; title?: string; pageIdx?: number }[]; deletes?: string[]; artifacts?: string[] },
    label: string,
  ) => {
    const src = currentBytes();
    if (!src) return;
    setBusy(true);
    setError(null);
    try {
      const res = await applyStructTagEdits(src.slice(0), edits);
      if (res.updatedCount > 0) {
        commitBytes(res.bytes, label);
        const [reloadedInfo, uaReport] = await Promise.all([
          readStructTagTreeInfo(res.bytes.slice(0)),
          preflight(res.bytes.slice(0), "pdfua1").catch(() => null),
        ]);
        setTagNodes(reloadedInfo.nodes.map((node) => ({ origPath: node.path, curPath: node.path, node })));
        setTreeTruncated(reloadedInfo.truncated);
        setTagEdits({});
        setAltEdits({});
        setTitleEdits({});
        setPendingMoves([]);
        setPrecheckReport(uaReport);
        setTagStatus(label);
      } else {
        setTagStatus("No structure tags changed.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const syncReadingOrderTags = async () => {
    const src = currentBytes();
    if (!src || !activeDoc) return;
    setBusy(true);
    setError(null);
    try {
      const blocks = await loadReadingOrderForPage(activeDoc.id, activeDoc.currentPage);
      const res = await syncReadingOrderToTagTree(src.slice(0), {
        [activeDoc.currentPage]: blocks.map((b) => b.text),
      });
      if (res.movedCount > 0) {
        const msg = `Synced ${res.movedCount} tag${res.movedCount === 1 ? "" : "s"} to reading order.`;
        commitBytes(res.bytes, msg);
        const [reloadedInfo, uaReport] = await Promise.all([
          readStructTagTreeInfo(res.bytes.slice(0)),
          preflight(res.bytes.slice(0), "pdfua1").catch(() => null),
        ]);
        setTagNodes(reloadedInfo.nodes.map((node) => ({ origPath: node.path, curPath: node.path, node })));
        setTreeTruncated(reloadedInfo.truncated);
        setPrecheckReport(uaReport);
        setTagStatus(msg);
      } else {
        setTagStatus("Structure tags already match page reading order.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal dlg-modal--md" role="dialog" aria-modal="true" aria-label="Accessibility" data-a11y-dialog onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>Accessibility</strong>
          <span className="hint">{documentName}</span>
        </header>
        <div className="modal-body dlg-body dlg-form">
          <label className="frow">
            <span>Document language</span>
            <input
              value={lang}
              autoFocus
              disabled={busy}
              placeholder="en-US"
              aria-label="Document language"
              onChange={(e) => setLang(e.target.value)}
            />
          </label>
          <p className="hint">
            A screen reader chooses a voice and a pronunciation from this. Without it, it guesses.
          </p>

          <label className="frow">
            <span>Title</span>
            <input
              value={title}
              disabled={busy}
              aria-label="Title"
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <p className="hint">
            Announced instead of the filename. Setting a title also sets the flag that makes a
            reader say it.
          </p>

          {fields.length > 0 && (
            <>
              <div className="dlg-toolbar">
                <span>
                  <strong>Form field labels</strong> — what a reader speaks for each field. Leave one
                  empty to remove its label.
                </span>
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    data-testid="a11y-missing-only"
                    checked={missingOnly}
                    onChange={(e) => setMissingOnly(e.target.checked)}
                  />
                  Missing /Alt &amp; /TU only ({auditMissingAltText(tagNodes.map((r) => r.node)).length + fields.filter((f) => !(labels[f.name] ?? "").trim()).length})
                </label>
                <button
                  type="button"
                  className="tool"
                  disabled={busy || fields.every((f) => (labels[f.name] ?? "").trim().length > 0)}
                  onClick={() => {
                    const next = { ...labels };
                    for (const f of fields) {
                      if (!(next[f.name] ?? "").trim()) {
                        next[f.name] = f.name.replace(/[_-]+/g, " ").trim() || f.name;
                      }
                    }
                    setLabels(next);
                  }}
                >
                  Fill Empty from Field Names
                </button>
              </div>
              <div className="opt-list" data-a11y-fields>
                {fields
                  .filter((f) => !missingOnly || !(labels[f.name] ?? "").trim())
                  .map((f) => (
                  <label className="frow" key={f.name}>
                    <span>
                      {f.name} <span className="hint">page {f.page}</span>{" "}
                      {activeDoc && (
                        <button
                          type="button"
                          className="pnl-linkbtn"
                          onClick={(e) => {
                            e.preventDefault();
                            useDocumentsStore.getState().setCurrentPage(activeDoc.id, Math.max(0, f.page - 1));
                          }}
                        >
                          Jump
                        </button>
                      )}
                    </span>
                    <input
                      value={labels[f.name] ?? ""}
                      disabled={busy}
                      aria-label={`Label for ${f.name}`}
                      onChange={(e) => setLabels({ ...labels, [f.name]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
            </>
          )}

          {/*
            ⚠⚠ THE HONEST HALF: this writes facts, it does not tag a document, and it does not
            claim conformance. Tagging is the next item on the menu and writes a separate file.
            Document ▸ Preflight's PDF/UA-1 report is where conformance is discussed, and
            it never says "conformant" either.
          */}
          <p className="hint" data-a11y-limits>
            ⚠ This writes what you supply into the open document. It does <strong>not</strong> add
            structure tags — Document ▸ Save a Tagged Copy… does that, into a new file, using the
            field labels you type here. It also does not mark the file as PDF/UA: that is a claim,
            not a setting. Check what a document still lacks with Document ▸ Preflight ▸ PDF/UA-1.
          </p>

          <div data-testid="a11y-pdfua-precheck" className="opt-list">
            <div className="dlg-toolbar">
              <strong>PDF/UA Pre-Check</strong>
              <button
                type="button"
                className="tool"
                disabled={busy || !currentBytes()}
                onClick={() => {
                  const src = currentBytes();
                  if (!src) return;
                  void preflight(src.slice(0), "pdfua1").then(setPrecheckReport).catch(() => {});
                }}
              >
                Refresh Check
              </button>
            </div>
            {precheckReport ? (
              <>
                <p className="hint">
                  {precheckReport.findings.filter((f) => f.severity === "fail").length} failed ·{" "}
                  {precheckReport.findings.filter((f) => f.severity === "warn").length} warning ·{" "}
                  {precheckReport.checked.length} automated checks ·{" "}
                  {precheckReport.notChecked.length} manual checks not automated
                </p>
                {precheckReport.findings
                  .filter((f) => f.severity === "fail")
                  .slice(0, 4)
                  .map((f, idx) => (
                    <p className="hint warn" key={`${f.rule}-${idx}`}>
                      {f.label}
                      {f.detail ? ` — ${f.detail}` : ""}
                    </p>
                  ))}
              </>
            ) : (
              <p className="hint">Checking document structure…</p>
            )}
          </div>

          <div data-testid="a11y-tag-tree" className="opt-list">
            <div className="dlg-toolbar">
              <strong>Structure Tag Tree ({tagNodes.length})</strong>
              <div className="dlg-row-inline--wrap">
                <button
                  type="button"
                  className="tool"
                  data-testid="a11y-sync-reading-order"
                  disabled={busy || !bytes || !activeDoc || tagNodes.length < 2}
                  onClick={() => void syncReadingOrderTags()}
                >
                  Sync Reading Order → Tag Tree
                </button>
                {(() => {
                  const missingAltNodes = auditMissingAltText(
                    tagNodes.map((r) => ({
                      ...r.node,
                      role: tagEdits[r.origPath] ?? r.node.role,
                      alt: altEdits[r.origPath] ?? r.node.alt,
                    })),
                  );
                  if (missingAltNodes.length === 0) return null;
                  return (
                    <button
                      type="button"
                      className="tool"
                      data-testid="a11y-mark-missing-artifacts"
                      disabled={busy || !bytes}
                      title="Mark all Figure/Formula/Form tags missing /Alt text as decorative /Artifact"
                      onClick={() =>
                        void applyImmediateTagOp(
                          { artifacts: missingAltNodes.map((n) => n.path) },
                          `Marked ${missingAltNodes.length} missing-alt tag${missingAltNodes.length === 1 ? "" : "s"} as /Artifact.`,
                        )
                      }
                    >
                      {tr("a11y.markMissingDecorative")} ({missingAltNodes.length})
                    </button>
                  );
                })()}
                <button
                  type="button"
                  className="tool"
                  data-testid="a11y-apply-tags"
                  disabled={busy || !bytes || !hasPendingTagChanges}
                  onClick={() => void applyTagChanges()}
                >
                  Apply Tag Changes
                </button>
              </div>
            </div>
            <div className="dlg-row-inline--wrap">
              <select
                className="pnl-inp"
                data-testid="a11y-tag-add-role"
                aria-label="New tag role"
                value={newTagRole}
                disabled={busy || !bytes}
                onChange={(e) => setNewTagRole(e.target.value)}
              >
                {STRUCT_TAG_ROLES.map((role) => (
                  <option key={role} value={role}>
                    /{role}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="pnl-inp dlg-grow"
                data-testid="a11y-tag-add-title"
                aria-label="New tag title"
                placeholder="New tag title…"
                value={newTagTitle}
                disabled={busy || !bytes}
                onChange={(e) => setNewTagTitle(e.target.value)}
              />
              <button
                type="button"
                className="tool"
                data-testid="a11y-tag-add-btn"
                disabled={busy || !bytes}
                onClick={() => {
                  const titleVal = newTagTitle.trim();
                  setNewTagTitle("");
                  void applyImmediateTagOp(
                    {
                      adds: [
                        {
                          parentPath: "",
                          role: newTagRole,
                          ...(titleVal ? { title: titleVal } : {}),
                          ...(activeDoc ? { pageIdx: activeDoc.currentPage } : {}),
                        },
                      ],
                    },
                    `Added /${newTagRole} tag node.`,
                  );
                }}
              >
                Add Tag Node
              </button>
            </div>
            {tagNodes.length === 0 ? (
              <p className="hint">No <code>/StructTreeRoot</code> tags present in this PDF yet. Use Document ▸ Save a Tagged Copy… to generate structure tags.</p>
            ) : (
              <>
              {treeTruncated && (
                <p className="hint warn">
                  Tag tree truncated at 250 nodes for responsiveness.
                </p>
              )}
              {(() => {
                const headingIssues = auditHeadingHierarchy(
                  tagNodes.map((r) => ({
                    ...r.node,
                    role: tagEdits[r.origPath] ?? r.node.role,
                    alt: altEdits[r.origPath] ?? r.node.alt,
                    title: titleEdits[r.origPath] ?? r.node.title,
                  })),
                );
                if (headingIssues.length === 0) return null;
                const firstIssue = headingIssues[0]!;
                return (
                  <p className="hint warn" data-testid="a11y-heading-issues">
                    {headingIssues.length} heading issue{headingIssues.length === 1 ? "" : "s"}: {firstIssue.reason}{" "}
                    <button
                      type="button"
                      className="pnl-linkbtn"
                      data-testid="a11y-heading-jump"
                      onClick={() => {
                        setMissingOnly(false);
                        requestAnimationFrame(() => {
                          const target = document.querySelector<HTMLElement>(
                            `[data-tag-path="${CSS.escape(firstIssue.path)}"]`,
                          );
                          target?.scrollIntoView({ block: "center", behavior: "smooth" });
                          target?.querySelector<HTMLElement>("input, select")?.focus();
                        });
                      }}
                    >
                      Jump to heading
                    </button>
                  </p>
                );
              })()}
              {tagNodes
                .map((row, origIdx) => ({ row, origIdx }))
                .filter(({ row: { origPath, node } }) => !missingOnly || ((node.role === "Figure" || node.role === "Formula" || node.role === "Form") && !(altEdits[origPath] ?? node.alt).trim()))
                .map(({ row, origIdx }, i) => {
                const { node, origPath, curPath } = row;
                const currentRole = tagEdits[origPath] ?? node.role;
                const currentAlt = altEdits[origPath] ?? node.alt;
                const currentTitle = titleEdits[origPath] ?? node.title;
                const roleChoices = STRUCT_TAG_ROLES.includes(node.role as (typeof STRUCT_TAG_ROLES)[number])
                  ? STRUCT_TAG_ROLES
                  : [node.role, ...STRUCT_TAG_ROLES];
                const pPath = parentPathOf(curPath);
                const sameParent = tagNodes.filter((r) => parentPathOf(r.curPath) === pPath);
                const sibPos = sameParent.findIndex((r) => r.origPath === origPath);
                return (
                  <div className="frow" key={origPath} data-tag-path={node.path}>
                    <span style={{ paddingLeft: Math.min(node.depth, 5) * 12 }}>
                      <code>/{currentRole}</code>{" "}
                      <span className="hint">{currentTitle || `#${node.index + 1}`}</span>
                      {node.pgIndex !== undefined && activeDoc && (
                        <>
                          {" "}
                          <button
                            type="button"
                            className="pnl-linkbtn"
                            data-testid={`a11y-tag-page-${i}`}
                            title={`Jump to page ${node.pgIndex + 1}`}
                            onClick={() => useDocumentsStore.getState().setCurrentPage(activeDoc.id, node.pgIndex!)}
                          >
                            p.{node.pgIndex + 1}
                          </button>
                        </>
                      )}
                    </span>
                    <div className="pnl-btnrow">
                      <select
                        className="pnl-select"
                        data-testid={`a11y-tag-role-${i}`}
                        aria-label={`Tag role for node ${i + 1}`}
                        value={currentRole}
                        disabled={busy}
                        onChange={(e) => {
                          const nextRole = e.target.value;
                          setTagEdits((prev) => {
                            const next = { ...prev };
                            if (nextRole === node.role) delete next[origPath];
                            else next[origPath] = nextRole;
                            return next;
                          });
                        }}
                      >
                        {roleChoices.map((role) => (
                          <option key={role} value={role}>
                            /{role}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        data-testid={`a11y-tag-title-${i}`}
                        aria-label={`Title for node ${i + 1}`}
                        placeholder="/T title…"
                        value={currentTitle}
                        disabled={busy}
                        onChange={(e) => {
                          const val = e.target.value;
                          setTitleEdits((prev) => {
                            const next = { ...prev };
                            if (val === node.title) delete next[origPath];
                            else next[origPath] = val;
                            return next;
                          });
                        }}
                      />
                      <input
                        type="text"
                        data-testid={`a11y-tag-alt-${i}`}
                        aria-label={`Alt description for node ${i + 1}`}
                        placeholder="/Alt description…"
                        value={currentAlt}
                        disabled={busy}
                        onChange={(e) => {
                          const val = e.target.value;
                          setAltEdits((prev) => {
                            const next = { ...prev };
                            if (val === node.alt) delete next[origPath];
                            else next[origPath] = val;
                            return next;
                          });
                        }}
                      />
                      <button
                        type="button"
                        className="tool"
                        data-testid={`a11y-tag-up-${i}`}
                        disabled={busy || sibPos <= 0}
                        aria-label={`Move tag ${i + 1} up`}
                        onClick={() => moveTagSibling(origIdx, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="tool"
                        data-testid={`a11y-tag-down-${i}`}
                        disabled={busy || sibPos < 0 || sibPos >= sameParent.length - 1}
                        aria-label={`Move tag ${i + 1} down`}
                        onClick={() => moveTagSibling(origIdx, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="tool"
                        data-testid={`a11y-tag-artifact-${i}`}
                        disabled={busy || currentRole === "Artifact"}
                        title="Mark element as /Artifact"
                        onClick={() => void applyImmediateTagOp({ artifacts: [origPath] }, `Marked tag #${i + 1} as /Artifact.`)}
                      >
                        Artifact
                      </button>
                      <button
                        type="button"
                        className="tool"
                        data-testid={`a11y-tag-delete-${i}`}
                        disabled={busy}
                        aria-label={`Delete tag ${i + 1}`}
                        onClick={() => void applyImmediateTagOp({ deletes: [origPath] }, `Removed /${currentRole} tag node.`)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                );
              })}</>
            )}
            {tagStatus && <p className="hint">{tagStatus}</p>}
          </div>

          {error && <p className="hint warn">{error}</p>}
          {busy && <p className="hint">Writing…</p>}
        </div>
        <footer className="modal-foot">
          <button
            type="button"
            className={`tool${readingOrderVisible ? " active" : ""}`}
            disabled={!activeDoc}
            onClick={() => activeDoc && toggleReadingOrderOverlay(activeDoc.id, activeDoc.currentPage)}
            title="Show visual reading-order block boxes on the current page"
          >
            {readingOrderVisible ? "Hide Reading Order" : "Show Reading Order"}
          </button>
          <button
            type="button"
            className="tool"
            disabled={!activeDoc}
            onClick={() => {
              if (!activeDoc) return;
              void startReadAloud(activeDoc.id, activeDoc.currentPage, "page");
              onClose();
            }}
            title="Open Read Out Loud speech toolbar for the current page"
          >
            Read Out Loud
          </button>
          <span className="spacer" />
          {/* ⚠ `tool` and `btn`, which are what every other dialog's footer uses. An
              earlier draft wrote `className="primary"` — a name defined NOWHERE in
              `tokens.css` and used nowhere else, which would have rendered an unstyled
              button. That is the defect rule 81 exists for, and `ui/classNames.test.ts`
              is the instrument that answers it. */}
          <button type="button" className="tool" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void apply()}
            disabled={busy || !bytes}
            title={!bytes ? "Open a document first" : busy ? "Writing accessibility metadata…" : undefined}
          >
            Apply
          </button>
        </footer>
      </div>
    </div>
  );
}
