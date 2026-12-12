import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * **A new capability must not ship with no door.**
 *
 * ## ⚠⚠⚠ WHY THIS IS A GUARD AND NOT A NOTE
 *
 * Five times in three days something was written, exported, unit-tested and
 * unreachable: §138, Preflight, `addTag`/`moveTag`, `hatchScale`, `parseSlope`.
 * **Every gate reported them healthy, because a test is a caller.** The suite
 * proves a function works; it cannot ask whether anybody can reach it. The
 * account is `docs/CAPABILITIES_WITHOUT_DOORS.md`; this is the mechanism, and
 * the repo's own rule is that an instruction has never substituted for one.
 *
 * ## ⚠⚠ THE BASELINE IS NOT A DEBT FIGURE — do not "fix" it to zero
 *
 * Roughly twenty of these are legitimate: OCR, the 3D viewer and Search &
 * Replace are groundwork under rows the register openly calls **gaps**, and
 * fixture builders and reset helpers exist to be called from tests. **A guard
 * demanding zero would be turned off within a week**, which is why this fails
 * on GROWTH and not on the total.
 *
 * ⚠ Lowering `BASELINE` when the number drops is correct and welcome. Raising it
 * is a decision that belongs in a commit message with the reason, not a quiet
 * edit — the whole point is that the next one cannot arrive unnoticed.
 *
 * ## ⚠ IT RUNS THE TOOL, it does not re-implement the scan
 *
 * A test with its own copy of the logic would be a second instrument pointed the
 * same way: it could agree with itself while both drifted from what
 * `tools/door-census.mjs` reports to a human.
 */

/**
 * Measured 2026-09-09, after §H4a's detector got a door.
 *
 * ⚠ 49 → 48: `detectSkewAsync` is now reachable from Document ▸ Check Scan
 * Skew…, so it stopped being an orphan. LOWERED deliberately, per the note
 * above — leaving it at 49 would let the next orphan in unnoticed, which is the
 * one thing this guard exists to prevent.
 * ⚠ `deskewAsync` and `despeckleAsync` are still orphans and still correct:
 * applying a correction needs a refuse-on-vector rule nobody has designed
 * (`engine/ocr/pageSkew.ts`, and the registered claim in `sourceHygiene`).
 * ⚠ 57 → 54: `peersOnPage` and `peerSelection` gained a caller when the cursor
 * layer landed (`ui/collabCursors.ts`), and `pushMarkups` / `pushToRoom` /
 * `forgetDisplaced` gained theirs with the displaced badge. LOWERED for the
 * same reason as every drop above — a baseline left high is three more orphans
 * this guard would never mention.
 *
 * ⚠⚠ **54 → 55 on 2026-09-20, AND IT IS THE UNION OF TWO 54s — not a new orphan.**
 * `next/3d` merged into `main`. **Both sides measured 54 and they were DIFFERENT SETS of
 * 54**, each holding exactly one symbol the other lacked:
 *   • `main` only:    `stopAllHotFolders`  (`engine/batch/hotFolder.ts`, §55's daemon)
 *   • `next/3d` only: `halfExtentAtTarget` (`engine/model3d/camera.ts`)
 * Neither is new and neither was introduced by the merge — each was already accepted at 54
 * on its own branch, and the merged tree is their union.
 * ▶ **This is the case `docs/NEXT_0_8_0.md` §5 exists for:** the number is a MEASUREMENT of
 * a tree, so a merged tree has a figure no side of the conflict knows, and taking "ours" or
 * "theirs" calibrates the guard to a tree that never existed. RE-DERIVED by running
 * `tools/door-census.mjs` against all three trees (main 54, next/3d 54, merged 55), not chosen.
 * ⚠ Raising it is still a DEBT, as this header says. Those two symbols are the debt.
 * ▶ 54 → 57, 2026-09-17, deliberately: `pdfa/pdfaFixture.ts`'s `simpleFontDoc`,
 * `cidDocWithoutProgram` and `findCffFont` — FIXTURE BUILDERS for §58.1.1's font
 * shapes, which exist to be called from tests (`encryptedFixture.ts`'s precedent).
 * They have no door by design; nothing a user reaches depends on them.
 * ▶ 57 → 58, 2026-09-17, deliberately: `edit/toUnicode.ts`'s `partialCodeBytes`, the
 * predicate that answers whether a show-string divides into whole codes
 * (`docs/FHES_BLOCK_A.md` §1(B)). ⚠ It reads as an orphan because its only caller is
 * `textCensus.ts`, which is SPIKE code and an orphan itself — so this is the census's
 * own orphan-ness propagating one level, not a capability without a door. The shipping
 * path needs no caller: `redaction/textWalker.ts` (its `unmeasurable` reason on the show) already refuses such a string,
 * and the two guards drafted for `pageText.ts` were removed as unreachable.
 *
 * ⚠⚠ **55 / 58 → 60 on 2026-09-21, AND IT IS AGAIN A UNION, not a new orphan.**
 * `next/edit-text` merged into `main` (0.7.2 B). Measured with `tools/door-census.mjs`
 * against both parents and the merged tree: main 55, next/edit-text 58, merged 60.
 * Compared BY NAME (ref counts move between trees): nothing in the merged set is absent
 * from both parents and nothing was dropped. The five edit-text-only orphans carried in
 * are the three `pdfaFixture.ts` builders above, plus `censusOf` (`edit/textCensus.ts`)
 * and `replaceRun` (`edit/replaceRun.ts`) — the spike code the 57 → 58 note describes.
 * ⚠ `partialCodeBytes` is no longer an orphan on edit-text's tip, so the 57 → 58 note's
 * symbol has changed identity while the count held. Re-derive; do not choose.
 */
