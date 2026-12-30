/**
 * PROBE — the Palettes panel (`color-palettes`), 0.8.0. **RULE 81.**
 *
 * ⚠ Extended 2026-09-20 when `Feature_list.md` §725's line-style editor and
 * §796's hatch-pattern editor with `.pat` import shipped. The three checks that
 * used to assert a DISABLED control are gone, because the controls do things
 * now; what replaced them asserts the two clauses that are still unbuilt are
 * still SAID, which is a different question and needs its own check.
 *
 * ## ⚠⚠ WHAT THIS PROBE IS FOR, AND WHAT UNIT TESTS CANNOT DO
 *
 * `engine/palettes/palettes.test.ts` proves the list rules — dedupe, the cap,
 * built-ins refusing every mutator. **Every one of those would still pass if the
 * panel never rendered, if the swatch were not clickable, if it painted nothing,
 * or if the whole thing came up unstyled.** That is the dialog-with-eight-
 * invented-class-names shape this rule exists for.
 *
 * ## ⚠⚠⚠ THE ORACLE IS THE MARKUP'S OWN `strokeColor`, NOT A SCREENSHOT
 *
 * A rectangle is drawn, selected, and a swatch clicked; the check reads
 * `strokeColor` back off `window.__amed.scene` and compares it to the hex the
 * swatch carries in its own `aria-label`. **Both operands come from the running
 * app and they come from opposite ends of it** — the DOM and the store — so
 * neither can satisfy the other by construction.
 *
 * ⚠ **The control runs FIRST and is what makes the result mean anything**: the
 * rectangle's colour is recorded BEFORE the click, and asserted DIFFERENT from
 * the swatch. Without it, a swatch that happened to match the tool default would
 * report a pass having changed nothing — the vacuity shape CLAUDE.md records two
 * instances of.
 *
 * ## ⚠ WHAT WOULD STILL PASS
 *
 * - ⚠⚠ **Anything that does not PERSIST across a reload.** Nothing here restarts
 *   the app, and `9a728458` measured exactly that survivor: the palette load
 *   path was broken and this probe passed 34/34, because the store's `update()`
 *   never goes through the schema. The instrument for that is
 *   `parseSettings` — `lineStyleSets.test.ts` and `hatchSets.test.ts` each carry
 *   one, and no probe can replace them.
 * - The FILL channel. Only `stroke` is driven, because a rectangle's fill is
 *   `null` by default and asserting on a second channel would double the setup
 *   for a branch that differs by one key.
 * - Whether the built-in colours are the RIGHT colours. They are a starting
 *   point, not a spec — see `engine/palettes/palettes.ts`.
 * - **Whether a custom style or pattern would RENDER ON A MARKUP.** It would
 *   not: that clause of §725/§796 is not built, and the two notes this probe
 *   reads are the app saying so. A probe cannot prove an absence is honest; the
 *   claim is held by `sourceHygiene.test.ts` with a probe for the names the
 *   apply path would need.
 * - A `.pat` file the parser refuses for a reason this fixture does not contain.
 *   One refusal is driven here; the other eighteen are `patFile.test.ts`'s.
 *
 *   node tools/canvas-drive/probe-palettes.mjs      (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;

/* ── the panel opens at all ───────────────────────────────────────────────── */

d.check(await d.openPanel("Palettes"), "the Palettes rail button exists and was clicked");

const panel = page.locator('[data-testid="pal-set-builtin:review"]').first();
await panel.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
d.check(await panel.isVisible(), "⚠⚠ the panel rendered — a built-in palette block is on screen");

/**
 * ⚠⚠ **STYLED, not merely present.** `classNames.test.ts` proves a class
 * RESOLVES to a rule in `tokens.css`; it cannot prove the rule reaches this
 * element. A swatch whose `.pal-sw` rule never applied is 0×0 and invisible
 * while every unit test stays green — which is exactly how the eight invented
 * class names would have shipped.
 */
