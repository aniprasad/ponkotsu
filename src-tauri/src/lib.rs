//! Ponkotsu desktop host.
//!
//! The Rust side owns the transparent overlay window (spanning every display's
//! work area on Windows, the primary display's elsewhere), the tray menu, the
//! settings window, CPU and idle-time sampling, skin discovery and the user's
//! own lines. Everything the ducks do lives in the web frontend (`src/`). See
//! `docs/architecture.md` for the interfaces between the two.

mod autostart;
mod cpu;
mod custom_lines;
mod idle;
mod overlay;
mod qa_window;
mod screens;
mod settings_window;
mod skins;
mod tray;
#[cfg(windows)]
mod win32;
mod windows_watch;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    overlay::prepare_environment();

    let builder = tauri::Builder::default();

    // Must be registered first: launching Ponkotsu again exits the new
    // process instead of opening a second overlay.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|_app, _argv, _cwd| {}));

    // "Start Ponkotsu when I sign in", toggled from the settings window.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_autostart::Builder::new().build());

    builder
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            overlay::overlay_ready,
            overlay::overlay_cursor,
            overlay::overlay_screens,
            windows_watch::windows_supported,
            windows_watch::windows_snapshot,
            windows_watch::set_window_tracking,
            qa_window::qa_test_window,
            overlay::set_cursor_focus,
            overlay::save_focus,
            overlay::restore_focus,
            cpu::cpu_usage,
            idle::user_idle,
            skins::list_skins,
            skins::open_skins_folder,
            custom_lines::read_custom_lines,
            custom_lines::write_custom_lines,
            settings_window::open_settings,
            autostart::autostart_enabled,
            autostart::set_autostart,
            tray::set_tray_state,
        ])
        .setup(|app| {
            // Menu-bar style app: no Dock icon, no app menu.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            cpu::start_sampler();
            overlay::setup(app.handle())?;
            windows_watch::setup(app.handle());
            idle::start_sampler(app.handle());
            tray::setup(app.handle())?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Ponkotsu");
}
