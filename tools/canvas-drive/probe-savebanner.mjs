/**
 * PROBE — the save-failure banner must actually SHOW the clause it exists for,
 * at EVERY window width this app supports.
 *
 * ⚠⚠ **NO UNIT TEST CAN SEE THIS DEFECT, AND NEITHER CAN THE DOM.**
 * `.menubar-error` is `text-overflow: ellipsis`, which is a PAINT effect: every
 * character stays in the DOM at every width. `drive.mjs`'s own `error()` helper
 * reads `innerText` and reported the banner WHOLE while the user saw a
 * fragment. A guard built on it would be blind in exactly the direction it is
 * pointed — the `uiselPopupZIndex` shape, again.
 *
 * So this probe measures GEOMETRY: a Range rect per character, clipped against
 * the element's own content box. `visibleText()` below is the whole point of
 * the file.
 *
 * ▶ **WHAT CHANGED ON 2026-08-30, AND WHY THIS FILE GREW ASSERTIONS.** The
 * ninth session MEASURED the narrow widths and deliberately did not assert
 * them, because the fix was a design call rather than a bug. The owner took the call
 * — the message gets its own transient row — so the widths it printed are now
 * guaranteed and are asserted here:
 *
 * ⚠ Both columns are the SAME 136-character sentence measured in ONE tree on
 * 2026-08-30; "before" is this file's mutant 1, the fix reverted — not a number
 * carried over. The 2026-08-29 record reads `of 134` because it measured the
 * sentence before its own re-ordering lengthened it.
 *
 *   window   in the menu bar (mutant 1)    in `.menubar-msgrow` (now)
 *   1600px   107 of 136 — clause cut       136 of 136
 *   1280px    53 of 136 — cut mid-word     136 of 136
 *   1024px    12 of 136                    136 of 136
 *    800px     0 of 136 — NOTHING AT ALL   124 of 136 — the TAIL goes
 *
 * ⚠⚠ **AT 800px A FAILED SAVE WARNED THE USER WITH ZERO CHARACTERS.** That is
 * what check 4 exists for. It is not a truncation; it was an absent warning.
 *
 * ⚠⚠ **THE CONTROL IS CHECK 6 AND IT IS LOAD-BEARING.** The old check 3
 * asserted `innerText` and the screen DISAGREE — which held only because the
 * banner was always cut. Now it is not cut at three of the four widths, so that
 * check would have had to be deleted, and deleting it leaves `visibleText()`
 * free to silently return everything and every assertion above passing on a
 * broken measurement. Check 6 keeps the disagreement provable by driving a
 * message deliberately too long for ANY row: if `visibleText()` ever stops
 * detecting truncation, that check goes red instead of this file going quiet.
 *
 * ⚠ Check 5 asserts the row is TRANSIENT — absent when there is no message.
 * The ~28px of canvas it costs is the whole price of the fix, and a row that
 * silently became permanent is how that price would quietly double.
 *
 *   URL=http://localhost:1440/ node tools/canvas-drive/probe-savebanner.mjs
 *
 * ⚠⚠ **VERIFY THE SERVER IS THIS REPO'S FIRST.** `localhost:1420` is also where
 * a sibling app's dev server has to live, and this one answers 200 with
 * index.html for every path — a status code proves nothing. Check
 * `/proc/<pid>/cwd`, or fetch a Redline-only module and read the BODY.
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

/** The app's own default and minimum window widths — `src-tauri/tauri.conf.json`. */
const DEFAULT_W = 1280;
const MIN_W = 800;
/** Every width this probe guarantees. 1600 is a common maximised desktop. */
const WIDTHS = [1600, DEFAULT_W, 1024, MIN_W];

/**
 * What the user can actually READ: characters whose Range rect ends inside the
 * element's content box. Not `innerText`, which is blind to the ellipsis.
 */
async function visibleText() {
  return page.evaluate(() => {
    const el = document.querySelector(".menubar-error");
    if (!el) return null;
    const cs = getComputedStyle(el);
    const contentRight = el.getBoundingClientRect().right - parseFloat(cs.paddingRight);
    const node = el.firstChild;
    const full = node ? node.textContent : "";
    const range = document.createRange();
    let visible = 0;
    for (let i = 1; i <= full.length; i++) {
      range.setStart(node, i - 1);
      range.setEnd(node, i);
      if (range.getBoundingClientRect().right <= contentRight) visible = i;
      else break;
    }
    const row = el.closest(".menubar-msgrow");
    return {
      full,
      shown: full.slice(0, visible),
      shownLen: visible,
      fullLen: full.length,
      innerText: el.innerText,
      title: el.getAttribute("title"),
      width: Math.round(el.clientWidth),
      /* ⚠ The MECHANISM, not just the outcome: an assertion on legibility alone
         would also pass if somebody shortened the sentence instead. */
      inOwnRow: !!row,
      rowHeight: row ? Math.round(row.getBoundingClientRect().height) : 0,
    };
  });
}

