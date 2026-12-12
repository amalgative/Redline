import { useEffect, useReducer, useState } from "react";
import {
  EDITABLE_FIELDS, EMPTY_PROPERTIES, formatBytes, formatDate, readProperties, writeProperties,
  type DocumentProperties, type DocumentSecurity, type EditableField,
} from "../../engine/documents/properties";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { describe3DContent, find3DAnnotations } from "../../engine/documents/model3d";
import { bus } from "../../ipc/bus";
import { usePermissions } from "./usePermissions";

/**
 * File Properties (Feature_list.md §237, §1123-1124).
 *
 * §1124: "shows several standard metadata fields for the current PDF. These
 * fields can be edited."
 *
 * ⚠ Only four fields are editable. Creator and Producer record how the file was
 * MADE and the creation date records when it was issued — rewriting any of them
 * would be a lie the file is the only record of. They are shown read-only rather
 * than hidden, because "what produced this?" is a real question about a
 * consultant's drawing.
 *
 * ⚠ §237 mentions "security settings". Encryption state, page count and size are
 * REPORTED; nothing here changes them. A control that pretended to would be
 * worse than none, and real encryption is a 🔴 item.
 */
const LABELS: Record<EditableField, string> = {
  title: "Title",
  author: "Author",
  subject: "Subject",
  keywords: "Keywords",
};

/** User-facing names for the eight `/P` capabilities (§H7 Phase 2). */
const CAPABILITY_LABEL: Record<string, string> = {
  print: "printing",
  modify: "changing content",
  copy: "copying text and graphics",
  annotate: "markups",
  fillForms: "filling forms",
  extractForAccessibility: "accessibility extraction",
  assemble: "page assembly",
  printHighRes: "full-resolution printing",
};

