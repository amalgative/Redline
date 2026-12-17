import { useEffect } from "react";
import { useConfirmStore } from "../state/confirmStore";
import { usePromptStore } from "../state/promptStore";
import { useT } from "./useT";

/**
 * The app's confirmation dialog — what `window.confirm` was supposed to be.
 *
 * ⚠⚠ **`window.confirm` presents nothing and returns truthy in this build**, so
 * nine destructive actions shipped with no guard at all. See
 * `state/confirmStore.ts` for the measurement; this renders what that store
 * queues.
 *
 * ⚠ **This component holds no logic**, and as with `ApprovalDialog` that is a
 * testability decision rather than a stylistic one: no jsdom, no React testing
 * library, so anything in here can only be checked by scanning its source.
 * Queueing, id matching and the refuse-on-teardown answer are in the store.
 *
 * ⚠ **Every className here EXISTS in `tokens.css`** and is asserted by a test.
 * Nothing type-checks a className — an invented one renders as an unstyled box
 * and passes every gate. `tokens.css` is shared byte-for-byte with
 * `amalgative_draft`, so a new rule means a second commit in a second repo;
 * this reuses `modal-backdrop` / `modal` / `modal-body` / `btn-row` / `tool`.
 *
 * ⚠ **No danger variant, deliberately.** The design system has none, and giving
 * the destructive button the accent style would make the risky action look like
 * the recommended one — `VersionPanel` already records that decision for
 * "Restore anyway". The guard is the sentence naming what will happen, and the
 * verb on the button; not the colour.
 */
export function ConfirmDialog() {
  const t = useT();
  const queue = useConfirmStore((s) => s.queue);
  const answer = useConfirmStore((s) => s.answer);

  // ⚠ One at a time, oldest first — the same rule as the approval queue. Every
  // caller awaits its own answer, so a queue longer than one means two
  // independent asks overlapped, and stacking them would let one click answer
  // the wrong question.
  const pending = queue[0];

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && usePromptStore.getState().queue.length === 0) {
        e.preventDefault();
        e.stopPropagation();
        answer(pending.id, "cancel");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pending?.id, answer]);

  if (!pending) return null;

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-label={t("dialog.confirmation")}>
        <div className="modal-body">
          {/* ⚠ `white-space: pre-wrap`: several of these messages are written as
              paragraphs separated by blank lines (the force-restore one names
              what will happen in three), and collapsing them puts the warning
              and the question on one run-on line. */}
          <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{pending.message}</p>
        </div>

        {/*
          ⚠ `modal-foot` + `spacer`, which is what every other dialog in this app
          uses (Settings, Print, Preflight…). This was a bare `btn-row`, so the
          buttons sat LEFT-aligned and all three carried the same weight — the
          one dialog in the product that did not look like the product.
          ▶ The ORDER below is unchanged and deliberate; only the alignment and
          the confirm button's emphasis move.
        */}
        <footer className="modal-foot">
          <span className="spacer" />
          {/* ⚠ Cancel FIRST and focused, so a stray Return or a click landing
              where the previous dialog's button was refuses rather than
              proceeds — the same direction the store's teardown answer takes. */}
          <button type="button" className="tool" autoFocus onClick={() => answer(pending.id, "cancel")}>
            {t("dialog.cancel")}
          </button>
          {/*
            ⚠⚠ The third button, and it sits BETWEEN Cancel and the confirm.
            "Don't Save" discards work; putting it where a two-button dialog's
            confirm used to be would hand it every stray click aimed at the old
            layout. The confirming verb stays last, which is where it has always
            been, so muscle memory keeps meaning the same thing.
          */}
          {pending.denyLabel && (
            <button type="button" className="tool" onClick={() => answer(pending.id, "deny")}>
              {pending.denyLabel}
            </button>
          )}
          {/* ⚠ `.btn` (accent) — the app's primary-action class, as Settings'
              Done uses. It carries the emphasis; Cancel still holds the focus. */}
          <button type="button" className="btn" onClick={() => answer(pending.id, "confirm")}>
            {pending.confirmLabel}
          </button>
        </footer>
      </div>
    </div>
  );
}
