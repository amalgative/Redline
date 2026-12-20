use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PopoutMeta {
    pub name: String,
    pub path: Option<String>,
    pub amed_path: Option<String>,
    pub current_page: usize,
    pub markups_raw: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PopoutTransfer {
    pub meta: PopoutMeta,
    pub pdf_base64: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PopoutBounds {
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
}

/// Sanitize persisted pop-out window bounds to safe minimum dimensions.
pub fn clamp_popout_bounds(bounds: Option<PopoutBounds>) -> (f64, f64, Option<(f64, f64)>) {
    let Some(b) = bounds else {
        return (1200.0, 820.0, None);
    };
    let w = b
        .width
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v.max(640.0).min(7680.0))
        .unwrap_or(1200.0);
    let h = b
        .height
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v.max(480.0).min(4320.0))
        .unwrap_or(820.0);
    let pos = match (b.x, b.y) {
        (Some(x), Some(y)) if x.is_finite() && y.is_finite() => Some((x, y)),
        _ => None,
    };
    (w, h, pos)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PopoutWindowInfo {
    pub label: String,
    pub title: String,
}

#[derive(Default)]
pub struct PopoutState {
    next_id: u64,
    pending_init: HashMap<String, PopoutTransfer>,
    pending_reattach: HashMap<String, PopoutTransfer>,
}

impl PopoutState {
    pub fn queue_popout(&mut self, transfer: PopoutTransfer) -> String {
        self.next_id += 1;
        let label = format!("popout-{}", self.next_id);
        self.pending_init.insert(label.clone(), transfer);
        label
    }

    pub fn take_popout(&mut self, label: &str) -> Option<PopoutTransfer> {
        self.pending_init.remove(label)
    }

    pub fn queue_reattach(&mut self, transfer: PopoutTransfer) -> String {
        self.next_id += 1;
        let token = format!("reattach-{}", self.next_id);
        self.pending_reattach.insert(token.clone(), transfer);
        token
    }

    pub fn take_reattach(&mut self, token: &str) -> Option<PopoutTransfer> {
        self.pending_reattach.remove(token)
    }
}

#[derive(Default)]
pub struct PopoutStore(pub Mutex<PopoutState>);

/// Whether a window label belongs to a detached document window.
pub fn is_popout_label(label: &str) -> bool {
    label.starts_with("popout-") && label.len() > 7
}

/// Whether a window label may be focused via IPC (excludes third-party windows like docusign-signing).
pub fn is_focusable_label(label: &str) -> bool {
    label == "main" || is_popout_label(label)
}

fn validate_pdf_base64(pdf_base64: &str) -> Result<(), String> {
    if pdf_base64.trim().is_empty() {
        return Err("PDF payload is empty".into());
    }
    base64::engine::general_purpose::STANDARD
        .decode(pdf_base64.as_bytes())
        .map(|_| ())
        .map_err(|e| format!("Invalid base64 PDF payload: {e}"))
}

#[tauri::command]
pub fn window_open_popout(
    app: AppHandle,
    meta: PopoutMeta,
    pdf_base64: String,
    bounds: Option<PopoutBounds>,
) -> Result<String, String> {
    validate_pdf_base64(&pdf_base64)?;
    let title = format!("{} — Amalgative Redline", meta.name);
    let label = {
        let store = app.state::<PopoutStore>();
        let mut st = store.0.lock().map_err(|e| e.to_string())?;
        st.queue_popout(PopoutTransfer { meta, pdf_base64 })
    };
    let (width, height, pos) = clamp_popout_bounds(bounds);
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title(&title)
        .inner_size(width, height)
        .min_inner_size(640.0, 480.0)
        .on_web_resource_request(|_req, resp| {
            resp.headers_mut().insert(
                tauri::http::header::CACHE_CONTROL,
                tauri::http::HeaderValue::from_static("no-store"),
            );
        });
    if let Some((x, y)) = pos {
        builder = builder.position(x, y);
    }
    let build = builder.build();
    if let Err(err) = build {
        if let Ok(mut st) = app.state::<PopoutStore>().0.lock() {
            st.take_popout(&label);
        }
        return Err(err.to_string());
    }
    Ok(label)
}

#[tauri::command]
pub fn window_take_popout_init(window: WebviewWindow) -> Result<Option<PopoutTransfer>, String> {
    let store = window.app_handle().state::<PopoutStore>();
    let mut st = store.0.lock().map_err(|e| e.to_string())?;
    Ok(st.take_popout(window.label()))
}

#[tauri::command]
pub fn window_close_popout(window: WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        return Err("Main window must exit through license_quit".into());
    }
    if let Ok(mut st) = window.app_handle().state::<PopoutStore>().0.lock() {
        st.take_popout(window.label());
    }
    window.destroy().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_set_title(window: WebviewWindow, title: String) -> Result<(), String> {
    window.set_title(&title).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn window_reattach_to_main(
    app: AppHandle,
    window: WebviewWindow,
    meta: PopoutMeta,
    pdf_base64: String,
) -> Result<(), String> {
    if window.label() == "main" {
        return Err("Cannot reattach from the main window".into());
    }
    let main_win = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window is not open".to_string())?;
    validate_pdf_base64(&pdf_base64)?;
    let token = {
        let store = app.state::<PopoutStore>();
        let mut st = store.0.lock().map_err(|e| e.to_string())?;
        st.queue_reattach(PopoutTransfer { meta, pdf_base64 })
    };
    if let Err(err) = app.emit_to("main", "popout:reattach", &token) {
        if let Ok(mut st) = app.state::<PopoutStore>().0.lock() {
            st.take_reattach(&token);
        }
        return Err(err.to_string());
    }
    let _ = main_win.unminimize();
    let _ = main_win.set_focus();
    Ok(())
}

#[tauri::command]
pub fn window_take_reattach(
    app: AppHandle,
    token: String,
) -> Result<Option<PopoutTransfer>, String> {
    let store = app.state::<PopoutStore>();
    let mut st = store.0.lock().map_err(|e| e.to_string())?;
    Ok(st.take_reattach(&token))
}

#[tauri::command]
pub fn window_list_popouts(app: AppHandle) -> Vec<PopoutWindowInfo> {
    let mut out: Vec<PopoutWindowInfo> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| is_popout_label(label))
        .map(|(label, w)| PopoutWindowInfo {
            label,
            title: w.title().unwrap_or_default(),
        })
        .collect();
    out.sort_by(|a, b| a.label.cmp(&b.label));
    out
}

#[tauri::command]
pub fn window_get_bounds(window: WebviewWindow) -> Result<PopoutBounds, String> {
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let pos = window.outer_position().ok();
    Ok(PopoutBounds {
        x: pos.map(|p| p.x as f64 / scale),
        y: pos.map(|p| p.y as f64 / scale),
        width: Some(size.width as f64 / scale),
        height: Some(size.height as f64 / scale),
    })
}

#[tauri::command]
pub fn window_focus(app: AppHandle, label: String) -> Result<(), String> {
    if !is_focusable_label(&label) {
        return Err(format!("Window `{label}` is not focusable"));
    }
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("Window `{label}` is not open"))?;
    let _ = win.unminimize();
    win.set_focus().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_transfer(name: &str) -> PopoutTransfer {
        PopoutTransfer {
            meta: PopoutMeta {
                name: name.to_string(),
                path: Some("/docs/plan.pdf".to_string()),
                amed_path: Some("/docs/plan.amed".to_string()),
                current_page: 2,
                markups_raw: Some("{}".to_string()),
            },
            pdf_base64: "JVBERi0xLjQK".to_string(),
        }
    }

    #[test]
    fn label_predicates_isolate_signing_and_main() {
        assert!(is_popout_label("popout-1"));
        assert!(!is_popout_label("popout-"));
        assert!(!is_popout_label("main"));
        assert!(!is_popout_label("docusign-signing"));

        assert!(is_focusable_label("main"));
        assert!(is_focusable_label("popout-1"));
        assert!(!is_focusable_label("docusign-signing"));
        assert!(!is_focusable_label("other"));
    }

    #[test]
    fn one_shot_popout_and_reattach_queues() {
        let mut st = PopoutState::default();
        let label = st.queue_popout(sample_transfer("A-101.pdf"));
        assert_eq!(label, "popout-1");
        assert_eq!(st.take_popout(&label).unwrap().meta.name, "A-101.pdf");
        assert!(st.take_popout(&label).is_none());

        let token = st.queue_reattach(sample_transfer("A-102.pdf"));
        assert_eq!(token, "reattach-2");
        assert_eq!(st.take_reattach(&token).unwrap().meta.current_page, 2);
        assert!(st.take_reattach(&token).is_none());
    }

    #[test]
    fn clamp_popout_bounds_enforces_minimums_and_position() {
        let (w, h, pos) = clamp_popout_bounds(None);
        assert_eq!((w, h, pos), (1200.0, 820.0, None));

        let (w2, h2, pos2) = clamp_popout_bounds(Some(PopoutBounds {
            x: Some(1920.0),
            y: Some(80.0),
            width: Some(300.0),
            height: Some(200.0),
        }));
        assert_eq!(w2, 640.0);
        assert_eq!(h2, 480.0);
        assert_eq!(pos2, Some((1920.0, 80.0)));
    }
}
