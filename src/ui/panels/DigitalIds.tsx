import { useCallback, useEffect, useRef, useState } from "react";
import { bus } from "../../ipc/bus";
import { pickBrowserFiles } from "../../ipc/browserFiles";
import {
  batchSign,
  hasTauri,
  idDelete,
  idExport,
  idExportPkcs12,
  idExportTrusted,
  idGenerate,
  idImport,
  idList,
  idListTrusted,
  idTrustBundle,
  idUntrust,
  pickSaveAnyFile,
  pickSavePdf,
  readFileBytes,
  writeFileBytes,
  type DigitalId,
} from "../../ipc/commands";
import { useDocumentsStore } from "../../state/documentsStore";
import { discoveredPkiRelayUrl, useServerAuthStore } from "../../state/serverAuthStore";
import { useSettingsStore } from "../../state/settingsStore";
import { confirmAction } from "../../state/confirmStore";
import {
  DEFAULT_APPEARANCE,
  drawAppearancePreview,
  formatDisplayDate,
  type AppearanceDraft,
  type GraphicLayout,
} from "../../engine/sign/signAppearance";
import { newId } from "../../engine/scene/markup";
import { ALL_FILES, requestFilePath, requestFilePaths } from "../common/fileDialogRequest";

/**
 * Credential, trust store, appearance template, and timestamp management
 * — rendered inside `ManageDigitalIdsDialog` so certificate setup never
 * buries a document's own signatures.
 */
