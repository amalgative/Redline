//! The outbound AI gateway (`spec_hard.md` §H1.2, §0.2).
//!
//! §0.2 is the reason this module exists at all: *"Passphrases, PKCS#12 blobs,
//! private keys, document passwords and AI API keys are Rust-side only."* Its
//! corollary is explicit — *"the AI gateway's outbound HTTP happens in Rust, not
//! the webview. A webview `fetch` with an `Authorization` header puts the key in
//! a place any injected script can read, and the AI panel renders untrusted
//! model output."*
//!
//! ⚠⚠ **So the destination is NOT a parameter.** The obvious shape for this
//! command — take a URL and headers from TypeScript and attach the key — is a
//! credential-injecting HTTP proxy reachable from the webview: any injected
//! script could post the user's key anywhere it liked, which is the exact attack
//! §0.2 describes, merely moved one layer down. Instead the provider and base
//! URL are read HERE, from the same `settings.json` the user configured, and the
//! caller supplies only a path and a body.
//!
//! ⚠ §H1.2: *"There is no official Anthropic SDK for Rust, so this is raw HTTP
//! against `POST /v1/messages` — the one case where hand-rolled HTTP is correct
//! rather than lazy."* That means no vendor SDK; it does not mean hand-rolling
//! TLS. `reqwest` with **rustls** carries the bytes, keeping §0.1's "not
//! OpenSSL — a native build dependency across three OSes for a solo developer is
//! a bad trade".

use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager};
use tokio::task::AbortHandle;

fn active_streams() -> &'static Mutex<HashMap<String, AbortHandle>> {
    static MAP: OnceLock<Mutex<HashMap<String, AbortHandle>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The six providers `settings.ai.provider` allows (§H1.2b).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    Anthropic,
    OpenAi,
    Gemini,
    Ollama,
    LmStudio,
    Custom,
}

impl Provider {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "anthropic" => Ok(Self::Anthropic),
            "openai" => Ok(Self::OpenAi),
            "gemini" => Ok(Self::Gemini),
            "ollama" => Ok(Self::Ollama),
            "lmstudio" => Ok(Self::LmStudio),
            "custom" => Ok(Self::Custom),
            other => Err(format!("Unknown AI provider: {other}")),
        }
    }

    /// The key in `secrets.json`. Mirrors `state/secretsStore` keying by provider id.
    pub fn secret_key(self) -> &'static str {
        match self {
            Self::Anthropic => "anthropic",
            Self::OpenAi => "openai",
            Self::Gemini => "gemini",
            Self::Ollama => "ollama",
            Self::LmStudio => "lmstudio",
            Self::Custom => "custom",
        }
    }

    /// ⚠ Local providers need no key (§H1.2). Demanding one is wrong advice.
    pub fn needs_key(self) -> bool {
        !matches!(self, Self::Ollama | Self::LmStudio)
    }

    /// The endpoint used when the user has configured no override.
    pub fn default_base_url(self) -> &'static str {
        match self {
            Self::Anthropic => "https://api.anthropic.com",
            Self::OpenAi => "https://api.openai.com",
            Self::Gemini => "https://generativelanguage.googleapis.com",
            Self::Ollama => "http://localhost:11434",
            Self::LmStudio => "http://localhost:1234",
            Self::Custom => "",
        }
    }
}

/// The auth headers for a provider, given its key.
///
/// ⚠ Each provider names its credential differently, and getting it wrong is a
/// 401 that looks like a bad key. `anthropic-version` is required and versioned
/// separately from the model (§H1.2a).
pub fn auth_headers(provider: Provider, key: &str) -> Vec<(&'static str, String)> {
    match provider {
        Provider::Anthropic => vec![
            ("x-api-key", key.to_string()),
            ("anthropic-version", "2023-06-01".to_string()),
        ],
        Provider::OpenAi | Provider::LmStudio | Provider::Custom => {
            // ⚠ LM Studio and a custom endpoint speak the OpenAI wire format and
            // usually ignore the header — sending it is harmless, and omitting
            // it breaks any custom endpoint that does check.
            if key.is_empty() {
                vec![]
            } else {
                vec![("authorization", format!("Bearer {key}"))]
            }
        }
        Provider::Gemini => vec![("x-goog-api-key", key.to_string())],
        // ⚠ Ollama takes no credential at all. Sending an empty bearer token
        // makes a working local setup fail for no reason.
        Provider::Ollama => vec![],
    }
}

/// Join the configured base URL and the caller's path into a destination.
///
/// ⚠⚠ **This is a security boundary, not string concatenation.** The base URL is
/// the user's own configuration; the path comes from the webview. If a path were
/// allowed to be absolute (`https://evil.example/…`) or to climb out with `..`,
/// the caller would once again choose where the key goes — the thing §0.2 exists
/// to prevent. A path must be rooted, relative, and free of anything that
/// re-hosts the request.
pub fn resolve_url(base: &str, path: &str) -> Result<String, String> {
    let base = base.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err(
            "No endpoint is configured for this AI provider. The custom provider needs a base URL \
             in Settings — it is an OpenAI-compatible endpoint of your choosing."
                .to_string(),
        );
    }
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err(format!("The configured AI endpoint is not an http(s) URL: {base}"));
    }
    if !path.starts_with('/') {
        return Err(format!("An AI request path must start with '/': {path}"));
    }
    // ⚠ `//host` is protocol-relative and re-hosts the request; `..` climbs.
    // Both are rejected outright rather than normalised, because a normaliser
    // that is subtly wrong fails open.
    if path.starts_with("//") || path.contains("..") || path.contains("://") {
        return Err(format!("An AI request path may not change the destination host: {path}"));
    }
    Ok(format!("{base}{path}"))
}