/*
 * ⚠ 56 → 54 on `next/page-origin`, 2026-09-16: back where it was. §43.1's
 * `toOriginCoords` gained its door (the status-bar readout) and the store's
 * `resolveOrigin` its doors (the precision field, and the readout through the
 * engine function). It had been raised one commit earlier while the storage layer
 * landed ahead of the UI — recorded there, and lowered here as that commit said.
  *
 * ⚠⚠ **STAYS 60 when `next/page-origin` merged into `main`, 2026-09-22 — measured.**
 * `tools/door-census.mjs` on main 60, page-origin 53, their merge base 53, merged 60.
 * By name: page-origin adds and removes NO orphan relative to its base, and the merged
 * set equals main's. ⚠ Page-origin's own `54` above was one ABOVE what its tree
 * measures (53) — a ceiling, so it passed; the number that holds on `main` is 60.
 */

/*
 * ▶ **60 → 66 on 2026-09-23, `next/huddle` H1.1 — deliberate, and temporary.**
 * `src/ipc/huddleProtocol.ts` is coupling (11)'s mirror, landing a step ahead of the
 * client and panel that call it (`docs/COLLAB_PLAN.md` H1.2–H1.9, servers first). Its
 * test-only exports: `mayTake` and `mayMarkUp` (arrow + value each — the Huddle panel's
 * role gate) and `HUDDLE_SCHEMA_VERSION`, `HUDDLE_ERROR_CODES` (read by the drift test
 * and, from H1.2, by `huddleClient.ts`). The Collaboration row stays `deferred` until
 * H1.9, so no feature claims a door yet. ▶ LOWER this as H1.2+ call them.
 */
/*
 * ▶ **66 → 69, same day, H1.2: `src/ipc/huddleClient.ts`.** `serverBase`, `docIdFor` and
 * `createHuddle` — the Start/Join dialogs' calls (§63.2–§63.3) — reached so far only by
 * `huddleClient.test.ts` and `huddleLive.test.ts`. Same reason as the six above; LOWER
 * this as H1.3+ wires them.
 */
/*
 * ▶ **69 → 71, same day, H1.3: `src/ui/huddleSession.ts`** — `enterHuddle` and
 * `openHuddleDocument`, the Join dialog's and the document list's calls. Same reason;
 * LOWER this as the H1.4–H1.9 surfaces call them.
 */
/*
 * ▶ **71 → 64, same day: the Huddles panel landed** (`src/ui/huddles/`) and CALLS what
 * H1.1–H1.3 left test-only — `enterHuddle`, `openHuddleDocument`, `createHuddle`,
 * `serverBase`, `docIdFor`, `mayTake` — so seven of the orphans above are doors now.
 */
/*
 * ▶ **64 → 69, same day: the two engine halves merged** (built by parallel agents on
 * `huddle-archive` and `huddle-carryback`). `produceHuddleArchive`, `artifactManifest`
 * (the Finish dialog's, H1.5) and `planCarryBack`, `applyCarryBack`, `takeFromHuddle`
 * (the carry-back surface's, H1.8). LOWER this as those surfaces land.
 */
