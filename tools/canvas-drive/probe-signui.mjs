/**
 * PROBE — **the Sign… button is actually connected**, all the way to the IPC
 * boundary. `spec_hard.md` §H6.3 Phase 3.
 *
 * ## ⚠⚠⚠ THE RISK THIS CLOSES, AND IT IS NOT HYPOTHETICAL
 *
 * Every artefact Acrobat has validated was written by an **ignored Rust test**
 * that calls the signing functions directly. The panel's own path — passphrase
 * field → save dialog → bus event → bake → `invoke("pdf_sign")` — **had never
 * been exercised by anything**.
 *
 * That is precisely the shape this repo hit FOUR times on 2026-09-09:
 * `passwordStore` (a retry loop whose only caller was a test),
 * `settings.trustSystemRoots` (a setting nothing could write to), the whole
 * DocuSign module (`cargo`: *"function `pkce` is never used"*), and
 * `signersForAssignments`. **Every gate was green each time.** Signing is the
 * one place in §H6 where the same thing could be true and Acrobat would never
 * notice, because Acrobat only ever saw the test's output.
 *
 * ## ⚠⚠ HOW IT REACHES A DESKTOP-ONLY FEATURE FROM A BROWSER
 *
 * `hasTauri()` tests for `window.__TAURI_INTERNALS__`, and `invoke` calls
 * `window.__TAURI_INTERNALS__.invoke(cmd, args)`. Stubbing that object makes the
 * whole IPC surface reachable **and records every call**.
 *
 * ⚠ `HANDOFF.md` said this run was owed because *"the passphrase field cannot be
 * automated"*. **That is wrong** — `probe-password.mjs` types into a password
 * field and has done since 2026-09-07. The real obstacle was always the Tauri
 * runtime, not the field, and the wrong reason is why nobody re-examined it.
 *
 * ## ⚠ WHAT THIS DOES *NOT* PROVE
 *
 * That real Rust, a real key and a real file produce a signature Acrobat
 * accepts. The stub answers `pdf_sign` with a shrug. That half is §H6.5's gate
 * and needs the built desktop app and a person — it is recorded as owed, and
 * this probe does not let anyone believe otherwise.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-signui.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

const PASSPHRASE = "probe-passphrase-not-a-real-one";

/* ── the stub, installed BEFORE the panel mounts ──────────────────────────── */

/**
 * ⚠ Installed first because `DigitalIds` asks for the ID list when it MOUNTS.
 * Stubbing afterwards would leave the list empty and there would be no Sign…
 * button to press — a probe that then reported the feature missing.
 */
await page.evaluate(() => {
  window.__probeInvokes = [];
  window.__TAURI_INTERNALS__ = {
    invoke: (cmd, args) => {
      window.__probeInvokes.push({ cmd, args: JSON.parse(JSON.stringify(args ?? {})) });
      if (cmd === "id_list") {
        return Promise.resolve([
          {
            id: "probe-id",
            subject: "CN=Probe Signer",
            issuer: "CN=Probe Signer",
            fingerprint: "AA:BB:CC:DD",
            selfSigned: true,
          },
        ]);
      }
      if (cmd === "id_list_trusted") return Promise.resolve([]);
      /*
       * ⚠⚠ **THE FILE CHOOSER'S OWN COMMANDS NEED REAL SHAPES, and getting this
       * wrong cost the probe an hour.** `requestFilePath` is answered by the
       * mounted `FileChooser`, which reads the filesystem through `chooserFs` —
       * `list_dir`, `user_places`, `parent_directory`. Answering those with
       * `null` made the chooser throw while opening, and `requestFilePaths`
       * catches that and resolves `null` — so the save dialog never appeared and
       * the probe reported the save dialog missing.
       * ▶ A stub is an instrument. One that answers the wrong SHAPE accuses the
       * product exactly like one that answers the wrong value.
       */
      if (cmd === "list_dir") return Promise.resolve([]);
      if (cmd === "user_places") return Promise.resolve([["Probe", "/tmp"]]);
      if (cmd === "parent_directory") return Promise.resolve("/");
      if (cmd === "path_exists" || cmd === "is_dir") return Promise.resolve(false);
      // ⚠ Everything else answers benignly. A stub that threw would make an
      // unrelated startup call look like a signing failure.
      return Promise.resolve(null);
    },
    transformCallback: (cb) => cb,
  };
});

const invokes = () => page.evaluate(() => window.__probeInvokes.map((i) => ({ ...i })));

d.check(await d.openPanel("Signatures"), "the Signatures panel opened");
await page.waitForTimeout(1500);

/* ⚠ THE CONTROL: the panel asked for the ID list. Without this, every check
   below could pass against a panel that never spoke to Rust at all. */
const onMount = await invokes();
d.check(
  onMount.some((i) => i.cmd === "id_list"),
  `THE CONTROL — the panel asked Rust for the ID list (${onMount.map((i) => i.cmd).join(", ") || "nothing"})`,
);

/* ── press Sign… on the ID ────────────────────────────────────────────────── */

