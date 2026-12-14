mod amed;
mod fs;
mod prefs;

pub use amed::*;
pub use fs::*;
pub use prefs::*;

use tauri::{AppHandle, Manager};

/// Hand the webview every path the OS has asked us to open, and clear the queue.
///
/// ⚠ **Taking, not reading.** Two collections of the same launch would open the
/// document twice; the webview asks once at startup and then listens for the
/// `open-with` event.
///
/// ⚠⚠ **`AppHandle`, not `tauri::State`, and the seam guard is why.**
/// `invokeArgs.test.ts` compares each Rust signature against the keys the
/// TypeScript wrapper passes, and a `State` parameter reads as an argument the
/// call is failing to supply — Tauri injects it, but the guard cannot know that
/// and reported `MISSING state`. Every other command in this file already takes
/// `AppHandle` for exactly this reason, so the convention was there to follow.
#[tauri::command]
pub fn take_pending_opens(app: AppHandle) -> Vec<String> {
    match app.try_state::<crate::openwith::PendingOpens>() {
        Some(state) => state.0.lock().map(|mut q| std::mem::take(&mut *q)).unwrap_or_default(),
        None => Vec::new(),
    }
}
