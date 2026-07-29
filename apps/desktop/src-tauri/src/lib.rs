// v0.15.1: SQL row-mapping code legitimately returns/destructures nested tuple
// types (e.g. `Vec<(String, String, Option<Vec<f32>>)>` for a joined query
// result) — clippy::type_complexity's fixed-arity threshold flags several of
// these as "too complex," but factoring out a one-off `type` alias per query
// wouldn't make the call sites clearer. Disabled repo-wide rather than
// scattered per-callsite allows.
#![allow(clippy::type_complexity)]

mod ai;
mod backup;
mod commands;
mod db;
mod insights;
mod jobs;
mod link_preview;
mod models;
mod models_host;
mod obsidian;
mod pairing;
mod search;
mod server;
mod sync;
#[cfg(test)]
mod test_support;
mod trash;
mod vault;

use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::Manager;
use vault::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init());
    // Auto-update (ADR-0018) is desktop-only — the updater/process plugins don't
    // build for mobile targets, so gate them behind cfg(desktop).
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    builder
        .manage(AppState::new())
        .setup(|app| {
            // v0.7.5 (v0.4 D2): register DirectML for the in-process SigLIP2 session;
            // ort falls back to CPU automatically if DirectML init fails, so this is
            // safe on machines without a DX12 GPU. Process-global, once.
            let _ = ort::init()
                .with_execution_providers([ort::ep::DirectML::default().build()])
                .commit();

            let handle = app.handle().clone();
            let state = handle.state::<AppState>();
            vault::init_from_config(&handle, state.inner());

            // v0.4: opportunistic embedding drain + idle model unload (ADR-0009).
            let bg = handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(20)).await;
                    {
                        let st = bg.state::<AppState>();
                        let ready = st.db.lock().unwrap().is_some();
                        if !ready || st.sync_running.load(Ordering::SeqCst) {
                            continue;
                        }
                    }
                    let _ = jobs::drain_embeddings(&bg).await;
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
            commands::objects::create_object,
            commands::objects::get_object,
            commands::objects::list_objects,
            commands::objects::update_object,
            commands::objects::delete_object,
            commands::attachments::save_attachment,
            commands::attachments::list_attachments,
            commands::canvas::get_inbox,
            commands::canvas::list_canvas_objects,
            commands::canvas::list_collections,
            commands::canvas::update_object_position,
            commands::canvas::save_canvas_scene,
            commands::canvas::create_collection,
            commands::canvas::update_collection_bounds,
            commands::canvas::rename_collection,
            commands::canvas::assign_to_collection,
            commands::canvas::create_canvas_object,
            commands::canvas::import_files_to_vault,
            commands::canvas::list_collections_with_counts,
            commands::canvas::list_collection_members,
            commands::canvas::merge_collections,
            commands::canvas::delete_collection,
            commands::canvas::place_object_in_box,
            commands::canvas::create_custom_canvas,
            commands::canvas::get_custom_canvas,
            commands::canvas::rename_custom_canvas,
            commands::canvas::canvas_previews,
            commands::canvas::canvas_descendant_count,
            commands::canvas::set_task_status,
            commands::objects::set_pinned,
            commands::objects::set_bookmark_comment,
            commands::system::model_status,
            sync::run_sync,
            sync::retag_collection,
            commands::system::list_slots,
            ai::download::download_model,
            ai::download::download_llama_server,
            ai::download::delete_model,
            ai::download::cancel_download,
            jobs::pending_jobs_count,
            link_preview::refresh_link_preview,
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
            trash::list_trash,
            trash::list_canvas_trash_children,
            trash::restore_object,
            trash::purge_object_now,
            search::quick_search,
            search::run_search,
            search::list_timeline,
            search::add_search_history,
            search::list_search_history,
            vault::get_settings,
            vault::update_settings,
            vault::set_ai_data_dir,
            pairing::pairing_info,
            pairing::rotate_token,
            backup::backup_now,
            backup::list_snapshots,
            backup::list_removable_drives,
            commands::system::queue_summary,
            commands::system::retry_failed_jobs,
            obsidian::import_obsidian_vault,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