/*
 * ⚠ The sentence is built by the app's OWN module, imported live off the dev
 * server — never transcribed into this file. A probe that pins a copy of the
 * string passes while the shipped one drifts.
 */
const built = await page.evaluate(async () => {
  const m = await import("/src/state/saveHealthStore.ts");
  const s = await import("/src/state/store.ts");
  const msg = m.saveFailureMessage("Level 3 — Reflected Ceiling.pdf", "unable to open database file");
  s.useAppStore.getState().setError(msg);
  return msg;
});
await page.waitForTimeout(400);

/*
 * 1-4 — THE WHOLE SENTENCE, AT EVERY SUPPORTED WIDTH. Not `innerText`: the
 * characters whose Range rect lands inside the element's own content box.
 */
const seen = [];
for (const w of WIDTHS) {
  await page.setViewportSize({ width: w, height: 1000 });
  await page.waitForTimeout(400);
  const v = await visibleText();
  d.check(v !== null, `the banner rendered at all at ${w}px`);
  /* ⚠ `d.check` RECORDS a failure, it does not throw — so without this the next
     line dereferences null and the probe dies with a TypeError. An exit code 1
     from a crash looks exactly like an exit code 1 from a failed assertion, and
     this file's own history has a mutant that "passed" that way. Report the
     missing banner as a failed CHECK and carry on to the other widths. */
  if (!v) continue;
  seen.push({ w, ...v });
  console.log(
    `   [diag] ${String(w).padStart(4)}px: banner ${v.width}px, showed ${v.shownLen} of ${v.fullLen} ` +
      `chars, ownRow=${v.inOwnRow} (${v.rowHeight}px)`,
  );
  d.check(
    v.shown.includes("only in memory"),
    `at ${w}px the user must be able to READ that the markups are only in memory — that clause is ` +
      `the entire reason the banner exists, and at this width it used to show ` +
      `${w === MIN_W ? "NOTHING AT ALL" : "a fragment that stopped before it"}. Showed: ` +
      JSON.stringify(v.shown),
  );
}

/*
 * 5 — THE MECHANISM, AND ITS PRICE. The clause could also be readable because
 * somebody shortened the sentence; this asserts the row is what makes it so,
 * and that the row is TRANSIENT — the ~28px of canvas is given back.
 */
d.check(
  seen.every((v) => v.inOwnRow),
  "the banner is not inside `.menubar-msgrow` — it is a flex item of `.menubar` again, where " +
    "`flex-shrink` cut it to 0 characters at 800px. Legibility here would be luck, not structure.",
);
d.check(
  seen.every((v) => v.rowHeight > 0 && v.rowHeight <= 40),
  `the message row is ${seen.map((v) => v.rowHeight).join("/")}px tall — it costs the canvas this ` +
    "much while a message shows, and ~28px is the price the fix was chosen on",
);
await d.dismissError();
d.check((await d.error()) === "", "clicking the banner dismisses it");
const rowGone = await page.evaluate(() => document.querySelectorAll(".menubar-msgrow").length);
d.check(
  rowGone === 0,
  `the message row SURVIVES its message (${rowGone} still in the DOM) — it must exist only while ` +
    "there is something to say, or it costs 28px of canvas permanently rather than transiently",
);

/*
 * 6 — ⚠⚠ THE CONTROL, AND IT REPLACES ONE THAT THE FIX INVALIDATED.
 *
 * The old control asserted `innerText` and the screen DISAGREE. That held only
 * while the banner was always cut; it is not, now, at three of four widths — so
 * it had to go, and deleting it without a replacement would leave every
 * assertion above passing on a `visibleText()` that had quietly started
 * returning the whole string. This drives a message too long for ANY row at the
 * app's minimum width and asserts it IS still cut, and that `innerText` still
 * over-reports it.
 */
await page.setViewportSize({ width: MIN_W, height: 1000 });
const LONG = `控 ${"the reason string was this long — ".repeat(12)}end.`;
await page.evaluate(async (msg) => {
  const s2 = await import("/src/state/store.ts");
  s2.useAppStore.getState().setError(msg);
}, LONG);
await page.waitForTimeout(400);
const ctl = await visibleText();
console.log(`   [diag] control at ${MIN_W}px: showed ${ctl.shownLen} of ${ctl.fullLen} chars`);
d.check(
  ctl.shownLen < ctl.fullLen && ctl.innerText === ctl.full,
  "THE CONTROL FAILED: a message far too long for an 800px row measured as fully visible " +
    `(${ctl.shownLen}/${ctl.fullLen}), so \`visibleText()\` is no longer detecting truncation and ` +
    "every legibility check above is measuring nothing. Fix this before trusting them.",
);
await d.dismissError();

