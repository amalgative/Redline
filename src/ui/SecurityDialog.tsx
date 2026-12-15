import { useEffect, useState } from "react";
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
  onClose: () => void;
  onProtect: (opts: {
    ownerPassword: string;
    userPassword: string;
    permissions: Permissions;
  }) => void;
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

const ROWS: { cap: Capability; label: string; note?: string }[] = [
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

export function SecurityDialog({ open, documentName, onClose, onProtect }: Props) {
  const [ownerPassword, setOwner] = useState("");
  const [userPassword, setUser] = useState("");
  const [perms, setPerms] = useState<Permissions>({ ...ALL_ALLOWED });

  /**
   * ⚠⚠⚠ **RESET ON OPEN — AND A PROBE CONTROL FOUND THIS, NOT A REVIEW.**
   *
   * `if (!open) return null` renders nothing but does NOT unmount, so `useState`
   * survives every close. Measured 2026-09-07: protecting one file with printing
   * denied and then reopening the dialog produced a SECOND file with printing
   * denied — identical `/P` flags — from a form the user believed showed
   * defaults. The probe's control ("a different choice produces a different
   * file") is the only thing that caught it; every other check passed.
   *
   * ⚠⚠ **The passwords are the worse half.** They persisted too, so the owner
   * password for document A sat in the field while protecting document B — and
   * a `type="password"` field shows dots, so it looks blank-ish and reads as
   * fresh. Protecting B with A's password silently is a security defect, not an
   * inconvenience.
   *
   * ▶ Defaults every time. A user protecting several files in a row re-ticks;
   * that is the cheap direction, and the expensive one is invisible.
   */
  useEffect(() => {
    if (!open) return;
    setOwner("");
    setUser("");
    setPerms({ ...ALL_ALLOWED });
  }, [open]);

  useModalEscape(open, onClose);

  if (!open) return null;

  const toggle = (cap: Capability) => setPerms((p) => ({ ...p, [cap]: !p[cap] }));
  /* ⚠ The owner password is the only thing that makes `/P` mean anything, so it
     gates the button rather than being validated after the fact. */
  const ready = ownerPassword.trim().length > 0;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Security" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>Security</strong></header>
        <div className="modal-body">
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
          {ROWS.map((r) => (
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

          {/*
            ⚠⚠⚠ The consequence, said plainly rather than discovered. Acrobat and
            Revu change the open document; this writes a copy, for the reason in
            the header. A user who protects and keeps editing must not believe
            the original is protected.
          */}
          <p className="hint">{protectCopyNotice(documentName)}</p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>Cancel</button>
          <button
            className="btn"
            disabled={!ready}
            title={ready ? undefined : "An owner password is required"}
            onClick={() => {
              onProtect({ ownerPassword, userPassword, permissions: perms });
              onClose();
            }}
          >
            Protect
          </button>
        </footer>
      </div>
    </div>
  );
}