/// Never let a key reach a log, a panel or an error string.
///
/// ⚠ A `reqwest` error carries the URL and can carry a redacted-looking body.
/// This is belt-and-braces: an error that leaks the key would put it exactly
/// where §0.2 says it must never be, and the leak would look like ordinary
/// diagnostics.
fn scrub(message: String, key: &str) -> String {
    if key.is_empty() {
        return message;
    }
    message.replace(key, "«api-key»")
}

fn config_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(name))
}

fn read_json(app: &AppHandle, name: &str) -> Result<serde_json::Value, String> {
    let path = config_file(app, name)?;
    if !path.exists() {
        return Ok(serde_json::Value::Null);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("{name} is not valid JSON: {e}"))
}

/// Everything a request needs, resolved from the user's own configuration.
struct Resolved {
    provider: Provider,
    base_url: String,
    key: String,
}

/// ⚠ Reads `settings.json` and `secrets.json` HERE. The caller names neither, so
/// it cannot redirect the request or choose which credential is attached.
fn resolve(app: &AppHandle) -> Result<Resolved, String> {
    let settings = read_json(app, "settings.json")?;
    let ai = settings.get("ai");
    let provider_name = ai
        .and_then(|a| a.get("provider"))
        .and_then(|p| p.as_str())
        .unwrap_or("anthropic");
    let provider = Provider::parse(provider_name)?;

    if !ai.and_then(|a| a.get("enabled")).and_then(|e| e.as_bool()).unwrap_or(false) {
        return Err("The AI Command Center is turned off in Settings.".to_string());
    }

    let configured = ai
        .and_then(|a| a.get("baseUrl"))
        .and_then(|b| b.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let base_url = if configured.is_empty() {
        provider.default_base_url().to_string()
    } else {
        configured
    };

    let secrets = read_json(app, "secrets.json")?;
    let key = secrets
        .get(provider.secret_key())
        .and_then(|k| k.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if provider.needs_key() && key.is_empty() {
        return Err(format!(
            "No API key is configured for {provider_name}. This app ships with no key and never \
             sends one it was not given — add yours in Settings, or switch to Ollama or LM Studio, \
             which run locally and need no key."
        ));
    }

    Ok(Resolved { provider, base_url, key })
}

/// Whether a key is on disk for the configured provider.
///
/// ⚠ Returns a BOOLEAN. §0.2: *"TypeScript sends a key reference and receives a
/// status."* The panel needs to know whether it can offer to run; it does not
/// need the key, and returning it would undo the whole module.
#[tauri::command]
pub fn ai_key_present(app: AppHandle) -> Result<bool, String> {
    let settings = read_json(&app, "settings.json")?;
    let name = settings
        .get("ai")
        .and_then(|a| a.get("provider"))
        .and_then(|p| p.as_str())
        .unwrap_or("anthropic");
    let provider = Provider::parse(name)?;
    if !provider.needs_key() {
        return Ok(true);
    }
    let secrets = read_json(&app, "secrets.json")?;
    Ok(secrets
        .get(provider.secret_key())
        .and_then(|k| k.as_str())
        .map(|k| !k.trim().is_empty())
        .unwrap_or(false))
}

/// Discover available models from a local Ollama or LM Studio endpoint (`Track G4`).
/// Strictly refuses non-local cloud providers and returns no credentials.
#[tauri::command]
pub async fn ai_list_local_models(provider: String, base_url: Option<String>) -> Result<Vec<String>, String> {
    let prov = Provider::parse(&provider)?;
    if !matches!(prov, Provider::Ollama | Provider::LmStudio) {
        return Err("Local model discovery is only supported for Ollama and LM Studio.".to_string());
    }
    let clean_base = base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| prov.default_base_url())
        .trim_end_matches('/');
    let url = match prov {
        Provider::Ollama => format!("{clean_base}/api/tags"),
        Provider::LmStudio => format!("{clean_base}/v1/models"),
        _ => unreachable!(),
    };
    let resp = client()?
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Could not reach {provider} at {clean_base}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("{provider} returned HTTP {}", resp.status()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    match prov {
        Provider::Ollama => {
            if let Some(arr) = json.get("models").and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(s) = item
                        .get("name")
                        .or_else(|| item.get("model"))
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        out.push(s.to_string());
                    }
                }
            }
        }
        Provider::LmStudio => {
            if let Some(arr) = json.get("data").and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(s) = item.get("id").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
                        out.push(s.to_string());
                    }
                }
            }
        }
        _ => unreachable!(),
    }
    Ok(out)
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        // ⚠ No global timeout: §H1.2a rule 4 puts adaptive thinking on by
        // default, and a reasoning turn legitimately runs for minutes. A
        // timeout here would look exactly like the model failing.
        .build()
        .map_err(|e| e.to_string())
}

