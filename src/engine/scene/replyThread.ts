import type { Markup } from "./markup";

/**
 * A markup's thread flattened for display: **DEPTH-FIRST**, each row with its
 * indent depth.
 *
 * ⚠⚠ **A reply can answer another reply** — measured in Revu, whose `/IRT`
 * points at the reply rather than the markup. Rendering flat would say two
 * separate conversations were one.
 *
 * ⚠⚠ **AND THE ORDER IS PART OF THE NESTING, WHICH THIS MISSED.** The first
 * version returned FILE order with a depth attached, so the fixture's thread
 * rendered:
 *
 * ```
 *   ↳ Agreed, it is 2400 not 2450
 *   ↳ Fixed on rev C
 *     ↳ Nested: replying to the reply     ← indented under the WRONG parent
 * ```
 *
 * The nested reply answers *"Agreed…"*, but sat under *"Fixed on rev C"* and
 * read as an answer to it. Measured in Revu 20 on 2026-08-20 — both its Markups
 * List and its on-sheet hover tooltip put a reply's children immediately after
 * it, before the next sibling:
 *
 * ```
 *   ▾ ↳ Re: Rectangle        Agreed, it is 2400 not 2450
 *       ↳ Re: Re: Rectangle  Nested: replying to the reply
 *     ↳ Re: Rectangle        Fixed on rev C
 * ```
 *
 * ⚠ `docs/REPLIES.md` §3 recorded this as *"`Re: Rectangle`, then
 * `Re: Re: Rectangle`, nested"* — which is the ORDER as well as the indent, and
 * only the indent was built. **An indent without the ordering is worse than a
 * flat list: it makes a specific and wrong claim about who answered whom.**
 *
 * ⚠ Children keep their FILE order among themselves — that is chronological,
 * and it is how a conversation reads.
 *
 * ⚠ Orphans (an `inReplyTo` naming a reply that is not here) are emitted at
 * depth 0 in file order rather than dropped: losing a comment because its parent
 * is missing is worse than showing it at the wrong indent.
 *
 * ⚠⚠ **A cycle cannot hang this, and the reason is the SWEEP, not the walk.**
 * Every reply is pushed into exactly ONE `kids` list, so a cycle's members are
 * reachable only from each other and never from a root — `walk` simply never
 * enters one. The pass after it then gives each unvisited reply a row. ⚠ That is
 * why a cycle renders flat at depth 0 rather than not at all.
 */
export function replyRows(m: Markup): { reply: NonNullable<Markup["replies"]>[number]; depth: number }[] {
  type R = NonNullable<Markup["replies"]>[number];
  const replies = m.replies;
  if (!replies?.length) return [];
  const byId = new Map(replies.map((r) => [r.id, r]));

  /** Children of a given reply id, in file order; `undefined` = the markup's own. */
  const kids = new Map<string | undefined, R[]>();
  for (const r of replies) {
    // ⚠ An `inReplyTo` we cannot resolve is treated as markup-level, so the
    // reply still appears. Same rule the depth walk used.
    const key = r.inReplyTo && byId.has(r.inReplyTo) ? r.inReplyTo : undefined;
    const list = kids.get(key) ?? [];
    list.push(r);
    kids.set(key, list);
  }

  const out: { reply: R; depth: number }[] = [];
  const emitted = new Set<string>();
  const walk = (parent: string | undefined, depth: number): void => {
    for (const r of kids.get(parent) ?? []) {
      /**
       * ⚠⚠ **UNREACHABLE, and kept deliberately — proved by mutation.** Removing
       * this line fails NO test, because `kids` gives every reply exactly one
       * parent list, so `walk` cannot arrive at the same reply twice. It is
       * structural insurance for the day someone lets a reply hang off two
       * parents, at which point this is the difference between a duplicate row
       * and an infinite recursion.
       *
       * ⚠ It is NOT what makes a cycle safe — the sweep below is. Do not read
       * this line as the cycle guard and delete that one.
       */
      if (emitted.has(r.id)) continue;
      emitted.add(r.id);
      out.push({ reply: r, depth });
      walk(r.id, depth + 1);
    }
  };
  walk(undefined, 0);

  // ⚠ Anything a cycle kept out of the walk still gets a row. A comment that is
  // hard to place is not a comment to hide.
  for (const r of replies) if (!emitted.has(r.id)) out.push({ reply: r, depth: 0 });
  return out;
}