/*
 * ▶ **69 → 62, 2026-09-23, H1.4–H1.9 landed and the rooms model went.** The surfaces
 * CALL what the engine merge left test-only (archive, manifest, carry-back); and H1.9
 * replaced the saved-rooms list with the Huddles panel and DELETED `collabRoomsModel.ts`
 * (owner: drop the rooms UI), whose orphans briefly RAISED the count to 73 in between.
 */
/*
 * ▶ **62 → 76 on 2026-09-23, `next/planroom` step 1: `src/ipc/planroomProtocol.ts`** —
 * coupling (12)'s mirror, landing ahead of the client and the Plan Room panel that call it
 * (servers first; `docs/COLLAB_PLAN.md` Phase P1). Fourteen test-only exports: the lock
 * and role rules (`mayWriteMarkups`, `lockModeAllowed`, `mayTakePlanroom` ×2), the folder
 * helpers, the version stamp, `DEFAULT_STALE_DAYS`, and six request schemas the client
 * will send. Same shape as H1.1's raise above. ▶ LOWER this as the client and panel land.
 */
/*
 * ▶ **76 → 79, same day, step 2: `src/ipc/planroomClient.ts`.** `createPlanroom` and
 * `shareUrl` (×2) — the Create and Share dialogs' calls — reached so far only by
 * `planroomClient.test.ts` and `planroomLive.test.ts`. LOWER this as the panel lands.
 */
/*
 * ▶ **79 → 67, same day, step 3: the Plan Room panel landed.** It CALLS `createPlanroom`,
 * `mayTakePlanroom`, `lockModeAllowed`, the folder helpers and — through `fileReadOnlyBanner` —
 * `mayWriteMarkups`; and the client now checks every body it sends against the mirrored strict
 * schema (`sendChecked`), which is what reaches the six request schemas. Left: `shareUrl` ×2
 * and the share dialog's two sentences (the next step's), and `PLANROOM_SCHEMA_VERSION`
 * (drift-test-only, as `HUDDLE_SCHEMA_VERSION` is). LOWER this as the share dialog lands.
 */
/*
 * ▶ **67 → 63, 2026-09-24, steps 5–7 + the merge of main `9c38b591`.** The share dialog calls
 * `shareUrl` (×2) and puts `NO_DOWNLOAD_IS_A_REQUEST` and `SHARE_REACH` on screen. The one
 * Plan Room orphan left is `PLANROOM_SCHEMA_VERSION` — drift-test-only, as
 * `HUDDLE_SCHEMA_VERSION` is. (Measured on the merged tree: nothing main brought moved it.)
 */
/*
 * ▶ **63 → 65, 2026-10-02, §34.6 Save a Tagged Copy.** Measured 65 on that tree. New:
 * `a11y/tagFixture.ts`'s `drawingDoc`, `encryptedDoc` and `signedDoc` — test-only builders,
 * on `pdfaFixture.ts`'s precedent — and `pageProblem` (`a11y/tagDocument.ts`), the one rule
 * for "can this page's content be wrapped", exported so a test can re-read the WRITTEN page
 * with the same rule that refused unwrappable input. The app reaches that rule through
 * `readTagFacts`; nothing in the UI needs the function itself.
 */
const BASELINE = 65;

