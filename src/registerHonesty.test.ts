import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The two GENERATED censuses must agree with each other, and with themselves.
 *
 * `COMMAND_REGISTER.html` is the artefact the owner reads to decide what ships.
 * It is built from `register-gaps.json`, which is built from the censuses. Every
 * link in that chain is generated — and nothing anywhere asserted that the links
 * agree. Two failures were reachable, and neither would have looked like a bug:
 *
 * ⚠⚠ **A ROW CAN SAY `present` WHILE ITS ONLY DOOR IS A `soon()` SIGNPOST.**
 * `status` is `built.length ? "present" : hits.length ? "signposted" : "absent"`
 * (quoted from `tools/register-gaps.mjs`), so a capability whose menu item exists but
 * only opens a *coming soon* dialog can be counted as shipping if its evidence
 * is gathered from the wrong side. This repo has already shipped SIX
 * capabilities that were built, tested and reachable by nobody — the register
 * saying "Ships" over a door that opens onto nothing is the same defect with
 * the instrument agreeing with it.
 *
 * ⚠⚠ **A SUMMARY COUNT CAN DRIFT FROM THE LIST IT SUMMARISES.**
 * `menu-census.json` carries both `menus[]`/`signposted[]` and a `counts` block.
 * A reader quotes the count. **A NET COUNT IS BLIND TO ONE DOOR ADDED AND ONE
 * REMOVED** — `items: 254` is identical before and after, and the diff a human
 * would have to read to notice is 27 KB of generated JSON.
 *
 * ⚠ Neither assertion fires today, and that is stated rather than hidden: this
 * was written after a one-off query returned **0 matches**. A guard that has
 * never gone red is a guard whose failure has to be MANUFACTURED to be believed,
 * so both cases below were mutation-proved at the time of writing and the
 * mutations are recorded in the commit. A check that only ever passes is
 * indistinguishable from a check that cannot fail.
 *
 * ⚠ This reads the COMMITTED artefacts rather than regenerating them. That is
 * deliberate and it is the limitation: it proves the artefacts a reader will
 * open are self-consistent, NOT that they describe today's source. Regenerating
 * needs a driven dev server (`npm run census:menu`), which no unit test may
 * start. The freshness question belongs to `npm run register`; this one is
 * about whether the shipped page contradicts itself.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => JSON.parse(readFileSync(join(ROOT, f), "utf8"));
const CENSUS_ABSENT =
  !existsSync(join(ROOT, "menu-census.json")) || !existsSync(join(ROOT, "register-gaps.json"))
    ? "menu-census.json / register-gaps.json are internal register artifacts not included in the public snapshot"
    : false;

type Row = { op: string; status: string; evidence?: string[] };
type Register = {
  rows: Row[];
  counts: { total: number; present: number; partial: number; signposted: number; absent: number };
};
type Census = {
  signposted: string[];
  menus: { menu: string; items: { label: string; disabled?: boolean }[] }[];
  counts: { menus: number; items: number; signposted: number };
};