export function FileProperties({ docId }: { docId: string | null }) {
  const [props, setProps] = useState<DocumentProperties | null>(null);
  const [security, setSecurity] = useState<DocumentSecurity | null>(null);
  const [draft, setDraft] = useState<Record<EditableField, string>>({
    title: "", author: "", subject: "", keywords: "",
  });
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * §H7 Phase 2 — what the author allowed.
   *
   * ⚠⚠ **Called HERE, above the `if (!docId || !props) return null` below, and
   * it must stay above it.** Hooks run unconditionally or not at all: placed
   * after that early return this ran on some renders and not others, React
   * detected the changed hook order and **unmounted the entire app** — every
   * gate green, `root` empty. The same class as the zustand selector that took
   * `<App>` down on mount (HANDOFF defect 1), found the same way: by opening
   * the page.
   */
  const perms = usePermissions(docId);
  const [models, setModels] = useState<string | null>(null);

  /**
   * ⚠⚠ Re-read when ANYTHING replaces the document's bytes, not only when this
   * panel does. `document.setProperties` dispatched from the conductor — the
   * AI, the MCP bridge, an Action Wizard macro — wrote the new title and author
   * while this panel went on showing the old ones, with no error: measured on
   * `BB_test.pdf`, engine "STALE PANEL PROBE" / panel "" and "the owner".
   * ⚠ It is worse than a display bug. `draft` is seeded from the stale read, so
   * the next Apply writes those old values back and SILENTLY REVERTS the change.
   */
  const [reloadKey, reload] = useReducer((n: number) => n + 1, 0);
  useEffect(
    () => bus.on("document:bytesChanged", (e) => { if (e.docId === docId) reload(); }),
    [docId],
  );

  useEffect(() => {
    if (!docId) { setProps(null); return; }
    const rt = docRegistry.get(docId);
    if (!rt) { setProps(null); return; }
    let cancelled = false;
    // Read from the document's CURRENT bytes: a save, a flatten or an attachment
    // edit replaces them, and stale metadata would be worse than none.
    readProperties(rt.pdfBytes.slice(0))
      .then(({ props: p, security: s }) => {
        if (cancelled) return;
        setProps(p);
        setSecurity(s);
        setDraft({ title: p.title, author: p.author, subject: p.subject, keywords: p.keywords });
      })
      .catch(() => { if (!cancelled) { setProps(EMPTY_PROPERTIES); setSecurity(null); } });
    // §H10 — 3D content is REPORTED, never rendered. Its own read, because it
    // walks every page's /Annots and has nothing to do with the Info dictionary.
    find3DAnnotations(rt.pdfBytes.slice(0))
      .then((f) => { if (!cancelled) setModels(describe3DContent(f)); })
      .catch(() => { if (!cancelled) setModels(null); });
    return () => { cancelled = true; };
  }, [docId, reloadKey]);

  if (!docId || !props) return null;

  const dirty = EDITABLE_FIELDS.some((f) => draft[f] !== props[f]);

  const apply = async () => {
    const rt = docRegistry.get(docId);
    if (!rt) return;
    setBusy(true);
    setNote(null);
    try {
      const next = await writeProperties(rt.pdfBytes.slice(0), draft);
      const bytes = next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer;
      // ⚠ ONE refresh path, not two: this emits `document:bytesChanged` and the
      // effect above re-reads. Re-reading here as well would parse the file
      // twice on every Apply — 59 MB on a real bid set — and would leave the
      // panel's own path working if the subscription ever broke, which is
      // exactly how this defect stayed invisible.
      await replaceDocumentBytes(docId, bytes);
      setNote("Properties updated. Save the document to keep them.");
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="pnl-section">
      <div className="pnl-subhead">File Properties</div>
      {EDITABLE_FIELDS.map((f) => (
        <label className="pnl-field" key={f}>
          <span>{LABELS[f]}</span>
          {/* ⚠ `pnl-inp` is not decoration. `tokens.css` styles controls only
              through explicit selectors — `.pnl-inp` for panels, `.frow
              input[type=…]` for settings rows — so a control with NO class
              falls through to the WebKit UA stylesheet, which is LIGHT. This
              input rendered white-on-dark for exactly that reason (measured:
              background rgba(239,239,239,0.3), text rgb(84,84,84)).
              `.pnl-field` styles the label wrapper only and has no `input`
              descendant rule. */}
          <input
            className="pnl-inp"
            type="text"
            value={draft[f]}
            disabled={busy}
            onChange={(e) => setDraft({ ...draft, [f]: e.target.value })}
          />
        </label>
      ))}
      <div className="pnl-btnrow">
        <button className="tool" disabled={!dirty || busy} onClick={() => void apply()}>
          Apply
        </button>
        <button
          className="tool"
          disabled={!dirty || busy}
          onClick={() => setDraft({ title: props.title, author: props.author, subject: props.subject, keywords: props.keywords })}
        >
          Revert
        </button>
      </div>

      {/* Read-only: how the file was made, and §237's security block. */}
      <p className="pnl-note">
        <strong>Creator</strong> {props.creator || "—"} · <strong>Producer</strong> {props.producer || "—"}
        <br />
        <strong>Created</strong> {formatDate(props.created)} · <strong>Modified</strong> {formatDate(props.modified)}
        {security && (
          <>
            <br />
            <strong>Pages</strong> {security.pageCount} · <strong>Size</strong> {formatBytes(security.size)} ·{" "}
            <strong>Encrypted</strong> {security.encrypted ? "yes" : "no"}
            {/* §H11.3 — "one line each, neither claiming more than it knows".
                ⚠⚠ A password and a rights-management system are wildly
                different situations: one is a password away from opening, the
                other cannot be opened by this application at all. `Encrypted:
                yes` alone says neither, so the handler gets its own line —
                named verbatim, because the name is what tells someone which
                application to open it in. */}
            {security.encrypted && !security.standardHandler && (
              <>
                <br />
                <strong>Rights management</strong>{" "}
                {security.handler ?? "an unnamed third-party handler"} — this application cannot
                open it
              </>
            )}
          </>
        )}
      </p>

      {/* §H7 Phase 2 — what the AUTHOR allowed.
          ⚠ Encrypted and restricted are DIFFERENT questions: an encrypted file
          can allow everything (/P = -1) and an unencrypted one can carry no
          restrictions at all, so this is reported separately from the line
          above rather than folded into it. */}
      {/* §H10 — 3D content. ⚠⚠ It says the model is KEPT, not merely
          unsupported: "3D not supported" implies the content is at risk, where
          §H10.1's actual promise is that it survives a round trip untouched
          (proved by `model3d.test.ts`'s stream hash). Saying only half of that
          makes people work around a problem they do not have. */}
      {models && <p className="hint">{models}</p>}

      {perms.loaded && perms.denied.length > 0 && (
        <p className="pnl-note err">
          <strong>The author restricted this document.</strong> Not permitted:{" "}
          {perms.denied.map((c) => CAPABILITY_LABEL[c]).join(", ")}. Controls for those are disabled.
        </p>
      )}
      {perms.loaded && perms.denied.length === 0 && (
        <p className="pnl-note">The author placed no restrictions on this document.</p>
      )}
      <p className="pnl-note">
        Creator, Producer and the dates record how this file was made — they are shown, not edited.
        Encryption is reported only.
      </p>
      {note && <p className="pnl-note" onClick={() => setNote(null)}>{note}</p>}
    </section>
  );
}
