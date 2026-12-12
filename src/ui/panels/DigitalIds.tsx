import { useCallback, useEffect, useState } from "react";
import {
  idDelete,
  idExport,
  idExportTrusted,
  idGenerate,
  idImport,
  idList,
  idListTrusted,
  idTrust,
  idUntrust,
  batchSign,
  type DigitalId,
} from "../../ipc/commands";
import { ALL_FILES, requestFilePath, requestFilePaths } from "../common/fileDialogRequest";
import { bus } from "../../ipc/bus";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";

/**
 * Digital IDs — `spec_hard.md` §H6.3 Phase 2. **Identity management. It signs
 * nothing.**
 *
 * ## ⚠⚠⚠ THIS PANEL NOW HOLDS FOUR THINGS CALLED "SIGNATURE"
 *
 * `docs/DIGITAL_IDS.md` §0 names three and warns they are not one job. Fill &
 * Sign made it four. In this one panel a user can now meet:
 *
 * 1. **Signature FIELDS** — blocks in *this document* for someone to sign into.
 * 2. **Verification** — whether a signature already in the file holds.
 * 3. **My signatures** — a PICTURE you stamp. Proves nothing. (`MySignatures`)
 * 4. **Digital IDs** — *this*. A private key and a certificate you sign WITH,
 *    and the Sign button that uses one.
 *
 * ▶ They sit inches apart and look alike, so each says what it is in the UI
 * rather than leaving it to be inferred.
 *
 * ⚠⚠ **The two that are easiest to confuse are now 3 and 4, and the difference
 * got SHARPER when signing landed, not softer.** "My signatures" places a
 * picture and proves nothing; this signs the bytes and proves who. A user who
 * has stamped a picture has every reason to think they have signed.
 *
 * ## ⚠⚠ §0.2 — the passphrase goes ONE WAY
 *
 * A passphrase is typed here, handed to Rust, used once and dropped. Nothing
 * here ever receives a private key back, and the field is cleared the moment the
 * call returns — the same limit `secretSet` states for API keys, for the same
 * reason: something has to accept the keystrokes, and that is all it does.
 *
 * ⚠ It is a real `<input type="password">` and NOT `window.prompt`, which the
 * app uses freely elsewhere (`BookmarksPanel`, `LinksPanel`). A prompt paints
 * what you type in the clear, and this is the one value in the app where that
 * matters.
 */