test("no row claims to SHIP on a door that only opens a `coming soon` dialog", { skip: CENSUS_ABSENT }, () => {
  const census: Census = read("menu-census.json");
  const rows: Row[] = (read("register-gaps.json") as Register).rows;

  /**
   * ⚠ Matched on the label with any trailing ellipsis removed, because the
   * register's evidence writes the door as `Automate ▸ OCR…` while the census
   * lists the bare item `OCR…`. Comparing the two raw strings matches NOTHING
   * and the guard would pass over every input — vacuous in the one direction
   * that looks identical to healthy from the outside.
   *
   * ⚠⚠⚠ **AND IT WAS A SUBSTRING TEST UNTIL 2026-09-10, WHICH IS THE OTHER
   * FAILURE — THE ONE A CONTROL FOR BLINDNESS CANNOT SEE.** `e.includes(s)`
   * was correct for exactly as long as no shipped label CONTAINED a signposted
   * one. `soon("OCR…")` under Automate reduces to the token `OCR`, and on
   * 2026-09-09 **Document ▸ Recognise Text (OCR)…** shipped — a real door,
   * really reachable, whose label ends in that token. The guard then reported
   * the register as LYING about the one capability that had just stopped being
   * a lie, and the message it printed was indistinguishable from a true hit.
   *
   * ▶ This is CLAUDE.md's rule in the wild: *a control catches a matcher that
   * cannot SEE; it does not catch one that matches too MUCH.* The `Automate ▸
   * OCR…` control below passed throughout — a substring matcher passes every
   * blindness control by construction. **A matcher needs a control in BOTH
   * directions**, so a negative one is pinned beside it and names the case that
   * actually happened.
   *
   * ⚠ The evidence shapes were measured, not assumed: of 233 evidence strings,
   * only the 97 carrying ` ▸ ` are menu doors at all. The rest (`tool:`,
   * `panel:`, `setting:`, bare action ids) can never be a `soon()` signpost, so
   * splitting on the separator and comparing the LABEL is exact rather than
   * merely narrower.
   *
   * ⚠⚠⚠ **"EXACT" WAS FALSE, AND FOR THE SAME REASON AS THE SUBSTRING — FOUND
   * 2026-09-13.** A label is not a door. Three labels are a `soon()` placeholder
   * in ONE menu and a working item in ANOTHER — `Document ▸ Reduce File Size…`
   * runs `shell.optimizeDocument`, `Automate ▸ Reduce File Size…` is a
   * placeholder — so a label-only match called the real Document door a
   * signpost. `tools/register-gaps.mjs` had the same label-only rule and it hid
   * those doors from the register; this is the second copy of it.
   * ▶ A soon door is a signposted label AND the census item in THAT menu is
   * disabled — `soon(label)` renders `{ label, disabled: true }`, and the menu
   * census is driven, so `disabled` is measured. The same discriminator as the
   * tool, so the two cannot disagree about what a placeholder is.
   */
  const bare = (s: string) => s.replace(/…$/, "").trim();
  const soon = new Set(census.signposted.map(bare));
  const SEP = " ▸ ";
  /** The label half of `Menu ▸ Label`; a non-menu evidence string is not a door. */
  const doorLabel = (e: string) => (e.includes(SEP) ? bare(e.slice(e.lastIndexOf(SEP) + SEP.length)) : null);
  const doorMenu = (e: string) => (e.includes(SEP) ? e.slice(0, e.indexOf(SEP)) : null);
  const disabledIn = new Set(
    census.menus.flatMap((m) => m.items.filter((i) => i.disabled === true).map((i) => `${m.menu}${SEP}${bare(i.label)}`)),
  );
  const isSoonDoor = (e: string) => {
    const label = doorLabel(e);
    const menu = doorMenu(e);
    return label !== null && menu !== null && soon.has(label) && disabledIn.has(`${menu}${SEP}${label}`);
  };

  // The matcher must be able to SEE a signposted door at all; if this ever goes
  // quiet the assertion below is measuring nothing.
  assert.ok(soon.size >= 5, `census lists only ${soon.size} signposted doors — did the shape change?`);
  assert.ok(
    isSoonDoor("Automate ▸ OCR…"),
    "the label matcher cannot recognise a known signposted door, so the real assertion below is vacuous",
  );
  /**
   * ⚠⚠ The control that was missing, pinned to the case that broke it. A
   * matcher that matches too much is invisible to the assertion above.
   */
  /**
   * ⚠⚠ And the collision, pinned both ways. The label is signposted in BOTH
   * cases; only the menu (and so the measured `disabled`) differs.
   */
  assert.ok(isSoonDoor("Automate ▸ Reduce File Size…"), "the Automate placeholder is no longer recognised as a signpost");
  assert.ok(
    !isSoonDoor("Document ▸ Reduce File Size…"),
    "a WORKING door is treated as a signpost because its LABEL is also a placeholder in another menu — " +
      "this is how the register hid Reduce File Size, Repair PDF and Flatten Markups",
  );
  assert.ok(
    !isSoonDoor("Document ▸ Recognise Text (OCR)…"),
    "the label matcher treats a SHIPPED door as a signpost because the label CONTAINS one — " +
      "this is how a substring test reports the register as lying about a real feature",
  );

  const lying = rows
    .filter((r) => r.status === "present")
    .filter((r) => (r.evidence ?? []).length > 0)
    .filter((r) => (r.evidence ?? []).every(isSoonDoor));

  assert.deepEqual(
    lying.map((r) => r.op),
    [],
    "a register row is asserted `present` but every door in its evidence is a `soon()` signpost — " +
      "the page tells the owner it ships and the user meets a coming-soon dialog",
  );
});

