import { useCallback, useEffect, useRef, useState } from "react";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useSceneStore } from "../../state/sceneStore";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { checkRevocation, type RevocationReport } from "../../ipc/commands";
import { bus } from "../../ipc/bus";
import { readSignatures, type SignatureInfo, type SignatureStatus, verdict } from "../../engine/sign/signatures";
import { signedRefusal } from "../../engine/forms/formValues";
import { armFieldPlacement } from "../../engine/forms/fieldPlacement";
import { deleteFormField, renameFormField, setFieldRequired } from "../../engine/forms/formWrite";
import { usePermissions } from "./usePermissions";
import { Toggle } from "../common/Toggle";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { MySignatures } from "./MySignatures";
import { DigitalIds } from "./DigitalIds";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import { confirmAction } from "../../state/confirmStore";

/**
 * Signatures panel — `spec_hard.md` §H6, Phase 1 (validation-first).
 *
 * ⚠⚠ **THIS PANEL SAYS "VALID" ONLY WHEN IT CHECKED.** §H6.4: *"Claiming a good
 * signature is bad is the worst error this subsystem can make"*, and asserting
 * the opposite without doing the cryptography is the same failure in the other
 * direction. Verification landed 2026-09-09 (`pdf/verify.rs`), so a row can now
 * read Verified — **and an unchecked one still reads "not checked", never
 * "invalid"**. In a browser build there is no Rust side at all, and every row
 * must degrade to the honest wording rather than the alarming one.
 *
 * ⚠⚠⚠ **FIVE FINDINGS, ONE SENTENCE, AND THE ORDER IS THE DESIGN.**
 * `signatures.ts`'s `verdict()` asks in this order: did the DOCUMENT change →
 * was the signature the SIGNER'S → was the certificate valid THEN → do we know
 * the signer. ⚠ Trust is LAST and is not an adverse fact: a self-signed
 * identity is the ordinary case, and ranking it earlier would render every good
 * signature as though something were wrong with it.
 *
 * ⚠ **Chain building landed 2026-09-09**: a leaf is walked up to any certificate
 * in the local trust store, and **every link's signature is verified** — a walk
 * that matched issuer names alone would let anyone forge a path by including a
 * self-made certificate with the right subject.
 * ⚠⚠ **Revocation is OPT-IN, and that is a privacy decision, not laziness.**
 * Asking a certificate authority whether a certificate was revoked tells that
 * authority which documents this user opens and when. So it is a button, never
 * a side effect of opening a file — Acrobat makes it a preference for the same
 * reason. ⚠ An `unknown` answer is SHOWN with its reason: "we could not ask" is
 * not "not revoked", and an unreachable responder must never look like a bad
 * signature.
 * ✅ **CRL fallback shipped 2026-09-09.** A certificate that names no OCSP
 * responder, or whose responder cannot be reached, is asked for again over its
 * CRL, and the answer says WHICH channel gave it. ⚠ The fallback is on
 * `unknown` only — a `revoked` is never re-asked, because a CRL published
 * before the revocation would launder it back into `good`.
 * ⚠ **A CRL is still not fetched for a certificate that publishes only over
 * `ldap://`**, nor for an indirect CRL signed by a third party this build has
 * no way to authorise. Both come back `unknown`, by name.
 *
 * ⚠ **The states are kept DISTINCT on purpose (§H6.3).** Collapsing "I can't
 * check this" into "invalid" is named in the spec as the thing that makes
 * signature UIs useless, so "not verified" and "changed after signing" read as
 * two different sentences here, and neither reads as "bad signature".
 *
 * ⚠ Unsigned fields are listed too. A signature FIELD is not a signature, and
 * "this sheet is still waiting for a signature" is half of what the panel is
 * asked. `ROADMAP.md` records a set carrying twelve signature widgets.
 *
 * **Creating and managing signature FIELDS ships here** (`Feature_list.md:732`
 * — *"Add Signature Field: creates a signature field without trying to sign
 * it"*): place one by dragging on the sheet, then rename, mark required or
 * delete it. None of that is cryptography, and the disclaimer above is not
 * weakened by any of it.
 *
 * ⚠⚠ **Every one of those verbs REFUSES on a signed document (§H6), and the
 * refusal is shown rather than swallowed.** Adding, renaming or deleting a
 * field rewrites the `/AcroForm`, which invalidates a signature exactly as
 * changing a value does. The disabled buttons carry the engine's own sentence,
 * per the house rule `permissionsUi.test.ts` pins.
 *
 * ⚠⚠ **THIS SAID `Feature_list.md:617` SIGN DOCUMENT AND `:621` VALIDATE
 * SIGNATURES "STAY UN-TICKED" UNTIL 2026-09-09, AND BOTH HAD SHIPPED.** Signing
 * landed 2026-09-08 (the Digital IDs section below), verification the same day
 * (`pdf/verify.rs`, and this panel's own `crypto` findings). The sentence was
 * left behind by the work that made it false.
 * ⚠ `sourceHygiene`'s claim sweep did NOT catch it: "stay un-ticked" is not one
 * of the phrases it watches for. **A stale claim is only found by the phrase
 * somebody thought to look for.**
 *
 * ▶ What remains un-ticked here is narrower and worth stating plainly: placing
 * the FIELD a signature goes in is not signing it, and this half of the panel
 * must never be read as though it were.
 */

