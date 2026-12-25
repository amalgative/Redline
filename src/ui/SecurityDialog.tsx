import { useEffect, useState } from "react";
import { useT } from "./useT";
import { ALL_ALLOWED, type Capability, type Permissions } from "../engine/security/permissions";
import { useModalEscape } from "./useModalEscape";

/**
 * Automate ▸ Security… — encrypt a document and set what it permits.
 *
 * ## ⚠⚠ ONE FEATURE WITH A DIFFERENT ARGUMENT, NOT TWO MODES
 *
 * `engine/security/encryptPdf.ts` states it and this dialog follows it: *"Empty
 * is not 'no encryption' — it is the permissions-only case … Password protection
 * and permissions-only are one feature with a different argument, not two
 * features."*
 *
 * ▶ So there is ONE form. The owner password is required — a document with no
 * owner password has nothing protecting its permissions. The OPEN password is
 * optional, and **leaving it blank is the common real-world case**: the file is
 * genuinely encrypted, opens with no prompt, and its `/P` is still enforceable.
 * That is how "stop people printing this" works without making everyone type a
 * password to read a drawing.
 *
 * ⚠ A two-mode dialog would have made the blank case look like "no security",
 * which is exactly backwards.
 *
 * ## ⚠⚠⚠ PROTECT WRITES A NEW FILE. THE OPEN DOCUMENT IS UNCHANGED.
 *
 * The owner's ruling, 2026-09-07. It differs from what an Acrobat or Revu user
 * expects, so the dialog says so rather than letting them find out: someone who
 * protects a drawing and keeps editing the original must not believe the
 * original is protected.
 *
 * ⚠ The reason is not cosmetic. Encryption must be the LAST thing that touches
 * the bytes — anything that mutates the document afterwards adds plaintext to a
 * file claiming to be encrypted, and objects inside an `ObjStm` must not be
 * individually encrypted while `optimize.ts` defaults object streams to true.
 * A copy-now path is the only shape where that combination cannot arise.
 *
 * ⚠ Every class name here is one `tokens.css` already defines and
 * `HeaderFooterDialog` already uses — checked before writing, not after.
 */

interface Props {
  open: boolean;
  documentName: string;
  isEncrypted?: boolean;
  hasMarkups?: boolean;
  onClose: () => void;
  onProtect: (opts: {
    ownerPassword: string;
    userPassword: string;
    permissions: Permissions;
    includeMarkups?: boolean;
  }) => void;
  onRemoveSecurity?: (ownerPassword: string) => Promise<void> | void;
  onBatchProtect?: () => void;
}

/**
 * The eight `/P` bits, in the words a drafter would use.
 *
 * ⚠⚠ **EIGHT, not the four `spec.md` §38 lists.** `permissions.ts` writes all
 * eight and `permissionsFromP` reads all eight, with 13 tests; offering four
 * would leave four enforceable restrictions unreachable from any screen — a
 * capability with no door, in the one place where the door IS the feature.
 */
/**
 * The copy-now consequence, said plainly rather than discovered.
 *
 * ## ⚠⚠⚠ EXPORTED SO IT CAN BE PINNED — IT WAS GUARDED BY NOTHING
 *
 * `grep -rn "stays open and unchanged" src/` returned ONE hit: this component.
 * No test asserted it, and it is the sentence carrying the owner's copy-now ruling —
 * the one that makes the original the working copy and the protected file a
 * deliverable.
 *
 * ⚠⚠ **It is the ASYMMETRIC string of the two.** If the strip warning weakens, a
 * user is under-warned about something they can still fix by keeping the
 * original. If THIS weakens, a user may believe Protect changed the document
 * they still have open — **and act on that belief.** A later tidy shortening it
 * to *"Protect writes a new protected file."* would pass every other gate.
 *
 * ⚠ Rendered as plain text rather than with the emphasis it used to carry: a
 * sentence split across JSX elements cannot be asserted as a sentence, and being
 * pinned matters more here than the bold did.
 */
export const protectCopyNotice = (documentName: string): string =>
  `Protect writes a new protected file. \u201c${documentName}\u201d stays open and unchanged.`;

export const SECURITY_PERMISSION_ROWS: { cap: Capability; label: string; note?: string }[] = [
  { cap: "print", label: "Printing" },
  {
    cap: "printHighRes",
    label: "High-resolution printing",
    /* ⚠ The AEC one. `permissions.ts` calls it out: with printing allowed and
       this denied, a drawing prints DEGRADED — which on an issued sheet is the
       difference between a usable print and a wrong one, and it fails silently
       because the print succeeds. */
    note: "Off means drawings print degraded — the print still succeeds",
  },
  { cap: "modify", label: "Changing the document" },
  {
    cap: "assemble",
    label: "Inserting, rotating and deleting pages",
    /* Granted independently of `modify`: §12.5 lets a document forbid content
       edits while still permitting page assembly. */
    note: "Allowed even when changing the document is not",
  },
  { cap: "copy", label: "Copying text and graphics" },
  {
    cap: "extractForAccessibility",
    label: "Extraction for accessibility",
    /* ⚠ Deprecated in PDF 2.0, where it is always allowed — still honoured
       because R2–R4 files rely on it, and most files that arrive are those. */
    note: "Honoured by older files; always allowed in PDF 2.0",
  },
  { cap: "annotate", label: "Adding markups and comments" },
  {
    cap: "fillForms",
    label: "Filling in form fields",
    note: "Allowed even when adding markups is not",
  },
];

