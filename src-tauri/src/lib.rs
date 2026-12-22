mod claims;
mod webview_gpu;
mod references;
mod crypto_pins;
mod reachability;
mod ai;
mod appmenu;
// §0.1 — the Rust PDF writer seam. See `src/pdf/mod.rs` for why it exists.
mod docusign;
mod server_auth;
mod lan_discovery;
mod ids;
mod pdf;
// §H4b's packaging spike. ⚠ A version probe over a bundled sidecar and nothing
// more — recognition waits on the answer, per §H4b's own ordering.
mod ocr;
mod convert;
mod scanner;
mod licensing;
/// ⚠ VENDORED — see the banner in the file. Fix it in amalgative-support/updater.
mod updater;
mod migrate;
pub mod openwith;
mod popout;
mod relaunch;
mod commands;
mod db;
mod print;
// §62 — the fonts installed on the computer: list them, and hand one to the export.
mod fonts;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before the builder: the variable is read when the webview is created, and this
    // is the last moment that is certain to be ahead of it. See `webview_gpu.rs`.
    #[cfg(target_os = "linux")]
    webview_gpu::disable_dmabuf_renderer_on_nvidia();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // The in-app updater (2026-09-14, ported from Draft). `process` supplies
        // relaunch(): the updater restarts by itself only on Windows. The endpoint
        // and public key are `plugins.updater` in tauri.conf.json — ⚠ the plugin
        // PANICS at startup if that block or its `pubkey` is missing.
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // ⚠⚠ RUNS BEFORE ANY COMMAND CAN READ THE CONFIG DIRECTORY. The
        // Editor → Redline rename changed `identifier`, which is what Tauri
        // derives `app_config_dir()` from — so without this a tester relaunches
        // into a factory-fresh app, having silently lost settings, profiles,
        // recent files, the licence record and `secrets.json`, which holds
        // their own API keys.
        //
        // ⚠ A failure here is LOGGED AND SWALLOWED on purpose. The app is
        // usable without the old settings; refusing to launch over a failed
        // copy would turn a recoverable annoyance into a dead application.
        // See `migrate.rs` for why it copies rather than moves.
        .manage(openwith::PendingOpens::default())
        .manage(popout::PopoutStore::default())
        .setup(|app| {
            use tauri::Manager;
            // ⚠⚠ Linux and Windows hand a document over as a command-line
            // argument; macOS does NOT — it sends an Apple Event, handled in the
            // `RunEvent::Opened` arm below. Both feed the same queue.
            {
                let args: Vec<String> = std::env::args().collect();
                let paths = openwith::paths_from_args(&args);
                if !paths.is_empty() {
                    if let Some(state) = app.try_state::<openwith::PendingOpens>() {
                        if let Ok(mut q) = state.0.lock() {
                            q.extend(paths);
                        }
                    }
                }
            }
            match app.path().app_config_dir() {
                Ok(new_dir) => match migrate::old_dir_beside(&new_dir) {
                    Some(old_dir) => match migrate::migrate_config_dir(&old_dir, &new_dir) {
                        Ok(migrate::Migration::Migrated { files }) => {
                            eprintln!("config migrated from {}: {files} file(s)", old_dir.display());
                        }
                        Ok(_) => {}
                        Err(e) => eprintln!("config migration failed (continuing): {e}"),
                    },
                    None => eprintln!("config dir has no parent; skipping migration"),
                },
                Err(e) => eprintln!("no config dir (continuing): {e}"),
            }
            /*
             * ⚠⚠ The native menu's ONLY job is to say WHICH row was chosen. The
             * action lives in the frontend, which owns the menu tree that built
             * this menu in the first place — see `appmenu.rs`. Nothing here maps
             * an id to behaviour, so the two can never disagree about it.
             */
            {
                use tauri::Emitter;
                app.handle().on_menu_event(|app, event| {
                    let target = app
                        .webview_windows()
                        .into_iter()
                        .find(|(label, w)| {
                            (label == "main" || popout::is_popout_label(label))
                                && w.is_focused().unwrap_or(false)
                        })
                        .map(|(label, _)| label)
                        .unwrap_or_else(|| "main".to_string());
                    let _ = app.emit_to(&target, "native-menu", event.id().0.clone());
                });
            }
            let win_cfg = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "missing main window config"))?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), &win_cfg)?
                .on_web_resource_request(|_req, resp| {
                    resp.headers_mut().insert(
                        tauri::http::header::CACHE_CONTROL,
                        tauri::http::HeaderValue::from_static("no-store"),
                    );
                })
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            appmenu::set_app_menu,
            // §62.1 — every installed face: family, weight, italic, file.
            fonts::font_list,
            // §62.3 — a listed font file for export; refuses any file the list did not find.
            fonts::font_file_bytes,
            // §H4b — "is OCR available in this build, and which languages?" It
            // never errors: absence is an answer a dialog has to render.
            ocr::ocr_engine,
            // §H4b — recognise one page raster. ⚠ base64 in, `OcrPage` out; the
            // invisible-text-layer half is `src/engine/ocr/textLayer.ts`.
            ocr::ocr_page,
            // §H6.3 Phase 2 — digital IDs. ⚠ Public data only crosses back; see
            // `ids/commands.rs` on what never does.
            ids::commands::id_list,
            ids::commands::id_list_trusted,
            ids::commands::id_import,
            ids::commands::id_generate,
            docusign::commands::docusign_begin_connect,
            docusign::commands::docusign_complete_connect,
            server_auth::server_auth_begin_loopback,
            server_auth::server_auth_wait_loopback,
            server_auth::server_auth_cancel_loopback,
            lan_discovery::discover_lan_servers,
            docusign::commands::docusign_session,
            docusign::commands::docusign_disconnect,
            docusign::commands::docusign_restore,
            docusign::commands::docusign_sign_in_app,
            docusign::commands::docusign_status,
            docusign::commands::docusign_download,
            docusign::commands::docusign_send,
            ids::commands::id_export,
            ids::commands::id_export_trusted,
            ids::commands::id_delete,
            ids::commands::id_trust,
            ids::commands::id_untrust,
            ids::commands::pdf_sign,
            ids::commands::pdf_verify,
            ids::commands::pdf_timestamp_document,
            ids::commands::pdf_check_revocation,
            ids::commands::pdf_add_ltv,
            ids::commands::pdf_batch_sign,
            ids::commands::pkcs11_probe,
            commands::read_pdf_bytes,
            commands::list_directory,
            commands::parent_directory,
            // The file chooser's filesystem (§13) — see `commands/mod.rs`.
            commands::list_dir,
            commands::user_places,
            commands::path_exists,
            commands::make_dir,
            commands::is_dir,
            commands::rename_path,
            commands::delete_path,
            commands::create_file,
            commands::open_attachment_temp,
            commands::amed_open,
            commands::amed_save,
            commands::amed_save_doc,
            commands::amed_load_doc,
            commands::amed_save_huddle,
            commands::amed_load_huddle,
            commands::sidecar_path,
            commands::amed_embed_pdf,
            commands::amed_load_pdf,
            commands::session_load,
            commands::session_save,
            commands::settings_load,
            updater::install_source,
            relaunch::relaunch_macos_app,
            licensing::license_load,
            licensing::license_save,
            licensing::license_path,
            licensing::license_os_user,
            licensing::license_quit,
            licensing::license_open_external,
            commands::settings_save,
            commands::secret_set,
            commands::secret_clear,
            commands::secret_providers,
            commands::profiles_load,
            commands::profiles_save,
            // §23 / Feature_list.md:18 — the `.amedprofile` auto-discovery
            // directory. Resolved in Rust so the path convention stays in one
            // place; the scan itself composes `list_dir` + `read_text_file`.
            commands::profiles_dir,
            commands::recent_load,
            commands::recent_save,
            commands::read_text_file,
            commands::write_text_file,
            commands::append_text_file,
            commands::write_file_bytes,
            print::printers_list,
            print::printer_input_slots,
            // ⚠ Registered although NO Redline surface calls it yet — the print
            // dialog has a printer picker and no tray picker at all. Leaving it out
            // costs three `never used` warnings, one of which
            // (`parse_default_input_slot`) predates this and is why the command was
            // written. Ported for byte parity with Draft's `print/mod.rs`.
            print::printer_default_input_slot,
            print::print_spool,
            db::version::version_list_commits,
            db::version::version_put_commit,
            db::version::version_get_entries,
            db::version::version_existing_blobs,
            db::version::version_get_blobs,
            db::version::version_list_tags,
            db::version::version_put_tag,
            ai::ai_chat,
            ai::ai_chat_stream,
            ai::ai_key_present,
            ai::ai_list_local_models,
            commands::take_pending_opens,
            openwith::open_suite_url,
            popout::window_open_popout,
            popout::window_take_popout_init,
            popout::window_close_popout,
            popout::window_set_title,
            popout::window_reattach_to_main,
            popout::window_take_reattach,
            popout::window_list_popouts,
            popout::window_get_bounds,
            popout::window_focus,
            convert::converter_probe,
            convert::convert_file_to_pdf,
            convert::extract_draft_document,
            convert::extract_sequence_document,
            scanner::scanner_list,
            scanner::scanner_acquire,
            scanner::scanner_open_app,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // ⚠⚠⚠ macOS's ONLY route. Right-click ▸ Open With sends an Apple
            // Event, never an argv entry, and this variant is compiled only on
            // macOS/iOS/Android — so an `env::args()` implementation alone works
            // on every platform EXCEPT the one the report came from.
            //
            // ⚠ It fires for a document opened while the app is ALREADY running
            // as well as at launch, so the queue is topped up and the webview is
            // told; polling only at startup would open the first document and
            // silently ignore every one after it.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                use tauri::{Emitter, Manager};
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| {
                        openwith::path_from_file_url(u.as_str())
                            .or_else(|| openwith::collab_handoff_from_url(u.as_str()))
                    })
                    .collect();
                if !paths.is_empty() {
                    if let Some(state) = app.try_state::<openwith::PendingOpens>() {
                        if let Ok(mut q) = state.0.lock() {
                            q.extend(paths.clone());
                        }
                    }
                    // ⚠ Emitted as well as queued: at launch the webview is not
                    // listening yet and collects the queue itself; once running,
                    // nothing would prompt it to look again.
                    let _ = app.emit("open-with", paths);
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (app, &event);
            }
        });
}

