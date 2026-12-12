import { test } from "node:test";
import assert from "node:assert/strict";
import {
  IDEAL_CAPTURE,
  LEGIBLE_FLOOR_DPI,
  OCR_FLOOR_DPI,
  captureDpi,
  describeCameraError,
  describeCaptureQuality,
  dpiVerdict,
  listCameras,
  openCamera,
  preferredConstraints,
  type CameraHost,
  type CameraStream,
} from "./camera.ts";

/**
 * §H5 Phase 1 — camera acquisition, driven with no browser.
 *
 * ⚠ Every platform call is injected, so the permission rules, the constraint
 * negotiation and the resolution arithmetic run under `node --test`.
 *
 * ## ⚠⚠ WHAT THIS CANNOT ANSWER
 *
 * Whether a real `getUserMedia` grants what `preferredConstraints` asks for.
 * That is hardware negotiation and no double can stand in for it — which is
 * exactly why `CameraStream.settings()` READS BACK rather than assuming, and why
 * the test below asserts the read-back path is used rather than the request.
 */

/* ── doubles ──────────────────────────────────────────────────────────────── */

const fakeStream = (width: number, height: number): CameraStream & { stopped: number } => {
  const s = {
    stopped: 0,
    grab: async () => ({ data: new Uint8ClampedArray(width * height * 4), width, height }),
    settings: () => ({ width, height }),
    stop() {
      s.stopped += 1;
    },
  };
  return s;
};

function fakeHost(devices: readonly { deviceId: string; kind: string; label: string }[], granted = { width: 1920, height: 1080 }) {
  const asked: unknown[] = [];
  const host: CameraHost = {
    enumerate: async () => devices,
    open: async (c) => {
      asked.push(c);
      /* ⚠ Deliberately grants something OTHER than what was asked for — that is
         what a real camera does, and a double that echoed the request back would
         hide every place this code trusted it. */
      return fakeStream(granted.width, granted.height);
    },
  };
  return { host, asked };
}

/* ── the device list ──────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **`enumerateDevices` returns microphones and speakers too.** A camera
 * picker listing a microphone ships because nobody had two devices plugged in.
 */
test("⚠⚠ only video inputs are listed", async () => {
  const { host } = fakeHost([
    { deviceId: "mic1", kind: "audioinput", label: "Built-in Microphone" },
    { deviceId: "cam1", kind: "videoinput", label: "FaceTime HD" },
    { deviceId: "spk1", kind: "audiooutput", label: "Speakers" },
    { deviceId: "cam2", kind: "videoinput", label: "USB Webcam" },
  ]);
  const list = await listCameras(host);
  assert.deepEqual(list.devices.map((d) => d.id), ["cam1", "cam2"]);
  assert.equal(list.labelsKnown, true);
});

/**
 * ⚠⚠⚠ **BLANK LABELS ARE THE SPEC, NOT A BUG.** `enumerateDevices` withholds
 * device names until permission has been granted once — it is fingerprinting
 * protection. A picker populated before the first `getUserMedia` renders a list
 * of empty strings, which reads as broken software.
 *
 * ▶ `labelsKnown` is what lets the dialog say *"allow camera access to see
 * device names"* instead of showing four blank rows or inventing "Camera 1".
 */
test("⚠⚠⚠ blank labels are REPORTED, not papered over", async () => {
  const { host } = fakeHost([
    { deviceId: "cam1", kind: "videoinput", label: "" },
    { deviceId: "cam2", kind: "videoinput", label: "" },
  ]);
  const list = await listCameras(host);
  assert.equal(list.devices.length, 2, "the devices are still there");
  assert.equal(list.labelsKnown, false, "…but their names are not");

  /* ⚠ One known label is enough — permission is per-origin, so a single unnamed
     virtual device must not drag the whole list back to "unknown". */
  const { host: mixed } = fakeHost([
    { deviceId: "cam1", kind: "videoinput", label: "FaceTime HD" },
    { deviceId: "cam2", kind: "videoinput", label: "" },
  ]);
  assert.equal((await listCameras(mixed)).labelsKnown, true);
});

test("⚠ no cameras at all is not 'labels known'", async () => {
  const { host } = fakeHost([{ deviceId: "mic1", kind: "audioinput", label: "Mic" }]);
  const list = await listCameras(host);
  assert.deepEqual(list.devices, []);
  assert.equal(list.labelsKnown, false);
});

