import { useEffect, useRef, useState } from "react";
import { discoverLanServers, hasTauri, type DiscoveredLanServer } from "../../ipc/commands";
import { serverBase } from "../../ipc/huddleClient";
import { buildCollabHandoffUrls } from "../../engine/interop/collabHandoff";
import { encodeQrMatrix, qrToSvgPath, validateQrInviteUrl } from "../../engine/interop/qrCode";

const HOST_CODE_PREFIX = "redline.hostCode:";

export function loadSavedHostCode(server: string): string {
  const base = server.trim() ? serverBase(server) : "";
  if (!base || typeof localStorage === "undefined") return "";
  try {
    return localStorage.getItem(`${HOST_CODE_PREFIX}${base}`) ?? "";
  } catch {
    return "";
  }
}

export function saveHostCode(server: string, code: string): void {
  const base = server.trim() ? serverBase(server) : "";
  if (!base || typeof localStorage === "undefined") return;
  try {
    const clean = code.trim();
    if (clean) localStorage.setItem(`${HOST_CODE_PREFIX}${base}`, clean);
    else localStorage.removeItem(`${HOST_CODE_PREFIX}${base}`);
  } catch {
    /* ignore storage quota / privacy mode */
  }
}

const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** Generate a readable, CSPRNG-backed session password (no ambiguous I/l/1/0/O). */
export function generateSessionPassword(length = 14): string {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const chars = Array.from(bytes, (b) => PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length]);
  return chars.join("");
}

/**
 * Compact "Scan Network" button + clickable chips for discovered Amalgative servers.
 * Never displays server version numbers.
 */