const swatches = page.locator('[data-testid="pal-set-builtin:review"] .pal-sw');
const swatchCount = await swatches.count();
d.check(swatchCount === 6, `the Markup review palette shows its six swatches (${swatchCount})`);
const sw = swatches.first();
const box = await sw.boundingBox();
d.check(!!box && box.width >= 12 && box.height >= 12, `a swatch has real size — ${JSON.stringify(box)}`);

/* ── the target toggle is a VALUE, so it can fail in both directions ───────── */

const stroke = page.locator('[data-testid="pal-target-stroke"]');
const fill = page.locator('[data-testid="pal-target-fill"]');
d.check((await stroke.getAttribute("aria-pressed")) === "true", "Stroke is the channel on open");
d.check((await fill.getAttribute("aria-pressed")) === "false", "…and Fill is not");
await fill.click();
await page.waitForFunction(
  () => document.querySelector('[data-testid="pal-target-fill"]')?.getAttribute("aria-pressed") === "true",
  undefined,
  { timeout: 5000 },
).catch(() => {});
d.check((await fill.getAttribute("aria-pressed")) === "true", "clicking Fill switches the channel");
await stroke.click();
await page.waitForFunction(
  () => document.querySelector('[data-testid="pal-target-stroke"]')?.getAttribute("aria-pressed") === "true",
  undefined,
  { timeout: 5000 },
).catch(() => {});
d.check((await stroke.getAttribute("aria-pressed")) === "true", "…and clicking Stroke switches it back");

/* ── draw and select a rectangle ──────────────────────────────────────────── */

d.check(await d.arm("Rectangle"), "the Rectangle tool armed");
await d.dragCanonical(120, 500, 300, 380, { size: PAGE });
await page.waitForFunction(
  () => {
    const st = window.__amed?.scene?.getState();
    const id = window.__amed?.documents?.getState()?.activeDocId;
    return !!st && !!id && (st.scenes[id]?.markups ?? []).some((m) => m.type === "rectangle");
  },
  undefined,
  { timeout: 5000 },
).catch(() => {});

/**
 * ⚠ The scene comes off `window.__amed.scene`, the dev store bridge — a dynamic
 * `import()` of the store module yields a DIFFERENT instance with empty state
 * and reports zero however well the import worked. (App.tsx says so where it
 * exposes it.)
 */
const rects = () =>
  page.evaluate(() => {
    const st = window.__amed?.scene?.getState();
    const id = window.__amed?.documents?.getState()?.activeDocId;
    if (!st || !id) return null;
    return (st.scenes[id]?.markups ?? []).filter((m) => m.type === "rectangle");
  });

const drawn = (await rects())?.length ?? -1;
d.check(drawn === 1, `one rectangle is on the sheet (${drawn})`);

const selectAll = async () => {
  await page.keyboard.press(`${d.accel}+a`);
  await page.waitForFunction(
    () => {
      const st = window.__amed?.scene?.getState();
      const id = window.__amed?.documents?.getState()?.activeDocId;
      return !!st && !!id && (st.scenes[id]?.selection ?? []).length >= 1;
    },
    undefined,
    { timeout: 5000 },
  ).catch(() => {});
};
await d.arm("Select", { group: /^Tools/ }).catch(() => {});
await selectAll();
const selCount = await page.evaluate(() => {
  const st = window.__amed?.scene?.getState();
  const id = window.__amed?.documents?.getState()?.activeDocId;
  return st && id ? (st.scenes[id]?.selection ?? []).length : -1;
});
d.check(selCount >= 1, `the rectangle is selected (${selCount})`);

/* ── THE CONTROL, then the measurement ────────────────────────────────────── */

