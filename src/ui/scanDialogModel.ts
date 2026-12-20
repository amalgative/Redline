import {
  captureDpi,
  dpiVerdict,
  describeCaptureQuality,
  OCR_FLOOR_DPI,
  type DpiVerdict,
} from "../engine/scan/camera";
import { isNearlyIdentity, orderCorners, solveHomography, type Point, type Quad } from "../engine/scan/perspective";
import type { ScanPostProcess, ScanTarget } from "../engine/scan/pipeline";

/**
 * §H5 Phase 1 — everything `ScanDialog.tsx` DECIDES, with no React in it.
 *
 * ## ⚠⚠ WHY A MODEL FILE AND NOT JUST A COMPONENT
 *
 * `ocrDialogModel.ts`'s argument, and it applies harder here: the dialog's job
 * is a set of claims a person is about to trust — what resolution this capture
 * really has, whether those four corners describe a shape, what the button is
 * about to do. **`tsc` cannot check a sentence and the unit suite does not
 * render**, so anything computed inside JSX is reachable only by a probe, and a
 * probe reads what is on screen rather than whether it is right.
 *
 * ## ⚠⚠⚠ THE TWO SENTENCES THIS FILE EXISTS TO GET RIGHT
 *
 * Both come from measurements in `engine/scan/`, and both contradict what a
 * reasonable person would assume:
 *
 * 1. **A full-sheet phone photograph cannot be OCR'd.** 3840 px across an
 *    ARCH-D sheet is 107 DPI against §H5.3's 300 floor. The dialog says the real
 *    figure BEFORE the shutter.
 * 2. **Deskew is not an alternative to dragging the corners.** §H4a's ±15°
 *    range is right for a scanner and a handheld phone exceeds it — and past
 *    ~18° it returns a small confident WRONG number rather than saturating. So a
 *    dialog that let someone tick "straighten" instead of moving the handles
 *    would be offering something that silently fails on exactly the photographs
 *    this feature exists for. {@link deskewCaveat} is that warning.
 */

/** A sheet the user might be photographing, by its LONG edge in inches. */
export interface SheetChoice {
  id: string;
  label: string;
  inches: number;
}

/**
 * ⚠ Long edge, not area — {@link captureDpi} divides the captured pixel width
 * by it, and a camera held landscape puts its long axis along the sheet's.
 * ⚠⚠ "A detail" is first because it is the case that actually WORKS: §H5.2's
 * scenario is a marked-up print, and the resolution table says a full ARCH-D
 * sheet cannot be recognised while a title block comfortably can.
 */
export const SHEET_CHOICES: readonly SheetChoice[] = [
  { id: "detail", label: "A detail or title block (about 8″)", inches: 8 },
  { id: "a4", label: "A4 / Letter (11.7″)", inches: 11.7 },
  { id: "archb", label: "ARCH-B / Tabloid (17″)", inches: 17 },
  { id: "archc", label: "ARCH-C (24″)", inches: 24 },
  { id: "archd", label: "ARCH-D (36″)", inches: 36 },
  { id: "arche", label: "ARCH-E (48″)", inches: 48 },
];

export const DEFAULT_SHEET = "a4";

export type ScanSourceMode = "camera" | "scanner";
export const SCANNER_DPI_CHOICES = [150, 300, 600] as const;
export const SCANNER_COLOR_MODES = ["Color", "Gray", "Lineart"] as const;
export const SCANNER_SOURCES = ["Flatbed", "ADF", "ADF Duplex"] as const;

/** One captured page, awaiting insertion. */
export interface Shot {
  id: string;
  width: number;
  height: number;
  /** Optional explicit DPI from a hardware scanner capture. */
  dpi?: number | null;
  /** A data URL for the tray thumbnail. */
  thumb: string;
}

export interface ScanDialogState {
  deviceId: string | null;
  sheetId: string;
  /** The four corners, in frame pixels. `null` until a frame has been seen. */
  quad: Quad | null;
  post: ScanPostProcess;
  target: ScanTarget;
  compression: "png" | "jpeg";
  jpegQuality: number;
  shots: Shot[];
}

export const initialScanState = (): ScanDialogState => ({
  deviceId: null,
  sheetId: DEFAULT_SHEET,
  quad: null,
  /* ⚠ Perspective ON, deskew and despeckle OFF — the two that can damage a
     capture are opt-in, and the one that is the whole feature is not. */
  post: { perspective: true, deskew: false, despeckle: false },
  target: { kind: "new-document" },
  compression: "png",
  jpegQuality: 0.85,
  shots: [],
});