/** One line of plain English per state. ⚠ None of them says "valid" or "bad". */
function describe(status: SignatureStatus): { label: string; detail: string; tone: "ok" | "warn" | "info" } {
  switch (status.state) {
    case "valid":
      return { label: "Verified", detail: `Signed by ${status.signer}.`, tone: "ok" };
    case "invalid-digest":
      return { label: "Does not match", detail: "The signed bytes have changed.", tone: "warn" };
    /* ⚠ A DIFFERENT sentence from the one above, deliberately. That one means
       the document was edited; this one means it was not, and the signature is
       still not the signer's. Telling somebody their file changed when it did
       not sends them hunting for an edit that never happened. */
    case "invalid-signature":
      return {
        label: "Signature does not verify",
        detail: `The document is unchanged, but this signature was not made by the certificate it names (${status.signer}).`,
        tone: "warn",
      };
    case "modified-after":
      return {
        label: "Changed after signing",
        detail: "The file was added to after this signature was applied, so it no longer covers the whole document.",
        tone: "warn",
      };
    case "untrusted-issuer":
      return { label: "Issuer not in a trusted list", detail: `Signed by ${status.signer}.`, tone: "info" };
    case "expired":
      return { label: "Certificate expired", detail: `Signed by ${status.signer}.`, tone: "warn" };
    case "revoked":
      return { label: "Certificate revoked", detail: `Signed by ${status.signer}.`, tone: "warn" };
    case "unsupported":
      return { label: "Not verified", detail: status.reason, tone: "info" };
  }
}

const fmt = (ms?: number) => (ms ? new Date(ms).toLocaleString() : "—");

