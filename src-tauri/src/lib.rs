use std::fs;
use std::io;
use std::path::{Path, PathBuf};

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

    if current_storage_dir.exists() {
        if fs::remove_dir_all(&current_storage_dir).is_err() {
            return;
        }
    }

    if copy_directory_contents(&legacy_storage_dir, &current_storage_dir).is_ok() {
        let _ = fs::write(marker_path, "1");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    migrate_legacy_webview_storage();

    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