/* ── constraints ──────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **THE DEFAULT IS 640×480 AND IT IS USELESS FOR A DRAWING.** `getUserMedia`
 * with no size constraint gives VGA. A dimension string on a sheet photographed
 * at 640 px across is a few pixels tall.
 */
test("⚠⚠ a capture asks for the highest resolution, never the default", () => {
  const c = preferredConstraints();
  assert.equal(c.idealWidth, IDEAL_CAPTURE.width);
  assert.equal(c.idealHeight, IDEAL_CAPTURE.height);
  assert.ok(c.idealWidth >= 3840, `asking for only ${c.idealWidth}px across a sheet`);
  assert.equal(c.deviceId, undefined, "no device means 'whichever the platform picks'");
  assert.equal(preferredConstraints("cam2").deviceId, "cam2");
});

/**
 * ⚠⚠⚠ **THE REQUEST IS NOT THE GRANT, and this is the same trap §H4d's DPI note
 * records.** The double above deliberately grants 1920×1080 against a 3840×2160
 * request. Any code that reported the constraint as the capture size would pass
 * a test written with an echoing double and be wrong against every real camera.
 */
test("⚠⚠⚠ the capture size is READ BACK from the stream, not taken from the request", async () => {
  const { host, asked } = fakeHost([{ deviceId: "cam1", kind: "videoinput", label: "Cam" }], {
    width: 1920,
    height: 1080,
  });
  const stream = await openCamera(host, "cam1");
  assert.deepEqual(asked, [{ deviceId: "cam1", idealWidth: 3840, idealHeight: 2160 }], "it asked for 4K");
  assert.deepEqual(stream.settings(), { width: 1920, height: 1080 }, "…and reports what it GOT");
});

/**
 * ⚠⚠ **A stream that is not stopped leaves the camera indicator ON**, which
 * users correctly read as a program spying on them.
 */
test("⚠⚠ stopping a stream is a real call the caller can make", async () => {
  const { host } = fakeHost([{ deviceId: "cam1", kind: "videoinput", label: "Cam" }]);
  const stream = (await openCamera(host, "cam1")) as CameraStream & { stopped: number };
  assert.equal(stream.stopped, 0);
  stream.stop();
  assert.equal(stream.stopped, 1);
});

/* ── errors that end somewhere useful ─────────────────────────────────────── */

/**
 * ⚠⚠⚠ §H5.2's rule is about this exact surface: *"A dialog that says 'not
 * supported on this platform' with no next step is a bug report generator. Every
 * branch here ends somewhere useful."*
 *
 * ⚠ Keyed on `name`, not `message` — the message is localised by the browser and
 * differs between engines; the name is specified.
 */
test("⚠⚠⚠ EVERY camera failure names a next step, including the unknown one", () => {
  const cases = [
    "NotAllowedError",
    "PermissionDeniedError",
    "NotFoundError",
    "DevicesNotFoundError",
    "NotReadableError",
    "TrackStartError",
    "OverconstrainedError",
    "SecurityError",
    "SomethingNobodyHasSeen",
  ];
  for (const name of cases) {
    const msg = describeCameraError({ name });
    assert.ok(msg.length > 20, `${name} produced nothing useful`);
    /* ⚠⚠ The actual assertion: an ACTIONABLE clause, not just prose. Every
       branch must offer a setting to change, a program to close, a device to
       swap, or the fallback path. */
    assert.match(
      msg,
      /Allow it|Connect one|Close it|Try a different|secure origin|Insert Pages/,
      `"${msg}" tells the user nothing to do`,
    );
  }

  /* ⚠ The control: the matcher can FAIL. Without this, a regex that matched
     everything would report all nine branches healthy — including an empty one. */
  assert.doesNotMatch("The camera broke.", /Allow it|Connect one|Close it|Try a different|secure origin|Insert Pages/);

  /* ⚠ And a non-Error is survivable: a rejected promise can carry anything. */
  assert.ok(describeCameraError(undefined).length > 20);
  assert.ok(describeCameraError("a string").length > 20);
  assert.ok(describeCameraError(null).length > 20);
});

/* ── ⚠⚠⚠ the resolution arithmetic, which is the finding ──────────────────── */

