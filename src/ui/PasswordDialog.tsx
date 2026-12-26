import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import { usePasswordStore } from "../state/passwordStore";
import { useModalEscape } from "./useModalEscape";

/**
 * §H7 Phase 1's prompt — "this PDF needs a password".
 *
 * ⚠⚠ **Without this, a password-protected PDF could not be opened at all.**
 * `PdfJsRenderer` has implemented the whole retry since Phase 1 — three
 * attempts, "needed" vs "incorrect", a clean give-up — and its only caller was a
 * test. This component and `state/passwordStore.ts` are the door.
 *
 * ⚠ **This component holds no logic**, as with `ConfirmDialog` and
 * `ApprovalDialog`, and for the same reason rather than a stylistic one: no
 * jsdom and no React testing library here, so anything in this file can only be
 * checked by scanning its source. Queueing, id matching and the give-up answer
 * are in the store, where they are tested.
 *
 * ⚠ **Every className here EXISTS in `theme/tokens.css`** and `classNames.test.ts`
 * asserts it. Nothing typechecks a className — an invented one renders as an
 * unstyled box and passes every other gate, which is exactly how a dialog once
 * shipped with eight of them. Reuses `modal-backdrop` / `modal` / `modal-head` /
 * `modal-body` / `frow` / `btn-row` / `tool`, so no new rule and therefore no
 * second commit in `amalgative_draft`.
 *
 * ⚠⚠ **The backdrop does NOT close this dialog, unlike most modals here.**
 * Dismissing by clicking away would resolve `null` and burn one of the three
 * attempts — and the user would see the count drop with no idea why. Cancel is
 * explicit, and it is the only way out besides answering.
 */
export function PasswordDialog() {
  const tr = useT();
  const queue = usePasswordStore((s) => s.queue);
  const answer = usePasswordStore((s) => s.answer);

  // One at a time, oldest first — the same rule as the confirm and approval
  // queues. Opening two protected documents asks twice, in order, each labelled.
  const pending = queue[0];

  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useModalEscape(!!pending, () => {
    if (pending) answer(pending.id, null);
  }, { ignoreOverlayCheck: true, capture: true });

  // ⚠ Clear the box between requests. Carrying the previous answer over would
  // re-submit one document's password into another's prompt, and on a retry it
  // would silently resubmit the password that was just rejected.
  useEffect(() => {
    setValue("");
    if (pending) input.current?.focus();
  }, [pending?.id]);

  if (!pending) return null;

  const give = (password: string | null) => answer(pending.id, password);

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-label={tr("dlg.password.title")}>
        <header className="modal-head">
          <strong>{tr("dlg.password.title")}</strong>
        </header>

        <div className="modal-body">
          {/* ⚠ The document is NAMED. A user opening several protected files is
              otherwise asked the same anonymous question repeatedly, and the
              queue is deliberately one-at-a-time. */}
          {/* ⚠ `question` is used verbatim when the caller supplied one — a
              macro replay has to say which STEP and which FIELD, and neither
              document sentence can be bent into that. */}
          <p style={{ margin: "0 0 8px" }}>
            {pending.question
              ? pending.question
              : pending.reason === "incorrect"
                ? `That password was not accepted for “${pending.name}”. Try again — attempt ${pending.attempt} of 3.`
                : `“${pending.name}” is password-protected. Enter the password to open it.`}
          </p>

          <label className="frow">
            <span>Password</span>
            <input
              ref={input}
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              /* ⚠ Return submits. The field is the only control a user touches
                 here, and a prompt that ignores Return reads as broken. */
              onKeyDown={(e) => {
                if (e.key === "Enter") give(value);
              }}
            />
          </label>
        </div>

        <footer className="modal-foot">
          <span className="spacer" />
          {/* ⚠ Cancel first, matching `ConfirmDialog`: a stray Return landing
              where the previous dialog's button was gives up rather than
              submitting an empty password and spending an attempt. */}
          <button type="button" className="tool" onClick={() => give(null)}>
            Cancel
          </button>
          {/* ⚠⚠ NOT disabled on an empty value. `""` is a legal PDF password —
              it is precisely what a permissions-only file carries — so refusing
              to submit it would make such a document unopenable. The store test
              pins this. */}
          {/* ⚠ Not always “Open”. A macro replay is not opening anything, and a
              button that says it is describes the wrong consequence — the next
              thing that happens is a step running. */}
          <button type="button" className="btn" onClick={() => give(value)}>
            {pending.reason === "macro" ? "Continue" : "Open"}
          </button>
        </footer>
      </div>
    </div>
  );
}
