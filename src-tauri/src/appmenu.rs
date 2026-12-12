//! The macOS menu bar — **built from the frontend's own menu tree, not a copy of it.**
//!
//! ## ⚠⚠⚠ WHY THIS TAKES A TREE INSTEAD OF DECLARING ONE
//!
//! macOS expects an application's menus in the system bar, and until now this
//! app shipped Tauri's STOCK default there (File / Edit / View / Window / Help
//! with none of this product's commands) while the real menus lived inside the
//! window. Two menu bars, one of them hollow.
//!
//! The obvious fix — write the menus out again in Rust — is the defect this
//! codebase keeps rediscovering. `toolList.ts`'s `key:` and `Viewport.tsx`'s
//! keymap were two copies that disagreed, and **Stamp advertised a shortcut that
//! did nothing** for as long as nobody compared them. A hand-written native menu
//! would be that failure with a bigger surface: every label, every
//! enabled/disabled rule and every checkmark duplicated, drifting silently.
//!
//! ▶ So `MenuBar.tsx`'s `menus` array stays the ONE definition, and this module
//! RENDERS it. The frontend serialises the same tree it draws and calls
//! `set_app_menu`; a click emits the item's id back and the frontend runs the
//! action it already owns. Nothing here knows what "Apply Redactions" means.
//!
//! ⚠ **The PLATFORM GATE IS AT THE CALL SITE, not around this file.** Tauri's
//! menu API is cross-platform, and `generate_handler!` does not accept `#[cfg]`
//! on its entries — cfg-ing the module would mean cfg-ing the handler list,
//! which does not compile. So this builds everywhere and only macOS CALLS it
//! (`nativeMenu.ts` checks the platform); Windows and Linux keep the in-window
//! menu bar, which is their convention anyway. The genuinely macOS-only pieces
//! below — Hide Others, Show All — are cfg'd individually.

use serde::Deserialize;
use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Wry};

/// One row, as the frontend serialises it. Recursive — menus nest arbitrarily.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NativeItem {
    /// Stable path id (`"Document/Rotate/Rotate Page Clockwise"`). Echoed back on
    /// click; the frontend looks up the action. ⚠ Empty for a separator row.
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub accelerator: Option<String>,
    #[serde(default)]
    pub enabled: bool,
    /// `Some` makes it a CHECK item — `None` is an ordinary row. ⚠ Not a bare
    /// bool: "unchecked" and "not checkable" are different menus.
    #[serde(default)]
    pub checked: Option<bool>,
    #[serde(default)]
    pub separator_before: bool,
    #[serde(default)]
    pub children: Vec<NativeItem>,
}

/// One top-level menu.
#[derive(Deserialize, Clone, Debug)]
pub struct NativeMenu {
    pub label: String,
    pub items: Vec<NativeItem>,
}

/// Build one submenu, recursing into children.
/// ⚠ NOT generic over `Runtime`, and that is deliberate: `invokeArgs.test.ts`
/// parses `#[tauri::command]` signatures with a regex that expects `fn name(`,
/// so a generic parameter makes the command INVISIBLE to it — and an unparsed
/// command is one nothing is checked against, which reads as a pass. Every other
/// command in this repo is concrete for the same reason.
fn build_submenu(
    app: &AppHandle,
    label: &str,
    items: &[NativeItem],
) -> tauri::Result<tauri::menu::Submenu<Wry>> {
    let mut b = SubmenuBuilder::new(app, label);
    for it in items {
        if it.separator_before {
            b = b.separator();
        }
        if !it.children.is_empty() {
            let sub = build_submenu(app, &it.label, &it.children)?;
            b = b.item(&sub);
        } else if let Some(chk) = it.checked {
            let mi = CheckMenuItemBuilder::with_id(it.id.clone(), &it.label)
                .checked(chk)
                .enabled(it.enabled)
                .build(app)?;
            b = b.item(&mi);
        } else {
            // ⚠ A malformed accelerator makes the WHOLE menu fail to build,
            // taking every other item with it. One bad string must cost only its
            // own key, so the accelerated form is attempted and the row falls
            // back to an unaccelerated one on refusal.
            // ⚠ Built fresh per branch rather than cloned — `MenuItemBuilder`
            // is not `Clone`.
            let base = || MenuItemBuilder::with_id(it.id.clone(), &it.label).enabled(it.enabled);
            let accelerated = it.accelerator.as_deref().and_then(|acc| {
                match base().accelerator(acc).build(app) {
                    Ok(mi) => Some(mi),
                    Err(e) => {
                        eprintln!("menu: ignoring accelerator {acc:?} on {:?}: {e}", it.label);
                        None
                    }
                }
            });
            let mi = match accelerated {
                Some(mi) => mi,
                None => base().build(app)?,
            };
            b = b.item(&mi);
        }
    }
    b.build()
}

/// Replace the application menu with `menus`.
///
/// ⚠ The first submenu is the APPLICATION menu, which macOS treats specially:
/// it always shows the app's name and is where About / Hide / Quit belong. It is
/// built here from predefined items rather than coming from the frontend,
/// because those are system behaviours, not this product's commands.
#[tauri::command]
pub fn set_app_menu(app: AppHandle, menus: Vec<NativeMenu>) -> Result<(), String> {
    let build = || -> tauri::Result<tauri::menu::Menu<Wry>> {
        let app_menu_b = SubmenuBuilder::new(&app, "Amalgative Redline")
            .item(&PredefinedMenuItem::about(&app, None, None)?)
            .separator()
            // ⚠ Routed back to the frontend like any other row: Settings is this
            // app's own dialog, not a system service.
            .item(
                &MenuItemBuilder::with_id("app:settings", "Settings…")
                    .accelerator("CmdOrCtrl+,")
                    .build(&app)?,
            )
            .separator()
            .item(&PredefinedMenuItem::hide(&app, None)?);
        #[cfg(target_os = "macos")]
        let app_menu_b = app_menu_b
            .item(&PredefinedMenuItem::hide_others(&app, None)?)
            .item(&PredefinedMenuItem::show_all(&app, None)?);
        let app_menu = app_menu_b
            .separator()
            .item(&PredefinedMenuItem::quit(&app, None)?)
            .build()?;

        let mut mb = MenuBuilder::new(&app).item(&app_menu);
        for m in &menus {
            let sub = build_submenu(&app, &m.label, &m.items)?;
            mb = mb.item(&sub);
        }
        mb.build()
    };

    let menu = build().map_err(|e| e.to_string())?;
    app.set_menu(menu).map_err(|e| e.to_string())?;
    Ok(())
}
