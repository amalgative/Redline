import type { Bitmap } from "../ocr/deskew";

/**
 * `spec_hard.md` §H5 Phase 1 — CAMERA CAPTURE.
 *
 * §H5.2: *"Zero native code, all three platforms. The webview already has
 * `navigator.mediaDevices.getUserMedia`."* This is the acquisition half; the
 * rectification half is `perspective.ts`.
 *
 * ⚠ Every platform call is INJECTED ({@link CameraHost}), on `ocr/pipeline.ts`'s
 * discipline — so the permission rules, the constraint negotiation and the
 * resolution arithmetic all run under `node --test` with no browser.
 *
 * ## ⚠⚠⚠ THE FINDING THAT SHOULD CHANGE WHAT THE DIALOG SAYS
 *
 * **A phone photograph of a large drawing CANNOT be OCR'd, and the arithmetic is
 * not close.** §H5.3 sets the scanner default to 300 DPI *"because that is
 * Tesseract's floor"*. A 4K camera is 3840 px across. On an ARCH-D sheet — 36
 * inches — that is **107 DPI**. On ARCH-E (48") it is **80**.
 *
 * ▶ So `postProcess.ocr` on a camera capture of a full sheet is a promise
 * nothing can keep, and {@link captureDpi} exists so the dialog can say the real
 * figure BEFORE the shutter rather than after the recognition fails. It is the
 * same move `ui/ocrDialogModel.ts` already makes for the raster cap — *"the
 * dialog states the figure the worst selected sheet will really get, and names
 * that sheet"* — and it was found the same way: by doing the division.
 *
 * ⚠⚠ **This is NOT an argument against the feature.** A photograph of a marked-up
 * print is worth having whether or not it is searchable, and a DETAIL — a title
 * block, one drawing on a sheet, an RFI sketch on A4 — clears 300 DPI easily.
 * §H5.2's *"people photograph a marked-up print on site; nobody carries a
 * scanner"* stands. What must not happen is a dialog offering OCR on an ARCH-E
 * capture without saying what it will get.
 *
 * ## ⚠⚠ THE THREE PLATFORM TRAPS, ALL THREE MEASURED FROM THE SPEC
 *
 * 1. **`enumerateDevices()` returns BLANK LABELS until permission is granted.**
 *    Not a bug and not a browser quirk — it is fingerprinting protection in the
 *    spec. A device picker populated before the first `getUserMedia` shows a
 *    list of empty strings, which reads as broken. {@link listCameras} says so
 *    in `labelsKnown` rather than papering over it with "Camera 1".
 * 2. **The requested resolution is not the granted resolution.** `getUserMedia`
 *    negotiates: `ideal` is a preference and the default with no constraint at
 *    all is **640×480**, which is useless for a drawing. What was actually
 *    granted has to be READ BACK — the same shape as §H4d's DPI trap, where the
 *    record carried a requested figure for weeks.
 * 3. **A stream that is not stopped leaves the camera ON.** The indicator light
 *    stays lit after the dialog closes, which users correctly read as a program
 *    spying on them. {@link CameraStream.stop} is not optional cleanup.
 */

/** A camera the platform is willing to name. */
export interface CameraDevice {
  id: string;
  /** ⚠ EMPTY until permission has been granted once — see the header. */
  label: string;
}

/** A live camera. ⚠ `stop()` is mandatory; see trap 3. */
export interface CameraStream {
  /** A still frame, or `null` if the stream has ended. */
  grab: () => Promise<Bitmap | null>;
  /** What was actually granted — never assume it is what was asked for. */
  settings: () => { width: number; height: number; deviceId?: string };
  stop: () => void;
}

/** Everything this needs from the platform, injected so the rules are testable. */
export interface CameraHost {
  enumerate: () => Promise<readonly { deviceId: string; kind: string; label: string }[]>;
  open: (constraints: CameraConstraints) => Promise<CameraStream>;
}

export interface CameraConstraints {
  deviceId?: string;
  idealWidth: number;
  idealHeight: number;
}

