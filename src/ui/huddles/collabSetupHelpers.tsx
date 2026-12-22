import { useState } from "react";
import { discoverLanServers, type DiscoveredLanServer } from "../../ipc/commands";
import { serverBase } from "../../ipc/huddleClient";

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
}: {
  knownUrls?: readonly string[];
  onPick: (url: string) => void;
  compact?: boolean;
}) {
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<DiscoveredLanServer[] | null>(null);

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