export type Reply = NonNullable<Markup["replies"]>[number];

/**
 * Append a reply to a markup's thread.
 *
 * ⚠ `inReplyTo` absent = answering the MARKUP; present = answering a REPLY,
 * which Revu produces and nests. Both go through here so the two paths cannot
 * drift.
 *
 * ⚠ No `modifiedAt`: a reply nobody has edited must not carry an edit time, or
 * the panel puts "edited" beside a comment as it is written. `/M` is derived
 * from `createdAt` on export in that case — `pdfAnnots.ts`.
 */
export function addReply(
  m: Markup,
  fields: { id: string; author: string; text: string; at: number; inReplyTo?: string },
): Reply[] {
  return [
    ...(m.replies ?? []),
    {
      id: fields.id,
      author: fields.author,
      createdAt: fields.at,
      text: fields.text,
      ...(fields.inReplyTo ? { inReplyTo: fields.inReplyTo } : {}),
    },
  ];
}

/**
 * Rewrite one reply's text, stamping the modification time.
 *
 * ⚠⚠ **`createdAt` is left alone and `modifiedAt` moves.** That is the answer to
 * the standing question of whether editing a reply rewrites `/M` — it does, and
 * `/CreationDate` stays put, which is what ISO 32000-1 §12.5.2 says the two keys
 * mean and what Revu's own files do.
 *
 * ⚠ It does NOT follow that a differing `/M` means a human edited the comment.
 * Revu writes one on every reply, trailing creation by the seconds it took to
 * type — see the Date column, where an "edited" marker was built and withdrawn
 * for exactly this reason. We write `/M` for fidelity, not to make a claim.
 */
export function editReply(m: Markup, id: string, text: string, at: number): Reply[] {
  return (m.replies ?? []).map((r) => (r.id === id ? { ...r, text, modifiedAt: at } : r));
}

/**
 * Remove one reply, RE-PARENTING its answers rather than orphaning them.
 *
 * ⚠⚠ Deleting the middle of a thread must not take the replies below it. They
 * are re-pointed at what the deleted reply itself answered, so the conversation
 * survives one level shallower instead of losing comments nobody asked to
 * delete. ⚠ A reply that answered the MARKUP has no `inReplyTo`, so its children
 * correctly become markup-level replies — which is why this deletes the key
 * rather than writing `undefined` into it.
 */
export function deleteReply(m: Markup, id: string): Reply[] {
  const gone = (m.replies ?? []).find((r) => r.id === id);
  if (!gone) return m.replies ?? [];
  return (m.replies ?? [])
    .filter((r) => r.id !== id)
    .map((r) => {
      if (r.inReplyTo !== id) return r;
      const { inReplyTo: _drop, ...rest } = r;
      return gone.inReplyTo ? { ...rest, inReplyTo: gone.inReplyTo } : rest;
    });
}

/**
 * Whether this session may rewrite or remove a given reply.
 *
 * ⚠⚠ **Own replies only**, matched on the author name this app writes
 * (`currentAuthor()` — the same value every markup-creating
 * path here already uses, so a reply and the markup it answers agree about who
 * you are). Editing a consultant's comment in place, under their name, is
 * forgery; the round trip's whole value is that their words come back as they
 * wrote them. A reply carrying a review `status` is never editable text.
 *
 * ⚠ Case- and space-insensitive: "Lee Ross" and "lee ross" are one person,
 * and a trailing space in a settings field must not lock someone out of their
 * own comments.
 */
export function canEditReply(r: Reply, me: string): boolean {
  if (r.status) return false;
  const norm = (x: string) => x.trim().toLowerCase();
  return !!norm(me) && norm(r.author) === norm(me);
}
