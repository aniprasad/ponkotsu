//! The user's own lines for the characters (Settings → Your lines), kept in
//! `<app data dir>/custom-lines.json`:
//!
//! ```json
//! { "capybara": { "muse": ["the yuzu is warm."], "welcomeBack": ["oh. you."] } }
//! ```
//!
//! Skin id, then line category, then the lines. Rust only checks the shape
//! and the size limits below; the frontend checks categories and
//! placeholders and merges the lines into the skins (`src/skins/customLines.ts`).
//! Only the overlay page writes the file, and every write replaces it whole.

use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
};

use tauri::{AppHandle, Manager, Runtime};

/// Skin id → line category → lines.
pub type CustomLines = BTreeMap<String, BTreeMap<String, Vec<String>>>;

const FILE_NAME: &str = "custom-lines.json";
const MAX_FILE_BYTES: usize = 256 * 1024;
const MAX_SKINS: usize = 200;
const MAX_CATEGORIES: usize = 64;
const MAX_LINES: usize = 100;
/// Generous: the settings window allows 40, but a hand-edited file may have longer lines.
const MAX_LINE_CHARS: usize = 200;
const MAX_KEY_CHARS: usize = 128;

fn file_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("no app data folder: {err}"))?;
    Ok(dir.join(FILE_NAME))
}

/// Reads the file; a missing (or blank) file means no lines yet.
fn read_from(path: &Path) -> Result<CustomLines, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(CustomLines::new()),
        Err(err) => return Err(format!("cannot read {}: {err}", path.display())),
    };
    if bytes.len() > MAX_FILE_BYTES {
        return Err(format!(
            "{} is larger than {} KB",
            path.display(),
            MAX_FILE_BYTES / 1024
        ));
    }
    let text =
        String::from_utf8(bytes).map_err(|_| format!("{} is not UTF-8 text", path.display()))?;
    // Notepad may add a byte order mark.
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    if text.trim().is_empty() {
        return Ok(CustomLines::new());
    }
    let lines: CustomLines = serde_json::from_str(text).map_err(|err| {
        format!(
            "{} should look like {{ \"skin id\": {{ \"category\": [\"a line\"] }} }}: {err}",
            path.display()
        )
    })?;
    check(&lines).map_err(|err| format!("{}: {err}", path.display()))?;
    Ok(lines)
}

/// Replaces the file (atomically), leaving out empty lists.
fn write_to(path: &Path, lines: &CustomLines) -> Result<(), String> {
    check(lines)?;
    let mut pruned = lines.clone();
    for categories in pruned.values_mut() {
        categories.retain(|_, list| !list.is_empty());
    }
    pruned.retain(|_, categories| !categories.is_empty());
    let mut json = serde_json::to_string_pretty(&pruned).map_err(|err| err.to_string())?;
    json.push('\n');
    if json.len() > MAX_FILE_BYTES {
        return Err(format!(
            "too many lines: {FILE_NAME} would be larger than {} KB",
            MAX_FILE_BYTES / 1024
        ));
    }
    let dir = path
        .parent()
        .ok_or_else(|| format!("{} has no folder", path.display()))?;
    fs::create_dir_all(dir).map_err(|err| format!("cannot create {}: {err}", dir.display()))?;
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, json).map_err(|err| format!("cannot write {}: {err}", temp.display()))?;
    fs::rename(&temp, path).map_err(|err| {
        let _ = fs::remove_file(&temp);
        format!("cannot replace {}: {err}", path.display())
    })
}

/// The size limits, which keep a damaged or hostile file from slowing the app down.
fn check(lines: &CustomLines) -> Result<(), String> {
    if lines.len() > MAX_SKINS {
        return Err(format!("lines for at most {MAX_SKINS} characters"));
    }
    for (skin, categories) in lines {
        check_key(skin, "character id")?;
        if categories.len() > MAX_CATEGORIES {
            return Err(format!("\"{skin}\": at most {MAX_CATEGORIES} categories"));
        }
        for (category, list) in categories {
            check_key(category, "category")?;
            if list.len() > MAX_LINES {
                return Err(format!(
                    "\"{skin}\".\"{category}\": at most {MAX_LINES} lines"
                ));
            }
            if list
                .iter()
                .any(|line| line.chars().count() > MAX_LINE_CHARS)
            {
                return Err(format!(
                    "\"{skin}\".\"{category}\": lines can be at most {MAX_LINE_CHARS} characters"
                ));
            }
        }
    }
    Ok(())
}

