// v0.15.1: SQL row-mapping code legitimately returns/destructures nested tuple
// types (e.g. `Vec<(String, String, Option<Vec<f32>>)>` for a joined query
// result) — clippy::type_complexity's fixed-arity threshold flags several of
// these as "too complex," but factoring out a one-off `type` alias per query
// wouldn't make the call sites clearer. Disabled repo-wide rather than
// scattered per-callsite allows.
#![allow(clippy::type_complexity)]

mod ai;
mod backup;
mod close;
mod commands;
mod db;
mod drawing;
mod insights;
mod jobs;
mod link_preview;
#[cfg(target_os = "macos")]
mod macos;
mod memo_cleanup;
mod memo_timings;
mod models;
mod models_host;
mod note_ops;
mod notices;
mod obsidian;
mod pairing;
mod search;
mod server;
mod sync;
#[cfg(test)]
mod test_support;
mod trash;
mod tray;
mod vault;

use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::Manager;
use vault::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // v0.19.7 D13: single-instance must be the FIRST plugin registered — its whole
    // job is to hand the argv to the running instance and exit before this process
    // touches anything else. Two Tesseracts on one SQLite file is a pre-existing
    // hazard that autostart turns from rare into routine, and each would run
    // `sweep_orphans` and kill the other's model subprocesses (KNOWN_ISSUES
    // § v0.19.5). Focusing the existing window is also the right answer to "I
    // double-clicked the icon and nothing happened" while it sits in the tray.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        tray::show_main_window(app);
    }));
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init());
    // Auto-update (ADR-0018) is desktop-only — the updater/process plugins don't
    // build for mobile targets, so gate them behind cfg(desktop).
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        // v0.19.7 D6/D15: the official plugin, not a hand-rolled registry write — it
        // wraps `auto-launch`, which already owns the HKCU Run key, the LaunchAgent
        // plist and the XDG autostart entry. `LaunchAgent` (not AppleScript) is set
        // now so phase 3 is a verification pass rather than a code change: the
        // AppleScript path drives System Events and needs an automation permission
        // prompt the first time, which is a terrible thing to hit when the user just
        // clicked a switch.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![tray::MINIMIZED_ARG]),
        ));
    builder
        .manage(AppState::new())
        // v0.27 (ADR-0042): who is holding a long-poll open right now. Separate from
        // `AppState` because nothing about it is the Vault — it is empty at launch,
        // empty again at shutdown, and correct either way.
        .manage(server::presence::Presence::new())
        .setup(|app| {
            // D1: the tray is built before anything decides whether to show a window,
            // because **every** way of withholding the window depends on it existing.
            // Its failure is caught, never propagated — `tray_ok` then disarms both
            // the start-hidden path below and the ✕ handler further down. An app with
            // no window and no tray icon is a Task Manager job, which is the exact
            // outcome D1 exists to prevent.
            let tray_ok = match tray::build(&app.handle().clone()) {
                Ok(()) => true,
                Err(e) => {
                    eprintln!("[tesseract] tray icon unavailable ({e}); ✕ will quit as usual");
                    false
                }
            };

            // ⌘Q, Dock → Quit and log out save the open editors first, like every other close.
            #[cfg(target_os = "macos")]
            if let Err(e) = macos::hook_quit(&app.handle().clone()) {
                eprintln!("[tesseract] a macOS quit won't wait for saves: {e}");
            }

            // v0.19.7: the window is `"visible": false` in tauri.conf.json so a
            // start-hidden login launch never flashes a window before hiding it.
            // Everything else must therefore show it.
            //
            // D9/D10: `--minimized` alone is not enough — it only says the launch came
            // from login. The preference is `start_minimized`, so turning it off takes
            // effect on the next login without re-registering autostart.
            //
            // `&& tray_ok`: a start-hidden launch with no tray icon would leave the
            // user with a running process they cannot see, reach, or quit. Showing the
            // window instead is a visible failure, which is the better one — and the
            // console line above says why.
            let start_hidden = tray_ok
                && tray::wants_minimized(std::env::args())
                && vault::read_config(&app.handle().clone()).is_some_and(|c| c.start_minimized);
            if let Some(win) = app.get_webview_window("main") {
                // Before `show()`: the titlebar is painted with whatever icon the
                // window has at the moment it first appears, and swapping it after
                // is a visible flicker on a cold start.
                tray::apply_window_icon(&win);
                if !start_hidden {
                    let _ = win.show();
                }
            }

            // D2: ✕ hides to the tray when the user asked for it, and quits exactly
            // as it always has when they didn't.
            if let Some(win) = app.get_webview_window("main") {
                let close_handle = app.handle().clone();
                win.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        // v0.36 fix round 4: always held, so the note editors can save
                        // their last keystrokes first (`close.rs`); the hide or the
                        // close then happens in `close::finish`, or after a fallback.
                        api.prevent_close();
                        let mode = if tray_ok && tray::should_hide_on_close(&close_handle) {
                            close::CloseMode::Hide
                        } else {
                            close::CloseMode::Close
                        };
                        close::request(&close_handle, mode);
                    }
                });
            }

            // v0.7.5 (v0.4 D2): register DirectML for the in-process SigLIP2 session;
            // ort falls back to CPU automatically if DirectML init fails, so this is
            // safe on machines without a DX12 GPU. Process-global, once.
            #[cfg(windows)]
            let _ = ort::init()
                .with_execution_providers([ort::ep::DirectML::default().build()])
                .commit();

            let handle = app.handle().clone();
            let state = handle.state::<AppState>();
            vault::init_from_config(&handle, state.inner());

            // v0.4: opportunistic embedding drain + idle model unload (ADR-0009).
            let bg = handle.clone();
            tauri::async_runtime::spawn(async move {
                // v0.19.5 (ADR-0025): reap llama-servers that outlived the run that
                // spawned them. `kill_on_drop` misses a crash or a force-quit, and
                // the leak compounds — twelve of them, the oldest four days old, were
                // found holding ~300MB in a real vault. Runs once, inside this task
                // rather than in `setup`, so a ~10ms process scan can't delay the
                // window. Orphans are already harmless to the *port* (the supervisor
                // falls back to an ephemeral one); this is about the RAM.
                if let Some(bin) = models_host::llama_server_path(&bg) {
                    let killed = models_host::supervisor::sweep_orphans(&bin);
                    if killed > 0 {
                        eprintln!("[tesseract] reaped {killed} orphaned llama-server process(es)");
                    }
                }
                // v0.40: the same for the Hindi engine, whichever build of it ran.
                ai::hindi_engine::sweep_leftovers(&bg);
                // v0.19.7 D12: same "off the startup path" reasoning as the sweep —
                // a stale Run key fails silently at boot, where nobody is watching,
                // so it is repaired on every launch. No-op in a dev build (D11).
                //
                // v0.30.2 (ADR-0026 amendment): first, put back an entry the
                // uninstaller removed during "Uninstall before installing". Before
                // the self-heal, so a restored entry is also a current one.
                tray::restore_autostart_after_reinstall(&bg);
                tray::self_heal_autostart(&bg);
                let mut pause = Duration::from_secs(20);
                loop {
                    tokio::time::sleep(pause).await;
                    pause = Duration::from_secs(20);
                    {
                        let st = bg.state::<AppState>();
                        let ready = st.db.lock().unwrap().is_some();
                        if !ready || st.sync_running.load(Ordering::SeqCst) {
                            continue;
                        }
                    }
                    // v0.37 (ADR-0058, 2026-12-08): keep incomplete phone transcripts nobody
                    // acted on within the Vault's `partialAcceptAfter`, before the drain, so
                    // their titles run in this pass.
                    {
                        let after = vault::read_config(&bg).and_then(|c| vault::partial_accept_after_ms(&c.partial_accept_after));
                        let st = bg.state::<AppState>();
                        let guard = st.db.lock().unwrap();
                        if let Some(conn) = guard.as_ref() {
                            match jobs::accept_stale_partials(conn, commands::objects::now_ms(), after) {
                                Ok(ids) if !ids.is_empty() => eprintln!("[partial transcripts] kept as they are: {}", ids.len()),
                                Ok(_) => {}
                                Err(e) => eprintln!("[partial transcripts] auto-accept failed: {e}"),
                            }
                        }
                    }
                    let _ = jobs::drain_embeddings(&bg).await;
                    // v0.47 (ADR-0066): new notes are read here, so Sync finds them ready.
                    sync::minds::read_in_background(&bg).await;
                    sync::events::follow(&bg).await;
                    // v0.31.23: a drain hands back after `RETAG_PHASE_BUDGET_MS` of
                    // re-tagging; while a run has jobs left, come back for them soon.
                    {
                        let st = bg.state::<AppState>();
                        let guard = st.db.lock().unwrap();
                        // v0.31.31: a memo-timing run is a run the same way; v0.31.33: so
                        // are the timing jobs queued after a desktop transcript.
                        if guard.as_ref().is_some_and(|c| sync::retag::run_waiting(c) || memo_timings::jobs_waiting(c)) {
                            pause = Duration::from_secs(sync::config::RETAG_LOOP_PAUSE_SECS);
                        }
                    }
                    {
                        let st = bg.state::<AppState>();
                        let g = st.embedder.lock().await;
                        if let Some(emb) = g.as_ref() {
                            emb.kill_if_idle().await;
                        }
                    }
                    // v0.5: idle-unload the heavy chat hosts too (ADR-0009).
                    {
                        let st = bg.state::<AppState>();
                        let g = st.generative.lock().await;
                        if let Some(c) = g.as_ref() {
                            c.kill_if_idle().await;
                        }
                    }
                    {
                        let st = bg.state::<AppState>();
                        let g = st.captioner.lock().await;
                        if let Some(c) = g.as_ref() {
                            c.kill_if_idle().await;
                        }
                    }
                    // v0.28: the audio slot is the heaviest resident of the five
                    // (574 MB of weights), so leaving it loaded after a backlog
                    // drains is the most expensive idle in the app.
                    {
                        let st = bg.state::<AppState>();
                        let g = st.transcriber.lock().await;
                        if let Some(t) = g.as_ref() {
                            t.kill_if_idle().await;
                        }
                    }
                    // v0.7.5: drop the in-process ONNX session after idle (no subprocess to kill).
                    {
                        let st = bg.state::<AppState>();
                        let g = st.image_embedder.lock().await;
                        if let Some(emb) = g.as_ref() {
                            emb.kill_if_idle();
                        }
                    }
                }
            });

            // v0.35 (ADR-0055): prune Note version history at startup, then daily.
            commands::versions::spawn_prune_loop(handle.clone());

            // v0.10 D10: independent 5s cadence for removable-drive detection — the
            // 20s embeddings-drain loop above is the wrong cadence for a UI banner.
            let drive_bg = handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    backup::poll_removable_drives(&drive_bg);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault::vault_status,
            vault::choose_vault,
            vault::inspect_vault,
            commands::objects::create_object,
            commands::objects::get_object,
            commands::objects::list_objects,
            commands::objects::update_object,
            commands::objects::delete_object,
            commands::versions::list_note_versions,
            commands::versions::get_note_version,
            commands::versions::checkpoint_note_version,
            commands::versions::record_draft_version,
            commands::versions::keep_desktop_typing,
            close::finish_close,
            close::close_listener_ready,
            close::close_ack,
            close::cancel_close,
            close::request_restart,
            close::reveal_for_close,
            prepare_update_install,
            note_ops::cancel_note_op,
            commands::versions::restore_note_version,
            commands::relationships::list_pending_link_reconciles,
            commands::relationships::reconcile_pending_links,
            commands::attachments::save_attachment,
            commands::attachments::list_attachments,
            commands::attachments::open_attachment,
            commands::attachments::copy_image_to_clipboard,
            commands::drawings::drawings_needing_picture,
            commands::drawings::drawing_needs_picture,
            commands::drawings::drawing_picture_source,
            commands::drawings::save_drawing_picture,
            commands::drawings::save_drawing_file,
            commands::drawings::drawing_files,
            commands::drawings::read_dropped_photo,
            commands::canvas::get_inbox,
            commands::canvas::next_spawn_spot,
            commands::canvas::list_canvas_objects,
            commands::canvas::list_collections,
            commands::canvas::update_object_position,
            commands::canvas::save_canvas_scene,
            commands::canvas::create_collection,
            commands::canvas::update_collection_bounds,
            commands::canvas::relayout_collection,
            commands::canvas::set_collection_layout_locked,
            commands::canvas::rename_collection,
            commands::canvas::assign_to_collection,
            commands::canvas::create_canvas_object,
            commands::canvas::import_files_to_vault,
            commands::canvas::list_collections_with_counts,
            commands::canvas::list_collection_members,
            commands::canvas::merge_collections,
            commands::canvas::delete_collection,
            commands::canvas::set_collection_quick_open,
            commands::canvas::reorder_quick_open,
            commands::canvas::place_object_in_box,
            commands::canvas::create_custom_canvas,
            commands::canvas::get_custom_canvas,
            commands::canvas::rename_custom_canvas,
            commands::canvas::canvas_host_object,
            commands::canvas::canvas_previews,
            commands::canvas::canvas_descendant_count,
            commands::canvas::set_task_status,
            commands::objects::set_pinned,
            commands::objects::set_bookmark_comment,
            commands::objects::set_memo_transcript,
            commands::objects::set_transcript_view,
            commands::objects::memo_spelling_suggestions,
            commands::objects::learn_spelling,
            commands::objects::forget_spelling,
            commands::objects::list_learned_spellings,
            commands::objects::transcribe_memo_again,
            memo_timings::memo_timings_preview,
            memo_timings::start_memo_timings,
            memo_timings::memo_timings_progress,
            memo_timings::cancel_memo_timings,
            commands::system::model_status,
            sync::run_sync,
            sync::choices::box_choices,
            sync::choices::leave_loose,
            sync::cards::group_cards,
            sync::answers::answer_group,
            sync::answers::refuse_group,
            sync::answers::undo_group_answer,
            sync::retag::retag_preview,
            sync::retag::start_retag,
            sync::retag::retag_progress,
            sync::retag::cancel_retag,
            commands::system::list_slots,
            commands::system::speech_models_status,
            ai::download::download_model,
            ai::download::download_llama_server,
            ai::download::download_whisper_server,
            ai::download::delete_model,
            ai::download::cancel_download,
            ai::setup::ai_setup_status,
            ai::setup::ai_setup_estimate,
            ai::setup::start_ai_setup,
            ai::setup::stop_ai_setup,
            jobs::pending_jobs_count,
            link_preview::refresh_link_preview,
            commands::graph::vault_graph,
            commands::relationships::create_relationship,
            commands::relationships::delete_relationship,
            commands::relationships::update_relationship_type,
            commands::relationships::list_relationships,
            commands::relationships::reconcile_wikilinks,
            commands::tags::list_tags,
            commands::canvas::set_collection_suggest_tags,
            commands::tags::list_object_tags,
            commands::tags::add_tag,
            commands::tags::remove_tag,
            commands::tags::list_tags_with_counts,
            commands::tags::list_tag_members,
            commands::tags::rename_tag,
            commands::tags::merge_tags,
            commands::tags::delete_tag,
            insights::actions::list_insights,
            insights::actions::pending_insights_count,
            insights::actions::approve_insight,
            insights::actions::dismiss_insight,
            insights::rescan_insights,
            insights::ties::inbox_ties,
            insights::ties::approve_ties,
            insights::ties::remove_ties,
            insights::ties::restore_ties,
            trash::list_trash,
            trash::list_canvas_trash_children,
            trash::restore_object,
            trash::purge_object_now,
            search::quick_search,
            search::run_search,
            search::list_timeline,
            search::timeline_entries,
            search::add_search_history,
            search::list_search_history,
            vault::get_settings,
            vault::update_settings,
            vault::set_ai_data_dir,
            pairing::pairing_info,
            server::server_status,
            server::tailscale_addr,
            // v0.21 (ADR-0032): `rotate_token` is gone. Its two jobs split — "invite a
            // phone" is `pairing_info` minting a fresh code, "cut a phone off" is
            // `revoke_device`, and the two are no longer the same button.
            pairing::list_devices,
            pairing::revoke_device,
            pairing::revoke_all_devices,
            // v0.27 (ADR-0042): the desktop end of the phone's parked long-poll.
            pairing::request_device_sync,
            pairing::rename_device,
            pairing::answer_pairing,
            pairing::pending_pairing,
            backup::backup_now,
            backup::list_snapshots,
            backup::list_removable_drives,
            commands::system::queue_summary,
            commands::system::retry_failed_jobs,
            commands::system::failed_jobs,
            commands::system::failed_jobs_for_object,
            obsidian::import_obsidian_vault,
            notices::third_party_licences,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                shutdown_model_servers(app);
            }
            // A click on the Dock icon while the window is hidden brings it back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = event {
                tray::show_main_window(app);
            }
        });
}