const strokeOf = async () => (await rects())?.[0]?.strokeColor ?? null;
const target = (await swatches.nth(4).getAttribute("aria-label"))?.split(" ")[0] ?? "";
d.check(/^#[0-9a-f]{6}$/.test(target), `the swatch names its own colour — ${JSON.stringify(target)}`);

const before = await strokeOf();
d.check(
  before !== null && before.toLowerCase() !== target,
  `⚠⚠ THE CONTROL — the rectangle is NOT already the swatch's colour (${before} vs ${target}); ` +
    `without this a click that did nothing would read as a pass`,
);

await swatches.nth(4).click();
await page.waitForFunction(
  (want) => {
    const st = window.__amed?.scene?.getState();
    const id = window.__amed?.documents?.getState()?.activeDocId;
    const r = st && id ? (st.scenes[id]?.markups ?? []).find((m) => m.type === "rectangle") : null;
    return (r?.strokeColor ?? "").toLowerCase() === want;
  },
  target,
  { timeout: 5000 },
).catch(() => {});
const after = await strokeOf();
d.check(
  (after ?? "").toLowerCase() === target,
  `⚠⚠⚠ clicking the swatch painted the selection — strokeColor ${before} → ${after}, wanted ${target}`,
);

/**
 * ⚠ One gesture, one undo. A per-markup command would need as many presses as
 * there are markups, which a user reads as an undo that is broken.
 */
await page.keyboard.press(`${d.accel}+z`);
await page.waitForFunction(
  (want) => {
    const st = window.__amed?.scene?.getState();
    const id = window.__amed?.documents?.getState()?.activeDocId;
    const r = st && id ? (st.scenes[id]?.markups ?? []).find((m) => m.type === "rectangle") : null;
    return (r?.strokeColor ?? null) === want;
  },
  before,
  { timeout: 5000 },
).catch(() => {});
const undone = await strokeOf();
d.check(undone === before, `one Ctrl+Z restores the colour — ${after} → ${undone}, wanted ${before}`);

/* ── authoring: a new palette, and a colour in it ─────────────────────────── */

await page.locator('[data-testid="pal-new"]').click();
const nameInput = page.locator('[data-testid="pal-new-name"]');
await nameInput.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(await nameInput.isVisible(), "the New palette name field appeared");
await nameInput.fill("Probe set");
await page.locator('[data-testid="pal-new-ok"]').click();
await page.waitForFunction(
  () => (window.__amed?.settings?.getState()?.settings?.colorPalettes ?? []).length === 1,
  undefined,
  { timeout: 5000 },
).catch(() => {});

const userPalettes = () => page.evaluate(() => window.__amed?.settings?.getState()?.settings?.colorPalettes ?? null);
const created = await userPalettes();
d.check(
  Array.isArray(created) && created.length === 1 && created[0].name === "Probe set",
  `the palette reached SETTINGS, not just the DOM — ${JSON.stringify(created)}`,
);
d.check(
  await page.locator(`[data-testid="pal-set-${created?.[0]?.id}"]`).isVisible(),
  "…and its block rendered in the panel",
);

/**
 * ⚠⚠ **A COLOUR INPUT IS SET WITH `fill`, NOT A CLICK.** `<input type="color">`
 * opens an OS picker that headless Chromium never returns from; the probe would
 * hang and be read as a broken feature. `fill` fires `change` with the value,
 * which is the event the panel listens to.
 */
const addInput = page.locator(`[data-testid="pal-add-${created?.[0]?.id}"]`);
d.check((await addInput.count()) === 1, "the new palette offers a + to add a colour");
await addInput.fill("#123456");
await page.waitForFunction(
  () => (window.__amed?.settings?.getState()?.settings?.colorPalettes?.[0]?.colors ?? []).includes("#123456"),
  undefined,
  { timeout: 5000 },
).catch(() => {});
const withColour = await userPalettes();
d.check(
  withColour?.[0]?.colors?.length === 1 && withColour[0].colors[0] === "#123456",
  `the colour was saved into the palette — ${JSON.stringify(withColour?.[0]?.colors)}`,
);

/* ══ §725 — the LINE STYLE editor ═════════════════════════════════════════ */

/**
 * ⚠⚠ **The oracle is the SETTINGS STORE against the rendered SVG.** Both
 * operands come from the running app and from opposite ends of it — a
 * `data-testid` in the DOM and `window.__amed.settings` — so neither can satisfy
 * the other by construction. A unit test proves `lineStylePreview` returns the
 * right array; none of them can prove the panel renders it.
 */
const lineSets = () => page.evaluate(() => window.__amed?.settings?.getState()?.settings?.lineStyleSets ?? null);
const hatchSets = () => page.evaluate(() => window.__amed?.settings?.getState()?.settings?.hatchPatternSets ?? null);

await page.getByRole("tab", { name: "Line Styles" }).click();
await page.locator('[data-testid="pal-new-linestyle-set"]').waitFor({ state: "visible", timeout: 5000 });
d.check((await lineSets())?.length === 0, "⚠⚠ THE CONTROL — no line-style set exists before the probe makes one");

await page.locator('[data-testid="pal-new-linestyle-set"]').click();
await page.locator('[data-testid="pal-new-linestyle-set-name"]').waitFor({ state: "visible", timeout: 5000 });
await page.locator('[data-testid="pal-new-linestyle-set-name"]').fill("Probe styles");
await page.locator('[data-testid="pal-new-linestyle-set-ok"]').click();
await page.waitForFunction(
  () => (window.__amed?.settings?.getState()?.settings?.lineStyleSets ?? []).length === 1,
  undefined,
  { timeout: 5000 },
).catch(() => {});
const lsMade = await lineSets();
d.check(
  lsMade?.length === 1 && lsMade[0].name === "Probe styles",
  `the line-style SET reached settings, not just the DOM — ${JSON.stringify(lsMade)}`,
);
const setId = lsMade?.[0]?.id;
d.check(await page.locator(`[data-testid="pal-ls-set-${setId}"]`).isVisible(), "…and its block rendered");

await page.locator(`[data-testid="pal-new-linestyle-${setId}"]`).click();
await page.locator('[data-testid="pal-new-linestyle-name"]').waitFor({ state: "visible", timeout: 5000 });
await page.locator('[data-testid="pal-new-linestyle-name"]').fill("Gas line");
await page.locator('[data-testid="pal-new-linestyle-ok"]').click();
await page.waitForFunction(
  () => (window.__amed?.settings?.getState()?.settings?.lineStyleSets?.[0]?.styles ?? []).length === 1,
  undefined,
  { timeout: 5000 },
).catch(() => {});
const styleId = (await lineSets())?.[0]?.styles?.[0]?.id;
d.check(!!styleId, `a style was created — ${styleId}`);
d.check(
  ((await lineSets())?.[0]?.styles?.[0]?.elements ?? []).length === 1,
  "⚠ a new style is NOT empty — a style with no elements has a blank preview beside it",
);

/**
 * ⚠⚠⚠ §725's ACTUAL CLAUSE: *"multiple lines, text and vector content"*. Three
 * kinds are added and all three must reach BOTH the store and the preview. A
 * model that only did dashes would satisfy the ROADMAP's one-liner and not the
 * spec, which is the Flag failure this panel's first commit was written against.
 */
await page.locator(`[data-testid="pal-ls-edit-${styleId}"]`).click();
await page.locator('[data-testid="pal-ls-add-text"]').waitFor({ state: "visible", timeout: 5000 });
for (const kind of ["text", "vector"]) {
  const beforeLen = ((await lineSets())?.[0]?.styles?.[0]?.elements ?? []).length;
  await page.locator(`[data-testid="pal-ls-add-${kind}"]`).click();
  await page.waitForFunction(
    (want) => (window.__amed?.settings?.getState()?.settings?.lineStyleSets?.[0]?.styles?.[0]?.elements ?? []).length === want,
    beforeLen + 1,
    { timeout: 5000 },
  ).catch(() => {});
}
const els = (await lineSets())?.[0]?.styles?.[0]?.elements ?? [];
d.check(
  els.length === 3 && els.map((e) => e.kind).join(",") === "line,text,vector",
  `§725's three element kinds are all in the STORE — ${JSON.stringify(els.map((e) => e.kind))}`,
);

const preview = page.locator(`[data-testid="pal-ls-${styleId}"] svg.pal-preview`);
const drew = await preview.evaluate((svg) => ({
  lines: svg.querySelectorAll("line").length,
  texts: svg.querySelectorAll("text").length,
  polys: svg.querySelectorAll("polyline").length,
  dash: svg.querySelector("line")?.getAttribute("stroke-dasharray") ?? "",
}));
d.check(
  drew.lines >= 1 && drew.texts >= 1 && drew.polys >= 1,
  `…and all three REACH THE PREVIEW — ${JSON.stringify(drew)}`,
);
const storedDash = els[0].dash.join(" ");
d.check(
  drew.dash === storedDash,
  `⚠⚠ the SVG draws the dash the STORE holds — DOM ${JSON.stringify(drew.dash)} vs store ${JSON.stringify(storedDash)}`,
);

/* ── editing a field moves both ends ──────────────────────────────────────── */

const dashField = page.locator(`[data-testid="pal-el-dash-${els[0].id}"]`);
d.check((await dashField.inputValue()) === storedDash, "the dash field shows what is stored");
await dashField.fill("9 3 1 3");
await dashField.press("Enter");
await page.waitForFunction(
  () => (window.__amed?.settings?.getState()?.settings?.lineStyleSets?.[0]?.styles?.[0]?.elements?.[0]?.dash ?? []).join(" ") === "9 3 1 3",
  undefined,
  { timeout: 5000 },
).catch(() => {});
const afterEdit = (await lineSets())?.[0]?.styles?.[0]?.elements?.[0]?.dash ?? [];
d.check(
  afterEdit.join(" ") === "9 3 1 3",
  `editing the dash reached the store — ${JSON.stringify(afterEdit)}, was ${JSON.stringify(storedDash)}`,
);
d.check(
  (await preview.evaluate((s) => s.querySelector("line")?.getAttribute("stroke-dasharray"))) === "9 3 1 3",
  "…and the preview redrew with it",
);

/**
 * ⚠⚠⚠ **THE REFUSAL, ON SCREEN.** `precisionInput.ts`'s rule is *"a mis-parse is
 * silent and it draws"*. `6 x 4` must NOT become `6 4`: the store must be
 * untouched AND the field must snap back, because a field that keeps showing the
 * rejected text is the panel telling the user a lie the preview disagrees with.
 */
await dashField.fill("9 x 3");
await dashField.press("Enter");
await page.waitForFunction(
  (sel) => document.querySelector(sel)?.value === "9 3 1 3",
  `[data-testid="pal-el-dash-${els[0].id}"]`,
  { timeout: 5000 },
).catch(() => {});
const afterJunk = (await lineSets())?.[0]?.styles?.[0]?.elements?.[0]?.dash ?? [];
d.check(
  afterJunk.join(" ") === "9 3 1 3",
  `⚠⚠ an unreadable dash was REFUSED — the store still holds ${JSON.stringify(afterJunk)}`,
);
d.check(
  (await dashField.inputValue()) === "9 3 1 3",
  `…and the field REVERTED rather than showing a value nothing stores — ${JSON.stringify(await dashField.inputValue())}`,
);

/* ══ §796 — the HATCH PATTERN editor and `.pat` import ════════════════════ */

const lsNote = page.locator('[data-testid="pal-ls-use"]');
d.check((await lsNote.count()) === 1, "§725 — the line-style section says where custom styles are used");
const lsNoteText = (await lsNote.textContent()) ?? "";
d.check(/Style/.test(lsNoteText) && /cop(?:y|ies it) into (?:that|each) markup/i.test(lsNoteText), `…in words: the Style list, and a copy per markup — ${JSON.stringify(lsNoteText.slice(0, 80))}`);
const lineRows = await page.locator('[data-testid="pal-ls-builtin"] .pal-invrow').count();
d.check(lineRows === 8, `the eight built-in line styles are still listed (${lineRows})`);
const dashed = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('[data-testid="pal-ls-builtin"] .pal-invrow')];
  return rows.map((r) => r.querySelector("line")?.getAttribute("stroke-dasharray") ?? "");
});
d.check(
  dashed[0] === "" && dashed.filter((x) => x !== "").length >= 5,
  `Solid draws no dash and the dashed styles do — ${JSON.stringify(dashed)}`,
);