test("the census `counts` block matches the lists it summarises — a net count hides a swap", { skip: CENSUS_ABSENT }, () => {
  const census: Census = read("menu-census.json");
  const items = census.menus.reduce((n, m) => n + m.items.length, 0);

  assert.equal(census.counts.menus, census.menus.length, "counts.menus disagrees with menus[]");
  assert.equal(census.counts.items, items, "counts.items disagrees with the sum of menus[].items[]");
  assert.equal(
    census.counts.signposted,
    census.signposted.length,
    "counts.signposted disagrees with signposted[]",
  );

  /**
   * ⚠ The register carries a SECOND summary block, and it is the one quoted in
   * handoffs and commit messages ("64 present / 1 partial / 6 signposted"). Its
   * `total` is the number a reader uses to believe the corpus was fully walked.
   */
  const reg: Register = read("register-gaps.json");
  const tally = (st: string) => reg.rows.filter((r) => r.status === st).length;

  assert.equal(reg.counts.total, reg.rows.length, "register counts.total disagrees with rows[]");
  for (const st of ["present", "partial", "signposted", "absent"] as const) {
    assert.equal(reg.counts[st], tally(st), `register counts.${st} disagrees with rows[]`);
  }

  /**
   * ⚠⚠ AND THE STATUSES MUST SUM TO THE TOTAL. Each count above can agree with
   * `rows[]` while a row carries a FIFTH status nobody counted — every
   * individual assertion passes and the row is invisible in every summary.
   * `partial` was added to this vocabulary once already.
   */
  const summed = reg.counts.present + reg.counts.partial + reg.counts.signposted + reg.counts.absent;
  assert.equal(
    summed,
    reg.counts.total,
    `statuses sum to ${summed} but total is ${reg.counts.total} — a row carries a status no summary counts`,
  );
});

/**
 * ⚠⚠ THE VENDOR HALF IS CITED — AND A CITATION CAN LIE IN THREE WAYS.
 *
 * Since 2026-09-23 every product tag on a row may carry the vendor page it was
 * read on (`SOURCES` in `tools/register-gaps.mjs`). `register-gaps.mjs` refuses
 * the bad shapes when it RUNS; this reads the COMMITTED artefact, because the
 * page a reader opens is built from that file and nothing re-runs the tool
 * between a hand edit of the JSON and the next build. Same reason as the two
 * tests above.
 *
 *  1. A source for a product the row does not claim — the tag says "Revu" and
 *     the link says Acrobat does it too. The register contradicting itself.
 *  2. A source off the vendor's own domain — a reseller's blog is not the
 *     vendor saying what it ships.
 *  3. `uncited` disagreeing with the rows — the summary that tells a reader how
 *     much of the page is opinion, drifting from the page. (A NET count hides a
 *     swap; the list is compared, not its length.)
 *
 * ⚠ And a PENDING note ("on a branch", "planned") on a row that already SHIPS
 * would tell the owner to wait for something users already have.
 */
test("every vendor citation is on the vendor's own site, for a product its row claims — and the uncited list is true", { skip: CENSUS_ABSENT }, () => {
  type Source = { url: string; note: string | null; readOn: string } | null;
  type CitedRow = Row & { products: string[]; sources?: Record<string, Source>; pending?: string | null };
  const reg = read("register-gaps.json") as { rows: CitedRow[]; uncited?: string[]; citedOn?: string };
  const HOST: Record<string, RegExp> = { revu: /(^|\.)bluebeam\.com$/, acrobat: /(^|\.)adobe\.com$/ };

  // ⚠ SIZE FIRST — an artefact with no sources at all passes every check below.
  const cited = reg.rows.flatMap((r) => Object.entries(r.sources ?? {}).filter(([, s]) => s).map(([p, s]) => ({ op: r.op, p, s: s! })));
  assert.ok(cited.length >= 50, `only ${cited.length} citations in register-gaps.json — the SOURCES table stopped reaching the artefact, and every assertion below is vacuous`);
  assert.ok(reg.citedOn && /^\d{4}-\d{2}-\d{2}$/.test(reg.citedOn), "register-gaps.json has no `citedOn` date — a citation without the day it was read cannot be re-checked");

  const stray = reg.rows.flatMap((r) => Object.keys(r.sources ?? {}).filter((p) => !r.products.includes(p)).map((p) => `${r.op} (${p})`));
  assert.deepEqual(stray, [], "a row carries a source for a product it does not claim");

  const off = cited.filter(({ p, s }) => !HOST[p]?.test(new URL(s.url).hostname)).map(({ op, p, s }) => `${op} (${p}): ${s.url}`);
  assert.deepEqual(off, [], "a citation is not on the vendor's own site");
  /* ⚠ The control, both ways, because a host regex that matches everything and
     one that matches nothing both leave `off` empty over a clean artefact. */
  assert.ok(HOST.revu.test("support.bluebeam.com") && HOST.acrobat.test("helpx.adobe.com"), "the host matcher refuses the vendors' own documentation sites");
  assert.ok(!HOST.revu.test("notbluebeam.com") && !HOST.acrobat.test("adobe.com.example.net"), "the host matcher accepts a look-alike domain");

  const uncited = reg.rows.flatMap((r) => r.products.filter((p) => !r.sources?.[p]).map((p) => `${r.op} (${p})`));
  assert.deepEqual([...(reg.uncited ?? [])].sort(), uncited.sort(), "`uncited` disagrees with the rows it summarises");

  const stalePending = reg.rows.filter((r) => r.pending && r.status === "present").map((r) => r.op);
  assert.deepEqual(stalePending, [], "a row that SHIPS still says the work is on a branch or planned");
});