export function DigitalIds() {
  const [tab, setTab] = useState<"ids" | "trusted" | "appearances">("ids");
  const [ids, setIds] = useState<DigitalId[]>([]);
  const [trusted, setTrusted] = useState<DigitalId[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const [mode, setMode] = useState<"none" | "generate" | "import" | "backup" | "trust" | "batch" | "newAppearance">("none");
  const [backupId, setBackupId] = useState("");
  const [signWith, setSignWith] = useState("");
  const [certify, setCertify] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [org, setOrg] = useState("");
  const [orgUnit, setOrgUnit] = useState("");
  const [country, setCountry] = useState("");
  const [pass, setPass] = useState("");
  const [path, setPath] = useState("");
  const [pem, setPem] = useState("");

  const [tplDraft, setTplDraft] = useState<AppearanceDraft>({ ...DEFAULT_APPEARANCE });
  const tplCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const tplImgRef = useRef<HTMLImageElement | null>(null);
  const [imgTick, setImgTick] = useState(0);

  const activeDocId = useDocumentsStore((st) => st.activeDocId);
  const settings = useSettingsStore((st) => st.settings);
  const serverInfos = useServerAuthStore((st) => st.infos);
  const serverSessions = useServerAuthStore((st) => st.sessions);
  const autoPkiRelay =
    Object.keys(serverInfos).length || Object.keys(serverSessions).length ? discoveredPkiRelayUrl() : null;
  const timestampUrl = settings.timestampUrl;
  const pkiRelayUrl = settings.pkiRelayUrl;
  const trustSystemRoots = settings.trustSystemRoots;
  const templates = settings.signatureAppearances;
  const savedGraphics = settings.signatures;
  const desktop = hasTauri();
  const desktopReason = desktop
    ? undefined
    : "Batch signing and OS root certificates require the desktop app.";

  const refresh = useCallback(async () => {
    const [nextIds, nextTrusted] = await Promise.all([idList(), idListTrusted()]);
    setIds(nextIds);
    setTrusted(nextTrusted);
    bus.emit("digitalIds:changed", {});
  }, []);

  useEffect(() => {
    refresh().catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [refresh]);

  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void fn()
      .then(refresh)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  /** ⚠ Cleared together so passphrases never linger in React state. */
  const clear = () => {
    setName("");
    setEmail("");
    setOrg("");
    setOrgUnit("");
    setCountry("");
    setPass("");
    setPath("");
    setPem("");
    setBackupId("");
    setNote(null);
    setCertify("");
    setMode("none");
  };

  const toggle = (m: typeof mode) => {
    if (mode === m) clear();
    else {
      clear();
      if (m === "generate" && settings.signature.name.trim()) {
        setName(settings.signature.name.trim());
      }
      setMode(m);
    }
  };

  const chooseP12 = () => {
    if (!desktop) {
      void pickBrowserFiles(
        {
          type: {
            description: "Digital ID (.p12, .pfx, or PEM)",
            accept: { "application/x-pem-file": [".pem"], "application/x-pkcs12": [".p12", ".pfx"] },
          },
          inputAccept: ".pem,.p12,.pfx",
        },
        false,
      ).then((paths) => paths[0] && setPath(paths[0]));
      return;
    }
    void requestFilePath({
      mode: "open",
      title: "Import a digital ID",
      formats: [{ label: "Digital ID (PKCS#12)", extensions: ["p12", "pfx"] }, ALL_FILES],
    }).then((p) => p && setPath(p));
  };

  const chosenGraphic = savedGraphics.find((g) => g.id === tplDraft.graphicId) ?? null;

  useEffect(() => {
    if (!chosenGraphic?.src) {
      tplImgRef.current = null;
      setImgTick((n) => n + 1);
      return;
    }
    const img = new Image();
    img.onload = () => {
      tplImgRef.current = img;
      setImgTick((n) => n + 1);
    };
    img.onerror = () => {
      tplImgRef.current = null;
      setImgTick((n) => n + 1);
    };
    img.src = chosenGraphic.src;
  }, [chosenGraphic?.src]);

  useEffect(() => {
    if (tab !== "appearances" || mode !== "newAppearance") return;
    const canvas = tplCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawAppearancePreview(ctx, canvas.width, canvas.height, {
      draft: tplDraft,
      signerName: ids[0]?.commonName || ids[0]?.subject || "Your Name",
      dn: ids[0]?.dn || "C=US, E=signer@example.org, O=Example Organization, OU=Engineering, CN=Your Name",
      dateText: formatDisplayDate(),
      reason: "Issued for Construction",
      location: "Office",
      graphicImg: tplImgRef.current,
    });
  }, [tab, mode, tplDraft, ids, imgTick]);

  const saveAppearanceTemplate = () => {
    const label = tplDraft.name.trim() || "Custom Appearance";
    const id = newId();
    useSettingsStore.getState().update((st) => ({
      ...st,
      signatureAppearances: [...st.signatureAppearances, { ...tplDraft, name: label, id }],
      activeSignatureAppearanceId: id,
    }));
    setTplDraft({ ...DEFAULT_APPEARANCE });
    setMode("none");
    setNote(`Saved appearance template “${label}”.`);
  };

  const deleteTemplate = (id: string) => {
    useSettingsStore.getState().update((st) => ({
      ...st,
      signatureAppearances: st.signatureAppearances.filter((t) => t.id !== id),
      activeSignatureAppearanceId: st.activeSignatureAppearanceId === id ? "" : st.activeSignatureAppearanceId,
    }));
  };

  return (
    <div className="modal-main">
      <nav className="tabbar-v" aria-label="Digital identity sections">
        <button
          type="button"
          className={tab === "ids" ? "tab active" : "tab"}
          onClick={() => setTab("ids")}
        >
          Digital IDs ({ids.length})
        </button>
        <button
          type="button"
          className={tab === "trusted" ? "tab active" : "tab"}
          onClick={() => setTab("trusted")}
        >
          Trusted Certs ({trusted.length})
        </button>
        <button
          type="button"
          className={tab === "appearances" ? "tab active" : "tab"}
          onClick={() => setTab("appearances")}
        >
          Appearances &amp; TSA
        </button>
      </nav>

      <div className="modal-body">
        {!desktop && (
          <p className="pnl-note">
            Browser Digital IDs and trusted certificates are stored locally in this browser (keys remain passphrase-encrypted). Use Backup .p12… to export a portable copy. Batch signing, OS root certificates, online OCSP/CRL checks, and LTV gathering require the desktop app.
          </p>
        )}
        {error && <p className="pnl-note err">{error}</p>}
        {note && <p className="pnl-note">{note}</p>}

        {tab === "ids" && (
          <section>
            <h4>Your signing identities</h4>
            <p className="hint">
              Signing saves a signed copy; originals stay untouched. Private keys remain encrypted locally.
            </p>

            {ids.length === 0 && (
              <p className="pnl-note">
                No digital IDs. Import a .p12/.pfx{desktop ? "" : " or .pem"}, or generate a new ID.
              </p>
            )}

            {ids.map((d) => {
              const label = d.commonName || d.subject;
              return (
                <div className="frow" key={d.id}>
                  <span>
                    {label}
                    {d.selfSigned ? " — self-signed" : ""}
                    {d.dn && d.dn !== label && (
                      <>
                        <br />
                        <span className="hint">{d.dn}</span>
                      </>
                    )}
                    <br />
                    <span className="hint">{d.fingerprint.slice(0, 16)}…</span>
                  </span>
                  <span className="act-reorder">
                    <button
                      type="button"
                      className="tool"
                      disabled={!desktop || busy}
                      title={!desktop ? desktopReason : "Sign a set of PDFs at once, into a folder you choose"}
                      onClick={() => {
                        clear();
                        setSignWith(d.id);
                        setMode("batch");
                      }}
                    >
                      Sign a set…
                    </button>
                    <button
                      type="button"
                      className="tool"
                      disabled={busy}
                      title="Copy the PUBLIC certificate. The private key never leaves the store."
                      onClick={() =>
                        run(async () => {
                          await navigator.clipboard.writeText(await idExport(d.id));
                          setNote(`Copied ${label} public certificate.`);
                        })
                      }
                    >
                      Copy cert
                    </button>
                    {!desktop && (
                      <button
                        type="button"
                        className="tool"
                        disabled={busy}
                        title="Export a passphrase-protected .p12 backup of this identity (certificate + private key)"
                        onClick={() => {
                          clear();
                          setBackupId(d.id);
                          setMode("backup");
                        }}
                      >
                        Backup .p12…
                      </button>
                    )}
                    <button
                      type="button"
                      className="act-move"
                      aria-label={`Delete ${label}`}
                      disabled={busy}
                      onClick={() =>
                        void confirmAction({
                          message: `Delete digital ID “${label}”? The private key will be permanently removed from this device.`,
                          confirmLabel: "Delete ID",
                        }).then((ok) => ok && run(() => idDelete(d.id)))
                      }
                    >
                      ✕
                    </button>
                  </span>
                </div>
              );
            })}

            <div className="pnl-toolbar">
              <button
                type="button"
                className="tool"
                disabled={busy}
                title="Generate a new self-signed digital ID"
                onClick={() => toggle("generate")}
              >
                Generate ID…
              </button>
              <button
                type="button"
                className="tool"
                disabled={busy}
                title={
                  desktop
                    ? "Import an existing .p12 or .pfx digital ID"
                    : "Import a .p12/.pfx digital ID or PEM file (cert + PKCS#8 key)"
                }
                onClick={() => toggle("import")}
              >
                {desktop ? "Import .p12…" : "Import .p12 / .pem…"}
              </button>
            </div>

            {mode === "backup" && backupId && (
              <div className="pnl-toolbar">
                <input
                  type="password"
                  aria-label="Passphrase for .p12 backup"
                  placeholder="Identity passphrase (required)"
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                />
                <button
                  type="button"
                  className="tool"
                  disabled={busy || !pass}
                  title="Encrypt and save a portable PKCS#12 (.p12) backup"
                  onClick={() => {
                    const [targetId, pw] = [backupId, pass];
                    run(async () => {
                      const { filename, bytes } = await idExportPkcs12(targetId, pw);
                      const outPath = await pickSaveAnyFile(filename);
                      if (!outPath) return;
                      await writeFileBytes(outPath, bytes, "application/x-pkcs12");
                      clear();
                      setNote(`Exported ${outPath.split(/[\\/]/).pop() ?? filename}.`);
                    });
                  }}
                >
                  Export .p12…
                </button>
                <button type="button" className="tool" disabled={busy} onClick={clear}>
                  Cancel
                </button>
              </div>
            )}

            {mode === "import" && (
              <div className="pnl-toolbar">
                <button type="button" className="tool" onClick={chooseP12}>
                  {path ? (path.split(/[\\/]/).pop() ?? path) : desktop ? "Choose .p12…" : "Choose .p12 or .pem…"}
                </button>
                <input
                  type="password"
                  aria-label="Passphrase for the digital ID file"
                  placeholder="Passphrase (optional)"
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                />
                <button
                  type="button"
                  className="tool"
                  disabled={busy || !path}
                  title="Import selected digital ID file"
                  onClick={() => {
                    const [p, pw] = [path, pass];
                    clear();
                    run(() => idImport(p, pw));
                  }}
                >
                  Import
                </button>
              </div>
            )}

            {mode === "generate" && (
              <div>
                <label className="frow">
                  <span>Common Name (CN)</span>
                  <input
                    type="text"
                    aria-label="Name for the new digital ID"
                    placeholder="Jane Doe, PE"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label className="frow">
                  <span>Email (E)</span>
                  <input
                    type="email"
                    aria-label="Email for the new digital ID"
                    placeholder="Optional (e.g. name@example.org)"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
                <label className="frow">
                  <span>Organization (O)</span>
                  <input
                    type="text"
                    aria-label="Organization for the new digital ID"
                    placeholder="Optional (e.g. Acme Engineering)"
                    value={org}
                    onChange={(e) => setOrg(e.target.value)}
                  />
                </label>
                <label className="frow">
                  <span>Org. Unit (OU)</span>
                  <input
                    type="text"
                    aria-label="Organizational unit for the new digital ID"
                    placeholder="Optional (e.g. Structural)"
                    value={orgUnit}
                    onChange={(e) => setOrgUnit(e.target.value)}
                  />
                </label>
                <label className="frow">
                  <span>Country (C)</span>
                  <input
                    type="text"
                    maxLength={2}
                    aria-label="Country code for the new digital ID"
                    placeholder="Optional (e.g. US)"
                    value={country}
                    onChange={(e) => setCountry(e.target.value.toUpperCase())}
                  />
                </label>
                <label className="frow">
                  <span>Passphrase</span>
                  <input
                    type="password"
                    aria-label="Passphrase for the new digital ID"
                    placeholder="Passphrase"
                    value={pass}
                    onChange={(e) => setPass(e.target.value)}
                  />
                </label>
                <div className="pnl-toolbar">
                  <button
                    type="button"
                    className="tool active"
                    disabled={busy || !name.trim() || !pass}
                    onClick={() => {
                      const [cn, pw] = [name.trim(), pass];
                      const details = {
                        email: email.trim(),
                        organization: org.trim(),
                        organizationalUnit: orgUnit.trim(),
                        country: country.trim(),
                      };
                      clear();
                      run(() => idGenerate(cn, pw, details));
                    }}
                  >
                    Generate ID
                  </button>
                </div>
              </div>
            )}

            {mode === "batch" && (
              <div className="pnl-toolbar">
                <input
                  type="password"
                  aria-label="Passphrase for batch signing"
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
                  type="button"
                  className="tool"
                  disabled={busy || !pass || !signWith}
                  onClick={() => {
                    const [id, pw, mdp] = [signWith, pass, certify];
                    const selected = ids.find((x) => x.id === id);
                    const subject = selected?.commonName || selected?.subject || "";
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
                  Choose PDFs…
                </button>
              </div>
            )}
          </section>
        )}

        {tab === "trusted" && (
          <section>
            <h4>Trusted certificates</h4>
            <p className="hint">Certificates you added yourself. No public trust list is consulted.</p>

            <label className="frow check" title={desktop ? undefined : desktopReason}>
              <input
                type="checkbox"
                checked={desktop && trustSystemRoots}
                disabled={!desktop}
                onChange={(e) =>
                  useSettingsStore.getState().update((st) => ({ ...st, trustSystemRoots: e.target.checked }))
                }
              />
              <span>Also trust operating system root certificates{desktop ? "" : " (desktop app only)"}</span>
            </label>

            {trusted.map((t) => (
              <div className="frow" key={t.id}>
                <span>
                  {t.subject}
                  <br />
                  <span className="hint">{t.fingerprint.slice(0, 16)}…</span>
                </span>
                <span className="act-reorder">
                  <button
                    type="button"
                    className="act-move"
                    aria-label={`Copy ${t.subject}'s certificate`}
                    title="Copy this trusted certificate as PEM"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await navigator.clipboard.writeText(await idExportTrusted(t.id));
                        setNote(`Copied ${t.subject}.`);
                      })
                    }
                  >
                    ⧉
                  </button>
                  <button
                    type="button"
                    className="act-move"
                    aria-label={`Stop trusting ${t.subject}`}
                    title="Stop trusting this certificate"
                    disabled={busy}
                    onClick={() => run(() => idUntrust(t.id))}
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))}

            <div className="pnl-toolbar">
              <button
                type="button"
                className="tool"
                disabled={busy}
                title="Paste one or more PEM certificates to trust"
                onClick={() => toggle("trust")}
              >
                Import trusted PEM…
              </button>
              <button
                type="button"
                className="tool"
                disabled={busy}
                title="Import a PEM certificate or CA bundle file (.pem, .crt, .cer)"
                onClick={() => {
                  const pick = !desktop
                    ? pickBrowserFiles(
                        {
                          type: {
                            description: "Trusted certificates (PEM / CRT / CER)",
                            accept: {
                              "application/x-pem-file": [".pem", ".crt", ".cer"],
                              "application/pkix-cert": [".cer", ".crt"],
                            },
                          },
                          inputAccept: ".pem,.crt,.cer",
                        },
                        false,
                      ).then((paths) => paths[0] ?? null)
                    : requestFilePath({
                        mode: "open",
                        title: "Import trusted PEM certificate bundle",
                        formats: [{ label: "PEM certificates", extensions: ["pem", "crt", "cer"] }, ALL_FILES],
                      });
                  void pick.then((picked) => {
                    if (!picked) return;
                    clear();
                    run(async () => {
                      const text = new TextDecoder().decode(await readFileBytes(picked));
                      const added = await idTrustBundle(text);
                      setNote(`Trusted ${added.length} certificate${added.length === 1 ? "" : "s"}.`);
                    });
                  });
                }}
              >
                Import PEM bundle…
              </button>
            </div>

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
                    type="button"
                    className="tool"
                    disabled={busy || !pem.includes("BEGIN CERTIFICATE")}
                    onClick={() => {
                      const text = pem;
                      clear();
                      run(async () => {
                        const added = await idTrustBundle(text);
                        setNote(`Trusted ${added.length} certificate${added.length === 1 ? "" : "s"}.`);
                      });
                    }}
                  >
                    Trust Certificate
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {tab === "appearances" && (
          <>
            <section>
              <h4>Signature appearance templates</h4>
              <p className="hint">
                Reuse your saved wet-ink signatures or professional seals inside real cryptographic signatures.
              </p>

              {templates.length === 0 && (
                <p className="pnl-note">No custom templates yet. Using Standard Signature by default.</p>
              )}

              {templates.map((t) => (
                <div className="frow" key={t.id}>
                  <span>
                    {t.name}
                    {t.id === settings.activeSignatureAppearanceId ? " (default)" : ""}
                  </span>
                  <span className="act-reorder">
                    <button
                      type="button"
                      className="tool"
                      onClick={() =>
                        useSettingsStore.getState().update((st) => ({ ...st, activeSignatureAppearanceId: t.id }))
                      }
                    >
                      Set default
                    </button>
                    <button
                      type="button"
                      className="act-move"
                      aria-label={`Delete ${t.name}`}
                      onClick={() => deleteTemplate(t.id)}
                    >
                      ✕
                    </button>
                  </span>
                </div>
              ))}

              <div className="pnl-toolbar">
                <button type="button" className="tool" onClick={() => toggle("newAppearance")}>
                  New Appearance…
                </button>
              </div>

              {mode === "newAppearance" && (
                <div>
                  <label className="frow">
                    <span>Template name</span>
                    <input
                      type="text"
                      value={tplDraft.name}
                      onChange={(e) => setTplDraft((d) => ({ ...d, name: e.target.value }))}
                    />
                  </label>
                  <label className="frow">
                    <span>Graphic / Seal</span>
                    <select
                      value={tplDraft.graphicId}
                      onChange={(e) => setTplDraft((d) => ({ ...d, graphicId: e.target.value }))}
                    >
                      <option value="">None (text only)</option>
                      {savedGraphics.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {tplDraft.graphicId && (
                    <label className="frow">
                      <span>Graphic layout</span>
                      <select
                        value={tplDraft.graphicLayout}
                        onChange={(e) => setTplDraft((d) => ({ ...d, graphicLayout: e.target.value as GraphicLayout }))}
                      >
                        <option value="left">Graphic left</option>
                        <option value="top">Graphic above</option>
                        <option value="background">Watermark behind</option>
                        <option value="only">Graphic only</option>
                      </select>
                    </label>
                  )}
                  <div className="pnl-toolbar">
                    <label className="frow check">
                      <input
                        type="checkbox"
                        checked={tplDraft.showName}
                        onChange={(e) => setTplDraft((d) => ({ ...d, showName: e.target.checked }))}
                      />
                      <span>Name</span>
                    </label>
                    <label className="frow check">
                      <input
                        type="checkbox"
                        checked={tplDraft.showDn}
                        onChange={(e) => setTplDraft((d) => ({ ...d, showDn: e.target.checked }))}
                      />
                      <span>Distinguished Name (DN)</span>
                    </label>
                    <label className="frow check">
                      <input
                        type="checkbox"
                        checked={tplDraft.showDate}
                        onChange={(e) => setTplDraft((d) => ({ ...d, showDate: e.target.checked }))}
                      />
                      <span>Date</span>
                    </label>
                    <label className="frow check">
                      <input
                        type="checkbox"
                        checked={tplDraft.showReason}
                        onChange={(e) => setTplDraft((d) => ({ ...d, showReason: e.target.checked }))}
                      />
                      <span>Reason</span>
                    </label>
                    <label className="frow check">
                      <input
                        type="checkbox"
                        checked={tplDraft.showLocation}
                        onChange={(e) => setTplDraft((d) => ({ ...d, showLocation: e.target.checked }))}
                      />
                      <span>Location</span>
                    </label>
                    <label className="frow check">
                      <input
                        type="checkbox"
                        checked={tplDraft.showBorder}
                        onChange={(e) => setTplDraft((d) => ({ ...d, showBorder: e.target.checked }))}
                      />
                      <span>Border</span>
                    </label>
                  </div>
                  <canvas
                    ref={tplCanvasRef}
                    width={320}
                    height={96}
                    style={{ display: "block", width: "100%", maxWidth: 320, height: 96 }}
                  />
                  <div className="pnl-toolbar">
                    <button type="button" className="tool active" onClick={saveAppearanceTemplate}>
                      Save Template
                    </button>
                  </div>
                </div>
              )}
            </section>

            <section>
              <h4>Timestamp authority (RFC 3161)</h4>
              <div className="pnl-toolbar">
                <input
                  type="text"
                  aria-label="Timestamp authority URL"
                  placeholder="http://timestamp.digicert.com"
                  value={timestampUrl}
                  onChange={(e) =>
                    useSettingsStore.getState().update((st) => ({ ...st, timestampUrl: e.target.value }))
                  }
                />
                <button
                  type="button"
                  className="tool"
                  disabled={busy || !activeDocId || !timestampUrl.trim()}
                  title="Append an RFC 3161 document timestamp"
                  onClick={() =>
                    void pickSavePdf("timestamped.pdf").then((outputPath) => {
                      if (outputPath) bus.emit("timestamp:document", { outputPath, timestampUrl });
                    })
                  }
                >
                  Timestamp document…
                </button>
                <button
                  type="button"
                  className="tool"
                  disabled={busy || !activeDocId || !timestampUrl.trim()}
                  title="Embed long-term validation data (/DSS) and timestamp"
                  onClick={() =>
                    void pickSavePdf("long-term-valid.pdf").then((outputPath) => {
                      if (outputPath) bus.emit("ltv:document", { outputPath, timestampUrl });
                    })
                  }
                >
                  Add LTV…
                </button>
              </div>
              <label className="frow" style={{ marginTop: 8 }}>
                <span>PKI CORS relay URL (web)</span>
                <input
                  type="url"
                  aria-label="PKI CORS relay URL"
                  placeholder="https://pki-relay.example.com"
                  value={pkiRelayUrl}
                  onChange={(e) =>
                    useSettingsStore.getState().update((st) => ({ ...st, pkiRelayUrl: e.target.value }))
                  }
                />
              </label>
              <p className="hint">
                {timestampUrl.trim()
                  ? !desktop
                    ? "Sends a signature hash (not the PDF) to this TSA. Browser requests require CORS headers on the TSA or a CORS-enabled relay."
                    : "Sends a signature hash (not the PDF) to this TSA. Signing fails if unreachable."
                  : "Optional. Without a TSA, signing time uses this device's clock."}
              </p>
              {!pkiRelayUrl.trim() && autoPkiRelay ? (
                <p className="hint" data-testid="digital-ids-auto-pki-relay">
                  Auto-detected server relay: {autoPkiRelay}{" "}
                  <button
                    type="button"
                    className="tool"
                    onClick={() =>
                      useSettingsStore.getState().update((st) => ({ ...st, pkiRelayUrl: autoPkiRelay }))
                    }
                  >
                    Use
                  </button>
                </p>
              ) : null}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