fn send(
    app: &AppHandle,
    path: &str,
    body: serde_json::Value,
) -> Result<(reqwest::RequestBuilder, String), String> {
    let Resolved { provider, base_url, key } = resolve(app)?;
    let req = request(provider, &base_url, &key, path, body)?;
    Ok((req, key))
}

/// The request itself, from an ALREADY-RESOLVED destination.
///
/// ⚠⚠ **Private, and never a command.** Split out of `send` on 2026-09-13 so the
/// ignored live test can drive the production builder without an `AppHandle`.
/// The module's invariant is that the destination is read from the user's
/// settings and is not a parameter the webview supplies — that still holds,
/// because the only production caller is `send`, which takes it from `resolve`.
fn request(
    provider: Provider,
    base_url: &str,
    key: &str,
    path: &str,
    body: serde_json::Value,
) -> Result<reqwest::RequestBuilder, String> {
    let url = resolve_url(base_url, path)?;
    let mut req = client()?.post(&url).json(&body);
    for (name, value) in auth_headers(provider, key) {
        req = req.header(name, value);
    }
    Ok(req)
}

/// One non-streaming round-trip. Returns the provider's raw JSON body.
///
/// ⚠ The body is returned VERBATIM for the TypeScript adapter to parse.
/// `providers/anthropic.ts` owns response parsing and is tested against it; a
/// second parser here would be a second source of truth that drifts silently,
/// and §H1.2b's whole cost-control argument is that adapters live in one place.
#[tauri::command]
pub async fn ai_chat(app: AppHandle, path: String, body: serde_json::Value) -> Result<String, String> {
    let (req, key) = send(&app, &path, body)?;
    let res = req.send().await.map_err(|e| scrub(e.to_string(), &key))?;
    let status = res.status();
    let text = res.text().await.map_err(|e| scrub(e.to_string(), &key))?;
    if !status.is_success() {
        // ⚠ The body is included: a provider's 4xx explains WHICH field was
        // wrong, and "request failed with 400" sends you guessing.
        return Err(scrub(
            format!("The AI provider returned {}: {}", status.as_u16(), truncate(&text, 600)),
            &key,
        ));
    }
    Ok(text)
}

/// One streamed chunk, as the webview receives it on `ai://delta`.
#[derive(Serialize, Clone)]
pub struct Delta {
    /// Correlates chunks with the call that started them — two turns can overlap.
    pub id: String,
    /// A raw SSE `data:` payload, unparsed.
    pub data: Option<String>,
    /// Set once, on the last event.
    pub done: bool,
    pub error: Option<String>,
    /// The bytes left on the wire when the connection closed MID-FRAME.
    ///
    /// ⚠⚠ **Distinct from `error`, deliberately.** An `error` is a reason the
    /// provider GAVE us and the webview rejects the turn on it; a truncation is
    /// the ABSENCE of one, and rejecting would throw away the text that did
    /// arrive. This rides on the final `done` event so the adapter can end the
    /// stream with something other than an inferred `end_turn`.
    ///
    /// ⚠ A boolean plus the offending bytes, never a count — for a truncated
    /// frame the raw text *is* the diagnosis, because it stops mid-token.
    pub truncated: Option<String>,
}

/// Split an SSE buffer into complete `data:` payloads, returning the remainder.
///
/// ⚠⚠ **A network chunk is not an SSE event.** Chunks split anywhere, including
/// mid-line and mid-JSON, so anything that treats one `bytes` chunk as one event
/// will drop or corrupt tool arguments — and `input_json_delta` fragments tool
/// input across events precisely here (§H1.2a). Events are separated by a blank
/// line; whatever follows the last blank line is incomplete and must be carried
/// over, not parsed.
pub fn drain_sse(buffer: &mut String) -> Vec<String> {
    let mut out = Vec::new();
    loop {
        // Both terminators occur in the wild; check the longer one first or
        // "\r\n\r\n" is found as "\n\n" with a stray \r left on the payload.
        let cut = match buffer.find("\r\n\r\n") {
            Some(i) => Some((i, 4)),
            None => buffer.find("\n\n").map(|i| (i, 2)),
        };
        let Some((at, width)) = cut else { break };
        let frame: String = buffer.drain(..at + width).collect();
        for line in frame.lines() {
            let line = line.trim_end_matches('\r');
            if let Some(rest) = line.strip_prefix("data:") {
                let payload = rest.trim();
                // ⚠ `[DONE]` is OpenAI's terminator, not a message. Passing it
                // on as data makes the adapter parse it as JSON and fail.
                if !payload.is_empty() && payload != "[DONE]" {
                    out.push(payload.to_string());
                }
            }
        }
    }
    out
}

