/**
 * PROBE — a document whose PERMISSION READ FAILED must not be described as
 * having no restrictions.
 *
 * ⚠⚠ **THIS BRANCH IS EXECUTED BY NOTHING.** Found by the undriven-branch
 * coverage sweep (`coverage-report.mjs`, 2026-08-29): `usePermissions.ts`'s
 * `.catch` is run by no probe, and `usePermissions.ts` has no unit test either
 * — driven by nothing at all, which is the state all five prior defects here
 * were in.
 *
 * ⚠ The `ALL_ALLOWED` fallback is NOT the defect and is not changed. It is
 * deliberate and documented: the UI is the courtesy, the engine is the
 * enforcement, and `assertAllowed` still refuses the action.
 *
 * **The defect was one word of state.** The catch also set `loaded = true`, and
 * `loaded` means "the real answer has arrived". It gates exactly two lines of
 * `FileProperties.tsx`, the second of which reads *"The author placed no
 * restrictions on this document."* So a document whose permissions could not be
 * READ asserted, as fact, that it had none — the app stating the opposite of
 * "I could not find out", where §H7.2 demands a restriction be stated.
 *
 *   URL=http://localhost:1440/ node tools/canvas-drive/probe-permsfail.mjs
 *
 * ⚠⚠ VERIFY THE SERVER IS THIS REPO'S FIRST — `localhost:1420` is also where a
 * sibling app's dev server lives and it answers 200 for every path.
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

// If Properties is already open in the workspace, close it BEFORE injecting the fault so
// mounting Properties AFTER the fault runs the hook's effect against the failing renderer.
const propsAlreadyOpen = await page.evaluate(() => /File Properties/i.test(document.body.innerText) && /Producer/i.test(document.body.innerText));
if (propsAlreadyOpen) {
  await d.openPanel("Properties");
  await page.waitForTimeout(400);
}

/**
 * ⚠ Fault injected at the RENDERER, not at the hook — the hook is the thing
 * under test. Patching `getPermissions` to reject is exactly what a damaged or
 * unreadable encryption dictionary does to it.
 */
const injected = await page.evaluate(async () => {
  const { docRegistry } = await import("/src/engine/documents/registry.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  // ⚠ `docRegistry` exposes get/set/has/delete only — no iteration. The store
  // is where the ids live.
  const st = useDocumentsStore.getState();
  const ids = (st.documents ?? []).map((doc) => doc.id).filter(Boolean);
  let n = 0;
  for (const id of ids) {
    const rt = docRegistry.get(id);
    if (!rt?.renderer) continue;
    rt.renderer.getPermissions = () => Promise.reject(new Error("unreadable encryption dictionary"));
    n++;
  }
  return { docs: ids.length, patched: n, active: st.activeDocId };
});
console.log(`   [diag] documents ${injected.docs}, renderers patched ${injected.patched}`);
d.check(injected.patched > 0, `a renderer to fail (${JSON.stringify(injected)})`);

// Mount the panel AFTER the fault, so the hook's effect runs against it.
d.check(await d.openPanel("Properties"), "the Properties panel opened");
await page.waitForTimeout(2500);

const seen = await page.evaluate(() => {
  const t = document.body.innerText;
  return {
    claimsNone: /placed no restrictions/i.test(t),
    claimsRestricted: /author restricted this document/i.test(t),
    // proof the panel actually rendered, so an absent sentence is not an absent panel
    panelUp: /File Properties/i.test(t) && /Creator/i.test(t) && /Producer/i.test(t),
  };
});
console.log(`   [diag] ${JSON.stringify(seen)}`);

/* THE CONTROL. Without this, "no claim" could just mean "no panel". */
d.check(seen.panelUp, "the Properties panel really is on screen — otherwise the check below is vacuous");

/* 1 — the defect. */
d.check(
  !seen.claimsNone,
  'a document whose permission read FAILED is described as "The author placed no restrictions on ' +
    'this document." The app cannot know that — it could not read them. `loaded` must stay false.',
);

/* 2 — and it must not invent restrictions either. */
d.check(
  !seen.claimsRestricted,
  "a failed read must not claim the author RESTRICTED the document either — both sentences are " +
    "claims about an answer that never arrived",
);

d.check(d.pageErrors.length === 0, `no page errors (got: ${d.pageErrors.join(" | ")})`);

process.exit(await d.report("a failed permission read claims nothing"));