/**
 * ⚠⚠ **RAISED TO 49 AND LOWERED BACK, BOTH ON 2026-09-09. The round trip is
 * the record.**
 *
 * It went up when `appendTextLayer` (§H4c) shipped with no caller: §H4d's
 * `pipeline.ts` did not exist, and §H4b's ordering forbade recognition code
 * until the packaging spike was answered. That note said *"lower this the
 * moment `pipeline.ts` lands"*, and it has — Document ▸ Recognise Text (OCR)
 * reaches `pipeline.ts`, which reaches `appendTextLayer`.
 *
 * ⚠ Worth keeping rather than deleting, because a raise that is never lowered
 * is how a baseline stops meaning anything. **A registered orphan is a debt with
 * a date on it, not a permission.**
 *
 * ⚠ `deskewAsync` and `despeckleAsync` are still orphans and still correct:
 * applying a correction needs a refuse-on-vector rule nobody has designed
 * (`engine/ocr/pageSkew.ts`, and the registered claim in `sourceHygiene`).
 *
 * ## ⚠⚠ RAISED 48 → 55 ON 2026-09-10 — §H12 step 2, and this guard's own rule allows it
 *
 * `src/ipc/collabProtocol.ts` is the collaboration wire envelope, mirrored from
 * `amalgative_editor_servers`. Seven symbols, no caller — because **step 4 is
 * the socket client and this is step 2** (`docs/COLLAB_CLIENT.md`'s ordered
 * work). Shapes cannot dial anything.
 *
 * ▶ **This guard's own message is the test to apply, and the module passes it:**
 * *"the verdict is what COMMAND_REGISTER.html CLAIMS about its feature, not the
 * caller count. Under a Signposted row it is honest groundwork; under Ships it
 * is a promise nobody can keep."* Collaboration is a **Signposted** row —
 * `panel: Collaboration`, whose door says *"not built yet; live collaboration
 * runs on a separate server product"* — so this is groundwork under a signpost,
 * which is the sanctioned case rather than an exception to it.
 *
 * ⚠⚠ **LOWER THIS THE MOMENT THE SOCKET CLIENT LANDS**, exactly as the §H4c
 * raise above was lowered when `pipeline.ts` arrived. A registered orphan is a
 * debt with a date on it, not a permission — and the round trip recorded above
 * is the proof this repo actually lowers them.
 *
 * ## ✅ LOWERED 55 → 52 THE SAME DAY, WHEN STEP 4 LANDED
 *
 * `src/ipc/collabClient.ts` (§H12 step 4) calls into the envelope, so most of
 * step 2's orphans acquired a caller and the population **fell below where it
 * started this pair of commits**. The note above said to lower it when the
 * socket client arrived; it arrived, and this is that.
 *
 * ⚠ **Four remain, and they are named rather than counted away:**
 * `createCollabClient` (nothing dials it until step 5 subscribes the store),
 * plus `parseRoomId` and `canWrite` — helpers the client does not need yet
 * because it is handed a room id and does not enforce roles. ⚠⚠ `canWrite`
 * appears TWICE, as `arrow` and as `value`; that is the census counting one
 * exported arrow function under two kinds, not two symbols.
 *
 * ⚠⚠ **The count that produced this number was nearly taken with a broken
 * filter.** The first attempt filtered orphans on `o.file`; the key is `home`,
 * so it matched nothing and reported "0 collab orphans" — a clean answer about a
 * set it had never looked at. There are five entries mentioning collab. ▶ Check
 * that a filter CAN match before believing it found nothing.
 */

/**
 * ## ⚠⚠ RAISED 52 → 58 ON 2026-09-10 — §H12 step 5's mirror correction
 *
 * ⚠⚠⚠ **AND THE SIX ARE NOT NEW CODE. THEY ARE THREE OLD FUNCTIONS THAT WERE
 * REACHABLE FROM NOWHERE AT ALL, AND THIS CENSUS COULD NOT SEE THEM.**
 *
 * This guard counts what is reachable **only from tests**. `snapshotMarkups` and
 * `snapshotLayers` shipped with step 2 and had no caller in `src/` *and no
 * caller in a test either*, so they were not orphans by this definition — they
 * were invisible. Step 5's drift tests exercise them, and the moment they gained
 * a test caller they became countable.
 *
 * ▶ **The number went UP because coverage went up.** ⚠ That is worth reading
 * before treating a rise as a regression: a census of "reachable only from
 * tests" is blind to "reachable from nothing", and the two are not ordered the
 * way the number suggests.
 *
 * ⚠ Six entries, three symbols: `snapshotMarkups`, `snapshotLayers` and the new
 * `snapshotDocIds`, each counted twice as `arrow` and `value` — the same
 * double-count `canWrite` already carries above.
 *
 * ⚠⚠ **LOWER THIS WHEN THE STORE SUBSCRIBER LANDS.** Step 5's remaining half
 * applies a `welcome` to the scene, which is precisely what reads a snapshot;
 * `createCollabClient` gets its first caller in the same place. A registered
 * orphan is a debt with a date on it.
 *
 * ⚠ The filter that produced this was proved to MATCH before it was believed —
 * ten collab entries, listed by name — rather than reporting a clean zero about
 * a set it never looked at, which is the mistake recorded above.
 */