export function clampJpegQuality(q: number): number {
  if (!Number.isFinite(q)) return 0.85;
  return Math.max(0.5, Math.min(0.95, Math.round(q * 100) / 100));
}

export function describeCompression(compression: "png" | "jpeg", quality: number): string {
  if (compression === "png") {
    return "Lossless PNG keeps crisp drawing lines for measurement and text recognition (larger file size).";
  }
  return `JPEG at ${Math.round(clampJpegQuality(quality) * 100)}% quality uses much less space on multi-page photos, with mild lossy ringing around thin lines.`;
}

export const sheetInches = (sheetId: string): number =>
  SHEET_CHOICES.find((s) => s.id === sheetId)?.inches ?? 11.7;

/**
 * The handles' starting positions: the frame's own corners.
 *
 * ⚠ An honest default — it is a no-op correction until the user moves one,
 * which `pipeline.ts` detects and skips rather than resampling for nothing. The
 * alternative (an inset guess at where the sheet is) would be a detection this
 * phase deliberately does not do, dressed up as a default.
 */
export const seedQuad = (width: number, height: number): Quad => [
  { x: 0, y: 0 },
  { x: width - 1, y: 0 },
  { x: width - 1, y: height - 1 },
  { x: 0, y: height - 1 },
];

/**
 * Move one handle.
 *
 * ⚠⚠ **Clamped to the frame, and that is not fussiness.** A handle dragged
 * outside samples pixels that were never captured — `warpQuad` fills them opaque
 * white — so the user would be told a corner of their sheet is blank paper when
 * really the camera never saw it. If the sheet runs past the frame edge, the
 * answer is to step back and re-shoot, not to extrapolate.
 *
 * ⚠ The corner INDEX is preserved rather than re-ordered on every drag: dragging
 * the top-left handle past the top-right one would otherwise renumber them
 * mid-gesture and the handle would jump out from under the pointer.
 * {@link normaliseQuad} is where re-ordering happens, once, at capture.
 */
export function moveCorner(
  quad: Quad,
  index: number,
  to: Point,
  frame: { width: number; height: number },
): Quad {
  if (index < 0 || index > 3) return quad;
  const clamped: Point = {
    x: Math.min(Math.max(to.x, 0), frame.width - 1),
    y: Math.min(Math.max(to.y, 0), frame.height - 1),
  };
  const next = [...quad] as Point[];
  next[index] = clamped;
  return next as unknown as Quad;
}

/**
 * Put the handles into {@link Quad} order, once, at capture.
 *
 * ⚠ Returns `null` for a shape that cannot be rectified — see
 * {@link quadProblem}, which is what the dialog shows.
 */
export function normaliseQuad(quad: Quad): Quad | null {
  return orderCorners([...quad]);
}

/**
 * The sharpest corner of a quad, in degrees.
 *
 * ⚠ Scale-free (the angle between the two edges at each corner), so a quad
 * measured in thousands of pixels and one in tens get the same answer.
 */
function thinnestCornerDeg(q: Quad): number {
  let worst = 180;
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4]!;
    const c = q[i]!;
    const b = q[(i + 1) % 4]!;
    const ax = a.x - c.x;
    const ay = a.y - c.y;
    const bx = b.x - c.x;
    const by = b.y - c.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la === 0 || lb === 0) return 0;
    const sin = Math.min(1, Math.abs(ax * by - ay * bx) / (la * lb));
    worst = Math.min(worst, (Math.asin(sin) * 180) / Math.PI);
  }
  return worst;
}

/**
 * A corner sharper than this is not a sheet.
 *
 * ## ⚠⚠⚠ TWO THRESHOLDS, DELIBERATELY, AND THE SOLVER'S IS THE WRONG ONE HERE
 *
 * `perspective.ts` refuses a quad whose corner angle has `|sin θ| < 1e-6` —
 * about **0.00006°**. That is right for a SOLVER: it should refuse only what is
 * genuinely unsolvable, and anything looser would reject quads that warp
 * perfectly well.
 *
 * ⚠⚠ **It is useless as a warning, and that was measured rather than reasoned.**
 * `probe-scandialog.mjs` drags one handle onto the line between two others —
 * three handles in a visible straight line — and the resulting corner is
 * **0.06°**, a thousand times above the solver's threshold. The solve succeeds,
 * the warp is a wildly stretched smear, and the dialog said **nothing**. The
 * probe caught it; no unit test could have, because the model's own tests used
 * corners that were EXACTLY collinear.
 *
 * ▶ So the dialog warns at a human threshold and the solver keeps its
 * mathematical one. **Five degrees**: no sheet photographed from any angle has a
 * corner that sharp, and a user who has made one is dragging a handle by mistake.
 */