await page.getByRole("tab", { name: "Hatches" }).click();
await page.locator('[data-testid="pal-new-hatch-set"]').waitFor({ state: "visible", timeout: 5000 });
d.check((await hatchSets())?.length === 0, "⚠⚠ THE CONTROL — no hatch set exists before the probe makes one");
const importBtn = page.locator('[data-testid="pal-import-pat"]');
d.check(await importBtn.isDisabled(), "⚠ Import .pat is disabled with nowhere to import INTO…");
d.check(
  /Create a (?:hatch )?set first/i.test((await importBtn.getAttribute("title")) ?? ""),
  "…and says why, rather than being greyed in silence",
);

await page.locator('[data-testid="pal-new-hatch-set"]').click();
await page.locator('[data-testid="pal-new-hatch-set-name"]').waitFor({ state: "visible", timeout: 5000 });
await page.locator('[data-testid="pal-new-hatch-set-name"]').fill("Probe patterns");
await page.locator('[data-testid="pal-new-hatch-set-ok"]').click();
await page.waitForFunction(
  () => (window.__amed?.settings?.getState()?.settings?.hatchPatternSets ?? []).length === 1,
  undefined,
  { timeout: 5000 },
).catch(() => {});
const hsId = (await hatchSets())?.[0]?.id;
d.check(!!hsId, `the hatch SET reached settings — ${hsId}`);
d.check(!(await importBtn.isDisabled()), "…and Import .pat is now enabled");