/// The bytes left when the connection closed, if the stream ended MID-FRAME —
/// otherwise `None`.
///
/// ⚠⚠ **The observable the truncation defect needed, and it already existed; it
/// was being dropped on the floor.** Whatever follows the last event terminator
/// is by definition incomplete, and the flush at the end of `ai_chat_stream`
/// either recovers it (a last frame that simply lacked its trailing blank line)
/// or loses it (a frame cut mid-JSON). Those two are indistinguishable to
/// `finishStream`, which is how a shortened answer came back as `end_turn`.
///
/// ⚠⚠ **THE FALSE POSITIVE THIS IS SHAPED TO AVOID.** A tail is not a truncation
/// merely for lacking a terminator — `data: [DONE]`, a `:` keep-alive comment
/// and an `event:` line are COMPLETE lines a server may leave unterminated at a
/// clean close, and flagging them would call every ordinary turn against such a
/// server incomplete. What is reported is narrower: a `data:` payload that is
/// not complete JSON, or a line so short it is not yet a field at all.
///
/// ⚠ **Mirrored by `unrecoveredTail` in `src/engine/ai/browserHost.ts`**, for
/// the reason `drain_sse` already gives: Rust cannot run in a page. The vectors
/// are replayed verbatim there; if a case changes here, re-port it.
pub fn unrecovered_tail(rest: &str) -> Option<String> {
    if rest.trim().is_empty() {
        return None;
    }
    for raw in rest.split('\n') {
        let line = raw.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        // A comment carries no content — losing half of one loses nothing.
        if line.starts_with(':') {
            continue;
        }
        if let Some(after) = line.strip_prefix("data:") {
            let payload = after.trim();
            // ⚠ `[DONE]` is OpenAI's terminator and an empty `data:` is a
            // keep-alive. Both are complete lines; neither is a lost frame.
            if payload.is_empty() || payload == "[DONE]" {
                continue;
            }
            if serde_json::from_str::<serde_json::Value>(payload).is_ok() {
                continue;
            }
            return Some(rest.to_string());
        }
        // ⚠ Any other field line is complete iff it actually has a field
        // separator. `event: ping` does; `da` — a `data:` cut after two bytes —
        // does not, and that is row four of the measured table.
        if line.contains(':') {
            continue;
        }
        return Some(rest.to_string());
    }
    None
}

/// Close out a stream's leftover buffer: the frames still recoverable from it,
/// and the bytes that are not.
///
/// ⚠⚠ **THE ORDER IS LOAD-BEARING AND IS WHY THIS IS ONE FUNCTION RATHER THAN
/// TWO CALLS AT THE CALL SITE.** The classification must run BEFORE the flush,
/// which consumes the buffer — and nothing else at the call site depends on that
/// order, which is exactly the kind of coupling that gets "tidied" apart. Kept
/// together, it is also testable without a Tauri runtime, where none of this is
/// observable until it goes wrong in the field.
///
/// ⚠ The flush itself was MISSING. `drain_sse` carries an incomplete tail over
/// rather than parsing it — correct mid-stream, and at the END it meant the
/// buffer was simply dropped, so a provider whose last frame arrived without its
/// trailing blank line lost that frame. **The last frame is the one carrying the
/// stop reason.** The browser transport has always re-drained with a synthesised
/// terminator here; this is rule 47 — a fix applied to one path and not its twin.
pub fn finish_buffer(buffer: &mut String) -> (Vec<String>, Option<String>) {
    let tail = unrecovered_tail(buffer);
    if buffer.is_empty() {
        return (Vec::new(), tail);
    }
    if !buffer.ends_with("\n\n") {
        buffer.push_str("\n\n");
    }
    (drain_sse(buffer), tail)
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        return s.to_string();
    }
    s.chars().take(n).collect::<String>() + "…"
}

/// Stream a turn, emitting `ai://delta` events (§H1.2).
///
/// ⚠ §H1.2a rule 2: *"Stream, always. `max_tokens` above ~16k risks an HTTP
/// timeout on a non-streaming request."*
#[tauri::command]
pub async fn ai_chat_stream(
    app: AppHandle,
    id: String,
    path: String,
    body: serde_json::Value,
) -> Result<(), String> {
    let emit = |d: Delta| {
        let _ = app.emit("ai://delta", d);
    };

    let (req, key) = match send(&app, &path, body) {
        Ok(v) => v,
        Err(e) => {
            // ⚠ Reported through the SAME channel the caller is listening on.
            // A rejected promise plus a listener that never fires is how a
            // stream hangs for ever with nothing shown.
            emit(Delta { id, data: None, done: true, error: Some(e.clone()), truncated: None });
            return Err(e);
        }
    };

    let task = tokio::spawn({
        let app = app.clone();
        let id_c = id.clone();
        async move {
            pump(req, &key, id_c, move |d| {
                let _ = app.emit("ai://delta", d);
            })
            .await
        }
    });
    if let Ok(mut guard) = active_streams().lock() {
        guard.insert(id.clone(), task.abort_handle());
    }
    let joined = task.await;
    if let Ok(mut guard) = active_streams().lock() {
        guard.remove(&id);
    }
    match joined {
        Ok(res) => res,
        Err(e) if e.is_cancelled() => {
            emit(Delta {
                id,
                data: None,
                done: true,
                error: Some("Request cancelled.".to_string()),
                truncated: None,
            });
            Err("Request cancelled.".to_string())
        }
        Err(e) => {
            let msg = format!("AI stream task failed: {e}");
            emit(Delta {
                id,
                data: None,
                done: true,
                error: Some(msg.clone()),
                truncated: None,
            });
            Err(msg)
        }
    }
}

/// Abort an in-flight `ai_chat_stream` task by request id. Returns `true` if a
/// matching stream was active and aborted.
#[tauri::command]
pub fn ai_cancel_request(id: String) -> bool {
    let handle = active_streams().lock().ok().and_then(|mut g| g.remove(&id));
    if let Some(h) = handle {
        h.abort();
        true
    } else {
        false
    }
}