export const MIN_CORNER_DEG = 5;

/**
 * What is wrong with the current handles, or `null` if nothing is.
 *
 * ⚠⚠ **Checked BEFORE the shutter, not after.** `pipeline.ts` degrades
 * gracefully — a degenerate quad passes the photograph through uncorrected — but
 * a user who took the shot and then read *"not rectified"* has to work out which
 * of four handles to move. Saying it while they can still see the handles is the
 * difference between a hint and a post-mortem.
 */
export function quadProblem(quad: Quad | null): string | null {
  if (quad === null) return null;
  const ordered = orderCorners([...quad]);
  if (ordered === null) return "Those four corners do not make a shape. Move them onto the corners of the sheet.";
  /* ⚠ The solver's own refusal, asked in advance — the case it will not warp at
     all. Kept BESIDE the angle test rather than replaced by it: they answer
     different questions and the message differs. */
  if (solveHomography(ordered, seedQuad(100, 100)) === null) {
    return "Those four corners do not make a shape. Move them onto the corners of the sheet.";
  }
  /* ⚠⚠ The HUMAN threshold — see MIN_CORNER_DEG. A 0.06° corner solves fine and
     is three handles in a line to anybody looking at it. */
  if (thinnestCornerDeg(ordered) < MIN_CORNER_DEG) {
    return "Three of those corners are nearly in a line. Move them onto the corners of the sheet.";
  }
  return null;
}

/** Have the handles been moved off the frame's own corners? */
export const quadIsMoved = (quad: Quad | null, frame: { width: number; height: number }): boolean =>
  quad !== null && !isNearlyIdentity(quad, frame);

/* ── ⛔ §H5 Phase 3: the SCANNER, which this build does not have ───────────── */

/**
 * What this build can and cannot acquire from, in words that name a next step.
 *
 * ## ⚠⚠⚠ §H5.2's RULE, AND IT IS ABOUT THIS EXACT SENTENCE
 *
 * *"A dialog that says 'Scanner not supported on this platform' with no next
 * step is a bug report generator. Every branch here ends somewhere useful."*
 *
 * ▶ Today the menu row reads **From Scanner/Camera…** and the dialog delivers a
 * camera. Somebody who came here to use a SCANNER gets a live camera preview and
 * no explanation — which is the dead end that rule is about, and it exists right
 * now on every platform including Linux.
 *
 * §H5 Phases 1–3: Hardware scanning uses SANE (`scanimage`) on Linux, WIA on Windows,
 * and Image Capture handoff on macOS inside the desktop app; browser sessions fall back
 * to Camera capture or importing a scanned PDF.
 *
 * §H5.2's Phase 3 offers two working paths: **open the OS scan app** and **watch
 * a folder**. Neither is here:
 *
 * - **The button needs a Tauri command that does not exist.** `openExternal`
 *   takes a URL; launching Image Capture or Windows Fax and Scan is launching an
 *   APPLICATION, which is a different capability — and one nothing in this
 *   environment can test. Shipping an untested launcher for three platforms is
 *   how two of them turn out to be broken.
 * - **Folder-watching is Hot Folders** (`Feature_list.md:216`), a feature in its
 *   own right.
 *
 * ▶ **So the next step named here is one that ALREADY WORKS**: scan to a file
 * with whatever the OS provides, then `Document ▸ Insert ▸ Pages from PDF…`.
 * That is a real path a user can complete today, which a button that has never
 * been run is not.
 *
 * ▶ Note: Hardware scanning (SANE/ADF on Linux, WIA on Windows, SANE/Image Capture on macOS) ships via `src-tauri/src/scanner.rs`.
 */
