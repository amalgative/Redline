import { useCallback, useEffect, useState } from "react";
import { useT } from "./useT";
import { bus } from "../ipc/bus";
import { hasTauri } from "../ipc/commands";
import { docRegistry } from "../engine/documents/registry";
import { readSignatures, type SignatureInfo } from "../engine/sign/signatures";
import { useDocumentsStore } from "../state/documentsStore";
import { useSettingsStore } from "../state/settingsStore";

export type SignatureSummary =
  | { kind: "none" }
  | { kind: "problem"; field: string; reasonKey: "sigban.reasonChanged" | "sigban.reasonModified" | "sigban.reasonRevoked" | "sigban.reasonExpired" | "sigban.reasonFailed" }
  | { kind: "verified"; count: number; certified: boolean }
  | { kind: "untrusted"; who: string; extra: number; awaiting: number }
  | { kind: "unverified"; who: string; extra: number; awaiting: number; desktop: boolean }
  | { kind: "awaiting"; count: number; nextField: string };

export function summarizeSignatures(sigs: SignatureInfo[]): SignatureSummary {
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
      const reasonKey =
        bad.status.state === "invalid-digest"
          ? "sigban.reasonChanged"
          : bad.status.state === "modified-after"
            ? "sigban.reasonModified"
            : bad.status.state === "revoked"
              ? "sigban.reasonRevoked"
              : bad.status.state === "expired"
                ? "sigban.reasonExpired"
                : "sigban.reasonFailed";
      return {
        kind: "problem",
        field: bad.fieldName,
        reasonKey,
      };
    }

    const validCount = signed.filter((s) => s.status.state === "valid").length;
    const certified = signed.some((s) => !!s.certifies);
    if (validCount === signed.length) {
      return { kind: "verified", count: signed.length, certified };
    }
    const first = signed[0];
    const who = first.signer || first.fieldName;
    if (signed.some((s) => s.status.state === "untrusted-issuer")) {
      return {
        kind: "untrusted",
        who,
        extra: signed.length - 1,
        awaiting: unsigned.length,
      };
    }
    return {
      kind: "unverified",
      who,
      extra: signed.length - 1,
      awaiting: unsigned.length,
      desktop: hasTauri(),
    };
  }

  return {
    kind: "awaiting",
    count: unsigned.length,
    nextField: unsigned[0].fieldName,
  };
}

export function useActiveDocSignatureSummary(): SignatureSummary {
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const trustSystemRoots = useSettingsStore((s) => s.settings.trustSystemRoots);
  const [summary, setSummary] = useState<SignatureSummary>({ kind: "none" });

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
      setSummary(summarizeSignatures(sigs));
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

  return summary;
}

export function SignatureBanner() {
  const tr = useT();
  const summary = useActiveDocSignatureSummary();

  if (summary.kind === "none") return null;

  const openPanel = () => bus.emit("panel:open", { id: "signatures" });

  if (summary.kind === "problem") {
    return (
      <div className="menubar-msgrow" role="status">
        <button type="button" className="menubar-error" onClick={openPanel}>
          {tr("sigban.problem", { field: summary.field, reason: tr(summary.reasonKey) })}
        </button>
        <button type="button" className="menubar-error-action" onClick={openPanel}>
          {tr("sigban.inspect")}
        </button>
      </div>
    );
  }

  if (summary.kind === "verified") {
    const label = tr("sigban.verifiedMsg", {
      label: tr(summary.certified ? "sigban.certifiedLabel" : "sigban.signedLabel"),
      count: summary.count,
    });
    return (
      <div className="menubar-msgrow" role="status">
        <button type="button" className="menubar-error menubar-notice" onClick={openPanel}>
          {label}
        </button>
        <button type="button" className="menubar-error-action menubar-notice-action" onClick={openPanel}>
          {tr("sigban.signatures")}
        </button>
      </div>
    );
  }

  if (summary.kind === "untrusted" || summary.kind === "unverified") {
    const who = `${summary.who}${summary.extra > 0 ? ` (+${summary.extra})` : ""}`;
    const suffix = summary.awaiting > 0 ? tr("sigban.awaitingSuffix", { count: summary.awaiting }) : "";
    const text =
      summary.kind === "untrusted"
        ? tr("sigban.untrustedMsg", { who, suffix })
        : tr(summary.desktop ? "sigban.unverifiedDesktop" : "sigban.unverifiedWeb", { who, suffix });
    return (
      <div className="menubar-msgrow" role="status">
        <button type="button" className="menubar-error menubar-notice" onClick={openPanel}>
          {text}
        </button>
        <button type="button" className="menubar-error-action menubar-notice-action" onClick={openPanel}>
          {tr("sigban.signatures")}
        </button>
      </div>
    );
  }

  return (
    <div className="menubar-msgrow" role="status">
      <button type="button" className="menubar-error menubar-notice" onClick={openPanel}>
        {tr("sigban.awaitingMsg", { count: summary.count })}
      </button>
      <button
        type="button"
        className="menubar-error-action menubar-notice-action"
        onClick={() => bus.emit("sign:open", { targetField: summary.nextField })}
      >
        {tr("sigban.signNext")}
      </button>
      <button type="button" className="menubar-error-action menubar-notice-action" onClick={openPanel}>
        {tr("sigban.signatures")}
      </button>
    </div>
  );
}