export function DigitalIds() {
  const [ids, setIds] = useState<DigitalId[]>([]);
  const [trusted, setTrusted] = useState<DigitalId[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"none" | "generate" | "import" | "trust" | "sign" | "batch">("none");
  const [signWith, setSignWith] = useState("");
  const [reason, setReason] = useState("");
  const [certify, setCertify] = useState("");
  const [name, setName] = useState("");
  const [pass, setPass] = useState("");
  const [path, setPath] = useState("");
  const [pem, setPem] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const activeDocId = useDocumentsStore((st) => st.activeDocId);
  const timestampUrl = useSettingsStore((st) => st.settings.timestampUrl);

  const refresh = useCallback(async () => {
    setIds(await idList());
    setTrusted(await idListTrusted());
  }, []);

  useEffect(() => {
    // ⚠ Reported, not swallowed. A store that cannot be read is worth saying so:
    // the alternative is a panel that looks like "you own no IDs".
    refresh().catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [refresh]);

  /**
   * ⚠⚠ Errors are SHOWN. `docs/DIGITAL_IDS.md` §4 is explicit that a wrong
   * passphrase must report "wrong passphrase" and not "invalid file" — the store
   * goes to the trouble of distinguishing them, and swallowing the message here
   * would throw that away at the last step.
   */
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void fn()
      .then(refresh)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  /** ⚠ Cleared together, so no path back to the panel leaves a passphrase in a
   *  React state field. */
  const clear = () => {
    setName("");
    setPass("");
    setPath("");
    setPem("");
    setReason("");
    setNote(null);
    setCertify("");
    setMode("none");
  };

  const choose = () =>
    void requestFilePath({
      mode: "open",
      title: "Import a digital ID",
      formats: [{ label: "Digital ID (PKCS#12)", extensions: ["p12", "pfx"] }, ALL_FILES],
    }).then((p) => p && setPath(p));

  const toggle = (m: typeof mode) => {
    if (mode === m) clear();
    else {
      clear();
      setMode(m);
    }
  };

  return (
    <div className="pnl-section">
      <h4>Digital IDs</h4>
      {/*
        ⚠⚠ Permanent, like `MySignatures`' sentence directly above it and the
        Redaction panel's "a mark covers". Owning a certificate reads as "I can
        sign now", and the verb does not exist — §H6.3 Phase 3. Saying so here is
        cheaper than a user discovering it while hunting for a Sign button.
      */}
      {/*
        ⚠⚠ Permanent, and it changed the day signing landed rather than being
        deleted. The old sentence said signing did not exist; this one says what
        a signature IS, because the confusion it guards against — with the
        picture directly above — did not go away when the feature arrived.
        ⚠ "A new file" is not a detail: every save path here rewrites the whole
        PDF and would destroy the signature, so signing cannot touch the open
        document. Saying so is cheaper than a user wondering why their document
        looks unchanged.
      */}
      <p className="pnl-note err">
        Signing writes a <strong>new file</strong> and covers every byte of it — the open document
        is not changed. This is not the picture under “My signatures” above: that proves nothing
        about who placed it.
      </p>

      {error && <p className="pnl-note err">{error}</p>}
      {note && <p className="pnl-note">{note}</p>}

      {ids.length === 0 && <p className="pnl-note">No digital IDs. Import a .p12, or generate one.</p>}

      {ids.map((d) => (
        <div className="frow" key={d.id}>
          <span>
            {d.subject}
            {/* ⚠ Said plainly rather than hidden: a self-signed ID is perfectly
                usable, and a counterparty will see "untrusted issuer". Better
                here than as a surprise there. */}
            {d.selfSigned ? " — self-signed" : ""}
            <br />
            <span className="hint">{d.fingerprint.slice(0, 16)}…</span>
          </span>
          <span className="act-reorder">
            <button
              className="tool"
              /* ⚠ Disabled with no document, and the title SAYS WHY. A Sign
                 button that simply does nothing reads as broken. */
              disabled={busy || !activeDocId}
              title={
                activeDocId
                  ? "Sign the open document with this ID, into a new file"
                  : "Open a document to sign it"
              }
              onClick={() => {
                clear();
                setSignWith(d.id);
                setMode("sign");
              }}
            >
              Sign…
            </button>
            {/*
              ⚠⚠ §H6.3 Phase 5. Needs no open document — it works on FILES, and
              a drawing set being issued is not a thing anybody has open.
              ⚠ The passphrase is asked once for the whole run, in the same form
              as a single signature: the run is one act, not N of them.
            */}
            <button
              className="tool"
              disabled={busy}
              title="Sign a set of PDFs at once, into a folder you choose"
              onClick={() => {
                clear();
                setSignWith(d.id);
                setMode("batch");
              }}
            >
              Sign a set…
            </button>
            <button
              className="tool"
              disabled={busy}
              title="Copy the PUBLIC certificate. The private key never leaves the store."
              onClick={() => run(async () => navigator.clipboard.writeText(await idExport(d.id)))}
            >
              Copy certificate
            </button>
            <button
              className="act-move"
              aria-label={`Delete ${d.subject}`}
              disabled={busy}
              onClick={() => run(() => idDelete(d.id))}
            >
              ✕
            </button>
          </span>
        </div>
      ))}

      <div className="pnl-toolbar">
        <button className="tool" disabled={busy} onClick={() => toggle("import")}>
          Import…
        </button>
        <button className="tool" disabled={busy} onClick={() => toggle("generate")}>
          Generate…
        </button>
        <button className="tool" disabled={busy} onClick={() => toggle("trust")}>
          Trust…
        </button>
      </div>

      {mode === "import" && (
        <div className="pnl-toolbar">
          <button className="tool" onClick={choose}>
            {path ? (path.split("/").pop() ?? path) : "Choose .p12…"}
          </button>
          <input
            type="password"
            aria-label="Passphrase for the digital ID file"
            placeholder="Passphrase"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
          />
          <button
            className="tool"
            disabled={busy || !path || !pass}
            onClick={() => {
              const [p, pw] = [path, pass];
              // ⚠ Cleared BEFORE the await, not after: the value is already on
              // its way to Rust, and an import that throws must not leave it
              // sitting in the field.
              clear();
              run(() => idImport(p, pw));
            }}
          >
            Import
          </button>
        </div>
      )}

      {mode === "sign" && (
        <div className="pnl-toolbar">
          <input
            type="text"
            aria-label="Reason for signing"
            placeholder="Reason (optional)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <input
            type="password"
            aria-label="Passphrase for the digital ID"
            placeholder="Passphrase"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
          />
          {/*
            ⚠⚠ **CERTIFYING IS A DIFFERENT ACT, SO IT IS A DIFFERENT CHOICE —
            not a checkbox on signing.** It says what may still be changed
            afterwards, a reader words it differently ("certified by"), and only
            one is allowed per document. The options spell out the CONSEQUENCE
            rather than naming the PDF level, because "/P 2" means nothing to
            somebody issuing a drawing set.
          */}
          <select
            aria-label="Sign or certify"
            value={certify}
            onChange={(e) => setCertify(e.target.value)}
          >
            <option value="">Sign</option>
            <option value="no-changes">Certify — no further changes</option>
            <option value="form-fill">Certify — allow form filling</option>
            <option value="form-fill-and-annotate">Certify — allow form filling and markup</option>
          </select>
          <button
            className="tool"
            disabled={busy || !pass || !signWith}
            onClick={() => {
              const [id, pw, why, mdp] = [signWith, pass, reason.trim(), certify];
              const subject = ids.find((d) => d.id === id)?.subject ?? "";
              void requestFilePath({
                mode: "save",
                title: "Save the signed document",
                formats: [{ label: "PDF", extensions: ["pdf"] }, ALL_FILES],
                defaultName: "signed.pdf",
              }).then((outputPath) => {
                /*
                 * ⚠⚠ CLEARED WHETHER OR NOT A PATH CAME BACK. A cancelled save
                 * dialog must not leave a passphrase sitting in a React state
                 * field waiting for the next render.
                 */
                clear();
                if (!outputPath) return;
                /*
                 * ⚠⚠⚠ EMITTED, not called. What gets signed must be what would
                 * be EXPORTED — markups included — and the bake lives in
                 * `App.tsx` with the options it already assembles. Rebuilding
                 * them here would be a second copy of the one decision that
                 * settles what a signature covers.
                 */
                bus.emit("sign:document", {
                  outputPath,
                  id,
                  passphrase: pw,
                  // ⚠ The certificate's own subject, not a field the user types.
                  // A /Name that disagrees with the certificate is a signature
                  // that reads as claiming to be somebody else.
                  name: subject,
                  reason: why,
                  location: "",
                  timestampUrl,
                  certify: mdp,
                });
              });
            }}
          >
            Choose where to save…
          </button>
          {certify && (
            <p className="hint">
              A certified document can carry only one certification, and this one will refuse if the
              file already has one. Other people can still sign it afterwards.
            </p>
          )}
        </div>
      )}

      {mode === "batch" && (
        <div className="pnl-toolbar">
          <input
            type="password"
            aria-label="Passphrase for the digital ID"
            placeholder="Passphrase"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
          />
          <select aria-label="Sign or certify" value={certify} onChange={(e) => setCertify(e.target.value)}>
            <option value="">Sign</option>
            <option value="no-changes">Certify — no further changes</option>
            <option value="form-fill">Certify — allow form filling</option>
            <option value="form-fill-and-annotate">Certify — allow form filling and markup</option>
          </select>
          <button
            className="tool"
            disabled={busy || !pass || !signWith}
            onClick={() => {
              const [id, pw, mdp] = [signWith, pass, certify];
              const subject = ids.find((x) => x.id === id)?.subject ?? "";
              const tsa = timestampUrl;
              clear();
              void requestFilePaths({
                mode: "open",
                title: "Choose the PDFs to sign",
                formats: [{ label: "PDF", extensions: ["pdf"] }, ALL_FILES],
                multiple: true,
              }).then(async (paths) => {
                if (!paths || !paths.length) return;
                const outputDir = await requestFilePath({
                  mode: "folder",
                  title: "Where should the signed files go?",
                  formats: [ALL_FILES],
                });
                if (!outputDir) return;
                setBusy(true);
                setError(null);
                try {
                  const rows = await batchSign({
                    paths,
                    outputDir,
                    id,
                    passphrase: pw,
                    name: subject,
                    reason: "",
                    certify: mdp,
                    timestampUrl: tsa,
                  });
                  /*
                   * ⚠⚠⚠ **THE FAILURES ARE NAMED, NOT COUNTED.** §H6.3 Phase 5:
                   * "never skips silently". "78 of 80 signed" tells somebody
                   * issuing a drawing set nothing about WHICH two sheets went
                   * out unsigned, which is the only part they need.
                   */
                  const bad = rows.filter((r) => r.error);
                  if (bad.length) {
                    setError(
                      `${rows.length - bad.length} of ${rows.length} signed. NOT signed: ` +
                        bad.map((r) => `${r.input} (${r.error})`).join("; "),
                    );
                  } else {
                    setError(null);
                    setNote(`All ${rows.length} signed into ${outputDir}`);
                  }
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              });
            }}
          >
            Choose files…
          </button>
        </div>
      )}

      {mode === "generate" && (
        <div className="pnl-toolbar">
          <input
            type="text"
            aria-label="Name for the new digital ID"
            placeholder="Your name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            type="password"
            aria-label="Passphrase for the new digital ID"
            placeholder="Passphrase"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
          />
          <button
            className="tool"
            disabled={busy || !name.trim() || !pass}
            onClick={() => {
              const [cn, pw] = [name.trim(), pass];
              clear();
              run(() => idGenerate(cn, pw));
            }}
          >
            Generate
          </button>
        </div>
      )}

      {mode === "trust" && (
        <div>
          <textarea
            aria-label="Certificate to trust, as PEM"
            placeholder="-----BEGIN CERTIFICATE-----"
            rows={4}
            style={{ width: "100%" }}
            value={pem}
            onChange={(e) => setPem(e.target.value)}
          />
          <div className="pnl-toolbar">
            <button
              className="tool"
              disabled={busy || !pem.includes("BEGIN CERTIFICATE")}
              onClick={() => {
                const text = pem;
                clear();
                run(() => idTrust(text));
              }}
            >
              Trust
            </button>
          </div>
        </div>
      )}

      {/*
        ⚠⚠ The timestamp authority lives HERE rather than in Settings, next to
        the button it changes. It is one field and it changes what a recipient
        sees for years; a preference three menus away that silently alters the
        meaning of every signature is worse than one line of panel.
      */}
      <div className="pnl-toolbar">
        <input
          type="text"
          aria-label="Timestamp authority URL"
          placeholder="Timestamp authority (optional)"
          value={timestampUrl}
          onChange={(e) =>
            useSettingsStore.getState().update((st) => ({ ...st, timestampUrl: e.target.value }))
          }
        />
      </div>
      {/*
        ⚠⚠ THE SECOND SENTENCE IS A PRIVACY DISCLOSURE, not a footnote. Setting
        this makes every signing operation contact a THIRD PARTY. It sends a
        SHA-256 of the signature — never the document — but a user who did not
        know their machine reaches out on each signature would be right to be
        annoyed, and this is the one place they can find out.
      */}
      {/*
        ⚠⚠ **NEXT TO THE FIELD IT NEEDS, AND NOT NEXT TO AN ID** — timestamping
        needs no identity at all. A user can timestamp a document somebody else
        signed, which is exactly the case that keeps that signature checkable
        after their certificate expires, so putting this button on an ID row
        would suggest a relationship that does not exist.
      */}
      <div className="pnl-toolbar">
        <button
          className="tool"
          disabled={busy || !activeDocId || !timestampUrl.trim()}
          title={
            !activeDocId
              ? "Open a document to timestamp it"
              : !timestampUrl.trim()
                ? "Set a timestamp authority above first"
                : "Prove this document existed now, without signing it. Works on the document as saved — unexported markups are not included, because adding them would break any signature already in it."
          }
          onClick={() =>
            void requestFilePath({
              mode: "save",
              title: "Save the timestamped document",
              formats: [{ label: "PDF", extensions: ["pdf"] }, ALL_FILES],
              defaultName: "timestamped.pdf",
            }).then((outputPath) => {
              if (!outputPath) return;
              bus.emit("timestamp:document", { outputPath, timestampUrl });
            })
          }
        >
          Timestamp document…
        </button>
        {/*
          ⚠ Beside the timestamp button because it NEEDS one: the whole point of
          a /DSS is that the material was gathered while it was still checkable,
          and only a timestamp over the revision holding it can show that.
        */}
        <button
          className="tool"
          disabled={busy || !activeDocId || !timestampUrl.trim()}
          title={
            !activeDocId
              ? "Open a signed document first"
              : !timestampUrl.trim()
                ? "Set a timestamp authority above first"
                : "Gather each signature's certificates and revocation answers into the file, so it stays checkable after they expire. Works on the document as saved."
          }
          onClick={() =>
            void requestFilePath({
              mode: "save",
              title: "Save with long-term validation",
              formats: [{ label: "PDF", extensions: ["pdf"] }, ALL_FILES],
              defaultName: "long-term-valid.pdf",
            }).then((outputPath) => {
              if (!outputPath) return;
              bus.emit("ltv:document", { outputPath, timestampUrl });
            })
          }
        >
          Add long-term validation…
        </button>
      </div>

      <p className="hint">
        {timestampUrl.trim()
          ? "Signatures will carry a timestamp from this authority, so readers see a time somebody other than you vouched for. Signing contacts it each time and sends a hash of the signature — never the document — and if it cannot be reached, signing fails rather than quietly producing an untimestamped signature."
          : "Without one, readers are told the signing time came from this computer's clock — it is your own claim, and a signature stops being checkable once the certificate expires. Setting one contacts that authority on every signature. Try http://timestamp.digicert.com"}
      </p>

      {trusted.length > 0 && (
        <>
          <h4>Trusted certificates</h4>
          {/* ⚠ §H6.3 ships no AATL and no EUTL, so "trusted" means exactly "you
              added it yourself" — and the UI must not imply an authority stands
              behind it. */}
          <p className="hint">Certificates you added yourself. No public trust list is consulted.</p>
          {trusted.map((t) => (
            <div className="frow" key={t.id}>
              <span>
                {t.subject}
                <br />
                <span className="hint">{t.fingerprint.slice(0, 16)}…</span>
              </span>
              {/*
                ⚠⚠ This was missing until 2026-09-09 and the list was ONE-WAY: a
                certificate trusted by mistake could only be removed by deleting
                a folder under Application Support by hand. A security decision
                you cannot reverse is worse than one you cannot make.
              */}
              {/*
                ⚠ `Feature_list.md:625` asks for *"importing, EXPORTING, and
                managing identity certificates"*. Import and manage shipped on
                2026-09-09; export did not, and `store::export_trusted` sat
                behind it with three internal callers and nothing a user could
                press. Sending a counterparty the certificate you check THEIR
                signatures against is how two firms agree they are looking at
                the same key.
              */}
              <button
                className="act-move"
                aria-label={`Copy ${t.subject}'s certificate`}
                title="Copy this trusted certificate as PEM"
                disabled={busy}
                onClick={() => run(async () => navigator.clipboard.writeText(await idExportTrusted(t.id)))}
              >
                ⧉
              </button>
              <button
                className="act-move"
                aria-label={`Stop trusting ${t.subject}`}
                title="Stop trusting this certificate"
                disabled={busy}
                onClick={() => run(() => idUntrust(t.id))}
              >
                ✕
              </button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