export function SecurityDialog({
  open,
  documentName,
  isEncrypted = false,
  hasMarkups = false,
  onClose,
  onProtect,
  onRemoveSecurity,
  onBatchProtect,
}: Props) {
  const tr = useT();
  const [ownerPassword, setOwner] = useState("");
  const [userPassword, setUser] = useState("");
  const [perms, setPerms] = useState<Permissions>({ ...ALL_ALLOWED });
  const [includeMarkups, setIncludeMarkups] = useState(true);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setOwner("");
    setUser("");
    setPerms({ ...ALL_ALLOWED });
    setIncludeMarkups(true);
    setRemoveBusy(false);
    setRemoveError(null);
  }, [open]);

  useModalEscape(open && !removeBusy, onClose);

  if (!open) return null;

  const toggle = (cap: Capability) => setPerms((p) => ({ ...p, [cap]: !p[cap] }));
  /* ⚠ The owner password is the only thing that makes `/P` mean anything, so it
     gates the button rather than being validated after the fact. */
  const ready = ownerPassword.trim().length > 0;

  const handleRemove = async () => {
    if (!onRemoveSecurity || removeBusy) return;
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      await onRemoveSecurity(ownerPassword);
      onClose();
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoveBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={removeBusy ? undefined : onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={tr("dlg.security.title")} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>{tr("dlg.security.title")}</strong></header>
        <div className="modal-body">
          {isEncrypted ? (
            <>
              <p className="hint">
                <strong>“{documentName}” is currently password-protected / restricted.</strong> Enter the owner password to save an unprotected copy that you can freely edit, optimize, or re-encrypt.
              </p>
              <label className="frow">
                <span>Owner password</span>
                <input
                  type="password"
                  autoFocus
                  value={ownerPassword}
                  aria-label="Owner password"
                  onChange={(e) => { setOwner(e.target.value); setRemoveError(null); }}
                  onKeyDown={(e) => { if (e.key === "Enter" && ownerPassword.length > 0) void handleRemove(); }}
                />
              </label>
              <p className="hint">
                Required. If the document only has permission restrictions with no owner password, leave blank only if permitted; an open/view password cannot strip owner restrictions.
              </p>
              {removeError && <p className="hint warn">{removeError}</p>}
              <p className="hint">Saving an unprotected copy leaves “{documentName}” open and unchanged.</p>
            </>
          ) : (
            <>
              <label className="frow">
                <span>Owner password</span>
                <input
                  type="password"
                  autoFocus
                  value={ownerPassword}
                  aria-label="Owner password"
                  onChange={(e) => setOwner(e.target.value)}
                />
              </label>
              <p className="hint">
                Required. Grants full rights and is what makes the restrictions below
                enforceable.
              </p>

              <label className="frow">
                <span>Open password</span>
                <input
                  type="password"
                  value={userPassword}
                  aria-label="Open password"
                  onChange={(e) => setUser(e.target.value)}
                />
              </label>
              {/*
                ⚠⚠ The sentence that stops the blank case reading as "no security".
                It is the common one and it is genuinely encrypted.
              */}
              <p className="hint">
                {userPassword
                  ? "Anyone opening the file will be asked for this."
                  : "Leave blank and the file opens with no prompt — it is still encrypted, and the restrictions below still apply."}
              </p>

              <p className="hint"><strong>Allowed in the protected file</strong></p>
              {SECURITY_PERMISSION_ROWS.map((r) => (
                <label className="frow" key={r.cap}>
                  <span>{r.label}{r.note ? <><br /><small>{r.note}</small></> : null}</span>
                  <input
                    type="checkbox"
                    checked={perms[r.cap]}
                    aria-label={r.label}
                    onChange={() => toggle(r.cap)}
                  />
                </label>
              ))}

              {hasMarkups && (
                <label className="frow">
                  <span>Include current markups</span>
                  <input
                    type="checkbox"
                    checked={includeMarkups}
                    aria-label="Include current markups"
                    onChange={(e) => setIncludeMarkups(e.target.checked)}
                  />
                </label>
              )}

              {/*
                ⚠⚠⚠ The consequence, said plainly rather than discovered. Acrobat and
                Revu change the open document; this writes a copy, for the reason in
                the header. A user who protects and keeps editing must not believe
                the original is protected.
              */}
              <p className="hint">{protectCopyNotice(documentName)}</p>
            </>
          )}
        </div>
        <footer className="modal-foot">
          {onBatchProtect && (
            <button
              className="tool"
              disabled={removeBusy}
              onClick={() => {
                onClose();
                onBatchProtect();
              }}
            >
              Batch Protect…
            </button>
          )}
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={removeBusy}>{tr("submittal.cancel")}</button>
          {isEncrypted ? (
            <button
              className="btn"
              disabled={!onRemoveSecurity || removeBusy}
              onClick={() => void handleRemove()}
            >
              {removeBusy ? "Removing…" : tr("dlg.security.remove")}
            </button>
          ) : (
            <button
              className="btn"
              disabled={!ready}
              title={ready ? undefined : "An owner password is required"}
              onClick={() => {
                onProtect({ ownerPassword, userPassword, permissions: perms, includeMarkups });
                onClose();
              }}
            >
              Protect
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
