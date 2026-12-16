//! RFC 8252 `127.0.0.1` loopback HTTP listener for Amalgative Server browser sign-in (`/login?app_redirect=...`).
//!
//! Server's `/login` page appends `#token=ams_...` in the URL fragment, which browsers never send
//! in an HTTP request. The `GET /callback` page serves a minimal inline script that reads
//! `location.hash`, clears it via `history.replaceState`, and POSTs `{ token, nonce }` to
//! `/callback/complete` on the same ephemeral `127.0.0.1:<port>` listener.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_HTTP_BYTES: usize = 32 * 1024;
static NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);

struct PendingLoopback {
    listener: TcpListener,
    nonce: String,
    cancelled: Arc<AtomicBool>,
}

static PENDING: Mutex<Option<PendingLoopback>> = Mutex::new(None);
static ACTIVE_CANCEL: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerAuthLoopbackStart {
    pub redirect_uri: String,
}

#[derive(Debug, Deserialize)]
struct CallbackCompletePayload {
    token: String,
    nonce: String,
}

fn generate_nonce() -> String {
    let seq = NONCE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut hasher = Sha256::new();
    hasher.update(seq.to_le_bytes());
    hasher.update(now.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    let addr = (&seq as *const u64) as usize;
    hasher.update(addr.to_le_bytes());
    let digest = hasher.finalize();
    digest[..16].iter().map(|b| format!("{b:02x}")).collect()
}

fn is_valid_token(raw: &str) -> bool {
    let s = raw.trim();
    s.starts_with("ams_")
        && (8..=512).contains(&s.len())
        && !s.chars().any(|c| c.is_whitespace())
}

fn cancel_active_locked() {
    if let Ok(mut pending) = PENDING.lock() {
        if let Some(prev) = pending.take() {
            prev.cancelled.store(true, Ordering::SeqCst);
        }
    }
    if let Ok(mut active) = ACTIVE_CANCEL.lock() {
        if let Some(flag) = active.take() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

/// Bind an ephemeral `127.0.0.1` loopback listener and return its `/callback` URI.
#[tauri::command]
pub fn server_auth_begin_loopback() -> Result<ServerAuthLoopbackStart, String> {
    cancel_active_locked();
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Failed to start local sign-in listener: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read local listener port: {e}"))?
        .port();
    let nonce = generate_nonce();
    let cancelled = Arc::new(AtomicBool::new(false));
    if let Ok(mut pending) = PENDING.lock() {
        *pending = Some(PendingLoopback {
            listener,
            nonce,
            cancelled,
        });
    } else {
        return Err("Local sign-in state is unavailable.".to_string());
    }
    Ok(ServerAuthLoopbackStart {
        redirect_uri: format!("http://127.0.0.1:{port}/callback"),
    })
}

/// Cancel an in-progress desktop browser sign-in wait.
#[tauri::command]
pub fn server_auth_cancel_loopback() -> Result<(), String> {
    cancel_active_locked();
    Ok(())
}

/// Wait for the browser to deliver the `ams_...` session token to the loopback listener.
#[tauri::command]
pub async fn server_auth_wait_loopback(timeout_secs: Option<u64>) -> Result<String, String> {
    let pending = {
        let mut guard = PENDING
            .lock()
            .map_err(|_| "Local sign-in state is unavailable.".to_string())?;
        guard.take()
    }
    .ok_or_else(|| "No browser sign-in attempt is active.".to_string())?;

    if let Ok(mut active) = ACTIVE_CANCEL.lock() {
        *active = Some(Arc::clone(&pending.cancelled));
    }

    let timeout = Duration::from_secs(timeout_secs.unwrap_or(300).clamp(5, 900));
    let res = tauri::async_runtime::spawn_blocking(move || run_loopback_wait(pending, timeout))
        .await
        .map_err(|e| format!("Local sign-in wait failed: {e}"))?;

    if let Ok(mut active) = ACTIVE_CANCEL.lock() {
        *active = None;
    }
    res
}

fn write_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn read_http_request(stream: &mut TcpStream) -> Option<(String, String, String)> {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    let mut header_end: Option<usize> = None;
    let mut content_len: usize = 0;

    while buf.len() < MAX_HTTP_BYTES {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if header_end.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let headers = String::from_utf8_lossy(&buf[..pos]);
                        for line in headers.lines().skip(1) {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_len = v.trim().parse::<usize>().unwrap_or(0).min(MAX_HTTP_BYTES);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if buf.len() >= end + content_len {
                        break;
                    }
                }
            }
            Err(_) => break,
        }
    }

    let end = header_end?;
    let head = String::from_utf8_lossy(&buf[..end]);
    let req_line = head.lines().next()?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let body_end = (end + content_len).min(buf.len());
    let body = String::from_utf8_lossy(&buf[end..body_end]).to_string();
    Some((method, target, body))
}

fn query_token(target: &str) -> Option<String> {
    let (_, q) = target.split_once('?')?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "token" {
                let decoded = url::form_urlencoded::parse(format!("t={v}").as_bytes())
                    .find_map(|(dk, dv)| if dk == "t" { Some(dv.into_owned()) } else { None })
                    .unwrap_or_else(|| v.to_string());
                if is_valid_token(&decoded) {
                    return Some(decoded.trim().to_string());
                }
            }
        }
    }
    None
}

