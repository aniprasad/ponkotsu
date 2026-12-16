//! Skin discovery. A skin is a folder with a `skin.json` and images.
//!
//! Bundled skins ship in `<resource dir>/skins/<id>/`; user skins live in
//! `<app data dir>/skins/<id>/`. This module only finds the folders and reads
//! their manifests: parsing, validation and the "user skin overrides the
//! bundled skin with the same id" rule live in the frontend (`src/skins/`).
//! Both folders are in the asset-protocol scope (see `tauri.conf.json`), so
//! the webview can load the images directly.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_opener::OpenerExt;

const MANIFEST_FILE: &str = "skin.json";
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;

#[derive(Serialize, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
pub enum SkinSource {
    Bundled,
    User,
}

/// One skin folder, as returned by [`list_skins`].
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SkinFolder {
    /// Folder name; used as the skin id.
    id: String,
    source: SkinSource,
    /// Absolute path of the folder.
    path: String,
    /// Raw text of `skin.json`, if it could be read.
    manifest: Option<String>,
    /// Why `skin.json` couldn't be read.
    error: Option<String>,
}

/// `<app data dir>/skins`, where users put their own skins.
pub fn user_skins_dir<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<PathBuf> {
    Ok(app.path().app_data_dir()?.join("skins"))
}

fn bundled_skins_dir<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<PathBuf> {
    Ok(app.path().resource_dir()?.join("skins"))
}

fn scan(dir: &Path, source: SkinSource, out: &mut Vec<SkinFolder>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut found: Vec<SkinFolder> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .filter_map(|path| {
            let id = path.file_name()?.to_str()?.to_owned();
            if id.starts_with('.') {
                return None;
            }
            let (manifest, error) = match read_manifest(&path) {
                Ok(text) => (Some(text), None),
                Err(err) => (None, Some(err)),
            };
            Some(SkinFolder {
                id,
                source,
                path: path.to_string_lossy().into_owned(),
                manifest,
                error,
            })
        })
        .collect();
    found.sort_by(|a, b| a.id.cmp(&b.id));
    out.extend(found);
}

fn read_manifest(dir: &Path) -> Result<String, String> {
    let file = dir.join(MANIFEST_FILE);
    let meta = fs::metadata(&file).map_err(|_| format!("{MANIFEST_FILE} is missing"))?;
    if meta.len() > MAX_MANIFEST_BYTES {
        return Err(format!(
            "{MANIFEST_FILE} is larger than {MAX_MANIFEST_BYTES} bytes"
        ));
    }
    fs::read_to_string(&file).map_err(|err| format!("cannot read {MANIFEST_FILE}: {err}"))
}

/// Every skin folder: bundled ones first, then the user's, each sorted by id.
/// Ids may repeat across the two sources.
#[tauri::command]
pub async fn list_skins(app: AppHandle) -> Vec<SkinFolder> {
    let mut folders = Vec::new();
    match bundled_skins_dir(&app) {
        Ok(dir) => scan(&dir, SkinSource::Bundled, &mut folders),
        Err(err) => eprintln!("ponkotsu: no resource dir: {err}"),
    }
    match user_skins_dir(&app) {
        Ok(dir) => scan(&dir, SkinSource::User, &mut folders),
        Err(err) => eprintln!("ponkotsu: no app data dir: {err}"),
    }
    folders
}

/// Creates the user skins folder if needed and opens it in the file manager.
pub fn open_user_skins_folder<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = user_skins_dir(app).map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| format!("cannot open {}: {e}", dir.display()))?;
    Ok(dir)
}

/// Opens the user skins folder; returns its path.
#[tauri::command]
pub async fn open_skins_folder(app: AppHandle) -> Result<String, String> {
    open_user_skins_folder(&app).map(|dir| dir.to_string_lossy().into_owned())
}