/// v0.31.1: stop every model server as the app exits.
///
/// The tray's Quit (`app.exit(0)`) and the last window closing were meant to reach
/// cleanup through `RunEvent::Exit`, but nothing listened for it, and the process then
/// ends through `process::exit`, which runs no destructors, so `kill_on_drop` never
/// fired. A loaded model outlived the app until the next launch's `sweep_orphans`:
/// found as an embedding `llama-server` still running after "Quit Tesseract", and the
/// same path would leave Qwen3-8B holding the GPU. Capped at 5 s so a slot held by a
/// running job can't stall the exit; anything left is still swept at the next launch.
fn shutdown_model_servers(app: &tauri::AppHandle) {
    tauri::async_runtime::block_on(stop_model_servers(app));
}

/// v0.36 fix round 14 (review r13, P3-1): on Windows the updater plugin's `install()` launches
/// the installer and then ends the process itself (`std::process::exit(0)` inside the plugin), so
/// neither `finish_close` nor `RunEvent::Exit` runs and a loaded model server would be left
/// running. `lib/updater.ts` awaits this — after the saves, right before `install()`. Elsewhere
/// `install()` returns and the restart goes through `RunEvent::Exit`, so this does nothing. If the
/// install then fails, the servers start again on demand (`jobs::ensure_*`).
#[tauri::command]
async fn prepare_update_install(app: tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    stop_model_servers(&app).await;
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

/// The servers' shutdown, shared by the exit handler and `prepare_update_install`.
async fn stop_model_servers(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    {
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            if let Some(e) = state.embedder.lock().await.take() {
                e.shutdown().await;
            }
            if let Some(c) = state.generative.lock().await.take() {
                c.shutdown().await;
            }
            if let Some(c) = state.captioner.lock().await.take() {
                c.shutdown().await;
            }
            if let Some(t) = state.transcriber.lock().await.take() {
                t.shutdown().await;
            }
            if let Some(r) = state.reader.lock().await.take() {
                r.shutdown().await;
            }
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    /// v0.31.1: the exit handler is the only thing that stops a loaded model when the
    /// app quits (`process::exit` skips `kill_on_drop`). Dropping it compiles, passes
    /// every other test, and leaks a model server per quit.
    #[test]
    fn v0_31_1_quitting_stops_the_model_servers() {
        let src = include_str!("lib.rs");
        let run = src.split("fn shutdown_model_servers").next().unwrap();
        assert!(run.contains("tauri::RunEvent::Exit"), "run() must handle RunEvent::Exit");
        assert!(run.contains("shutdown_model_servers(app)"), "and stop the model servers there");
        let body = src.split("fn shutdown_model_servers").nth(1).unwrap();
        for slot in ["embedder", "generative", "captioner", "transcriber", "reader"] {
            assert!(body.contains(&format!("state.{slot}")), "{slot} must be shut down on exit");
        }
    }

    /// v0.36 fix round 14 (review r13, P3-1): the Windows updater exits inside the plugin, so the
    /// model servers are stopped by a command the updater awaits before `install()`.
    #[test]
    fn v0_36_the_windows_update_stops_the_model_servers_before_installing() {
        let src = include_str!("lib.rs").replace("\r\n", "\n");
        let cmd = &src[src.find("async fn prepare_update_install(").expect("the command")..];
        let cmd = &cmd[..cmd.find("\n}\n").unwrap()];
        assert!(cmd.contains("#[cfg(target_os = \"windows\")]\n    stop_model_servers(&app).await;"));
        assert!(src.contains("            prepare_update_install,\n"), "registered");
        // The order (saves → this command → `install()`) is pinned by `lib/updater.test.ts`.
    }
}
