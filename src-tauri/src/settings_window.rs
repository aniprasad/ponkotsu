//! The settings window (`settings.html`): a normal, decorated window that
//! lists the user's preferences. It's created when opened (tray "Settings…"
//! or a character's right-click menu) and destroyed when closed; closing it
//! never quits the app, because the overlay window stays. A settings window
//! that can't be brought back (its page is gone, say) is replaced.
//!
//! The window never stores anything itself: it sends changes to the overlay
//! page (`src/main.ts`), which applies and saves them (see
//! `docs/architecture.md`).

use std::{
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

use tauri::{
    AppHandle, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, window::Color,
};

use crate::overlay;

/// Label of the settings window.
pub const WINDOW_LABEL: &str = "settings";

const TITLE: &str = "Ponkotsu settings";
const PAGE: &str = "settings.html";
const SIZE: (f64, f64) = (834.0, 840.0);
const MIN_SIZE: (f64, f64) = (360.0, 400.0);

/// After destroying an unusable window, how long to wait for its label to be free.
const FORGET_TIMEOUT: Duration = Duration::from_secs(2);
const FORGET_POLL: Duration = Duration::from_millis(25);

/// Painted until the page has loaded, so opening it doesn't flash. Keep in
/// sync with `--bg` in `src/settings-ui/settings.css`.
const LIGHT_BACKGROUND: Color = Color(0xfb, 0xf9, 0xf5, 0xff);
const DARK_BACKGROUND: Color = Color(0x24, 0x21, 0x2c, 0xff);

/// Serialises opening, so two quick clicks can't create the window twice.
static OPENING: Mutex<()> = Mutex::new(());

/// Opens the settings window, or brings it to the front if it's already open.
///
/// Creating a window from the main thread can deadlock on Windows (WebView2),
/// so call this from an async command or another thread: see [`open_soon`].
pub fn open(app: &AppHandle) -> tauri::Result<()> {
    let _opening = OPENING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        if bring_to_front(&window) {
            return Ok(());
        }
        // Unusable: drop it, then open a fresh one.
        eprintln!("ponkotsu: the settings window was unusable; opening a new one");
        let _ = window.destroy();
        let waited = Instant::now();
        while app.get_webview_window(WINDOW_LABEL).is_some() && waited.elapsed() < FORGET_TIMEOUT {
            thread::sleep(FORGET_POLL);
        }
    }
    // The overlay follows the system theme, so it tells which background to paint.
    let dark = app
        .get_webview_window(overlay::WINDOW_LABEL)
        .and_then(|window| window.theme().ok())
        == Some(Theme::Dark);
    WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::App(PAGE.into()))
        .title(TITLE)
        .inner_size(SIZE.0, SIZE.1)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        .prevent_overflow()
        .resizable(true)
        .center()
        .focused(true)
        .background_color(if dark {
            DARK_BACKGROUND
        } else {
            LIGHT_BACKGROUND
        })
        .build()?;
    Ok(())
}

/// Shows and focuses the open settings window. False if it can't be: it's
/// gone, it lost its page, or showing or focusing it fails.
fn bring_to_front(window: &WebviewWindow) -> bool {
    if !has_page(window) {
        return false;
    }
    let _ = window.unminimize();
    window.show().is_ok() && window.set_focus().is_ok()
}

/// Whether the window still has its page. On Windows, `window.close()` in the
/// page makes WebView2 destroy only the webview's container (the window's
/// only child), which would leave an empty window behind.
#[cfg(windows)]
fn has_page(window: &WebviewWindow) -> bool {
    const GW_CHILD: u32 = 5;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn IsWindow(hwnd: isize) -> i32;
        fn GetWindow(hwnd: isize, cmd: u32) -> isize;
    }
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    let hwnd = hwnd.0 as isize;
    // SAFETY: plain queries; a stale handle only makes them return 0.
    unsafe { IsWindow(hwnd) != 0 && GetWindow(hwnd, GW_CHILD) != 0 }
}

#[cfg(not(windows))]
fn has_page(_window: &WebviewWindow) -> bool {
    true
}

/// Opens the settings window from a menu handler (see [`open`]).
pub fn open_soon(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(err) = open(&app) {
            eprintln!("ponkotsu: could not open the settings window: {err}");
        }
    });
}

/// Opens the settings window, or focuses it if it's already open.
#[tauri::command]
pub async fn open_settings(app: AppHandle) -> Result<(), String> {
    open(&app).map_err(|e| e.to_string())
}