/**
 * ## ✅ LOWERED 58 → 55 THE SAME DAY, WHEN STEP 5's SUBSCRIBER LANDED
 *
 * `src/ipc/collabSync.ts` reads a room snapshot, so `snapshotMarkups` and
 * `snapshotLayers` have callers in `src/` and stopped being orphans — exactly
 * what the note above said to expect. ⚠ `createCollabSync` takes their place as
 * one new orphan, and `createCollabClient` is still one: **nothing wires the
 * socket to the subscriber**, because §H12.7's gate is two clients in one room
 * with the server product running and the register row is still Signposted.
 *
 * ⚠⚠ **`sceneStoreBridge` and `animationFrames` appear NOWHERE in this count,
 * and they have no caller either.** They are the blind spot named above: this
 * census sees "reachable only from tests", so a symbol reachable from NOTHING is
 * invisible to it. ▶ Do not read a low number as a strong result.
 */

/**
 * ## ⚠⚠ RAISED 55 → 58 ON 2026-09-10 — §H5 Phase 1's perspective correction
 *
 * `src/engine/scan/perspective.ts` is the 4-point homography §H5.2 calls *"where
 * it becomes an AEC feature rather than a webcam toy"*. Three orphans —
 * `orderCorners`, `warpQuad`, `isNearlyIdentity` — because **the capture dialog
 * that will call them is the next commit**, and the register row is
 * **Signposted** (`Document ▸ From Scanner/Camera…` still says so), which is the
 * sanctioned case this guard's own message names.
 *
 * ⚠ `solveHomography`, `applyH` and `suggestSize` are NOT in the three: they have
 * callers inside `perspective.ts` itself.
 *
 * ⚠⚠ **LOWER THIS WHEN `ScanDialog` LANDS**, exactly as the §H12 raises above
 * were lowered the same day. A registered orphan is a debt with a date on it,
 * not a permission — and this file's round trips are the evidence that this repo
 * actually lowers them.
 */

/**
 * ## ⚠⚠ RAISED 58 → 63 ON 2026-09-10 — §H5 Phase 1's camera and pipeline
 *
 * `camera.ts` (acquisition) and `pipeline.ts` (correct → deskew → despeckle)
 * complete §H5 Phase 1's ENGINE half. **Eight scan orphans; `warpQuad` and
 * `isNearlyIdentity` stopped being two of them**, because `pipeline.ts` calls
 * them — which is the arithmetic: 58 − 2 + 7 = 63.
 *
 * ▶ **The register row is Signposted** — `Document ▸ From Scanner/Camera…` still
 * says so — and this guard's own message names that as the sanctioned case:
 * *"under a Signposted row it is honest groundwork; under Ships it is a promise
 * nobody can keep."*
 *
 * ⚠⚠ **LOWER THIS WHEN `ScanDialog` LANDS.** That is the next commit and it
 * gives every one of the eight a caller. A registered orphan is a debt with a
 * date on it, not a permission — and this file's four round trips today are the
 * evidence that this repo actually lowers them.
 */

/**
 * ## ⚠⚠ RAISED 63 → 69 ON 2026-09-10 — §H5's dialog MODEL, ahead of its dialog
 *
 * `src/ui/scanDialogModel.ts` is everything `ScanDialog.tsx` decides, with no
 * React in it — `ocrDialogModel.ts`'s pattern, and for its reason: the unit
 * suite does not render and a probe reads what is on screen rather than whether
 * the number on it is right, so anything computed inside JSX is checkable by
 * neither.
 *
 * ⚠⚠ **A MODEL BEFORE ITS COMPONENT IS A DELIBERATE ORPHAN, and it is the one
 * shape this guard should be most relaxed about** — the alternative is putting
 * the arithmetic in the JSX, where nothing can test it. ⚠ It is still a debt:
 * **Rule 81 forbids shipping the dialog without a probe in the same commit**, so
 * the component and its probe land together and take all nine of these with
 * them.
 *
 * ⚠ Nine, not six: `resolutionFor`, `deskewCaveat`, `insertAction`,
 * `traySummary`, `quadProblem`, `moveCorner`, `normaliseQuad`, `seedQuad`,
 * `initialScanState` — measured, not counted by hand.
 */