/**
 * ⚠⚠⚠ **THE `.pat` FILE IS TWO GOOD PATTERNS AND ONE BROKEN ONE, AND THE BROKEN
 * ONE IS THE POINT.** `BADONE`'s spacing is zero — every line of the family
 * lands on the same place. It must NOT arrive, the surviving two must, and the
 * panel must SAY which was refused and where. An importer that quietly kept 2 of
 * 3 passes every count-based check ever written.
 */
const PAT = [
  ";; probe fixture — not a real pattern library",
  "*ANSI31, ANSI Iron",
  "45, 0, 0, 0, 3",
  "*BADONE, spacing of zero",
  "0,0,0,0,0",
  "*BRICK, two families",
  "0, 0, 0, 0, 4",
  "90, 0, 0, 4, 4, 4, -4",
  "",
].join("\n");
await page.locator('[data-testid="pal-pat-file"]').setInputFiles({
  name: "probe.pat",
  mimeType: "text/plain",
  buffer: Buffer.from(PAT, "utf8"),
});
await page.locator('[data-testid="pal-pat-report"]').waitFor({ state: "visible", timeout: 5000 }).catch(() => {});

const imported = (await hatchSets())?.[0]?.patterns ?? [];
d.check(
  imported.length === 2 && imported.map((p) => p.name).join(",") === "ANSI31,BRICK",
  `exactly the READABLE patterns came in — ${JSON.stringify(imported.map((p) => p.name))}`,
);
d.check(
  imported[1]?.families?.length === 2,
  `⚠ a multi-family pattern kept BOTH families — one lost is a different pattern that still looks like one (${imported[1]?.families?.length})`,
);
d.check(
  JSON.stringify(imported[0]?.families?.[0]) === JSON.stringify({ angle: 45, origin: [0, 0], delta: [0, 3], dash: [] }),
  `…field for field, unscaled and unsnapped — ${JSON.stringify(imported[0]?.families?.[0])}`,
);