fn callback_html(nonce: &str) -> String {
    format!(
        r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Amalgative Redline Sign-In</title></head>
<body style="font-family:system-ui,sans-serif;background:#18181b;color:#f4f4f5;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
<main style="max-width:420px;padding:24px;border:1px solid #3f3f46;border-radius:10px;background:#27272a;text-align:center">
<h1 style="font-size:18px;margin:0 0 8px">Amalgative Redline</h1>
<p id="msg" style="font-size:14px;color:#d4d4d8;margin:0">Completing sign-in…</p>
</main>
<script>
(async function () {{
  const msg = document.getElementById("msg");
  try {{
    const rawHash = location.hash ? location.hash.slice(1) : "";
    const params = new URLSearchParams(rawHash || location.search);
    const token = (params.get("token") || "").trim();
    if (location.hash && history.replaceState) history.replaceState(null, "", location.pathname);
    if (!token || !token.startsWith("ams_")) {{
      msg.textContent = "No session token found in callback. Copy your ams_ token and paste it into Redline.";
      return;
    }}
    const res = await fetch("/callback/complete", {{
      method: "POST",
      headers: {{ "content-type": "application/json" }},
      body: JSON.stringify({{ token, nonce: "{nonce}" }})
    }});
    if (res.ok) {{
      msg.textContent = "Signed in! You can close this tab and return to Amalgative Redline.";
    }} else {{
      msg.textContent = "Sign-in handoff was rejected. Return to Redline and paste the token manually.";
    }}
  }} catch (_err) {{
    msg.textContent = "Could not complete handoff. Return to Redline and try again.";
  }}
}})();
</script>
</body>
</html>"#
    )
}