/**
 * ## ⚠ RAISED 69 → 70 ON 2026-09-10 — `scanToPdf.ts`, and ONE is the news
 *
 * The module that turns captures into PDF pages adds **a single orphan**,
 * `describeSizing`. `encodePng`, `sizePage`, `scanToPdf` and `insertScanPages`
 * all have callers inside the module or each other, which is what a module with
 * a real internal shape looks like — and a useful contrast with
 * `scanDialogModel.ts` above, whose nine are nine because a model's whole
 * surface is its callers.
 *
 * ⚠ Lower this with the dialog: it calls `describeSizing` to say which pages
 * carry a size nothing measured.
 */

/**
 * ## ✅ LOWERED 70 → 56 ON 2026-09-10, WHEN §H5's DIALOG LANDED — THE BIGGEST
 * DROP THIS FILE HAS RECORDED
 *
 * `ScanDialog.tsx` gives every one of `scanDialogModel.ts`'s nine a caller, and
 * the dialog reaches `camera.ts`, `pipeline.ts`, `perspective.ts` and
 * `scanToPdf.ts` in turn. **`Document ▸ Insert ▸ From Scanner/Camera…` is a real
 * door now**, so the register row moved off Signposted and the groundwork
 * exemption those raises leaned on no longer applies to any of them.
 *
 * ✅ **LOWERED AGAIN, 56 → 55: `describeScan` was SURFACED rather than deleted.**
 * It was the one scan orphan left, and the choice was real — the alternative was
 * to delete it. It earns its place: the dialog reported the resolution and the
 * quad problem BEFORE the shutter, and nothing said what the chain actually did
 * AFTERWARDS. *"Not rectified — three of those corners are in a line"* is
 * something a user fixes by moving a handle, and without it the only difference
 * from a good capture is a thumbnail nobody can judge at 48 px.
 * ▶ **Zero scan orphans now.**
 *
 * ⚠⚠ **The whole session's arc is the argument for this guard**: 52 → 58 → 55 →
 * 58 → 63 → 69 → 70 → 56. Every raise carried its reason and its lowering
 * condition, and every one was lowered when its caller arrived. A baseline
 * nobody lowers is a baseline nobody reads.
 */

/**
 * ## ⚠⚠ RAISED 55 → 60 ON 2026-09-10 — §H12 step 6's PRESENCE MODEL
 *
 * `src/ipc/collabPresence.ts` is the roster and the outgoing throttle, with no
 * React and no socket. Five orphans (`peersOnPage` counted twice, arrow and
 * value) because **nothing renders a cursor yet** — that is the canvas half,
 * and Rule 81 binds it to a probe in its own commit.
 *
 * ▶ Sanctioned by this guard's own message: the register row for live
 * collaboration is **Signposted** (`panel: Collaboration`), so this is
 * groundwork under a signpost rather than a promise nobody can keep.
 *
 * ⚠⚠ **LOWER THIS WHEN THE CURSORS ARE DRAWN.** The same debt-with-a-date the
 * six raises above carried, five of which were lowered the same day.
 */

/**
 * ## ⚠⚠ RAISED 60 → 70 ON 2026-09-10 — §H12's SAVED-ROOMS MODEL
 *
 * `collabRoomsModel.ts` (src/ui, deleted in H1.9) was the saved-connections list, the validation and
 * the connect-readiness rules, with no React. Ten orphans because **the panel
 * that calls them is the next commit** and Rule 81 binds it to a probe.
 *
 * ⚠ The same shape as `scanDialogModel.ts`'s nine above, and the same argument:
 * a model's whole surface IS its callers, so it is all orphaned until the
 * component lands. The alternative is validation inside JSX, where neither a
 * test nor a probe can check it.
 *
 * ⚠⚠ **LOWER THIS WITH THE PANEL** — the biggest single drop this file has
 * recorded was exactly that move for `scanDialogModel` (70 → 56).
 * ✅ 2026-09-23, H1.9: the rooms list was REPLACED by the Huddles panel and this model was
 * DELETED with it (owner: drop the rooms UI) — its orphans left the count with it.
 */

/**
 * ## ✅ LOWERED 70 → 57 — §H12's COLLABORATION PANEL LANDED
 *
 * `CollabPanel.tsx` calls the whole saved-rooms model and `useCollabSession`
 * reaches `collabClient`, `collabSync` and `collabPresence`. **`Window ▸ Panels ▸
 * Collaboration` is a real door**, and `createCollabClient` — an orphan since
 * step 4 on 2026-09-10, registered three times with "lower it when something
 * dials it" — finally has a caller.
 *
 * ⚠ Five collab orphans remain and are named rather than counted away:
 * `peersOnPage` and `peerSelection` (nothing DRAWS a cursor yet — that is the
 * canvas half, and Rule 81 binds it to its own probe), `canWrite` and
 * `snapshotDocIds` (mirrored helpers with nothing to read them: the wire carries
 * no role, and this client opens one document), and `roomIsReady` (the panel
 * asks `roomProblem` directly, because it needs the MESSAGE and not the
 * boolean).
 */