/**
 * What to ask for.
 *
 * ⚠ `ideal`, never `exact`: an `exact` width the camera cannot produce throws
 * `OverconstrainedError` and the user gets nothing at all, where `ideal` gets
 * them the best the hardware has. ⚠⚠ And it must be ASKED FOR — the default with
 * no constraint is 640×480, which cannot resolve a dimension string.
 */
export const IDEAL_CAPTURE = { width: 3840, height: 2160 } as const;

export function preferredConstraints(deviceId?: string): CameraConstraints {
  return {
    ...(deviceId === undefined ? {} : { deviceId }),
    idealWidth: IDEAL_CAPTURE.width,
    idealHeight: IDEAL_CAPTURE.height,
  };
}

export interface CameraList {
  devices: CameraDevice[];
  /**
   * ⚠⚠ **False until permission has been granted once.** The labels are all
   * empty strings and the picker must say so — *"allow camera access to see
   * device names"* — rather than rendering four blank rows.
   */
  labelsKnown: boolean;
}

/**
 * List the cameras.
 *
 * ⚠ Filters on `kind === "videoinput"`: `enumerateDevices` returns microphones
 * and speakers too, and a camera picker listing a microphone is the kind of
 * thing that ships because nobody had two devices plugged in.
 */
export async function listCameras(host: CameraHost): Promise<CameraList> {
  const all = await host.enumerate();
  const devices = all
    .filter((d) => d.kind === "videoinput")
    .map((d) => ({ id: d.deviceId, label: d.label }));
  return {
    devices,
    /* ⚠ One non-empty label is enough: permission is per-origin, so labels are
       either all known or all blank. An `every` would report "unknown" for a
       virtual device that legitimately has no name. */
    labelsKnown: devices.length > 0 && devices.some((d) => d.label !== ""),
  };
}

/**
 * Why the camera did not open, in words that name a next step.
 *
 * ⚠⚠ §H5.2's rule, and it is about this exact surface: *"A dialog that says
 * 'Scanner not supported on this platform' with no next step is a bug report
 * generator. Every branch here ends somewhere useful."*
 *
 * ⚠ Keyed on `name`, not on `message`. The message is localised by the browser
 * and differs between engines; the name is specified.
 */
export function describeCameraError(err: unknown): string {
  const name = typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Camera access was refused. Allow it for this app in your system privacy settings, then try again — or use Document ▸ Insert Pages to add a photograph you have already taken.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No camera was found. Connect one, or use Document ▸ Insert Pages to add a photograph you have already taken.";
    case "NotReadableError":
    case "TrackStartError":
      return "The camera is in use by another program. Close it and try again.";
    case "OverconstrainedError":
      return "This camera cannot provide a usable resolution. Try a different camera.";
    case "SecurityError":
      return "Camera access is blocked in this context. It requires a secure origin.";
    default:
      /* ⚠ An unknown failure still ends somewhere: the fallback path is real and
         is the same one every branch above offers. */
      return "The camera could not be opened. Use Document ▸ Insert Pages to add a photograph you have already taken.";
  }
}

/**
 * The real resolution of a capture, in dots per inch of the ORIGINAL sheet.
 *
 * ⚠⚠ **This is the number that decides whether OCR is honest**, and on a large
 * sheet it is not close to 300 — see the header. `sheetInches` is the long edge
 * of the paper being photographed, which only the user knows.
 *
 * ⚠ Returns `null` rather than `Infinity` for a nonsense sheet size: a caller
 * that rendered `Infinity DPI` in a dialog would be worse than one that rendered
 * nothing.
 */
export function captureDpi(capturedPx: number, sheetInches: number): number | null {
  if (!(capturedPx > 0) || !(sheetInches > 0)) return null;
  return capturedPx / sheetInches;
}

/** Tesseract's floor, from §H5.3 — *"a 150-DPI scan of a drawing cannot be
 *  OCR'd afterwards without rescanning"*. */
export const OCR_FLOOR_DPI = 300;
/** Below this the capture is not worth keeping as a page at all. */
export const LEGIBLE_FLOOR_DPI = 100;