export function SignaturesPanel({ api }: { api: DockviewPanelApi }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);

  /**
   * §H7 Phase 2 — the author's `/P`. ⚠ `fillForms` is the capability, and it is
   * one of Table 22's two SECOND DOORS (bit 6, annotate, permits form filling
   * too), so `reasonFor` is the check. The Forms panel gates its placement the
   * same way, and a signature field IS a form field.
   */
  const perms = usePermissions(activeDocId);
  const formsDenied = perms.reasonFor("fillForms");
  const setActiveTool = useSceneStore((st) => st.setActiveTool);
  /**
   * ⚠ Subscribed, not read once. Turning the setting off must re-check the open
   * document rather than leave a stale "trusted" on screen — this panel is the
   * only place a user finds out that what it believed has changed.
   */
  const trustSystemRoots = useSettingsStore((st) => st.settings.trustSystemRoots);

  const [sigs, setSigs] = useState<SignatureInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * Revocation answers, keyed by field name.
   *
   * ⚠⚠ **EMPTY MEANS NOBODY ASKED**, which is not "not revoked". Checking is a
   * network request to a certificate authority and doing it on open would tell
   * that CA which documents this user opens and when — so it is a button.
   * ⚠ Cleared whenever the document changes: an answer about the previous file
   * shown against this one would be worse than no answer.
   */
  const [revocation, setRevocation] = useState<Map<string, RevocationReport>>(new Map());
  const [note, setNote] = useState<string | null>(null);
  /** The field being renamed, and the draft name. Inline, not `window.prompt`. */
  const [renaming, setRenaming] = useState<{ field: string; draft: string } | null>(null);
  const [menu, setMenu] = useState<
    { x: number; y: number; field: string; required: boolean; page: number | null } | null
  >(null);

  /*
   * ⚠⚠ Answers are about ONE file. Showing a revocation result gathered for the
   * previous document against this one would be worse than showing none, so
   * they are dropped whenever the active document changes.
   */
  useEffect(() => setRevocation(new Map()), [activeDocId]);

  const refresh = useCallback(async () => {
    if (!activeDocId) {
      setSigs([]);
      return;
    }
    const rt = docRegistry.get(activeDocId);
    if (!rt) {
      setSigs([]);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setSigs(await readSignatures(rt.pdfBytes.slice(0), trustSystemRoots));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSigs([]);
    } finally {
      setBusy(false);
    }
  }, [activeDocId, trustSystemRoots]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /**
   * ⚠ Clear the transient state when the DOCUMENT changes.
   *
   * Measured on screen: after renaming a field in one document, switching to
   * another left *"Renamed to Structural Engineer."* sitting under the second
   * document's signatures — a sentence about a field that document does not
   * have. A half-typed rename would survive the switch the same way and then
   * commit against whatever is open.
   */
  useEffect(() => {
    setNote(null);
    setRenaming(null);
  }, [activeDocId]);

  /**
   * ⚠⚠ **Re-read when the document's BYTES change, not just when the active
   * document does.** This panel is computed from `pdfBytes` — and one of the two
   * things it reports, "changed after signing", is literally a comparison
   * against the file's length. A save, a flatten or a conductor action appends
   * to the file and silently turns a covered signature into an uncovered one, so
   * a panel that did not listen would keep saying the document was intact
   * *immediately after the edit that broke it*.
   */
  useEffect(() => bus.on("document:bytesChanged", () => void refresh()), [refresh]);

  /**
   * Jump to the sheet a signature sits on.
   *
   * ⚠ Sets the current page AND emits, exactly as `LinksPanel.goToPlace` does —
   * the viewport queues `view:revealRect` until that page's raster is up, so
   * both in one tick is the supported order, not a race.
   * ⚠ No `rect`: a signature widget's box is not where the eye should land; the
   * sheet is. `fitPage` is the honest framing for "this page was signed".
   */
  /**
   * The row menu for an UNSIGNED signature field.
   *
   * ⚠ Every item carries `refusalFor`'s sentence as its disabled reason — §H6
   * refuses edits to a document that is already signed, and permission bits
   * refuse them on a restricted one. A greyed item with no explanation would
   * read as a broken panel rather than a protected document, which is the whole
   * reason this panel computes those refusals in the first place.
   * ⚠ Signed rows get NO menu: every verb here writes to the field, and that is
   * exactly what a signature exists to prevent.
   */
  const rowMenuItems = (field: string, required: boolean, page: number | null): ContextMenuItem[] => [
    { label: "Go to field", onClick: () => page !== null && goToPage(page), disabled: page === null },
    {
      label: "Rename…",
      separatorBefore: true,
      onClick: () => setRenaming({ field, draft: field }),
      disabled: busy || !!refusalFor("Renaming a field"),
    },
    {
      label: "Delete field",
      onClick: () => void removeField(field),
      disabled: busy || !!refusalFor("Deleting a field"),
    },
    {
      label: required ? "Not required" : "Required",
      separatorBefore: true,
      onClick: () =>
        void write(
          (pdf) => setFieldRequired(pdf, field, !required),
          `${field} is ${!required ? "now required" : "no longer required"}.`,
        ),
      disabled: busy || !!refusalFor("Changing a field's flags"),
    },
  ];

  const goToPage = (page: number) => {
    if (!activeDocId) return;
    useDocumentsStore.getState().setCurrentPage(activeDocId, page);
    revealOnPage({ docId: activeDocId, page, mode: "fitPage" });
  };

  /**
   * The outcome of a placement drag. ⚠ `error` carries the §H6 refusal — a
   * placement on a signed document must SAY why nothing was written.
   */
  useEffect(() => {
    const off = bus.on("forms:fieldPlaced", (e) => {
      if (e.docId !== activeDocId || e.type !== "signature") return;
      setBusy(false);
      setNote(e.error ?? `Added ${e.name}. Save the document to keep it.`);
    });
    return off;
  }, [activeDocId]);

  const signed = sigs.filter((s) => s.signed);
  const unsigned = sigs.filter((s) => !s.signed);

  /**
   * Why a write is refused right now, or null.
   *
   * ⚠⚠ **The sentence is BUILT BY THE ENGINE (`signedRefusal`), not written
   * again here.** The tooltip on a disabled button and the error a click would
   * have produced must be the same words, or the panel and the engine tell the
   * user different stories about the same rule.
   * ⚠ The engine remains the enforcement: this list comes from the page scan,
   * and a signature field reachable only through `/AcroForm` would not be in
   * it. Then the button is live, the write refuses, and the refusal shows —
   * which is the safe direction for a check that can only under-report.
   */
  const refusalFor = (what: string): string | null =>
    formsDenied ?? (signed.length ? signedRefusal(signed.map((s) => ({ name: s.fieldName })), what) : null);

  const addDenied = refusalFor("Adding a field");

  /** Rewrite the document's bytes; `document:bytesChanged` re-reads this panel. */
  const applyBytes = async (next: Uint8Array) => {
    if (!activeDocId) return;
    const bytes = next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer;
    await replaceDocumentBytes(activeDocId, bytes);
  };

  /** One place for a write, so every refusal reaches the panel the same way. */
  const write = async (job: (pdf: ArrayBuffer) => Promise<Uint8Array>, ok: string) => {
    if (!activeDocId) return;
    const rt = docRegistry.get(activeDocId);
    if (!rt) return;
    setBusy(true);
    setNote(null);
    try {
      await applyBytes(await job(rt.pdfBytes.slice(0)));
      setNote(ok);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const placeField = () => {
    if (!activeDocId) return;
    setNote("Drag a rectangle on the sheet where the signature should go.");
    armFieldPlacement(activeDocId, "signature");
    setActiveTool("formfield");
  };

  const commitRename = async () => {
    const r = renaming;
    if (!r) return;
    setRenaming(null);
    if (!r.draft.trim() || r.draft.trim() === r.field) return;
    await write((pdf) => renameFormField(pdf, r.field, r.draft.trim()), `Renamed to ${r.draft.trim()}.`);
  };

  const removeField = async (name: string) => {
    // ⚠ Rewrites the document's bytes rather than the scene, so ⌘Z cannot undo
    // it — the same reason the Forms panel confirms first.
    if (!(await confirmAction({
      message: `Delete the signature field “${name}”?`,
      confirmLabel: "Delete",
    }))) return;
    await write((pdf) => deleteFormField(pdf, name), `Deleted ${name}.`);
  };

  /**
   * The BACKGROUND menu — one verb, because on an unsigned document this panel
   * is empty and §732's Add is the only thing there is to do.
   *
   * ⚠ It carries `addDenied` as its reason when it is refused, which is the §H7.2
   * house rule and the same string the button shows: on a signed document the
   * refusal IS the feature, and a menu that simply omitted the row would teach
   * that the app had forgotten how.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    uiItem(
      "Add Signature Field",
      "`placeField` arms field PLACEMENT — it sets the panel's own note, calls " +
        "`armFieldPlacement` and only then switches tool. `tool.setActive` alone would " +
        "arm the tool with nothing to place, and there is no conductor action for the " +
        "arming half.",
      placeField,
      {
        disabled: !activeDocId || busy || !!addDenied,
        title: addDenied ?? "Drag a rectangle on the sheet to place a signature field",
      },
    ),
  ];

  return (
    <div className="pnl-wrap" ref={wrapRef}>
      <div className="pnl-toolbar">
        {/* §732 — creates the field, and deliberately does NOT try to sign it.
            ⚠ Greyed WITH THE ENGINE'S OWN SENTENCE (§H7.2 house rule), never a
            silent no-op: on a signed document the reason IS the feature. */}
        <button
          className="tool"
          disabled={!activeDocId || busy || !!addDenied}
          title={addDenied ?? "Drag a rectangle on the sheet to place a signature field"}
          onClick={placeField}
        >
          Add Signature Field
        </button>
        <button className="pnl-btn pnl-btn--sm" onClick={() => void refresh()} disabled={busy || !activeDocId}>
          {busy ? "Reading…" : "Refresh"}
        </button>
        {/*
          ⚠⚠⚠ A BUTTON, NEVER AUTOMATIC. Checking revocation asks the
          certificate authority about this certificate, which tells that CA
          which documents get opened and when. That is the user's call to make,
          each time, and Acrobat treats it as a preference for the same reason.
        */}
        <button
          className="pnl-btn pnl-btn--sm"
          disabled={busy || !activeDocId || !signed.length}
          title="Ask each signer's certificate authority whether the certificate has been revoked. This contacts them over the network."
          onClick={() => {
            const rt = activeDocId ? docRegistry.get(activeDocId) : null;
            if (!rt) return;
            setBusy(true);
            setError(null);
            void checkRevocation(rt.pdfBytes.slice(0), trustSystemRoots)
              .then((rs) => setRevocation(new Map(rs.map((r) => [r.field, r]))))
              .catch((e) => setError(e instanceof Error ? e.message : String(e)))
              .finally(() => setBusy(false));
          }}
        >
          Check revocation
        </button>
        {/* §H6b. ⚠⚠ A BUTTON THAT OPENS A DIALOG, never one that sends: nothing
            leaves the machine until a person has read the confirmation naming
            the file, the recipients and the destination. */}
        <button
          className="pnl-btn pnl-btn--sm"
          disabled={busy || !activeDocId}
          title="Send this drawing to DocuSign for signature. You will see what is being sent, and to whom, before anything goes."
          onClick={() => bus.emit("docusign:open", {})}
        >
          Send for signature…
        </button>
        <span className="pnl-grow" />
        <span className="pnl-count">
          {signed.length} signed{unsigned.length ? ` · ${unsigned.length} awaiting` : ""}
        </span>
      </div>

      {/*
        ⚠⚠⚠ **`pnl-body` IS WHAT SCROLLS. `pnl-scroll` ALONE ONLY SETS `gap: 0`.**
        This panel carried the bare class and had therefore NEVER been
        scrollable: with My signatures, Digital IDs and more than a couple of
        rows, everything below the fold was unreachable — including the
        signature verdicts, which are the point of the panel.
        ▶ Found 2026-09-09 by trying to READ a verdict in the built app and
        failing. ⚠ Nothing could have caught it: `classNames.test.ts` proves a
        class RESOLVES, and this one does — it just does not do what the name
        suggests. Every other panel in the repo writes `pnl-body pnl-scroll`.
      */}
      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {/*
          ⚠⚠ FIRST, and above everything about real signatures, because it is the
          one thing in this panel a user can actually DO to a document today. It
          carries its own permanent warning that a placed signature is a picture
          — the two features below it are cryptographic, and the difference has
          to be stated where they sit together rather than left to be inferred.
          ⚠ Not gated on a document being open: making and keeping a signature is
          worth doing before opening anything.
        */}
        <MySignatures />

        {/*
          ⚠ SECOND, directly under the picture, because that adjacency is the
          point: these two are the pair most easily confused, and each carries a
          sentence saying which it is. ⚠ Not gated on a document either —
          managing identities is worth doing before opening anything.
        */}
        <DigitalIds />

        {error && <div className="pnl-note">{error}</div>}

        {!activeDocId && <div className="pnl-empty-msg">Open a document to see its signatures.</div>}

        {activeDocId && !busy && !sigs.length && !error && (
          <div className="pnl-empty-msg">
            This document has no signature fields. Use Add Signature Field to place one.
          </div>
        )}

        {/*
          ⚠⚠ **REWRITTEN 2026-09-09 WHEN VERIFICATION LANDED, NOT DELETED.** It
          used to say nothing had been checked, which stopped being true. The
          caveat that REPLACES it is the one that is still true and still
          matters: a signature can be cryptographically perfect and made with a
          key that was reported stolen, and nothing here asks.
          ⚠ Stated ONCE, at the top — a caveat buried under twelve rows is a
          caveat nobody reads.
        */}
        {signed.length > 0 && (
          <div className="pnl-note">
            Signatures are checked against the bytes they cover, the certificate that made them, and
            the chain up to any certificate you have chosen to trust. Whether a certificate was
            later <strong>revoked</strong> is checked only when you press{" "}
            <strong>Check revocation</strong> — it contacts the certificate authority, so it is
            never done for you. Until you do, a signature can be cryptographically sound and still
            have been made with a key its owner reported stolen.
          </div>
        )}

        {signed.map((s) => {
          /*
           * ⚠⚠ Recomputed through `verdict()` rather than patched here: the
           * ORDER that turns five findings and a revocation answer into one
           * sentence is the design, and a second copy of it in a panel would be
           * a second place for it to drift.
           * ⚠ With no answer for this field, `verdict` is handed `undefined` and
           * returns exactly what it returned before — nobody asked.
           */
          const answer = revocation.get(s.fieldName);
          const status = answer
            ? verdict({
                byteRange: s.byteRange,
                bytesAfter: s.bytesAfter,
                subFilter: s.subFilter,
                signer: s.signer,
                signedAt: s.signedAt,
                certifies: s.certifies,
                crypto: s.crypto,
                revocation: { status: answer.status, revokedAt: answer.revokedAt },
              })
            : s.status;
          const d = describe(status);
          // ⚠ An `unknown` answer is SHOWN, with its reason. "We could not ask"
          // must not look like "we asked and it was fine".
          const unasked = answer?.status === "unknown" ? answer.detail : null;
          return (
            <div className="pnl-section" key={s.fieldName}>
              <div className="pnl-subhead">{s.signer || s.fieldName}</div>
              <div className="pnl-kv">
                <span>Status</span>
                <span>{d.label}</span>
              </div>
              <div className="pnl-lead">{d.detail}</div>
              {unasked && (
                <div className="pnl-lead">
                  Revocation could not be established — {unasked}. That is not the same as “not
                  revoked”.
                </div>
              )}
              {/* ⚠⚠ WHICH CHANNEL ANSWERED, shown for a `good` too. An OCSP
                  response was made for this question minutes ago; a CRL is a
                  periodic publication that may be a week old and still valid.
                  Both are "good", and rendering them identically would tell a
                  reader checking a contract that the two are the same thing. */}
              {answer && answer.source !== "" && answer.status !== "unknown" && (
                <div className="pnl-kv">
                  <span>Checked via</span>
                  <span>
                    {answer.source === "ocsp"
                      ? "the certificate authority’s responder (OCSP)"
                      : "the authority’s published revocation list (CRL)"}
                  </span>
                </div>
              )}
              {/* ⚠⚠ WHICH SOURCE VOUCHED, shown whenever one did. `explicit`
                  means a person looked at the certificate and chose to believe
                  it; `system` means this computer's root store — a TLS root
                  program, whose CAs were audited to vouch for web servers.
                  Adobe's AATL exists because vouching for a DOCUMENT signature
                  is a different undertaking. Both are real evidence and they
                  are not equally strong, so the panel says which. */}
              {s.crypto && s.crypto.trustedVia !== "" && (
                <div className="pnl-kv">
                  <span>Trusted via</span>
                  <span>
                    {s.crypto.trustedVia === "explicit"
                      ? "a certificate you chose to trust"
                      : "this computer\u2019s root store (a web-server trust list, not a document one)"}
                  </span>
                </div>
              )}
              <div className="pnl-kv">
                <span>Field</span>
                <span>{s.fieldName}</span>
              </div>
              {s.page !== null && (
                <div className="pnl-kv">
                  <span>Page</span>
                  <span>
                    <button className="pnl-linkbtn" onClick={() => goToPage(s.page!)}>
                      {s.page + 1}
                    </button>
                  </span>
                </div>
              )}
              <div className="pnl-kv">
                <span>Signed</span>
                <span>{fmt(s.signedAt)}</span>
              </div>
              {s.reason && (
                <div className="pnl-kv">
                  <span>Reason</span>
                  <span>{s.reason}</span>
                </div>
              )}
              {s.location && (
                <div className="pnl-kv">
                  <span>Location</span>
                  <span>{s.location}</span>
                </div>
              )}
              {s.certifies && (
                <div className="pnl-kv">
                  <span>Certifies</span>
                  <span>
                    {s.certifies === "no-changes"
                      ? "no changes allowed"
                      : s.certifies === "form-fill"
                        ? "form fill-in only"
                        : "form fill-in and annotation"}
                  </span>
                </div>
              )}
              {s.subFilter && (
                <div className="pnl-kv">
                  <span>Format</span>
                  <span>{s.subFilter}</span>
                </div>
              )}
            </div>
          );
        })}

        {unsigned.length > 0 && (
          <div className="pnl-section">
            <div className="pnl-subhead">Awaiting signature</div>
            {/* ⚠ An empty signature widget is the NORMAL state of an unexecuted
                document, so this is listed plainly and never as a problem —
                and it is the only half of the list that can be MANAGED. A
                signed field's every verb is refused by §H6, so it gets no
                buttons rather than buttons that always fail. */}
            {/* ⚠ `ul.pnl-flags > li` is ALREADY a flex row in `tokens.css`, and
                that is why this markup is shaped like the Forms panel's rather
                than given a class of its own. `tokens.css` is byte-identical
                with `amalgative_draft` — a new rule here would owe a second
                commit in that repo for a row this file did not need. */}
            <ul className="pnl-flags" role="list">
            {unsigned.map((s) => (
              <li key={s.fieldName}>
                {renaming?.field === s.fieldName ? (
                  <input
                    className="pnl-inp pnl-grow"
                    autoFocus
                    value={renaming.draft}
                    aria-label={`Rename ${s.fieldName}`}
                    onChange={(e) => setRenaming({ field: s.fieldName, draft: e.target.value })}
                    onBlur={() => void commitRename()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void commitRename();
                      // ⚠ Escape ABANDONS. Without it the only way out of the
                      // input is to commit, so a mistyped name has to be saved
                      // before it can be corrected.
                      if (e.key === "Escape") setRenaming(null);
                    }}
                  />
                ) : (
                  <button
                    className="pnl-flag-row"
                    title={s.page !== null ? `Go to page ${s.page + 1}` : "Not placed on a page"}
                    onClick={() => s.page !== null && goToPage(s.page)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({
                        x: e.clientX,
                        y: e.clientY,
                        field: s.fieldName,
                        required: s.required,
                        page: s.page,
                      });
                    }}
                  >
                    <span className="pnl-flag-label">{s.fieldName}</span>
                    {s.required && <span className="pnl-search-src" title="Required">req</span>}
                    <span className="pnl-flag-page">{s.page !== null ? `p. ${s.page + 1}` : "—"}</span>
                  </button>
                )}
                <Toggle
                  inline
                  label=""
                  ariaLabel={`${s.fieldName} required`}
                  checked={s.required}
                  disabled={busy || !!refusalFor("Changing a field's flags")}
                  title={
                    refusalFor("Changing a field's flags") ??
                    "Required — this field must be signed before the form is complete"
                  }
                  onChange={(next) =>
                    void write(
                      (pdf) => setFieldRequired(pdf, s.fieldName, next),
                      `${s.fieldName} is ${next ? "now required" : "no longer required"}.`,
                    )
                  }
                />
                <button
                  className="tool"
                  disabled={busy || !!refusalFor("Renaming a field")}
                  title={refusalFor("Renaming a field") ?? "Rename this field"}
                  onClick={() => setRenaming({ field: s.fieldName, draft: s.fieldName })}
                >
                  Rename
                </button>
                <button
                  className="tool"
                  disabled={busy || !!refusalFor("Deleting a field")}
                  title={refusalFor("Deleting a field") ?? "Delete this field"}
                  onClick={() => void removeField(s.fieldName)}
                >
                  ✕
                </button>
              </li>
            ))}
            </ul>
          </div>
        )}

        {/* ⚠ The tooltip alone is not enough — a user who never hovers sees only
            dead buttons — so the reason is stated in the panel as well. */}
        {addDenied && <div className="pnl-note err">{addDenied}</div>}
        {note && (
          <div className="pnl-note" onClick={() => setNote(null)}>
            {note}
          </div>
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={rowMenuItems(menu.field, menu.required, menu.page)}
          onClose={() => setMenu(null)}
        />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
