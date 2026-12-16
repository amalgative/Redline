import { useCallback, useEffect, useState } from "react";
import { bus } from "../ipc/bus";
import { hasTauri } from "../ipc/commands";
import { docRegistry } from "../engine/documents/registry";
import { readSignatures, type SignatureInfo } from "../engine/sign/signatures";
import { useDocumentsStore } from "../state/documentsStore";
import { useSettingsStore } from "../state/settingsStore";

type Summary =
  | { kind: "none" }
  | { kind: "problem"; text: string }
  | { kind: "verified"; count: number; certified: boolean }
  | { kind: "untrusted"; text: string }
  | { kind: "unverified"; text: string }
  | { kind: "awaiting"; count: number; nextField: string };

function summarize(sigs: SignatureInfo[]): Summary {
  if (!sigs.length) return { kind: "none" };
  const signed = sigs.filter((s) => s.signed);
  const unsigned = sigs.filter((s) => !s.signed);

  if (signed.length > 0) {
    const bad = signed.find(
      (s) =>
        s.status.state === "invalid-digest" ||
        s.status.state === "invalid-signature" ||
        s.status.state === "modified-after" ||
        s.status.state === "revoked" ||
        s.status.state === "expired",
    );
    if (bad) {
      const why =
        bad.status.state === "invalid-digest"
          ? "the signed bytes have changed"
          : bad.status.state === "modified-after"
            ? "the document was modified after signing"
            : bad.status.state === "revoked"
              ? "a signer certificate was revoked"
              : bad.status.state === "expired"
                ? "a signer certificate had expired"
                : "a signature failed verification";
      return {
        kind: "problem",
        text: `Signature problem in “${bad.fieldName}” — ${why}.`,
      };
    }

    const validCount = signed.filter((s) => s.status.state === "valid").length;
    const certified = signed.some((s) => !!s.certifies);
    if (validCount === signed.length) {
      return { kind: "verified", count: signed.length, certified };
    }
    const first = signed[0];
    const who = first.signer || first.fieldName;
    const suffix = unsigned.length ? ` · ${unsigned.length} field(s) awaiting signature` : "";
    if (signed.some((s) => s.status.state === "untrusted-issuer")) {
      return {
        kind: "untrusted",
        text: `Signed by ${who}${signed.length > 1 ? ` (+${signed.length - 1})` : ""} — certificate not in a trusted list${suffix}.`,
      };
    }
    return {
      kind: "unverified",
      text: hasTauri()
        ? `Signed by ${who}${signed.length > 1 ? ` (+${signed.length - 1})` : ""} — could not verify cryptographically${suffix}.`
        : `Signed by ${who}${signed.length > 1 ? ` (+${signed.length - 1})` : ""} — verification requires the desktop app${suffix}.`,
    };
  }

  return {
    kind: "awaiting",
    count: unsigned.length,
    nextField: unsigned[0].fieldName,
  };
}

export function SignatureBanner() {
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const trustSystemRoots = useSettingsStore((s) => s.settings.trustSystemRoots);
  const [summary, setSummary] = useState<Summary>({ kind: "none" });

  const refresh = useCallback(async () => {
    if (!activeDocId) {
      setSummary({ kind: "none" });
      return;
    }
    const rt = docRegistry.get(activeDocId);
    if (!rt) {
      setSummary({ kind: "none" });
      return;
    }
    try {
      const sigs = await readSignatures(rt.pdfBytes.slice(0), trustSystemRoots);
      setSummary(summarize(sigs));
    } catch {
      setSummary({ kind: "none" });
    }
  }, [activeDocId, trustSystemRoots]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => bus.on("document:bytesChanged", () => void refresh()), [refresh]);
  useEffect(() => bus.on("signatures:changed", () => void refresh()), [refresh]);
  useEffect(() => bus.on("digitalIds:changed", () => void refresh()), [refresh]);
  useEffect(
    () =>
      bus.on("forms:fieldPlaced", (e) => {
        if (e.docId === activeDocId && !e.error && e.type === "signature") void refresh();
      }),
    [activeDocId, refresh],
  );

  if (summary.kind === "none") return null;

  const openPanel = () => bus.emit("panel:open", { id: "signatures" });

  if (summary.kind === "problem") {
    return (
      <div className="menubar-msgrow" role="status">
        <button type="button" className="menubar-error" onClick={openPanel}>
          {summary.text}
        </button>
        <button type="button" className="menubar-error-action" onClick={openPanel}>
          Inspect Signatures
        </button>
      </div>
    );
  }

  if (summary.kind === "verified") {
    const label = `${summary.certified ? "Certified" : "Signed"} — ${summary.count} signature${summary.count === 1 ? "" : "s"} cryptographically verified.`;
    return (
      <div className="menubar-msgrow" role="status">
        <button type="button" className="menubar-error menubar-notice" onClick={openPanel}>
          {label}
        </button>
        <button type="button" className="menubar-error-action menubar-notice-action" onClick={openPanel}>
          Signatures
        </button>
      </div>
    );
  }

  if (summary.kind === "untrusted" || summary.kind === "unverified") {
    return (
      <div className="menubar-msgrow" role="status">
        <button type="button" className="menubar-error menubar-notice" onClick={openPanel}>
          {summary.text}
        </button>
        <button type="button" className="menubar-error-action menubar-notice-action" onClick={openPanel}>
          Signatures
        </button>
      </div>
    );
  }

  return (
    <div className="menubar-msgrow" role="status">
      <button type="button" className="menubar-error menubar-notice" onClick={openPanel}>
        {summary.count} signature field{summary.count === 1 ? "" : "s"} awaiting signature (or click a box on the sheet).
      </button>
      <button
        type="button"
        className="menubar-error-action menubar-notice-action"
        onClick={() => bus.emit("sign:open", { targetField: summary.nextField })}
      >
        Sign Next Field…
      </button>
      <button type="button" className="menubar-error-action menubar-notice-action" onClick={openPanel}>
        Signatures
      </button>
    </div>
  );
}
