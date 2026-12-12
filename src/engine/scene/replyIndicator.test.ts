import { test } from "node:test";
import assert from "node:assert/strict";
import type { Markup } from "./markup.ts";
import { REPLY_BADGE, hitReplyBadge, replyBadgeLabel, replyBadgeRect, replyPreview } from "./replyIndicator.ts";

const B = { minX: 100, minY: 200, maxX: 300, maxY: 260 };

test("⚠⚠ the badge hangs BELOW the markup, right edge flush — Revu's measured anchor", () => {
  /**
   * ⚠ Measured in Revu 20, 2026-08-20: its indicator's right edge is +1 px from
   * the markup's right edge and its top is 7 px below the markup's bottom. We
   * had it TOP-right, which was a guess — the placement is free parity and
   * someone working one drawing in both tools should look in one corner.
   *
   * ⚠⚠ A badge overlapping the markup would hide what the markup is for — a
   * dimension's own measurement, a flag's caption. Clear of the box on the axis
   * it is pushed along is the part that must hold.
   */
  const r = replyBadgeRect(B, 3);
  assert.equal(r.x + r.w, B.maxX, "the badge's right edge is not flush with the markup's");
  assert.ok(r.y >= B.maxY, `the badge overlaps the markup instead of hanging below it (${r.y} < ${B.maxY})`);
  assert.equal(r.y - B.maxY, 7, "the gap below the markup is not Revu's measured 7 px");
});

test("⚠ the badge grows LEFTWARDS — the anchor stays put as a thread grows", () => {
  // ⚠ Otherwise the badge drifts sideways as replies arrive, which reads as the
  // markup moving. Right-aligned means the corner it marks never changes.
  const one = replyBadgeRect(B, 1);
  const many = replyBadgeRect(B, 250);
  assert.equal(one.x + one.w, many.x + many.w, "the right edge moved when the count grew");
  assert.ok(many.x < one.x, "the badge did not grow leftwards");
  assert.equal(one.y, many.y, "the badge changed height band with the count");
});

test("⚠ the badge WIDENS for a longer count — a two-digit thread is not clipped", () => {
  // ⚠ The control is that 1 and 9 are the SAME width: widening per digit is the
  // rule, not widening per value.
  const one = replyBadgeRect(B, 1);
  const nine = replyBadgeRect(B, 9);
  const twelve = replyBadgeRect(B, 12);
  const many = replyBadgeRect(B, 500);
  assert.equal(one.w, nine.w, "the badge width tracked the VALUE rather than the digit count");
  assert.ok(twelve.w > one.w, `two digits did not widen the badge (${twelve.w} vs ${one.w})`);
  assert.ok(many.w > twelve.w, `"99+" did not widen past two digits (${many.w} vs ${twelve.w})`);
  assert.ok(one.w >= REPLY_BADGE.h, "a single-digit badge is narrower than it is tall — not a pill");
});

test("⚠ the count caps at 99+ rather than growing without limit", () => {
  assert.equal(replyBadgeLabel(1), "1");
  assert.equal(replyBadgeLabel(99), "99", "99 is exact — the cap starts ABOVE it");
  assert.equal(replyBadgeLabel(100), "99+");
  assert.equal(replyBadgeLabel(5000), "99+");
});

test("⚠ the hit test matches the drawn rect, edges included", () => {
  /**
   * ⚠ Off-by-one here is invisible: the badge draws where the cursor is not, and
   * the only symptom is a hover that "sometimes" works. The corners are the
   * cases a centre-point check would pass while being wrong.
   */
  const r = replyBadgeRect(B, 2);
  assert.equal(hitReplyBadge({ x: r.x + r.w / 2, y: r.y + r.h / 2 }, r), true, "the centre missed");
  assert.equal(hitReplyBadge({ x: r.x, y: r.y }, r), true, "the top-left corner missed");
  assert.equal(hitReplyBadge({ x: r.x + r.w, y: r.y + r.h }, r), true, "the bottom-right corner missed");
  assert.equal(hitReplyBadge({ x: r.x - 1, y: r.y + r.h / 2 }, r), false, "a point left of the badge hit");
  assert.equal(hitReplyBadge({ x: r.x + r.w / 2, y: r.y + r.h + 1 }, r), false, "a point below the badge hit");
});

const mk = (replies: unknown[]) => ({ id: "m", type: "rectangle", replies } as unknown as Markup);