fn check_key(key: &str, what: &str) -> Result<(), String> {
    if key.trim().is_empty() || key.chars().count() > MAX_KEY_CHARS {
        return Err(format!("invalid {what} {key:?}"));
    }
    Ok(())
}

/// The user's lines (empty if there's no file yet). Fails if the file can't
/// be used; the frontend then leaves it alone.
#[tauri::command]
pub async fn read_custom_lines(app: AppHandle) -> Result<CustomLines, String> {
    read_from(&file_path(&app)?)
}

/// Saves the user's lines, replacing the whole file.
#[tauri::command]
pub async fn write_custom_lines(app: AppHandle, lines: CustomLines) -> Result<(), String> {
    write_to(&file_path(&app)?, &lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder under the system temp dir, removed when dropped.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "ponkotsu-custom-lines-{}-{name}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn file(&self) -> PathBuf {
            self.0.join(FILE_NAME)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn lines(entries: &[(&str, &str, &[&str])]) -> CustomLines {
        let mut lines = CustomLines::new();
        for (skin, category, list) in entries {
            lines.entry((*skin).into()).or_default().insert(
                (*category).into(),
                list.iter().map(|s| (*s).into()).collect(),
            );
        }
        lines
    }

    #[test]
    fn missing_or_blank_file_is_empty() {
        let dir = TempDir::new("missing");
        assert_eq!(read_from(&dir.file()), Ok(CustomLines::new()));
        fs::write(dir.file(), "\u{feff}  \n").unwrap();
        assert_eq!(read_from(&dir.file()), Ok(CustomLines::new()));
    }

    #[test]
    fn round_trip_leaves_out_empty_lists() {
        let dir = TempDir::new("round-trip");
        let saved = lines(&[
            (
                "capybara",
                "muse",
                &["the yuzu is warm.", "{name} likes baths"],
            ),
            ("capybara", "poke", &[]),
            ("pixel", "bye", &[]),
        ]);
        write_to(&dir.file(), &saved).unwrap();
        assert_eq!(
            read_from(&dir.file()),
            Ok(lines(&[(
                "capybara",
                "muse",
                &["the yuzu is warm.", "{name} likes baths"]
            )]))
        );
        assert!(!dir.file().with_extension("json.tmp").exists());
        // A second write replaces the first.
        write_to(&dir.file(), &CustomLines::new()).unwrap();
        assert_eq!(fs::read_to_string(dir.file()).unwrap(), "{}\n");
    }

    #[test]
    fn hand_edited_files_with_a_bom_are_read() {
        let dir = TempDir::new("bom");
        fs::write(dir.file(), "\u{feff}{ \"fluff\": { \"muse\": [\"hm.\"] } }").unwrap();
        assert_eq!(
            read_from(&dir.file()),
            Ok(lines(&[("fluff", "muse", &["hm."])]))
        );
    }

    #[test]
    fn bad_files_are_errors() {
        let dir = TempDir::new("bad");
        for text in [
            "{ not json",
            "[]",
            r#"{ "fluff": ["hm."] }"#,
            r#"{ "fluff": { "muse": [1] } }"#,
        ] {
            fs::write(dir.file(), text).unwrap();
            assert!(read_from(&dir.file()).is_err(), "{text}");
        }
        fs::write(dir.file(), vec![b' '; MAX_FILE_BYTES + 1]).unwrap();
        assert!(read_from(&dir.file()).is_err());
    }

    #[test]
    fn limits_are_enforced() {
        let long = "x".repeat(MAX_LINE_CHARS + 1);
        assert!(check(&lines(&[("fluff", "muse", &[long.as_str()])])).is_err());
        let ok = "é".repeat(MAX_LINE_CHARS);
        assert!(check(&lines(&[("fluff", "muse", &[ok.as_str()])])).is_ok());
        let many: Vec<&str> = vec!["hm."; MAX_LINES + 1];
        assert!(check(&lines(&[("fluff", "muse", &many)])).is_err());
        assert!(check(&lines(&[("", "muse", &["hm."])])).is_err());
        assert!(check(&lines(&[("fluff", " ", &["hm."])])).is_err());
        let dir = TempDir::new("limits");
        assert!(write_to(&dir.file(), &lines(&[("fluff", "muse", &[long.as_str()])])).is_err());
        assert!(!dir.file().exists());
    }
}
