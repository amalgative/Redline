import { useState } from "react";
import { newId } from "../engine/scene/markup";
import { useSettingsStore } from "../state/settingsStore";
import { CLOUD_PROVIDER_LABELS, type CloudConnectionConfig, type CloudProviderKind, type CloudSecret } from "../engine/cloud/types";
import { getCloudSecret, setCloudSecret, testCloudConnection } from "../engine/cloud/registry";
import { useModalEscape } from "./useModalEscape";

interface Props {
  open: boolean;
  onClose: () => void;
  onSelectConnection?: (connId: string) => void;
}

const KINDS: CloudProviderKind[] = ["webdav", "s3", "gdrive", "onedrive", "dropbox", "box", "procore", "acc", "projectwise"];

export function CloudConnectionsDialog({ open, onClose, onSelectConnection }: Props) {
  useModalEscape(open, onClose);
  const connections = useSettingsStore((s) => s.settings.cloudConnections);
  const update = useSettingsStore((s) => s.update);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<CloudProviderKind>("webdav");
  const [baseUrl, setBaseUrl] = useState("");
  const [bucket, setBucket] = useState("");
  const [region, setRegion] = useState("us-east-1");
  const [rootPath, setRootPath] = useState("");
  const [username, setUsername] = useState("");
  const [projectId, setProjectId] = useState("");
  const [corsRelayUrl, setCorsRelayUrl] = useState("");

  // Session-only secrets (never written to settings.json)
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [persistSession, setPersistSession] = useState(true);
  const [testResult, setTestResult] = useState<{ ok: boolean; detail: string } | null>(null);
  const [testing, setTesting] = useState(false);

  if (!open) return null;

  const loadForEdit = (c: CloudConnectionConfig) => {
    setEditingId(c.id);
    setName(c.name);
    setKind(c.kind);
    setBaseUrl(c.baseUrl ?? "");
    setBucket(c.bucket ?? "");
    setRegion(c.region ?? "us-east-1");
    setRootPath(c.rootPath ?? "");
    setUsername(c.username ?? "");
    setProjectId(c.projectId ?? "");
    setCorsRelayUrl(c.corsRelayUrl ?? "");
    const sec = getCloudSecret(c.id);
    setToken(sec?.token ?? "");
    setPassword(sec?.password ?? "");
    setAccessKeyId(sec?.accessKeyId ?? "");
    setSecretAccessKey(sec?.secretAccessKey ?? "");
    setTestResult(null);
  };

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setKind("webdav");
    setBaseUrl("");
    setBucket("");
    setRegion("us-east-1");
    setRootPath("");
    setUsername("");
    setProjectId("");
    setCorsRelayUrl("");
    setToken("");
    setPassword("");
    setAccessKeyId("");
    setSecretAccessKey("");
    setTestResult(null);
  };

  const buildDraft = (): { config: CloudConnectionConfig; secret: CloudSecret } => {
    const id = editingId ?? newId();
    const config: CloudConnectionConfig = {
      id,
      name: name.trim() || CLOUD_PROVIDER_LABELS[kind],
      kind,
      ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      ...(bucket.trim() ? { bucket: bucket.trim() } : {}),
      ...(region.trim() ? { region: region.trim() } : {}),
      ...(rootPath.trim() ? { rootPath: rootPath.trim() } : {}),
      ...(username.trim() ? { username: username.trim() } : {}),
      ...(projectId.trim() ? { projectId: projectId.trim() } : {}),
      ...(corsRelayUrl.trim() ? { corsRelayUrl: corsRelayUrl.trim() } : {}),
    };
    const secret: CloudSecret = {
      ...(token.trim() ? { token: token.trim() } : {}),
      ...(password ? { password } : {}),
      ...(accessKeyId.trim() ? { accessKeyId: accessKeyId.trim() } : {}),
      ...(secretAccessKey ? { secretAccessKey } : {}),
    };
    return { config, secret };
  };

  const saveConnection = () => {
    const { config, secret } = buildDraft();
    update((s) => {
      const existing = s.cloudConnections.some((c) => c.id === config.id);
      return {
        ...s,
        cloudConnections: existing
          ? s.cloudConnections.map((c) => (c.id === config.id ? config : c))
          : [...s.cloudConnections, config],
      };
    });
    const hasAnySecret = Object.keys(secret).length > 0;
    setCloudSecret(config.id, hasAnySecret ? secret : null, persistSession);
    onSelectConnection?.(config.id);
    resetForm();
  };

  const removeConnection = (id: string) => {
    setCloudSecret(id, null, true);
    update((s) => ({
      ...s,
      cloudConnections: s.cloudConnections.filter((c) => c.id !== id),
    }));
    if (editingId === id) resetForm();
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    const { config, secret } = buildDraft();
    const res = await testCloudConnection(config, secret);
    setTesting(false);
    setTestResult(res);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Cloud Storage & CDE Connections"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>Cloud Storage & CDE Connections</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            Connect WebDAV/Nextcloud, S3-compatible buckets (AWS, Cloudflare R2, MinIO, B2), Google Drive, OneDrive/SharePoint, Dropbox, Box, Procore, Autodesk ACC, or ProjectWise (WSG / iTwin).
            Tokens and passwords stay in this session only and are never saved in <code>settings.json</code>.
          </p>

          {connections.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <div className="pnl-subhead"><span>Configured Connections ({connections.length})</span></div>
              <ul className="pnl-list">
                {connections.map((c) => (
                  <li key={c.id} className="huddle-row">
                    <span title={c.baseUrl || c.bucket || c.kind}>
                      <strong>{c.name}</strong> · {CLOUD_PROVIDER_LABELS[c.kind]}
                    </span>
                    <span className="pnl-btnrow">
                      {onSelectConnection && (
                        <button
                          type="button"
                          className="pnl-btn pnl-btn--sm"
                          onClick={() => {
                            onSelectConnection(c.id);
                            onClose();
                          }}
                        >
                          Browse
                        </button>
                      )}
                      <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => loadForEdit(c)}>
                        Edit
                      </button>
                      <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => removeConnection(c.id)}>
                        Remove
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="pnl-subhead">
            <span>{editingId ? "Edit Connection" : "New Connection"}</span>
          </div>
          <label className="frow">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Project Drawings" />
          </label>
          <label className="frow">
            <span>Provider</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as CloudProviderKind)}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {CLOUD_PROVIDER_LABELS[k]}
                </option>
              ))}
            </select>
          </label>

          {(kind === "webdav" || kind === "s3" || kind === "onedrive" || kind === "box" || kind === "procore" || kind === "acc" || kind === "projectwise") && (
            <label className="frow">
              <span>{kind === "s3" ? "Endpoint URL" : "Base URL"}</span>
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={
                  kind === "webdav"
                    ? "https://cloud.example.com/remote.php/dav/files/user"
                    : kind === "s3"
                      ? "https://s3.amazonaws.com"
                      : kind === "onedrive"
                        ? "Optional SharePoint drive base URL"
                        : kind === "box"
                          ? "Optional Box API base URL (https://api.box.com/2.0)"
                          : kind === "procore"
                            ? "https://api.procore.com"
                            : kind === "projectwise"
                              ? "https://pw.example.com/ws/v2.8 or https://api.bentley.com/storage"
                              : "https://developer.api.autodesk.com"
                }
              />
            </label>
          )}

          {kind === "s3" && (
            <>
              <label className="frow">
                <span>Bucket</span>
                <input value={bucket} onChange={(e) => setBucket(e.target.value)} placeholder="my-drawings-bucket" />
              </label>
              <label className="frow">
                <span>Region</span>
                <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="us-east-1" />
              </label>
              <label className="frow">
                <span>Access Key ID (session)</span>
                <input value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} />
              </label>
              <label className="frow">
                <span>Secret Access Key (session)</span>
                <input type="password" value={secretAccessKey} onChange={(e) => setSecretAccessKey(e.target.value)} />
              </label>
            </>
          )}

          {(kind === "webdav" || kind === "projectwise") && (
            <>
              <label className="frow">
                <span>{kind === "projectwise" ? "Username (WSG optional)" : "Username"}</span>
                <input value={username} onChange={(e) => setUsername(e.target.value)} />
              </label>
              <label className="frow">
                <span>{kind === "projectwise" ? "Password (WSG optional, session)" : "Password / App Password (session)"}</span>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
            </>
          )}

          {(kind === "procore" || kind === "acc" || kind === "projectwise") && (
            <label className="frow">
              <span>{kind === "projectwise" ? "Datasource / iTwin Project ID" : "Project ID"}</span>
              <input value={projectId} onChange={(e) => setProjectId(e.target.value)} placeholder="Project identifier" />
            </label>
          )}

          {(kind === "gdrive" || kind === "onedrive" || kind === "dropbox" || kind === "box" || kind === "procore" || kind === "acc" || kind === "projectwise" || kind === "webdav") && (
            <label className="frow">
              <span>{kind === "webdav" || kind === "projectwise" ? "Bearer Token (optional, session)" : "OAuth Bearer Token (session)"}</span>
              <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste OAuth access token" />
            </label>
          )}

          <label className="frow">
            <span>Root path / folder ID (optional)</span>
            <input value={rootPath} onChange={(e) => setRootPath(e.target.value)} placeholder="/" />
          </label>
          <label className="frow">
            <span>CORS Relay URL (optional, web)</span>
            <input
              value={corsRelayUrl}
              onChange={(e) => setCorsRelayUrl(e.target.value)}
              placeholder="https://relay.example.com"
            />
          </label>
          <label className="frow">
            <span>Keep credentials in tab sessionStorage</span>
            <input type="checkbox" checked={persistSession} onChange={(e) => setPersistSession(e.target.checked)} />
          </label>

          <div className="pnl-toolbar" style={{ marginTop: 8 }}>
            <button type="button" className="tool" disabled={testing} onClick={() => void runTest()}>
              {testing ? "Testing…" : "Test Connection"}
            </button>
            <button type="button" className="btn" onClick={saveConnection}>
              {editingId ? "Update Connection" : "Save Connection"}
            </button>
            {editingId && (
              <button type="button" className="tool" onClick={resetForm}>
                Cancel Edit
              </button>
            )}
          </div>
          {testResult && (
            <p className={`pnl-note${testResult.ok ? "" : " pnl-note--warn"}`} style={{ marginTop: 6 }}>
              {testResult.detail}
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
