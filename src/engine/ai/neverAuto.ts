/**
 * Actions that must NEVER run unattended, even when the user has pre-approved
 * the action name for the session (`spec_hard.md` §H1.3).
 *
 * Kept separate from `gate.ts` so boot-time stores (`aiApprovalStore.ts`) do
 * not pull `conductor` / `gateTable` into the cold-boot entry chunk.
 *
 * The test applied, rather than taste:
 *
 *  1. **Destroys or overwrites work that is not on the undo stack** — writes a
 *     file to a caller-supplied path (which may exist), replaces document
 *     bytes, or discards unsaved state.
 *  2. **Removes user content** — deletes markups, layers or pages.
 *  3. **Is irreversible in the produced artefact** even if the app can undo it.
 *
 * ⚠ Ordinary `mutate` actions are NOT here. They route the command bus, so one
 * ⌘Z reverses them (§H1.3: "undo is the backstop, not the control"). Drawing a
 * rectangle unattended is a nuisance; overwriting a drawing set is not.
 */
export const NEVER_AUTO: ReadonlySet<string> = new Set([
  // ── 2. removes user content ───────────────────────────────────────────────
  "markup.delete",
  "layer.delete",
  "page.delete",
  "page.replace",
  "page.reorder",
  "space.delete",

  // ── 1/3. writes a file to a caller-supplied path, which may already exist ─
  "export.pdf",
  "export.docx",
  "export.pptx",
  "export.xlsx",
  "export.xfdf",
  "export.markupList",
  "export.summaryReport",
  "export.quantityLinksAmqty",
  "record.promoteSelection",
  "document.optimize",
  "document.repair",
  /* §438 / §758 — File ▸ Combine. ⚠ Same rule as set.combine below: the gate is
     on the ACTION, not the argument. `outputPath` is optional and the action
     returns bytes without it, but an action that CAN write a caller-supplied
     path must be confirmed whether or not this particular call does. */
  "document.combine",
  "batch.compare",
  "batch.overlay",
  "batch.rotate",
  "batch.crop",
  "batch.split",
  "batch.headers",
  "batch.stamp",
  "batch.watermark",
  /* ⚠⚠ §39.0's macro runner, and the STRONGEST case in this list rather than
     another row of it. Every other entry writes ONE kind of thing; this one
     writes a file per input AND runs an arbitrary list of actions into each
     document on the way — so a single auto-approved call is every action in
     somebody else's macro, unattended, over a whole drawing set. The macro is a
     JSON string parameter, which is exactly the shape an injected instruction
     arrives in. It also OPENS each file, which no other batch action does. */
  "batch.macro",
  /* ⚠ Writes an ENCRYPTED file to a caller-supplied path. An AI action that
     can silently protect someone's drawing — with a password only it knows —
     is the worst auto-approve in this registry. */
  "security.set",
  "batch.slipSheet",
  "batch.flatten",
  "batch.reduce",
  "batch.ocr",
  /* ⚠⚠⚠ §55's hot folders, and `hotfolder.start` is a STRONGER case than
     `batch.macro` above rather than an equal one. `batch.macro` runs somebody's
     macro over a folder ONCE, on files the caller named. This runs it over every
     file anyone drops into a directory, for ever, after the call has returned —
     so a single auto-approved dispatch is an unbounded number of future macro
     runs over inputs nobody has chosen and nobody will look at. `hotfolder.sweep`
     is the same thing for one pass; `hotfolder.stop` is here because stopping a
     firm's overnight processing unattended is its own quiet damage.
     ⚠ `hotfolder.status` is deliberately ABSENT — it is a `read`. */
  "hotfolder.start",
  "hotfolder.sweep",
  "hotfolder.stop",
  // §1188 / §1190 — Publish writes the whole Set to a caller-supplied path.
  // ⚠ Both take `outputPath` OPTIONALLY and return bytes when it is absent, but
  // the gate is on the action, not the argument: an action that can write a
  // path must be confirmed whether or not this particular call does.
  "set.combine",
  "set.package",

  // ── 2. removes user content: replaces EVERY markup on the document ────────
  // ⚠ `version.checkout` is a `mutate` and one ⌘Z reverses it, so by the rule
  // above it would stay out. It is here anyway, for the same reason
  // `page.replace` and `space.delete` are: it discards the whole current
  // markup set, and with `force` it will do that onto a sheet the commit was
  // never drawn against. "Undo is the backstop, not the control."
  "version.checkout",

  // ── 1. replaces the open document's bytes, off the undo stack ─────────────
  "document.setProperties",
  "attachment.add",
  "form.setValue",
  "form.addField",
  // §1688 — can make a field read-only or hidden, off the undo stack.
  "form.setFieldProperties",
  /**
   * ⚠⚠ These three were MISSING from this list until 2026-08-06, and the gap
   * was an omission rather than a decision — confirmed with the owner before
   * widening the list, because a safety list that grows by inference is one
   * nobody can reason about.
   *
   * All three rewrite the document's bytes off the undo stack, exactly like
   * `form.setValue` and `form.addField` above. `form.removeField` is the
   * sharpest: it deletes a field AND every widget it owns — a radio group's
   * buttons go with it — and ⌘Z does not reach it.
   */
  "form.setFieldRequired",
  "form.renameField",
  "form.removeField",

  // ⚠ flatten.apply destroys editable markups. Its recovery is IN MEMORY and
  // dies with the document (§0.8), so it is not an undo.
  "flatten.apply",

  // ⚠ set.new / set.open replace the open Set. Both refuse when it has unsaved
  // edits — but "refuses sometimes" is not a reason to let it run unattended.
  "set.new",
  "set.open",

  // ── Printing ──────────────────────────────────────────────────────────────
  // ⚠⚠ **PAPER IS THE ONE RESOURCE IN THIS APP NO UNDO REACHES AT ALL.** Every
  // other destructive action here loses data that a file, a backup or a
  // re-import can restore. A spooled job is toner on a sheet that has left the
  // building in a contractor's hand; `print.batch` and `set.print` are the same
  // thing multiplied by a drawing set.
  // ⚠ These are `effect`, so they already default to `confirm` — but WITHOUT
  // this entry a single "don't ask again" makes them auto FOR EVER. That is
  // exactly what NEVER_AUTO is for: not the default, but the ceiling.
  // ⚠ `print.compose` is deliberately ABSENT. It is a `read` that returns bytes
  // and sends them nowhere, which is the whole reason it was registered as one.
  "print.job",
  "print.batch",
  "set.print",

  // ── Digital IDs (spec_hard §H6.3) ─────────────────────────────────────────
  /**
   * ⚠⚠ **`id.delete` DESTROYS A PRIVATE KEY, and this app holds the only copy
   * it knows about.** Every other rule-2 entry loses something a file, a backup
   * or a re-import restores. A key does not come back: unless the user still
   * has the original `.p12` somewhere, the identity is gone permanently, and so
   * is any future signature that would have needed it. It is `effect`, so it
   * already defaults to `confirm` — this entry is the CEILING, stopping one
   * "don't ask again" from making it automatic for ever.
   *
   * ⚠⚠ **`id.trust` is here on a different argument, and it is not rule 1, 2 or
   * 3.** It destroys nothing; it decides WHOM THE USER BELIEVES. A certificate
   * added to the trust store is what makes a signature read as coming from a
   * known party, so an agent that adds one unattended has quietly widened the
   * set of documents this app will vouch for — and the certificate would
   * ordinarily arrive from outside, in an email or a web page, which is exactly
   * where an injected instruction comes from too. Same shape as `security.set`:
   * the danger is not the bytes written, it is the security question answered
   * by something other than the user.
   *
   * ⚠ `id.list` and `id.export` are deliberately ABSENT — both are `read`, and
   * a certificate is public by definition. ⚠ `id.import` and `id.generate` are
   * absent because they are **not registered as actions at all**; the reason is
   * in `conductor/actions.ts` and it is about the passphrase, not the gate.
   */
  "id.delete",
  "id.trust",
  /**
   * ⚠⚠ **UNTRUST IS AS DANGEROUS AS TRUST, IN THE OTHER DIRECTION.** `id.trust`
   * widens what this app will vouch for; `id.untrust` narrows it — and an agent
   * quietly removing the certificate a firm checks its consultants' drawings
   * against would make every one of those signatures read as coming from a
   * stranger. Both are security questions, and neither may be answered
   * unattended.
   * ⚠ It also ends in `.untrust`, which `gate.test.ts`'s name-shaped sweep does
   * NOT catch — that one looks for `.delete`/`.replace`/`.reorder`. This entry
   * is here on the argument, not because a test demanded it.
   */
  "id.untrust",

  // ── The agent itself ──────────────────────────────────────────────────────
  // ⚠ This one BREAKS the stated rule above and is here deliberately.
  // `ai.runProfile` is an ordinary `mutate`: it routes the command bus and one
  // ⌘Z reverses the whole turn, so by criteria 1–3 it would stay out. What the
  // criteria do not model is UNBOUNDEDNESS — a single dispatch is an entire
  // agent turn, which is up to `MAX_STEPS` provider round-trips and however
  // many mutations they choose, none of them named in the call that started it.
  // Undo brings the document back; it does not bring the tokens back.
  // ⚠ It is the SECOND line of defence, not the first: `AI_NAMESPACE_PREFIX`
  // keeps `ai.*` out of every profile's allow-list, which stops the call before
  // the gate ever sees it. This entry is what protects the property if somebody
  // ever writes a custom profile by hand.
  "ai.runProfile",
]);