const reportEl = page.locator('[data-testid="pal-pat-report"]');
d.check(await reportEl.isVisible(), "the import REPORTS, rather than landing silently");
const report = (await reportEl.textContent()) ?? "";
d.check(/REFUSED/.test(report) && /BADONE/.test(report), `…and names what it refused — ${JSON.stringify(report)}`);
d.check(/line 5/.test(report), "…and the LINE, so the file can be fixed");
d.check(
  !/line \d+: line \d+/.test(report),
  `…once, not twice — a doubled prefix was shipped and caught by reading the panel (${JSON.stringify(report)})`,
);

const hatchPreview = page.locator(`[data-testid="pal-hp-${imported[0].id}"] svg.pal-preview`);
const hatchLines = await hatchPreview.evaluate((s) => ({
  n: s.querySelectorAll("line").length,
  truncated: s.getAttribute("data-truncated"),
}));
d.check(
  hatchLines.n >= 4 && hatchLines.truncated === "false",
  `an imported pattern DRAWS in its preview — ${JSON.stringify(hatchLines)}`,
);

/* ── the family editor, and its refusal ───────────────────────────────────── */

await page.locator(`[data-testid="pal-hp-edit-${imported[0].id}"]`).click();
const delta = page.locator('[data-testid="pal-fam-delta-0"]');
await delta.waitFor({ state: "visible", timeout: 5000 });
d.check((await delta.inputValue()) === "0 3", `the family editor shows the imported spacing — ${await delta.inputValue()}`);
await delta.fill("0 0");
await delta.press("Enter");
await page.waitForFunction(
  () => document.querySelector('[data-testid="pal-fam-delta-0"]')?.value === "0 3",
  undefined,
  { timeout: 5000 },
).catch(() => {});
d.check(
  JSON.stringify((await hatchSets())?.[0]?.patterns?.[0]?.families?.[0]?.delta) === "[0,3]",
  "⚠⚠ a spacing of ZERO is refused in the editor too — the store is unchanged",
);
d.check((await delta.inputValue()) === "0 3", "…and the field reverted");