test("⚠⚠ the preview is DEPTH-FIRST and carries the indent — Revu's own tooltip nests", () => {
  /**
   * ⚠ Measured in Revu 20, 2026-08-20: its on-sheet tooltip reads
   *
   * ```
   *   The owner : Agreed, it is 2400 not 2450
   *     The owner : Nested: replying to the reply
   *   The owner : Fixed on rev C
   * ```
   *
   * A flat card says a reply answering another reply answered the markup.
   */
  const m = mk([
    { id: "a", author: "Lee", createdAt: 1, text: "Agreed" },
    { id: "b", author: "Lee", createdAt: 2, text: "Fixed on rev C" },
    { id: "c", author: "Lee", createdAt: 3, text: "Nested", inReplyTo: "a" },
  ]);
  assert.deepEqual(
    replyPreview(m, 5).lines.map((l) => `${l.depth}:${l.text}`),
    ["0:Agreed", "1:Nested", "0:Fixed on rev C"],
    "the card is not in Revu's depth-first order, or lost the indent",
  );
});

test("⚠ truncation CLAMPS the indent — an indent pointing at a row that is not shown claims nothing", () => {
  /**
   * ⚠⚠ Keeping the newest can cut a parent away from its child. Left as-is the
   * surviving child would render indented under a row that is no longer there,
   * which reads as an answer to whatever happens to be above it — the exact
   * defect this ordering work exists to fix, reintroduced by the truncation.
   */
  const m = mk([
    { id: "a", author: "A", createdAt: 1, text: "root" },
    { id: "b", author: "B", createdAt: 2, text: "child", inReplyTo: "a" },
    { id: "c", author: "C", createdAt: 3, text: "grandchild", inReplyTo: "b" },
  ]);
  const { lines, more } = replyPreview(m, 2);
  assert.deepEqual(lines.map((l) => l.text), ["child", "grandchild"], "the wrong end was kept");
  assert.deepEqual(lines.map((l) => l.depth), [0, 1], "the indent was not rebased onto what survived");
  assert.equal(more, 1);
});

test("⚠ the preview keeps the NEWEST replies and says how many it dropped", () => {
  /**
   * ⚠⚠ Truncating from the newest end would show a reviewer the start of a
   * conversation they have already read, and hide the reply that just arrived —
   * the one deciding whether to open the thread at all.
   */
  const m = mk([1, 2, 3, 4, 5].map((n) => ({ id: `r${n}`, author: `A${n}`, createdAt: n, text: `t${n}` })));
  const { lines, more } = replyPreview(m, 3);
  assert.deepEqual(lines.map((l) => l.text), ["t3", "t4", "t5"], "the preview kept the oldest replies");
  assert.equal(more, 2, "the dropped count is wrong, so the card understates the thread");
});

test("⚠ a short thread is shown whole, with nothing claimed to be hidden", () => {
  const m = mk([{ id: "a", author: "A", createdAt: 1, text: "only" }]);
  const { lines, more } = replyPreview(m, 3);
  assert.deepEqual(lines, [{ author: "A", text: "only", depth: 0 }]);
  assert.equal(more, 0, "a one-reply thread reported hidden replies");
});

test("⚠⚠ a review STATE reads as the action it is, not as a blank line", () => {
  /**
   * States and comments are ONE list here (owner's call, `docs/REPLIES.md`), so
   * a state carries no `text`. Rendering it raw would put an author with an
   * empty message in the card — and dropping it would show a markup as
   * commented-on but never accepted.
   */
  const m = mk([
    { id: "a", author: "Bob", createdAt: 1, text: "agreed" },
    { id: "b", author: "Alice", createdAt: 2, text: "", status: "Accepted" },
  ]);
  const { lines } = replyPreview(m, 3);
  assert.deepEqual(lines, [
    { author: "Bob", text: "agreed", depth: 0 },
    { author: "Alice", text: "set status: Accepted", depth: 0 },
  ]);
});

test("⚠ a reply with no author shows a placeholder, not an empty name", () => {
  // ⚠ `/T` is optional in the file. "" would render as ": text" with a stray colon.
  const { lines } = replyPreview(mk([{ id: "a", author: "", createdAt: 1, text: "anon" }]), 3);
  assert.equal(lines[0].author, "—");
});

test("⚠ a markup with no thread previews nothing", () => {
  assert.deepEqual(replyPreview({ id: "m", type: "rectangle" } as unknown as Markup), { lines: [], more: 0 });
});