export function LanServerScanner({
  knownUrls,
  onPick,
  compact = false,
  autoScan = false,
}: {
  knownUrls?: readonly string[];
  onPick: (url: string) => void;
  compact?: boolean;
  autoScan?: boolean;
}) {
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<DiscoveredLanServer[] | null>(null);
  const autoRanRef = useRef(false);

  const scan = async () => {
    setScanning(true);
    try {
      const list = await discoverLanServers(knownUrls);
      setFound(list);
    } catch {
      setFound([]);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!autoScan || autoRanRef.current) return;
    const isHttpsWeb =
      !hasTauri() && typeof window !== "undefined" && window.location?.protocol === "https:";
    if (isHttpsWeb) return;
    autoRanRef.current = true;
    void scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScan]);

  return (
    <div className="lan-scanner" data-testid="lan-server-scanner">
      <button
        type="button"
        className={compact ? "pnl-btn2 pnl-btn2--sm" : "tool"}
        data-testid="server-scan-lan"
        disabled={scanning}
        onClick={() => void scan()}
      >
        {scanning ? "Scanning…" : "Scan Network"}
      </button>
      {found !== null && found.length === 0 ? (
        <span className="hint" data-testid="server-scan-empty">
          No open servers found on this network.
        </span>
      ) : null}
      {found && found.length > 0 ? (
        <div className="pnl-btnrow pnl-btnrow--wrap" data-testid="server-scan-results">
          {found.map((s) => (
            <button
              key={s.url}
              type="button"
              className="ai-chip"
              data-testid="server-scan-chip"
              title={`${s.name} (${s.source === "mdns" ? "LAN discovery" : "local probe"})`}
              onClick={() => onPick(s.url)}
            >
              {s.name} · {s.url.replace(/^https?:\/\//, "")}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Automatic startup LAN discovery banner (`_amalgative._tcp.local` + `:8788` probe).
 * Skips HTTPS web pages without Tauri (mixed-content blocked) and never shows version numbers.
 */
export function LanAutoDiscoveryBanner({
  knownUrls,
  onConnect,
}: {
  knownUrls: readonly string[];
  onConnect: (url: string) => void;
}) {
  const [found, setFound] = useState<DiscoveredLanServer[]>([]);
  const [dismissed, setDismissed] = useState(false);
  const ranRef = useRef(false);

  useEffect(() => {
    if (ranRef.current) return;
    const isHttpsWeb =
      !hasTauri() && typeof window !== "undefined" && window.location?.protocol === "https:";
    if (isHttpsWeb) return;
    ranRef.current = true;
    let cancelled = false;
    const knownSet = new Set(knownUrls.map((u) => serverBase(u)).filter(Boolean));
    void discoverLanServers(knownUrls)
      .then((list) => {
        if (cancelled) return;
        setFound(list.filter((s) => !knownSet.has(serverBase(s.url))));
      })
      .catch(() => {
        /* ignore offline/discovery errors */
      });
    return () => {
      cancelled = true;
    };
  }, [knownUrls]);

  if (dismissed || found.length === 0) return null;

  return (
    <div className="lan-banner" data-testid="lan-autodiscovery-banner">
      <div className="collab-mention-head">
        <strong>Server found on this network</strong>
        <button
          type="button"
          className="pnl-btn2 pnl-btn2--sm"
          aria-label="Dismiss discovered LAN servers"
          onClick={() => setDismissed(true)}
        >
          ×
        </button>
      </div>
      {found.map((s) => {
        const caps = [
          s.signRequests ? "Sign Requests" : "",
          s.resumableUploads ? "Uploads" : "",
          s.cloudClientApi ? "Cloud" : "",
        ].filter(Boolean);
        return (
          <div key={s.url} className="dlg-row-inline">
            <span className="dlg-grow">
              <strong>{s.name}</strong>{" "}
              <span className="hint">
                {s.url.replace(/^https?:\/\//, "")}
                {caps.length ? ` · ${caps.join(" · ")}` : ""}
              </span>
            </span>
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
              data-testid="lan-banner-connect"
              onClick={() => {
                onConnect(s.url);
                setDismissed(true);
              }}
            >
              Connect
            </button>
          </div>
        );
      })}
    </div>
  );
}

/**
 * One-click Invite Card with scannable QR code (pure-TS SVG), join code, and
 * universal web/desktop links. NEVER includes room passwords in links or QR.
 */
export function InviteCard({
  kind,
  server,
  code,
  inviteText,
  onCopyNote,
}: {
  kind: "huddle" | "planroom";
  server: string;
  code: string;
  inviteText?: string;
  onCopyNote?: (msg: string) => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  if (!code.trim()) return null;

  const { webUrl, appUrl } = buildCollabHandoffUrls({ kind, server, code });
  const qrCheck = validateQrInviteUrl(webUrl);
  const qr = qrCheck.ok ? encodeQrMatrix(webUrl) : null;
  const qrPath = qr ? qrToSvgPath(qr) : "";

  const copy = (label: string, text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(label);
    onCopyNote?.(`Copied ${label}.`);
    window.setTimeout(() => setCopied((cur) => (cur === label ? null : cur)), 1600);
  };

  return (
    <div className="invite-card" data-testid="collab-invite-card">
      <div className="invite-card-body">
        {qr && qrPath ? (
          <svg
            className="invite-qr"
            viewBox={`-2 -2 ${qr.size + 4} ${qr.size + 4}`}
            role="img"
            aria-label={`QR code to join ${kind === "huddle" ? "Huddle" : "Plan Room"} ${code}`}
            data-testid="collab-invite-qr"
          >
            <rect x={-2} y={-2} width={qr.size + 4} height={qr.size + 4} fill="#ffffff" />
            <path d={qrPath} fill="#111111" />
          </svg>
        ) : null}
        <div className="invite-card-meta">
          <div className="hint">{kind === "huddle" ? "Huddle Invite" : "Plan Room Invite"}</div>
          <code data-testid="collab-invite-code">{code}</code>
          <div className="pnl-btnrow pnl-btnrow--wrap">
            <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => copy("Web link", webUrl)}>
              {copied === "Web link" ? "Copied" : "Copy Web Link"}
            </button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => copy("App link", appUrl)}>
              {copied === "App link" ? "Copied" : "Copy App Link"}
            </button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => copy("Code", code)}>
              {copied === "Code" ? "Copied" : "Copy Code"}
            </button>
            {inviteText ? (
              <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => copy("Invite", inviteText)}>
                {copied === "Invite" ? "Copied" : "Copy Invite"}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