/**
 * ⚠⚠⚠ **THE HEADER OF `camera.ts` MAKES TWO NUMERIC CLAIMS AND THIS IS WHERE
 * THEY ARE MEASURED**, rather than left as prose that nobody re-derives.
 *
 * §H5.3 sets 300 DPI as the scanner default *"because that is Tesseract's
 * floor"*. A 4K camera is 3840 px across. **On an ARCH-D sheet (36″) that is
 * 107 DPI; on ARCH-E (48″) it is 80.** So OCR on a camera capture of a full
 * sheet is a promise nothing can keep, and the dialog has to say so before the
 * shutter.
 *
 * ⚠ `CLAUDE.md`: *"NAME THE OBJECT BESIDE THE NUMBER."* The sheet sizes are in
 * the table, not in a sentence.
 */
test("⚠⚠⚠ a 4K capture of a full sheet is FAR below the OCR floor — the numbers", () => {
  const sheets: [string, number, number][] = [
    // name, long edge in inches, the DPI a 3840px capture really gives
    ["A4", 11.7, 328],
    ["ARCH-B (tabloid)", 17, 226],
    ["ARCH-C", 24, 160],
    ["ARCH-D", 36, 107],
    ["ARCH-E", 48, 80],
  ];
  for (const [name, inches, expected] of sheets) {
    const dpi = captureDpi(IDEAL_CAPTURE.width, inches);
    assert.ok(dpi !== null);
    assert.equal(Math.round(dpi!), expected, `${name} at ${inches}″`);
  }

  /* ▶ The consequence, stated as an assertion rather than as prose. */
  assert.ok(captureDpi(IDEAL_CAPTURE.width, 36)! < OCR_FLOOR_DPI, "ARCH-D cannot be OCR'd from a 4K photo");
  assert.ok(captureDpi(IDEAL_CAPTURE.width, 11.7)! >= OCR_FLOOR_DPI, "…and A4 comfortably can");
});

test("⚠ a nonsense sheet size yields null, never Infinity", () => {
  assert.equal(captureDpi(3840, 0), null, "a dialog rendering 'Infinity DPI' is worse than one rendering nothing");
  assert.equal(captureDpi(3840, -1), null);
  assert.equal(captureDpi(0, 36), null);
  assert.equal(captureDpi(Number.NaN, 36), null);
});

/**
 * ⚠ THREE answers, not a boolean. *"Can it be OCR'd"* and *"is it worth
 * keeping"* are different questions; conflating them either refuses a perfectly
 * good photograph or promises searchable text that cannot be delivered.
 */
test("⚠ the verdict separates 'searchable' from 'worth keeping'", () => {
  assert.equal(dpiVerdict(400), "ocr");
  assert.equal(dpiVerdict(OCR_FLOOR_DPI), "ocr", "the floor itself is enough");
  assert.equal(dpiVerdict(OCR_FLOOR_DPI - 1), "legible");
  assert.equal(dpiVerdict(LEGIBLE_FLOOR_DPI), "legible");
  assert.equal(dpiVerdict(LEGIBLE_FLOOR_DPI - 1), "poor");
  assert.equal(dpiVerdict(null), "poor", "an unknown sheet size is not a good one");
});

/**
 * ⚠⚠ **THE FIGURE COMES FROM THE ARGUMENT, NEVER FROM THE STRING.** §H4d's
 * dialog carried a hardcoded 150 for weeks while the real number was 146, and
 * that is the mistake this asserts against: the sentence must move when the
 * measurement does.
 */
test("⚠⚠ the sentence carries the real number, and changes when it changes", () => {
  const d = captureDpi(3840, 36);
  const said = describeCaptureQuality(d, 36);
  assert.match(said, /\b107\b/, said);
  assert.match(said, new RegExp(`\\b${OCR_FLOOR_DPI}\\b`), "…and names the floor it falls short of");

  /* ⚠⚠ THE CONTROL, and it is the one §H4d's probe got wrong: a bare /\b107\b/
     could be matching a number in an explanation rather than the measurement.
     A different sheet must produce a different figure and NOT contain the old
     one anywhere. */
  const other = describeCaptureQuality(captureDpi(3840, 11.7), 11.7);
  assert.match(other, /\b328\b/);
  assert.doesNotMatch(other, /\b107\b/, "the sentence is not carrying a stale figure");
  assert.notEqual(said, other, "two different captures must not describe identically");

  /* Each verdict says something materially different. */
  assert.match(describeCaptureQuality(captureDpi(3840, 11.7), 11.7), /recognition/);
  assert.match(describeCaptureQuality(captureDpi(3840, 36), 36), /below the/);
  assert.match(describeCaptureQuality(captureDpi(3840, 60), 60), /smaller area|move closer/);
  assert.match(describeCaptureQuality(null, 36), /Enter the size/);
});
