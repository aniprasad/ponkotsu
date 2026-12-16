//! "Start Ponkotsu when I sign in" (the settings window), on top of
//! `tauri-plugin-autostart`. The OS keeps the state, so it's always read back
//! from there.
//!
//! On Windows, turning it on writes a `Ponkotsu` value under
//! `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, plus an "enabled"
//! mark under `...\Explorer\StartupApproved\Run` (what Task Manager's Startup
//! apps toggles). Two fixes on top of the plugin:
//!
//! - It writes the Run value as the bare path plus a space. An unquoted path
//!   with spaces (`C:\Program Files\...`) can start the wrong program or none,
//!   so [`set_autostart`] rewrites it as the quoted path ([`run_command`]).
//! - It only removes the Run value when it's turned off, so
//!   [`set_autostart`] removes the mark too: nothing of Ponkotsu is left.

use std::path::Path;

use tauri::AppHandle;
use tauri_plugin_autostart::ManagerExt;

/// Whether Ponkotsu starts when the user signs in.
#[tauri::command]
pub async fn autostart_enabled(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|err| err.to_string())
}

/// Turns starting at sign-in on or off. Returns the state the OS now reports.
#[tauri::command]
pub async fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch.enable().map_err(|err| err.to_string())?;
        #[cfg(windows)]
        match std::env::current_exe() {
            Ok(exe) => win::quote_run_value(&app.package_info().name, &run_command(&exe)),
            Err(err) => eprintln!("ponkotsu: could not quote the startup command: {err}"),
        }
    } else {
        autolaunch.disable().map_err(|err| err.to_string())?;
        #[cfg(windows)]
        win::forget_startup_approval(&app.package_info().name);
    }
    autolaunch.is_enabled().map_err(|err| err.to_string())
}

/// The command Windows runs at sign-in: the executable's full path in quotes
/// (so a path with spaces is one program), with nothing after it.
#[cfg_attr(not(windows), allow(dead_code))]
fn run_command(exe: &Path) -> String {
    format!("\"{}\"", exe.display())
}

#[cfg(windows)]
mod win {
    use windows_registry::{CURRENT_USER, Key, LOCAL_MACHINE};

    pub const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const STARTUP_APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    /// `HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND)`: no such key or value.
    const NOT_FOUND: i32 = 0x8007_0002_u32 as i32;

    /// Sets the app's Run value to `command` wherever the plugin wrote it (it
    /// tries `HKLM` first, which only works as administrator, then `HKCU`).
    pub fn quote_run_value(name: &str, command: &str) {
        for root in [LOCAL_MACHINE, CURRENT_USER] {
            if let Err(err) = rewrite(root, RUN, name, command) {
                eprintln!("ponkotsu: could not quote the startup command: {err}");
            }
        }
    }

    /// Sets the string value `name` under `path` to `value`, if it exists.
    /// Leaves it alone (and succeeds) when it doesn't.
    pub fn rewrite(
        root: &Key,
        path: &str,
        name: &str,
        value: &str,
    ) -> windows_registry::Result<()> {
        let current = root.open(path).and_then(|key| key.get_string(name));
        match current {
            Ok(current) if current == value => Ok(()),
            Ok(_) => root.options().write().open(path)?.set_string(name, value),
            Err(err) if err.code().0 == NOT_FOUND => Ok(()),
            Err(err) => Err(err),
        }
    }

    /// Removes the app's "enabled" mark under `StartupApproved\Run` (current
    /// user only). Best effort: a missing mark is fine, other failures are logged.
    pub fn forget_startup_approval(name: &str) {
        let removed = CURRENT_USER
            .options()
            .write()
            .open(STARTUP_APPROVED)
            .and_then(|key| key.remove_value(name));
        if let Err(err) = removed
            && err.code().0 != NOT_FOUND
        {
            eprintln!("ponkotsu: could not remove the startup mark for {name}: {err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_command_is_the_quoted_path_without_a_trailing_space() {
        let exe = Path::new(r"C:\Program Files\Ponkotsu\ponkotsu.exe");
        assert_eq!(
            run_command(exe),
            r#""C:\Program Files\Ponkotsu\ponkotsu.exe""#
        );
        let plain = Path::new(r"C:\Users\me\AppData\Local\Ponkotsu\ponkotsu.exe");
        assert_eq!(
            run_command(plain),
            r#""C:\Users\me\AppData\Local\Ponkotsu\ponkotsu.exe""#
        );
    }

    /// Against the real registry, in a throwaway key under `HKCU\Software`.
    #[cfg(windows)]
    #[test]
    fn the_plugins_value_is_rewritten_quoted() {
        use windows_registry::CURRENT_USER;

        /// Removes the throwaway key, even if the test fails.
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = CURRENT_USER.remove_tree(&self.0);
            }
        }

        let path = format!(r"Software\Ponkotsu-test-{}", std::process::id());
        let cleanup = Cleanup(path.clone());
        let _ = CURRENT_USER.remove_tree(&path);
        let exe = Path::new(r"C:\Program Files\Ponkotsu\ponkotsu.exe");
        let command = run_command(exe);
        {
            let key = CURRENT_USER.create(&path).unwrap();
            // What the plugin writes: the bare path and a space.
            key.set_string("Ponkotsu", format!("{} ", exe.display()))
                .unwrap();
        }
        win::rewrite(CURRENT_USER, &path, "Ponkotsu", &command).unwrap();
        // Values and keys that aren't there are left alone.
        win::rewrite(CURRENT_USER, &path, "Someone else", &command).unwrap();
        win::rewrite(
            CURRENT_USER,
            r"Software\Ponkotsu-no-such-key",
            "Ponkotsu",
            &command,
        )
        .unwrap();

        let key = CURRENT_USER.open(&path).unwrap();
        assert_eq!(key.get_string("Ponkotsu").unwrap(), command);
        assert!(key.get_string("Someone else").is_err());
        assert!(CURRENT_USER.open(r"Software\Ponkotsu-no-such-key").is_err());
        drop(key);
        drop(cleanup);
        assert!(CURRENT_USER.open(&path).is_err(), "the test key is removed");
    }
}