export type DpiVerdict = "ocr" | "legible" | "poor";

/**
 * What a capture at this resolution is good for.
 *
 * ⚠ Three answers rather than a boolean, because *"can it be OCR'd"* and *"is it
 * worth keeping"* are different questions and a dialog that conflated them would
 * either refuse a perfectly good photograph or promise searchable text it cannot
 * deliver.
 */
export function dpiVerdict(dpi: number | null): DpiVerdict {
  if (dpi === null || dpi < LEGIBLE_FLOOR_DPI) return "poor";
  if (dpi < OCR_FLOOR_DPI) return "legible";
  return "ocr";
}

/**
 * The sentence the dialog shows, with the figure in it.
 *
 * ⚠⚠ **The number comes from the argument, never from prose.** `CLAUDE.md`:
 * *"a count of a set that changes belongs in a command, not in prose"*, and a
 * resolution written into a string once is the same mistake — §H4d's dialog
 * carried a hardcoded 150 for weeks while the real figure was 146.
 */
export function describeCaptureQuality(dpi: number | null, sheetInches: number): string {
  if (dpi === null) return "Enter the size of the sheet to see what resolution this capture will have.";
  const r = Math.round(dpi);
  switch (dpiVerdict(dpi)) {
    case "ocr":
      return `About ${r} DPI across a ${sheetInches}″ sheet — enough for text recognition.`;
    case "legible":
      return `About ${r} DPI across a ${sheetInches}″ sheet. Readable, but below the ${OCR_FLOOR_DPI} DPI text recognition needs — OCR on this page would return little or nothing.`;
    default:
      return `Only about ${r} DPI across a ${sheetInches}″ sheet. Photograph a smaller area, or move closer and take several shots.`;
  }
}

/**
 * Open a camera.
 *
 * ⚠ Errors are re-thrown, not swallowed — the caller needs the original to hand
 * to {@link describeCameraError}, and a function that returned `null` would make
 * "denied" and "no camera" the same event.
 */
export async function openCamera(host: CameraHost, deviceId?: string): Promise<CameraStream> {
  return host.open(preferredConstraints(deviceId));
}

/**
 * The real host, over `navigator.mediaDevices`.
 *
 * ⚠ Kept out of the functions above for the reason `webSocketTransport` is kept
 * out of `createCollabClient`: everything else in this file then runs with no
 * browser. ⚠⚠ It needs a canvas to turn a video frame into pixels, so it is
 * handed one — this module never reaches for `document`.
 */
export function mediaDevicesHost(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): CameraHost {
  return {
    enumerate: () => navigator.mediaDevices.enumerateDevices(),
    async open(c) {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          ...(c.deviceId === undefined ? {} : { deviceId: { exact: c.deviceId } }),
          /* ⚠ `ideal`, never `exact` — see `IDEAL_CAPTURE`. */
          width: { ideal: c.idealWidth },
          height: { ideal: c.idealHeight },
        },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
      const track = stream.getVideoTracks()[0];
      return {
        settings: () => {
          /* ⚠⚠ READ BACK, never assumed. `videoWidth` is what the frame really
             is; the constraint was a request. */
          const s = track?.getSettings() ?? {};
          return {
            width: video.videoWidth || s.width || 0,
            height: video.videoHeight || s.height || 0,
            ...(s.deviceId === undefined ? {} : { deviceId: s.deviceId }),
          };
        },
        async grab() {
          const w = video.videoWidth;
          const h = video.videoHeight;
          if (w === 0 || h === 0) return null;
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) return null;
          ctx.drawImage(video, 0, 0, w, h);
          const img = ctx.getImageData(0, 0, w, h);
          return { data: img.data, width: img.width, height: img.height };
        },
        stop() {
          /* ⚠⚠ Trap 3. Every track, and the element's own reference — leaving
             either behind keeps the indicator light on after the dialog closes. */
          for (const t of stream.getTracks()) t.stop();
          video.srcObject = null;
        },
      };
    },
  };
}