/// Send, and stream the response out as [`Delta`]s through `emit`.
///
/// ⚠ Split out of `ai_chat_stream` on 2026-09-13 — behaviour unchanged — so the
/// ignored live test runs THIS loop rather than a copy of it. A test of a copy
/// agrees with its author, not with the code that ships.
async fn pump(
    req: reqwest::RequestBuilder,
    key: &str,
    id: String,
    emit: impl Fn(Delta),
) -> Result<(), String> {
    use futures_util::StreamExt;

    let res = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            let msg = scrub(e.to_string(), key);
            emit(Delta { id, data: None, done: true, error: Some(msg.clone()), truncated: None });
            return Err(msg);
        }
    };

    let status = res.status();
    if !status.is_success() {
        let text = res.text().await.unwrap_or_default();
        let msg = scrub(
            format!("The AI provider returned {}: {}", status.as_u16(), truncate(&text, 600)),
            key,
        );
        emit(Delta { id, data: None, done: true, error: Some(msg.clone()), truncated: None });
        return Err(msg);
    }

    let mut stream = res.bytes_stream();
    let mut buffer = String::new();
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(bytes) => {
                // ⚠ A multi-byte character can straddle a chunk boundary, so
                // lossy decoding per chunk would corrupt it. Decoded here and
                // accumulated; the SSE framing below is what re-assembles.
                buffer.push_str(&String::from_utf8_lossy(&bytes));
                for data in drain_sse(&mut buffer) {
                    emit(Delta { id: id.clone(), data: Some(data), done: false, error: None, truncated: None });
                }
            }
            Err(e) => {
                let msg = scrub(e.to_string(), key);
                emit(Delta { id, data: None, done: true, error: Some(msg.clone()), truncated: None });
                return Err(msg);
            }
        }
    }

    /*
     * ⚠⚠ THE FINAL FLUSH, AND IT WAS MISSING ENTIRELY. `drain_sse` carries an
     * incomplete tail over rather than parsing it — correct mid-stream, and at
     * the END it meant the buffer was simply dropped. A provider whose last
     * frame arrives WITHOUT its trailing blank line therefore lost that frame,
     * and the last frame is the one carrying the stop reason. The browser
     * transport has always re-drained with a synthesised terminator here; this
     * is rule 47 again — a fix applied to one path and not to its twin.
     *
     * ⚠ Classified BEFORE the flush, which consumes the buffer.
     */
    let (last, tail) = finish_buffer(&mut buffer);
    for data in last {
        emit(Delta { id: id.clone(), data: Some(data), done: false, error: None, truncated: None });
    }
    // ⚠ `truncated` rides the DONE event, not the error field: the turn must
    // still settle with the text that did arrive, and an `error` rejects it.
    emit(Delta { id, data: None, done: true, error: None, truncated: tail });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_provider_id_parses_and_round_trips_its_secret_key() {
        for name in ["anthropic", "openai", "gemini", "ollama", "lmstudio", "custom"] {
            let p = Provider::parse(name).expect(name);
            assert_eq!(p.secret_key(), name, "{name} keys secrets.json under a different name");
        }
        assert!(Provider::parse("claude").is_err(), "an unknown provider must not resolve");
    }

    #[test]
    fn local_providers_need_no_key() {
        // §H1.2: telling a user to configure a key for Ollama is wrong advice.
        assert!(!Provider::Ollama.needs_key());
        assert!(!Provider::LmStudio.needs_key());
        assert!(Provider::Anthropic.needs_key());
        assert!(Provider::Gemini.needs_key());
    }

    #[test]
    fn each_provider_names_its_credential_correctly() {
        let a = auth_headers(Provider::Anthropic, "sk-abc");
        assert!(a.contains(&("x-api-key", "sk-abc".to_string())));
        assert!(a.contains(&("anthropic-version", "2023-06-01".to_string())));

        let o = auth_headers(Provider::OpenAi, "sk-abc");
        assert_eq!(o, vec![("authorization", "Bearer sk-abc".to_string())]);

        let g = auth_headers(Provider::Gemini, "sk-abc");
        assert_eq!(g, vec![("x-goog-api-key", "sk-abc".to_string())]);
    }

    #[test]
    fn ollama_is_sent_no_credential_at_all() {
        // An empty bearer token makes a working local setup fail for no reason.
        assert!(auth_headers(Provider::Ollama, "").is_empty());
        assert!(auth_headers(Provider::Ollama, "ignored").is_empty());
        assert!(auth_headers(Provider::LmStudio, "").is_empty());
    }

    #[test]
    fn resolve_url_joins_a_base_and_a_rooted_path() {
        assert_eq!(
            resolve_url("https://api.anthropic.com", "/v1/messages").unwrap(),
            "https://api.anthropic.com/v1/messages"
        );
        // A trailing slash on the configured base must not double up.
        assert_eq!(
            resolve_url("https://api.anthropic.com/", "/v1/messages").unwrap(),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            resolve_url("  http://localhost:11434  ", "/v1/chat/completions").unwrap(),
            "http://localhost:11434/v1/chat/completions"
        );
    }

    #[test]
    fn a_path_can_never_change_the_destination_host() {
        // ⚠ The whole point of §0.2: the caller must not be able to choose where
        // the key goes. Each of these would hand it to someone else.
        for evil in [
            "https://evil.example/v1/messages",
            "//evil.example/v1/messages",
            "/v1/../../evil",
            "/v1/messages?u=http://evil.example",
        ] {
            let r = resolve_url("https://api.anthropic.com", evil);
            assert!(r.is_err(), "{evil} was accepted: {r:?}");
        }
    }

    #[test]
    fn a_relative_path_and_a_non_http_base_are_both_refused() {
        assert!(resolve_url("https://api.anthropic.com", "v1/messages").is_err());
        assert!(resolve_url("file:///etc/passwd", "/v1/messages").is_err());
        assert!(resolve_url("", "/v1/messages").is_err());
        // The custom provider with no configured URL must say so, not guess.
        assert!(resolve_url(Provider::Custom.default_base_url(), "/v1/x").is_err());
    }

    #[test]
    fn the_key_never_survives_into_an_error_string() {
        let leaked = "connection failed for key sk-ant-secret123".to_string();
        let safe = scrub(leaked, "sk-ant-secret123");
        assert!(!safe.contains("sk-ant-secret123"), "the key leaked into an error");
        assert!(safe.contains("«api-key»"));
        // An empty key must not turn every message into replacement noise.
        assert_eq!(scrub("plain".to_string(), ""), "plain");
    }

    #[test]
    fn sse_frames_are_reassembled_across_chunk_boundaries() {
        // ⚠ The failure this prevents: a chunk split mid-JSON, which is exactly
        // where `input_json_delta` fragments a tool call's arguments.
        let mut buf = String::new();
        buf.push_str("data: {\"type\":\"content_block_de");
        assert!(drain_sse(&mut buf).is_empty(), "an incomplete frame must not be emitted");
        buf.push_str("lta\",\"i\":0}\n\ndata: {\"type\":\"done\"}\n\n");
        let out = drain_sse(&mut buf);
        assert_eq!(
            out,
            vec![
                "{\"type\":\"content_block_delta\",\"i\":0}".to_string(),
                "{\"type\":\"done\"}".to_string()
            ]
        );
        assert!(buf.is_empty(), "a fully-consumed buffer must not retain a frame");
    }

    #[test]
    fn a_partial_trailing_frame_is_carried_over_not_parsed() {
        let mut buf = String::from("data: {\"a\":1}\n\ndata: {\"b\":");
        assert_eq!(drain_sse(&mut buf), vec!["{\"a\":1}".to_string()]);
        assert_eq!(buf, "data: {\"b\":", "the incomplete tail must be kept intact");
    }

    #[test]
    fn crlf_framing_does_not_leave_a_stray_carriage_return() {
        // ⚠ Searching for "\n\n" first finds "\r\n\r\n" one byte late and leaves
        // a \r on the payload, which then fails to parse as JSON.
        //
        // ⚠⚠ **CONFIRMED AGAINST LIVE GEMINI, 2026-07-28**, and it is not a
        // theoretical case: a real `streamGenerateContent?alt=sse` response
        // measured **2 `\r\n\r\n` separators and 0 bare `\n\n`**. A framer that
        // looks for "\n\n" alone therefore finds NOTHING in a Gemini stream —
        // no frames, no text, no tool call — on a perfectly good HTTP 200. That
        // exact mistake in a throwaway probe produced a silent empty turn and
        // took a while to spot, which is the whole argument for checking the
        // longer terminator first.
        let mut buf = String::from("data: {\"a\":1}\r\n\r\n");
        assert_eq!(drain_sse(&mut buf), vec!["{\"a\":1}".to_string()]);
    }

    #[test]
    fn openai_s_done_sentinel_is_not_forwarded_as_data() {
        // Passing it on makes the adapter parse "[DONE]" as JSON and fail at the
        // very end of an otherwise successful turn.
        let mut buf = String::from("data: {\"a\":1}\n\ndata: [DONE]\n\n");
        assert_eq!(drain_sse(&mut buf), vec!["{\"a\":1}".to_string()]);
    }

    /// A realistic Anthropic transcript, delivered in awkward chunks.
    ///
    /// ⚠⚠ **This is the SEAM between the two languages.** Rust frames the bytes
    /// and TypeScript parses each payload — each half is tested on its own, and
    /// neither test would notice if Rust started emitting something the adapter
    /// cannot read. `tauriHost.test.ts` feeds these exact payloads to
    /// `applyDelta`; the two fixtures must stay in step, and the assertion below
    /// names them so a drift is visible in a diff.
    #[test]
    fn a_realistic_transcript_survives_being_chunked_anywhere() {
        let transcript = concat!(
            "event: message_start\n",
            "data: {\"type\":\"message_start\"}\n\n",
            ": keep-alive\n\n",
            "event: content_block_start\n",
            "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"t1\",\"name\":\"markup.list\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"pa\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"ge\\\":1}\"}}\n\n",
            "data: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
            "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"}}\n\n",
        );

        // ⚠ Chunked at every width from 1 upward: a boundary that falls inside a
        // multi-byte escape, inside "data:", or between \n and \n must all work.
        // One fixed chunk size proves only that one size works.
        for width in [1usize, 3, 7, 16, 64, 4096] {
            let mut buf = String::new();
            let mut got = Vec::new();
            let bytes: Vec<char> = transcript.chars().collect();
            for chunk in bytes.chunks(width) {
                buf.push_str(&chunk.iter().collect::<String>());
                got.extend(drain_sse(&mut buf));
            }
            assert!(buf.is_empty(), "width {width} left a frame behind: {buf:?}");
            assert_eq!(got.len(), 6, "width {width} produced {} payloads", got.len());
            assert!(got[0].contains("message_start"), "width {width}");
            assert!(got[1].contains("\"name\":\"markup.list\""), "width {width}");
            // The two halves of the tool input must arrive SEPARATELY and intact
            // — this is the fragment TypeScript concatenates and parses once.
            assert!(got[2].contains("{\\\"pa"), "width {width}: {}", got[2]);
            assert!(got[3].contains("ge\\\":1}"), "width {width}: {}", got[3]);
            assert!(got[5].contains("tool_use"), "width {width}");
        }
    }

    #[test]
    fn sse_comments_and_event_lines_are_ignored() {
        // Providers send `event:` lines and `:` keep-alive comments. Neither is
        // a payload, and forwarding them makes the adapter parse noise.
        let mut buf = String::from(": keep-alive\n\nevent: ping\ndata: {\"a\":1}\n\n");
        assert_eq!(drain_sse(&mut buf), vec!["{\"a\":1}".to_string()]);
    }

    // ── A stream that ends BADLY ─────────────────────────────────────────
    //
    // ⚠⚠⚠ THE DEFECT: a stream closed mid-frame loses its tail, and the turn is
    // reported as `end_turn` — a SHORTENED ANSWER PRESENTED AS A COMPLETE ONE,
    // and the only failure of that family a user cannot see. `end_turn` is
    // inferred from the ABSENCE of a stop reason; an adapter must end a stream
    // with a reason it was GIVEN.
    //
    // ⚠ These vectors are replayed verbatim by `unrecoveredTail`'s tests in
    // `src/engine/ai/browserHost.test.ts`. Two implementations of one wire
    // format is a real cost, taken because Rust cannot run in a page; replaying
    // the vectors is what stops them drifting apart silently.

    #[test]
    fn an_empty_tail_is_not_a_truncation() {
        assert_eq!(unrecovered_tail(""), None);
        assert_eq!(unrecovered_tail("\n"), None);
    }

    #[test]
    fn a_complete_data_line_missing_only_its_blank_line_is_recoverable() {
        // The flush recovers this one, so it is not a lost frame.
        assert_eq!(unrecovered_tail("data: {\"a\":1}"), None);
        assert_eq!(unrecovered_tail("data: {\"a\":1}\r"), None);
    }

    #[test]
    fn a_payload_cut_mid_json_is_a_truncation() {
        let tail = "data: {\"a\":";
        assert_eq!(unrecovered_tail(tail), Some(tail.to_string()));
    }

    #[test]
    fn a_line_too_short_to_be_a_field_is_a_truncation() {
        // Two bytes of a `data:` that never finished arriving.
        assert_eq!(unrecovered_tail("da"), Some("da".to_string()));
        assert_eq!(unrecovered_tail("data"), Some("data".to_string()));
    }

    #[test]
    fn complete_lines_left_unterminated_are_not_truncations() {
        // ⚠⚠ THE FALSE-POSITIVE CONTROL, and it is why this check is narrow.
        // "The tail lacks a terminator" would match every one of these, and each
        // is a COMPLETE line a server may leave unterminated at a clean close.
        // Firing on them reports every ordinary turn against such a server as an
        // incomplete answer — a pattern that matches too much, which is
        // indistinguishable from a true positive from inside the tool.
        assert_eq!(unrecovered_tail("data: [DONE]"), None);
        assert_eq!(unrecovered_tail(": keep-alive"), None);
        assert_eq!(unrecovered_tail("event: ping"), None);
        assert_eq!(unrecovered_tail("data:"), None);
    }

    #[test]
    fn one_broken_line_among_sound_ones_reports_the_whole_tail() {
        let tail = "event: ping\ndata: {\"a\":1}\ndata: {\"b\"";
        assert_eq!(unrecovered_tail(tail), Some(tail.to_string()));
    }

    #[test]
    fn finish_buffer_recovers_a_final_frame_that_lacks_its_blank_line() {
        // ⚠⚠ THIS WAS LOST ENTIRELY ON THE DESKTOP PATH: the loop dropped the
        // buffer, and the last frame is the one carrying the stop reason. The
        // browser transport has always recovered it.
        let mut buf = String::from("data: {\"a\":1}");
        let (frames, tail) = finish_buffer(&mut buf);
        assert_eq!(frames, vec!["{\"a\":1}".to_string()]);
        assert_eq!(tail, None, "a recovered frame is not a truncation");
    }

    #[test]
    fn finish_buffer_classifies_before_it_flushes() {
        // ⚠ The order is load-bearing: the flush CONSUMES the buffer, so a
        // classification done afterwards sees an empty string and reports every
        // truncated stream as clean.
        let mut buf = String::from("data: {\"a\":");
        let (_frames, tail) = finish_buffer(&mut buf);
        assert_eq!(tail, Some("data: {\"a\":".to_string()));
    }

    #[test]
    fn finish_buffer_on_an_empty_buffer_reports_nothing() {
        let mut buf = String::new();
        let (frames, tail) = finish_buffer(&mut buf);
        assert!(frames.is_empty());
        assert_eq!(tail, None);
    }

    /**
     * ⚠⚠⚠ THE REAL ONE — the desktop transport against a live OpenAI-compatible
     * server (LM Studio by default), through the PRODUCTION `request` and `pump`.
     *
     * Written 2026-09-13. Before it, the Rust path had met a live model once, in a
     * packaged Linux build (`HANDOFF.md` 2026-09-01, item F), and never on macOS or
     * Windows. What it cannot see: `resolve` (reading `settings.json` needs an
     * `AppHandle`) and `app.emit` — the deltas are collected here instead.
     *
     * `#[ignore]`d: it needs a running server and a loaded model.
     *
     * ```bash
     * cargo test live_local_model -- --ignored --nocapture
     * ```
     * `REDLINE_AI_BASE` (default `http://localhost:1234`), `REDLINE_AI_MODEL`
     * (default `qwen2.5-3b-instruct`).
     */
    #[test]
    #[ignore = "needs a running LM Studio / OpenAI-compatible server with a model loaded"]
    fn live_local_model_streams_through_the_production_pump() {
        use std::sync::Mutex;
        let base = std::env::var("REDLINE_AI_BASE").unwrap_or_else(|_| "http://localhost:1234".to_string());
        let model = std::env::var("REDLINE_AI_MODEL").unwrap_or_else(|_| "qwen2.5-3b-instruct".to_string());
        let body = serde_json::json!({
            "model": model,
            "stream": true,
            "stream_options": { "include_usage": true },
            "max_tokens": 64,
            "messages": [{ "role": "user", "content": "Reply with exactly the word: pineapple" }],
        });
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();

        let deltas: Mutex<Vec<Delta>> = Mutex::new(Vec::new());
        let req = request(Provider::LmStudio, &base, "", "/v1/chat/completions", body).expect("request builds");
        let outcome = rt.block_on(pump(req, "", "live-1".to_string(), |d| deltas.lock().unwrap().push(d)));
        let deltas = deltas.into_inner().unwrap();
        eprintln!("{base}: {} deltas, outcome {outcome:?}", deltas.len());
        outcome.unwrap_or_else(|e| panic!("{base}: {e}"));

        // SIZE FIRST — every check below is vacuous over an empty stream.
        let data: Vec<&str> = deltas.iter().filter_map(|d| d.data.as_deref()).collect();
        assert!(data.len() > 2, "only {} data frames arrived", data.len());
        let last = deltas.last().unwrap();
        assert!(last.done && last.error.is_none(), "the stream did not end with a clean done event");
        assert_eq!(last.truncated, None, "a clean server close was reported as a truncation");
        assert_eq!(deltas.iter().filter(|d| d.done).count(), 1, "done must fire exactly once");
        assert!(!data.contains(&"[DONE]"), "OpenAI's [DONE] sentinel was forwarded as data");

        let mut text = String::new();
        let mut finish = None;
        for frame in &data {
            let v: serde_json::Value = serde_json::from_str(frame).unwrap_or_else(|e| panic!("frame is not JSON ({e}): {frame}"));
            if let Some(c) = v.pointer("/choices/0/delta/content").and_then(|c| c.as_str()) {
                text.push_str(c);
            }
            if let Some(f) = v.pointer("/choices/0/finish_reason").and_then(|f| f.as_str()) {
                finish = Some(f.to_string());
            }
        }
        eprintln!("text: {text:?}, finish_reason: {finish:?}");
        assert!(text.to_lowercase().contains("pineapple"), "the model's text did not survive reassembly: {text:?}");
        assert_eq!(finish.as_deref(), Some("stop"), "no stop reason reached the caller");

        // ⚠ The negative control: an unreachable server must end in ONE done event
        // carrying the error — never silence, which is how a stream hangs for ever.
        let dead: Mutex<Vec<Delta>> = Mutex::new(Vec::new());
        let req = request(Provider::LmStudio, "http://127.0.0.1:1", "", "/v1/chat/completions", serde_json::json!({})).unwrap();
        let r = rt.block_on(pump(req, "", "live-2".to_string(), |d| dead.lock().unwrap().push(d)));
        let dead = dead.into_inner().unwrap();
        assert!(r.is_err(), "an unreachable server reported success");
        assert_eq!(dead.len(), 1, "an unreachable server must produce exactly one delta");
        assert!(dead[0].done && dead[0].error.is_some(), "…and it must be done WITH an error");
    }

    #[test]
    fn ai_cancel_request_handles_unknown_and_active_handles() {
        assert!(!ai_cancel_request("does-not-exist-test-id".to_string()));
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        rt.block_on(async {
            let handle = tokio::spawn(async {
                std::future::pending::<()>().await;
            });
            let id = "cancel-unit-test-1".to_string();
            active_streams().lock().unwrap().insert(id.clone(), handle.abort_handle());
            assert!(ai_cancel_request(id.clone()));
            assert!(!ai_cancel_request(id));
            let res = handle.await;
            assert!(res.is_err() && res.unwrap_err().is_cancelled());
        });
    }
}
