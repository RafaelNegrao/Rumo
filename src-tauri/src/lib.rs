mod database;

use database::{Database, DatabaseSnapshot};
use serde_json::Value;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use tauri::{Manager, State};

const LEGACY_APP_IDENTIFIER: &str = "com.routefy.app";
const CURRENT_APP_IDENTIFIER: &str = "com.rumo.app";
const MIGRATION_MARKER_FILE: &str = ".legacy-storage-migrated";

fn copy_directory_contents(source: &Path, destination: &Path) -> io::Result<()> {
    fs::create_dir_all(destination)?;

    for entry in fs::read_dir(source)? {
        let entry = entry?;
        if entry.file_name() == "LOCK" {
            continue;
        }
        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());

        if source_path.is_dir() {
            copy_directory_contents(&source_path, &destination_path)?;
        } else {
            fs::copy(&source_path, &destination_path)?;
        }
    }

    Ok(())
}

fn resolve_local_app_data_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
}

fn migrate_legacy_webview_storage() {
    let Some(local_app_data) = resolve_local_app_data_dir() else {
        return;
    };

    let current_app_dir = local_app_data.join(CURRENT_APP_IDENTIFIER);
    let marker_path = current_app_dir.join(MIGRATION_MARKER_FILE);
    if marker_path.exists() {
        return;
    }

    let legacy_storage_dir = local_app_data
        .join(LEGACY_APP_IDENTIFIER)
        .join("EBWebView")
        .join("Default")
        .join("Local Storage");

    if !legacy_storage_dir.is_dir() {
        return;
    }

    let current_storage_dir = current_app_dir
        .join("EBWebView")
        .join("Default")
        .join("Local Storage");

    if current_storage_dir.exists() && fs::remove_dir_all(&current_storage_dir).is_err() {
        return;
    }

    if copy_directory_contents(&legacy_storage_dir, &current_storage_dir).is_ok() {
        let _ = fs::write(marker_path, "1");
    }
}

#[tauri::command]
fn db_load_snapshot(db: State<'_, Database>) -> Result<DatabaseSnapshot, String> {
    db.load_snapshot()
}

#[tauri::command]
fn db_save_collection(
    db: State<'_, Database>,
    collection: String,
    items: Vec<Value>,
) -> Result<(), String> {
    db.save_collection(&collection, &items)
}

#[tauri::command]
fn db_set_state(db: State<'_, Database>, key: String, value: Value) -> Result<(), String> {
    db.set_state(&key, &value)
}

#[tauri::command]
fn db_delete_state(db: State<'_, Database>, key: String) -> Result<(), String> {
    db.delete_state(&key)
}

#[tauri::command]
fn db_get_path(db: State<'_, Database>) -> String {
    db.path_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    migrate_legacy_webview_storage();

    tauri::Builder::default()
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Unable to resolve AppData dir: {e}"))?;
            let database = Database::open(&app_data_dir)?;
            app.manage(database);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db_load_snapshot,
            db_save_collection,
            db_set_state,
            db_delete_state,
            db_get_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