await delta.fill("0 6");
await delta.press("Enter");
await page.waitForFunction(
  () => JSON.stringify(window.__amed?.settings?.getState()?.settings?.hatchPatternSets?.[0]?.patterns?.[0]?.families?.[0]?.delta) === "[0,6]",
  undefined,
  { timeout: 5000 },
).catch(() => {});
d.check(
  JSON.stringify((await hatchSets())?.[0]?.patterns?.[0]?.families?.[0]?.delta) === "[0,6]",
  "⚠ THE CONTROL — a VALID spacing is taken, so the refusal above is not a field that refuses everything",
);

/* ── the built-in inventories are unchanged, and still read the engine ──────
   ⚠⚠ Scoped to `pal-ls-builtin` / `pal-hatch-builtin`, NOT to the section.
   `.pal-invrow` is now the row class for an authored style too, so the section-
   scoped count this probe shipped with reported 9 and 8 once the probe had
   authored one of each. It went red and the markup gained a testid; a looser
   assertion would have hidden the fact that nothing could tell them apart. */

const hatchRows = await page.locator('[data-testid="pal-hatch-builtin"] .pal-invrow').count();
d.check(hatchRows === 6, `the six built-in hatch patterns are still listed (${hatchRows})`);

/* ── the clause that is NOT built says so, on screen ──────────────────────── */

/* §796's “Hatch dropdowns” is BUILT (2026-10-02): the note now says where the patterns go and
   that a markup keeps its own copy — `probe-customhatch.mjs` drives the dropdown itself. */
{
  const note = page.locator('[data-testid="pal-hatch-use"]');
  d.check((await note.count()) === 1, "§796 — the hatch section says where custom patterns are used");
  const text = (await note.textContent()) ?? "";
  d.check(/Hatch/.test(text) && /cop(?:y|ies it) into (?:that|each) markup/i.test(text), `…in words: the Hatch list, and a copy per markup — ${JSON.stringify(text.slice(0, 80))}`);
  d.check(!/cannot yet be applied/i.test(text), "…and no longer claims the gap it closed");
}

d.check((await d.error()) === "", "no error banner");
d.check(d.pageErrors.length === 0, `the page threw nothing (${d.pageErrors.length} errors)`);

process.exit(
  await d.report(
    "the Palettes panel — colour palettes, §725's line-style editor and §796's hatch editor with .pat import; " +
      "custom hatches (§796) and custom line styles (§725) both apply to markups, and the panel says how",
  ),
);