fn run_loopback_wait(pending: PendingLoopback, timeout: Duration) -> Result<String, String> {
    let listener = pending.listener;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Failed to configure loopback listener: {e}"))?;
    let deadline = Instant::now() + timeout;

    while Instant::now() < deadline {
        if pending.cancelled.load(Ordering::SeqCst) {
            return Err("Browser sign-in cancelled.".to_string());
        }
        match listener.accept() {
            Ok((mut stream, _addr)) => {
                let Some((method, target, body)) = read_http_request(&mut stream) else {
                    continue;
                };
                let path = target.split('?').next().unwrap_or(&target);
                if path == "/favicon.ico" {
                    write_response(&mut stream, "204 No Content", "text/plain; charset=utf-8", "");
                    continue;
                }
                if method.eq_ignore_ascii_case("GET") && path == "/callback" {
                    if let Some(tok) = query_token(&target) {
                        write_response(
                            &mut stream,
                            "200 OK",
                            "text/html; charset=utf-8",
                            "<!doctype html><html><body><p>Signed in! You can close this tab and return to Amalgative Redline.</p></body></html>",
                        );
                        return Ok(tok);
                    }
                    let html = callback_html(&pending.nonce);
                    write_response(&mut stream, "200 OK", "text/html; charset=utf-8", &html);
                    continue;
                }
                if method.eq_ignore_ascii_case("POST") && path == "/callback/complete" {
                    let parsed = serde_json::from_str::<CallbackCompletePayload>(&body).ok();
                    match parsed {
                        Some(p) if p.nonce == pending.nonce && is_valid_token(&p.token) => {
                            let token = p.token.trim().to_string();
                            write_response(
                                &mut stream,
                                "200 OK",
                                "application/json; charset=utf-8",
                                "{\"ok\":true}",
                            );
                            return Ok(token);
                        }
                        _ => {
                            write_response(
                                &mut stream,
                                "400 Bad Request",
                                "application/json; charset=utf-8",
                                "{\"ok\":false}",
                            );
                            continue;
                        }
                    }
                }
                write_response(
                    &mut stream,
                    "404 Not Found",
                    "text/plain; charset=utf-8",
                    "Not Found",
                );
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(80));
            }
            Err(e) => return Err(format!("Loopback listener failed: {e}")),
        }
    }

    Err("Timed out waiting for browser sign-in.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    fn http_exchange(addr: &str, req: &str) -> String {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream.write_all(req.as_bytes()).unwrap();
        stream.flush().unwrap();
        let mut resp = String::new();
        stream.read_to_string(&mut resp).unwrap();
        resp
    }

    fn make_pending() -> (String, PendingLoopback) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let pending = PendingLoopback {
            listener,
            nonce: generate_nonce(),
            cancelled: Arc::new(AtomicBool::new(false)),
        };
        (addr, pending)
    }

    #[test]
    fn loopback_delivers_fragment_token_and_ignores_favicon_and_bad_nonce() {
        let start = server_auth_begin_loopback().unwrap();
        assert!(start.redirect_uri.starts_with("http://127.0.0.1:"));
        server_auth_cancel_loopback().unwrap();

        let (addr, pending) = make_pending();
        let expected_nonce = pending.nonce.clone();

        let worker = thread::spawn(move || run_loopback_wait(pending, Duration::from_secs(5)));

        let fav = http_exchange(&addr, "GET /favicon.ico HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        assert!(fav.starts_with("HTTP/1.1 204"));

        let page = http_exchange(&addr, "GET /callback HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        assert!(page.contains("200 OK"));
        assert!(page.contains(&expected_nonce));

        let bad_body = serde_json::json!({ "token": "ams_validtoken123", "nonce": "wrong" }).to_string();
        let bad_req = format!(
            "POST /callback/complete HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{bad_body}",
            bad_body.len()
        );
        let bad_resp = http_exchange(&addr, &bad_req);
        assert!(bad_resp.starts_with("HTTP/1.1 400"));

        let ok_body = serde_json::json!({ "token": "ams_validtoken123", "nonce": expected_nonce }).to_string();
        let ok_req = format!(
            "POST /callback/complete HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ok_body}",
            ok_body.len()
        );
        let ok_resp = http_exchange(&addr, &ok_req);
        assert!(ok_resp.starts_with("HTTP/1.1 200"));

        let token = worker.join().unwrap().unwrap();
        assert_eq!(token, "ams_validtoken123");
    }

    #[test]
    fn loopback_wait_exits_when_cancelled() {
        let (_addr, pending) = make_pending();
        let flag = Arc::clone(&pending.cancelled);
        let worker = thread::spawn(move || run_loopback_wait(pending, Duration::from_secs(5)));
        flag.store(true, Ordering::SeqCst);
        let res = worker.join().unwrap();
        assert!(res.is_err());
    }
}