/*
 * 7 — the whole sentence is still recoverable on hover, at the one width where
 * the tail is genuinely cut.
 */
await page.evaluate(async () => {
  const m = await import("/src/state/saveHealthStore.ts");
  const s2 = await import("/src/state/store.ts");
  s2.useAppStore.getState().setError(m.saveFailureMessage("Level 3 — Reflected Ceiling.pdf", "unable to open database file"));
});
await page.waitForTimeout(400);
const hov = await visibleText();
d.check(
  hov.title.includes(built) && /click to dismiss/i.test(hov.title),
  `the title must carry the full sentence and say it dismisses. Got: ${JSON.stringify(hov.title)}`,
);
await d.dismissError();

/*
 * 8 — ⚠⚠ AN ERROR OUTRANKS A NOTICE, DRIVEN RATHER THAN READ.
 *
 * They share one element, so whichever wins the conditional is the one the user
 * gets — and a notice is about a file already written and closed, where an error
 * means the work exists nowhere but RAM. `degradeSummary.test.ts` asserts this
 * by scanning `MenuBar.tsx`, which is a proxy: it pinned the literal JSX
 * `{error ? (` until 2026-08-30, when a correct refactor changed the spelling
 * and failed the test. This sets BOTH and reads what is actually painted, which
 * no spelling can satisfy falsely.
 */
await page.evaluate(async () => {
  const m = await import("/src/state/saveHealthStore.ts");
  const s2 = await import("/src/state/store.ts");
  s2.useAppStore.getState().setNotice("Exported 3 images to your downloads.");
  s2.useAppStore.getState().setError(m.saveFailureMessage("Level 3 — Reflected Ceiling.pdf", "unable to open database file"));
});
await page.waitForTimeout(400);
const both = await page.evaluate(() => {
  const els = [...document.querySelectorAll(".menubar-error")];
  const token = (n) => {
    const p = document.createElement("span");
    p.style.color = getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    document.body.appendChild(p);
    const v = getComputedStyle(p).color;
    p.remove();
    return v;
  };
  return {
    count: els.length,
    text: els[0]?.innerText ?? "",
    colour: els[0] ? getComputedStyle(els[0]).color : "",
    danger: token("--danger"),
    dim: token("--text-dim"),
  };
});
d.check(
  both.count === 1,
  `with an error AND a notice set, ${both.count} messages rendered — they share one slot precisely ` +
    "so that two cannot stack and push the canvas twice",
);
d.check(
  both.text.includes("only in memory") && both.colour === both.danger && both.colour !== both.dim,
  "with BOTH set the user must get the ERROR, in --danger. A notice is about a file already " +
    "written; an error means the markups exist nowhere but RAM, so the error outranks it. " +
    `Got ${JSON.stringify(both.text.slice(0, 60))} in ${both.colour} (--danger ${both.danger})`,
);
await page.evaluate(async () => {
  const s2 = await import("/src/state/store.ts");
  s2.useAppStore.getState().setError(null);
  s2.useAppStore.getState().setNotice(null);
});
await page.waitForTimeout(300);

/*
 * 9 — ⚠⚠ THE NEW ROW MUST NOT SWALLOW THE MENUS, which is the regression the
 * fix itself could introduce. The dropdowns open straight into the space the
 * row now occupies, so `.menubar-msgrow` is `z-index: 49` against `.menubar`'s
 * 50. That is a claim about PAINT ORDER and it is cheap to drive: open a menu
 * while a message is up and ask what is actually on top inside the overlap.
 */