const signBtn = page.locator("button", { hasText: /^Sign…$/ }).first();
d.check((await signBtn.count()) > 0, "the ID from Rust is listed, with a Sign… button");
await signBtn.click();
await page.waitForTimeout(600);

const passField = page.locator('input[aria-label="Passphrase for the digital ID"]').first();
d.check((await passField.count()) > 0, "…and it opens a passphrase field");
d.check(
  (await passField.getAttribute("type")) === "password",
  "…which is a PASSWORD field, so a passphrase is not shown on a shared screen",
);

/**
 * ⚠⚠ The Sign button must be REFUSED with no passphrase. A signing attempt with
 * an empty one reaches Rust, fails to open the PKCS#12, and reports a decryption
 * error — which reads as a broken digital ID rather than an empty box.
 */
/**
 * ⚠ The button says **"Choose where to save…"**, not "Sign" — because the save
 * dialog comes FIRST and the signature happens after a path is picked. The
 * probe's first version looked for `/^Sign$/` and reported the button missing;
 * the label is the honest one and the probe was wrong about the flow.
 */
const goBtn = page.locator(".pnl-toolbar button", { hasText: /^Choose where to save…$/ }).first();
d.check((await goBtn.count()) > 0, "there is a button to start the signing save");
d.check(await goBtn.isDisabled(), "⚠⚠ …REFUSED while the passphrase is empty");

await passField.fill(PASSPHRASE);
await page.waitForTimeout(300);
d.check(await goBtn.isEnabled(), "…and enabled once a passphrase is typed");

/* ── the save dialog, then the ORACLE ─────────────────────────────────────── */

await goBtn.click();
await page.waitForTimeout(900);

/**
 * ⚠ The save dialog is the app's OWN — `requestFilePath` parks a promise and the
 * mounted `FileChooser` answers it. That is what makes this drivable at all; a
 * native save panel could not be typed into from here.
 * ⚠⚠ Its field is `aria-label="File name"`, and the probe's first version looked
 * for any `.modal input[type=text]` and timed out — the chooser has a path bar
 * and a filter box too, so "the first text input" is not the name.
 */
const nameField = page.locator('input[aria-label="File name"]').first();
await nameField.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
d.check((await nameField.count()) > 0, "the app's own save chooser appeared");
await nameField.fill("amalgative-probe-signed.pdf");
await page.waitForTimeout(300);
// ⚠ By NAME, not "the last button in the row": the chooser's footer holds
// Cancel and Save, and their order is a UI decision this probe must not encode.
const saveBtn = page.locator("button", { hasText: /^(Save|Choose)$/ }).last();
d.check((await saveBtn.count()) > 0, "…with a Save button");
await saveBtn.click();
await page.waitForTimeout(5000);

const all = await invokes();
const signCall = all.find((i) => i.cmd === "pdf_sign");

/**
 * ⚠⚠⚠ **THE ORACLE.** Not "the button existed" and not "no error appeared" — a
 * disconnected button does both. The question is whether pressing it produces
 * the invoke that signs, carrying what the user typed.
 */
d.check(
  !!signCall,
  `⚠⚠⚠ THE ORACLE — pressing Sign reached Rust as pdf_sign (${all.map((i) => i.cmd).join(", ")})`,
);
if (signCall) {
  const a = signCall.args ?? {};
  d.check(a.id === "probe-id", `…for the ID that was chosen (${a.id})`);
  d.check(a.passphrase === PASSPHRASE, "…carrying the passphrase that was typed");
  d.check(
    typeof a.outputPath === "string" && a.outputPath.endsWith(".pdf"),
    `…and the path chosen in the save dialog (${a.outputPath})`,
  );
  /**
   * ⚠⚠ The bytes must be the BAKED document. `App.tsx` bakes before signing,
   * because what gets signed has to be what would be exported — a signature over
   * the unbaked file covers a document without the markups the signer saw.
   */
  d.check(
    typeof a.pdfBase64 === "string" && a.pdfBase64.length > 1000,
    `…and a document to sign (${typeof a.pdfBase64 === "string" ? a.pdfBase64.length : "absent"} base64 chars)`,
  );
  // ⚠ The certificate's own subject, never a field the user typed: a /Name that
  // disagrees with the certificate is a signature that reads as wrong.
  d.check(a.name === "CN=Probe Signer", `…and the certificate's own subject as the name (${a.name})`);
}

/**
 * ⚠⚠⚠ **THE PASSPHRASE IS GONE FROM THE FIELD.** The panel's own comment says it
 * clears "whether or not a path came back" — a passphrase left in React state
 * sits there for the next render, the next screenshot, and the next person at a
 * shared machine. Asserted rather than trusted.
 */
const leftBehind = await page.evaluate(() => {
  const el = document.querySelector('input[aria-label="Passphrase for the digital ID"]');
  return el ? el.value : "(the field is gone)";
});
d.check(
  leftBehind === "" || leftBehind === "(the field is gone)",
  `⚠⚠⚠ the passphrase is not left in the field (${JSON.stringify(leftBehind)})`,
);

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§H6.3 — the Sign… button is wired to pdf_sign"));