export function scannerStatus(platform: string, desktop = false): string {
  const app =
    /mac/i.test(platform) ? "Image Capture"
    : /win/i.test(platform) ? "Windows Fax and Scan"
    : "your scanning application";
  if (desktop) {
    if (/mac/i.test(platform)) {
      return "macOS uses `sane-backends` (`scanimage`) when installed for direct/ADF scans, or launches Image Capture.";
    }
    if (/win/i.test(platform)) {
      return "Windows hardware scanning uses WIA directly or launches Windows Fax and Scan.";
    }
    return "Linux hardware scanning uses SANE (`scanimage`) directly (including ADF batch) or opens your desktop scan utility.";
  }
  return (
    `This browser build cannot drive a scanner directly — use the camera or imported images above. ` +
    `To bring in a hardware-scanned sheet: use the desktop app, or scan to PDF with ${app} and use ` +
    `Document ▸ Insert ▸ Pages from PDF…`
  );
}

/* ── the resolution sentence ──────────────────────────────────────────────── */

export interface Resolution {
  dpi: number | null;
  verdict: DpiVerdict;
  sentence: string;
}

/**
 * What this capture will really resolve, on the sheet the user named.
 *
 * ⚠⚠ **The figure comes from the arithmetic every time**, never from a stored
 * string: §H4d's dialog carried a hardcoded 150 while the truth was 146, and
 * that is the mistake this shape prevents.
 */
export function resolutionFor(capturedWidth: number, sheetId: string): Resolution {
  const inches = sheetInches(sheetId);
  const dpi = captureDpi(capturedWidth, inches);
  return { dpi, verdict: dpiVerdict(dpi), sentence: describeCaptureQuality(dpi, inches) };
}

/* ── the deskew warning, which is the second finding ──────────────────────── */

/**
 * The warning shown when "straighten" is ticked and the handles have not moved.
 *
 * ⚠⚠⚠ **THIS IS THE MEASUREMENT MADE VISIBLE.** `pipeline.ts` records that past
 * about 18° `calculateSkewAngle` returns a small, confident, WRONG number — a
 * page tilted 25° measures −0.2° and is reported as *"already straight"*. A
 * handheld phone reaches 25° easily.
 *
 * ▶ So ticking "straighten" on an un-rectified frame is the one combination that
 * can silently do nothing on the very photographs this feature exists for, and
 * the dialog says so rather than letting the user find out from the result.
 *
 * @returns `null` when there is nothing to warn about.
 */
export function deskewCaveat(state: ScanDialogState, frame: { width: number; height: number } | null): string | null {
  if (!state.post.deskew) return null;
  if (frame === null) return null;
  if (quadIsMoved(state.quad, frame)) return null;
  return (
    "Straightening alone only corrects up to 15°, and a hand-held shot is often more than that — " +
    "past about 18° it reports the page as straight when it is not. Drag the four corners onto the " +
    "sheet instead; that fixes the angle whatever the camera was doing."
  );
}

/* ── the button ───────────────────────────────────────────────────────────── */

export interface InsertAction {
  label: string;
  enabled: boolean;
  /** Why it is disabled, for a title attribute. `null` when enabled. */
  reason: string | null;
}

/**
 * What the primary button says and whether it does anything.
 *
 * ⚠⚠ **The count is in the LABEL.** A button reading "Insert" beside a tray of
 * three is a button that does not say what it is about to do, and this dialog's
 * whole subject is pages being added to somebody's document.
 * ⚠ Singular and plural, because "Insert 1 pages" is the tell that a number was
 * pasted into a sentence rather than described by one.
 */
export function insertAction(state: ScanDialogState): InsertAction {
  const n = state.shots.length;
  if (n === 0) {
    return { label: "Insert", enabled: false, reason: "Take at least one photograph first." };
  }
  const pages = n === 1 ? "1 page" : `${n} pages`;
  const where = state.target.kind === "new-document" ? "as a new document" : "into this document";
  return { label: `Insert ${pages} ${where}`, enabled: true, reason: null };
}

/**
 * The line under the tray.
 *
 * ⚠ Reports the RESOLUTION VERDICT alongside the count, because a tray of six
 * thumbnails all of which are too coarse to read looks exactly like a tray of
 * six good ones at that size.
 */
export function traySummary(state: ScanDialogState, resolution: Resolution): string {
  const n = state.shots.length;
  if (n === 0) return "No photographs yet.";
  const count = n === 1 ? "1 photograph" : `${n} photographs`;
  switch (resolution.verdict) {
    case "ocr":
      return `${count}. At this size text recognition will work.`;
    case "legible":
      return `${count}. Readable, but below the ${OCR_FLOOR_DPI} DPI text recognition needs.`;
    default:
      return `${count}. ⚠ Too coarse to read — photograph a smaller area.`;
  }
}