await page.setViewportSize({ width: 1024, height: 800 });
await page.evaluate(async () => {
  const m = await import("/src/state/saveHealthStore.ts");
  const s2 = await import("/src/state/store.ts");
  s2.useAppStore.getState().setError(m.saveFailureMessage("Level 3.pdf", "unable to open database file"));
});
await page.waitForTimeout(300);
await page.getByRole("button", { name: /^File$/ }).first().click();
await page.waitForTimeout(400);
const paint = await page.evaluate(() => {
  const row = document.querySelector(".menubar-msgrow");
  const menu = document.querySelector(".menu-dropdown");
  if (!row || !menu) return { ok: false, why: `row=${!!row} menu=${!!menu}` };
  const rb = row.getBoundingClientRect(), mb = menu.getBoundingClientRect();
  const x = Math.max(rb.left, mb.left) + 5, y = Math.max(rb.top, mb.top) + 5;
  const overlaps = x < Math.min(rb.right, mb.right) && y < Math.min(rb.bottom, mb.bottom);
  const top = document.elementFromPoint(x, y);
  return { ok: true, overlaps, inMenu: top ? menu.contains(top) : false, cls: top?.className ?? null };
});
d.check(paint.ok, `the paint-order check could not find its elements: ${paint.why ?? ""}`);
d.check(
  paint.overlaps,
  "the open dropdown no longer overlaps the message row, so this check is measuring nothing — " +
    "either the row moved or the menus did. Re-measure before deleting it.",
);
d.check(
  paint.inMenu,
  "an open MENU must paint OVER the message row — the dropdown opens into the space the row now " +
    `occupies, and a row that covers the menu makes the app unusable while a message is up. The ` +
    `topmost element inside the overlap was ${JSON.stringify(paint.cls)}, which is not in the dropdown.`,
);
await page.keyboard.press("Escape");
await page.evaluate(async () => {
  const s2 = await import("/src/state/store.ts");
  s2.useAppStore.getState().setError(null);
});
await page.waitForTimeout(300);

/*
 * ── THE NOTICE TWIN ───────────────────────────────────────────────────────────
 *
 * ⚠⚠ **THIS PROBE DROVE THE ERROR HALF OF A PAIR AND LEFT THE OTHER HALF
 * UNDRIVEN**, which the coverage sweep then found: `MenuBar.tsx`'s notice
 * auto-dismiss timer and the notice's own dismiss click were executed by
 * nothing. Two adjacent branches, one covered, one not — and the covered one was
 * covered by THIS FILE, which is how it stayed invisible.
 *
 * ⚠ `probe-export.mjs` checks the notice's COLOUR. Nothing checked that it goes
 * away. A banner that never dismisses is a permanent obstruction of a bar whose
 * width is already the constraint this file exists about.
 */
await page.evaluate(async () => {
  const s = await import("/src/state/store.ts");
  s.useAppStore.getState().setError(null);
  s.useAppStore.getState().setNotice("Exported 3 images to your downloads.");
});
await page.waitForTimeout(400);

const noticeShown = await page.evaluate(() => {
  const el = document.querySelector(".menubar-error");
  if (!el) return null;
  const token = (n) => {
    const p = document.createElement("span");
    p.style.color = getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    document.body.appendChild(p);
    const v = getComputedStyle(p).color;
    p.remove();
    return v;
  };
  return {
    text: el.innerText,
    colour: getComputedStyle(el).color,
    dim: token("--text-dim"),
    danger: token("--danger"),
    classes: el.className,
  };
});
d.check(noticeShown !== null, "the notice rendered in the same slot as the error");
d.check(
  noticeShown.colour === noticeShown.dim && noticeShown.colour !== noticeShown.danger,
  `a NOTICE must not be painted in --danger — the colour is the entire message. ` +
    `got ${noticeShown.colour}, --text-dim ${noticeShown.dim}, --danger ${noticeShown.danger}`,
);

/* The notice's OWN dismiss click — a different handler from the error's. */
await d.dismissError();
d.check((await d.error()) === "", "clicking the NOTICE dismisses it");

/*
 * ⚠⚠ The auto-dismiss TIMER, which no test and no probe has ever run. 12s for a
 * notice against 6s for an error — deliberately longer, and `MenuBar.tsx` argues
 * why: a notice is about a file already written and closed, so the reader may
 * not be looking at the menu bar. Driven rather than read: this waits it out.
 */
await page.evaluate(async () => {
  const s = await import("/src/state/store.ts");
  s.useAppStore.getState().setNotice("Exported 3 images to your downloads.");
});
await page.waitForTimeout(500);
d.check((await d.error()) !== "", "the notice is up before the timer is waited out");

await page.waitForTimeout(7000); // past the ERROR's 6s, short of the notice's 12s
d.check(
  (await d.error()) !== "",
  "the notice was dismissed at ~6s — it is being timed like an ERROR. MenuBar sets 12000ms for a " +
    "notice against 6000ms for an error, deliberately, because a notice is about a file already " +
    "written and closed and the reader may not be watching the bar",
);

await page.waitForTimeout(6500); // now past 12s in total
d.check((await d.error()) === "", "the notice auto-dismissed after its 12s timer");

d.check(d.pageErrors.length === 0, `no page errors (got: ${d.pageErrors.join(" | ")})`);

process.exit(await d.report("the save-failure banner shows the clause it exists for"));
