import { useEffect, useState } from "react";
import { type AiConfig } from "../../engine/settings/schema";
import { SECRETS_UNAVAILABLE_IN_BROWSER, aiListLocalModels, hasTauri } from "../../ipc/commands";
import { probeLocalModels } from "../../engine/ai/localModelHealth";
import { useSecretsStore } from "../../state/secretsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { Select } from "../common/Select";

/** AI provider configuration and write-only local API key management (§H1.6 gate 5). */
export function AiSettingsTab({ open }: { open: boolean }) {
  const ai = useSettingsStore((s) => s.settings.ai);
  const update = useSettingsStore((s) => s.update);
  const setAi = (p: Partial<AiConfig>) => update((s) => ({ ...s, ai: { ...s.ai, ...p } }));

  const keyedProviders = useSecretsStore((s) => s.present);
  const secretsLoaded = useSecretsStore((s) => s.loaded);
  const setKey = useSecretsStore((s) => s.setKey);
  const clearKey = useSecretsStore((s) => s.clearKey);
  const [keyDraft, setKeyDraft] = useState("");
  const [keyStatus, setKeyStatus] = useState<string | null>(null);
  const [localModels, setLocalModels] = useState<string[]>([]);
  const [localProbeMsg, setLocalProbeMsg] = useState<string | null>(null);
  const [localProbing, setLocalProbing] = useState(false);
  const hasSavedKey = secretsLoaded && keyedProviders.includes(ai.provider);

  useEffect(() => {
    if (open) {
      setKeyDraft("");
      setKeyStatus(null);
    }
  }, [open]);

  return (
    <section>
      <label className="frow"><span>Enable AI assistant</span>
        <input type="checkbox" checked={ai.enabled} onChange={(e) => setAi({ enabled: e.target.checked })} /></label>
      <label className="frow"><span>Provider</span>
        <Select<AiConfig["provider"]> value={ai.provider} ariaLabel="AI provider"
          onChange={(v) => setAi({ provider: v })}
          options={[
            { value: "anthropic", label: "Anthropic (Claude)" },
            { value: "openai", label: "OpenAI" },
            { value: "gemini", label: "Google Gemini" },
            { value: "ollama", label: "Ollama (local)" },
            { value: "lmstudio", label: "LM Studio (local)" },
            { value: "custom", label: "Custom" },
          ]} /></label>
      <label className="frow"><span>Model</span>
        <input type="text" value={ai.model} onChange={(e) => setAi({ model: e.target.value })} placeholder="e.g. claude-sonnet-5" /></label>
      <label className="frow"><span>Base URL</span>
        <input type="text" value={ai.baseUrl} onChange={(e) => setAi({ baseUrl: e.target.value })} placeholder="local/custom endpoints, e.g. http://localhost:11434" /></label>
      {(ai.provider === "ollama" || ai.provider === "lmstudio") && (
        <div className="frow">
          <span className="hint">{localProbeMsg ?? "Detect models running locally"}</span>
          <span className="btn-row">
            <button
              type="button"
              className="tool"
              data-testid="ai-detect-local-models"
              disabled={localProbing}
              onClick={() => {
                const prov = ai.provider as "ollama" | "lmstudio";
                const base = ai.baseUrl.trim() || (prov === "ollama" ? "http://localhost:11434" : "http://localhost:1234");
                setLocalProbing(true);
                setLocalProbeMsg(null);
                const task = hasTauri()
                  ? aiListLocalModels(prov, base).then((models) => ({ ok: true as const, models, error: undefined }))
                  : probeLocalModels(prov, base);
                void task
                  .then((res) => {
                    if (res.ok) {
                      setLocalModels(res.models);
                      setLocalProbeMsg(res.models.length ? `Found ${res.models.length} model(s).` : "Server reachable — 0 models loaded.");
                      if (!ai.model && res.models[0]) setAi({ model: res.models[0] });
                    } else {
                      setLocalModels([]);
                      setLocalProbeMsg(res.error ?? "Local server unreachable.");
                    }
                  })
                  .catch((e) => setLocalProbeMsg(e instanceof Error ? e.message : String(e)))
                  .finally(() => setLocalProbing(false));
              }}
            >
              {localProbing ? "Probing…" : "Detect Local Models"}
            </button>
          </span>
        </div>
      )}
      {localModels.length > 0 && (ai.provider === "ollama" || ai.provider === "lmstudio") && (
        <label className="frow">
          <span>Detected models</span>
          <Select<string>
            value={localModels.includes(ai.model) ? ai.model : localModels[0]!}
            ariaLabel="Detected local models"
            onChange={(m) => setAi({ model: m })}
            options={localModels.map((m) => ({ value: m, label: m }))}
          />
        </label>
      )}
      <label className="frow"><span>API key</span>
        <input
          type="password"
          value={keyDraft}
          onChange={(e) => { setKeyDraft(e.target.value); setKeyStatus(null); }}
          disabled={!hasTauri()}
          placeholder={
            !hasTauri()
              ? "(desktop app only)"
              : ai.provider === "ollama" || ai.provider === "lmstudio"
                ? "(not required for local)"
                : hasSavedKey
                  ? "a key is saved — type a new one to replace it"
                  : "sk-…"
          }
        /></label>
      <div className="frow">
        <span className="hint">
          {keyStatus
            ?? (!secretsLoaded
              ? "Checking…"
              : hasSavedKey
                ? "A key is saved for this provider."
                : "No key saved for this provider.")}
        </span>
        <span className="btn-row">
          <button
            type="button"
            className="tool"
            disabled={!hasTauri() || !keyDraft.trim()}
            onClick={() => {
              void setKey(ai.provider, keyDraft)
                .then(() => { setKeyDraft(""); setKeyStatus("Key saved."); })
                .catch((e) => setKeyStatus(e instanceof Error ? e.message : String(e)));
            }}
          >Save key</button>
          <button
            type="button"
            className="tool"
            disabled={!hasTauri() || !hasSavedKey}
            onClick={() => {
              void clearKey(ai.provider)
                .then(() => { setKeyDraft(""); setKeyStatus("Key removed."); })
                .catch((e) => setKeyStatus(e instanceof Error ? e.message : String(e)));
            }}
          >Remove key</button>
        </span>
      </div>
      <p className="hint">
        {hasTauri()
          ? "Keys save immediately to local storage and are excluded from exported settings."
          : SECRETS_UNAVAILABLE_IN_BROWSER}
      </p>
    </section>
  );
}

/** Local MCP server bridge configuration. */
export function McpSettingsTab() {
  const ai = useSettingsStore((s) => s.settings.ai);
  const update = useSettingsStore((s) => s.update);
  const setAi = (p: Partial<AiConfig>) => update((s) => ({ ...s, ai: { ...s.ai, ...p } }));

  return (
    <section>
      <h4>MCP bridge</h4>
      <label className="frow"><span>Connect to MCP server</span>
        <input
          type="checkbox"
          checked={ai.mcpBridge.enabled}
          onChange={(e) => setAi({ mcpBridge: { ...ai.mcpBridge, enabled: e.target.checked } })}
        /></label>
      <label className="frow"><span>MCP server URL</span>
        <input
          type="text"
          value={ai.mcpBridge.url}
          onChange={(e) => setAi({ mcpBridge: { ...ai.mcpBridge, url: e.target.value } })}
          placeholder="ws://127.0.0.1:8787"
        /></label>
      <p className="hint">
        Lets a local MCP client in <code>mcp-server/</code> invoke conductor tools. Local only.
      </p>
    </section>
  );
}
