import { useEffect } from "react";
import { useAiApprovalStore } from "../../state/aiApprovalStore";

/**
 * The approval gate's dialog (`spec_hard.md` §H1.3).
 *
 * ⚠⚠ **It renders the RESOLVED PARAMS and cannot render anything else.** §H1.3:
 * *"the model saying 'I'll tidy up a few strays' while dispatching
 * `markup.delete` with 400 ids is exactly the failure to design against."* The
 * pending request carries `{name, input}` only, because that is all `ConfirmFn`
 * receives — the assistant's prose is not available here to render by mistake.
 *
 * ⚠ **This component holds no logic**, and that is deliberate rather than
 * stylistic: this repo has no jsdom and no React testing library, so anything
 * inside a component can only be checked by scanning its source. Queueing,
 * session pre-approval and `NEVER_AUTO` all live in `state/aiApprovalStore`,
 * where they are tested properly.
 *
 * ⚠ **Every className here EXISTS in `tokens.css`** and is asserted by a test.
 * Nothing type-checks a className: an invented one renders as an unstyled box
 * and passes all five gates. `tokens.css` is also shared byte-for-byte with
 * `amalgative_draft`, so adding a rule means a second commit in a second repo —
 * which is why this reuses `modal` / `btn-row` / `tool` / `hint` rather than
 * introducing anything.
 */
export function ApprovalDialog() {
  const queue = useAiApprovalStore((s) => s.queue);
  const approve = useAiApprovalStore((s) => s.approve);
  const decline = useAiApprovalStore((s) => s.decline);
  const approveForSession = useAiApprovalStore((s) => s.approveForSession);

  // ⚠ One at a time, oldest first. The agent loop awaits each confirm before
  // making the next call, so a queue longer than one means two overlapping
  // turns — showing them stacked would let a click answer the wrong request.
  const pending = queue[0];

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        decline(pending.id);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pending?.id, decline]);

  if (!pending) return null;

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-label="Action approval">
        <div className="modal-body">
          <h4>The assistant wants to run an action</h4>
          <p className="hint">
            This is what it will run, with the values it chose — not what it said it would do.
          </p>

          <div className="frow">
            <span>Action</span>
            <span>{pending.name}</span>
          </div>

          {/* The resolved params, verbatim. A summary here would reintroduce
              exactly the gap between prose and effect that §H1.3 is about.

              ⚠ A BARE `<pre>` with inline styles, deliberately. The first
              version used `className="pnl-pre"`, which exists nowhere in
              `tokens.css` — it would have rendered unstyled and passed all five
              gates. A new rule is not the fix either: `tokens.css` is shared
              byte-for-byte with `amalgative_draft`, so it would mean a second
              commit in a second repo. Inline styles are type-checked, scoped,
              and cost nothing. `<pre>` inherits colour, so it themes correctly.

              ⚠ `overflow: auto` matters: `markup.delete` with 400 ids is
              §H1.3's own example, and a params block that overflows its dialog
              hides the very thing the user is being asked to approve. */}
          <pre
            style={{
              maxHeight: "40vh",
              overflow: "auto",
              margin: "8px 0",
              fontSize: "0.85em",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {JSON.stringify(pending.input, null, 2)}
          </pre>

          {pending.neverAuto && (
            <p className="pnl-note">
              This action removes content or writes a file, so it is confirmed every time and cannot
              be approved for the session.
            </p>
          )}
        </div>

        <div className="btn-row">
          <button type="button" className="tool" onClick={() => decline(pending.id)}>
            Decline
          </button>
          <button
            type="button"
            className="tool"
            disabled={pending.neverAuto}
            title={
              pending.neverAuto
                ? "Destructive or file-writing actions require confirmation every time"
                : undefined
            }
            onClick={() => approveForSession(pending.id)}
          >
            Approve for this session
          </button>
          <button type="button" className="tool" onClick={() => approve(pending.id)}>
            Approve once
          </button>
        </div>
      </div>
    </div>
  );
}