test("⚠⚠ no NEW capability is reachable only from its tests", async () => {
  const { census } = await import("../../../tools/door-census.mjs");
  const { scanned, orphans } = census();

  /*
   * ⚠ The vacuity check first. If the scan stops finding symbols — a moved
   * directory, a changed export style — `orphans` would be 0 and this test
   * would pass forever while guarding nothing.
   */
  assert.ok(scanned > 1000, `the census only found ${scanned} symbols; it has stopped reading src/`);

  if (orphans.length > BASELINE) {
    const names = orphans.map((o) => `${o.name} (${o.kind}, ${o.home})`).join("\n    ");
    assert.fail(
      `${orphans.length} symbols are reachable only from tests, up from ${BASELINE}.\n` +
        `  A capability with no door is the shape this guard exists for — but the\n` +
        `  verdict is what COMMAND_REGISTER.html CLAIMS about its feature, not the\n` +
        `  caller count. Under a Signposted row it is honest groundwork; under Ships\n` +
        `  it is a promise nobody can keep.\n` +
        /*
         * ⚠⚠ **WHICH symbol is new is NOT in this message — it lists the whole
         * population, not the delta, and the next reader needs the one name.**
         *
         * ▶ Measured 2026-10-03, which is why this pointer is here. Asked for the
         * new symbol on a branch at 66, a session diffed this TEST's output against
         * the parent's and got **66 names, every one false**: the block you are
         * reading emits the list only when it FAILS, so a green parent prints
         * nothing and `comm` reports the whole population as new. The empty operand
         * was invisible — CLAUDE.md, "an assertion whose operands can both be empty".
         *
         * ▶ `node tools/door-census.mjs` prints the full list on EVERY run, pass or
         * fail. Run it on this commit and on the parent, and diff THOSE.
         */
        `  ▶ For the DELTA, not this list: run \`node tools/door-census.mjs\` here and on\n` +
        `    the parent and diff those. It prints on every run; THIS message does not.\n    ${names}`,
    );
  }
});

test("⚠ …and the baseline is kept honest — it must not drift upward silently", async () => {
  // If the population DROPS, lower BASELINE. Leaving it high re-opens the gap
  // this guard closes: five more could land before the count reached 50 again.
  const { census } = await import("../../../tools/door-census.mjs");
  const n = census().orphans.length;
  assert.ok(
    n >= BASELINE - 5,
    `the population has fallen to ${n}; lower BASELINE from ${BASELINE} so the guard stays tight`,
  );
});

test("⚠⚠ no DEAD exemption — every ALLOW_EXACT row still names a real symbol", async () => {
  /*
   * ## ⚠⚠⚠ AN EXEMPTION IS A CLAIM THAT NO CALLER IS CORRECT
   *
   * It is the one thing in the census that can hide a defect permanently, so it
   * has to keep earning its place. A row whose symbol was renamed or deleted
   * silently lowers the bar for whatever takes that name next.
   *
   * ▶ 2026-09-06: `forgetVersionStore` was nearly listed here on the strength of
   * "For tests" in its doc comment. The rest of that sentence reads "and for
   * closing a document", and nothing does — it is a REAL orphan, and the
   * exemption would have buried it. That is why this test exists beside the
   * list rather than trusting it.
   */
  const { allowExact } = await import("../../../tools/door-census.mjs");
  const { readFileSync } = await import("node:fs");
  const rows = allowExact();
  assert.ok(rows.length > 0, "the exemption list is empty — this test guards nothing");
  for (const row of rows) {
    assert.ok(row.why && row.why.length > 20, `${row.name}: an exemption needs a REASON, not a name`);
    const src = readFileSync(new URL(`../../../${row.home}`, import.meta.url), "utf8");
    assert.match(
      src,
      new RegExp(`^export (?:async )?(?:function|const) ${row.name}\\b`, "m"),
      `${row.name} is exempted but no longer exported from ${row.home} — a dead exemption lowers the bar for the next symbol to take that name`,
    );
  }
});
