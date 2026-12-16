//! The overlay window: transparent, frameless, always on top and click-through.
//! On Windows it covers the bounding box of every display's work area, so the
//! ducks can live on every screen; elsewhere (and with one display) it covers
//! the primary display's work area. Each display's work-area bottom (the top
//! of the taskbar or Dock) is a floor. See [`crate::screens`].
//!
//! Startup order matters: the window is created hidden (see `tauri.conf.json`),
//! fitted here, and shown by the frontend through [`overlay_ready`] once it
//! has drawn something. On Windows it's made click-through and opted out of
//! full-screen detection before it's ever shown (a window covering a whole
//! display would otherwise make Windows treat it as a full-screen app: quiet
//! notifications, taskbar dropped). On Linux click-through is enabled right
//! after showing, because the native window has to exist first.
//!
//! The global cursor position is sampled here (~30 Hz) and sent to the
//! frontend as [`CURSOR_EVENT`] only when it changes, so an idle mouse costs
//! nothing in the webview. The frontend decides where the window accepts the
//! mouse (it knows where the ducks are) and toggles click-through itself.

use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

use serde::Deserialize;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent,
};

use crate::screens::{self, Area, Display, Frame, Layout, Remap, ScreensPayload};

/// Label of the overlay window (see `tauri.conf.json`).
pub const WINDOW_LABEL: &str = "main";

/// Event with the global cursor position relative to the overlay, in CSS
/// pixels: `[x, y]`, or `null` when unknown. Sent only when it changes.
pub const CURSOR_EVENT: &str = "overlay-cursor";

/// Event with the displays in overlay CSS pixels ([`ScreensPayload`]), sent to
/// the overlay page whenever they change (added, removed, moved, resized,
/// rescaled, taskbar moved...).
pub const SCREENS_EVENT: &str = "overlay-screens";

/// How often the cursor position is sampled.
const CURSOR_INTERVAL: Duration = Duration::from_millis(33);

/// Outside the focus area (see [`set_cursor_focus`]) cursor updates are sent
/// at most this often. Every event costs the webview a little CPU.
const UNFOCUSED_INTERVAL: Duration = Duration::from_millis(250);

/// How many cursor samples between refreshes of the cached window geometry.
const GEOMETRY_REFRESH_TICKS: u32 = 30;

/// How often to check whether the work area changed (taskbar moved or resized,
/// resolution changed, monitor plugged in...). The check is cheap.
const REFIT_INTERVAL: Duration = Duration::from_secs(2);

/// Delay before re-fitting after a scale-factor change, so the OS can finish
/// moving the window first.
const SCALE_CHANGE_SETTLE: Duration = Duration::from_millis(250);

/// At most this many forced refits per [`FORCED_REFIT_WINDOW`]: a refit can
/// change the window's DPI, which makes tao resize it, which asks for another
/// refit. Beyond the limit the regular poll still corrects the window.
const MAX_FORCED_REFITS: usize = 3;
const FORCED_REFIT_WINDOW: Duration = Duration::from_secs(2);

/// Where the overlay's client area starts (physical px) and its scale factor.
#[derive(Clone, Copy, Debug)]
struct Geometry {
    origin: PhysicalPosition<i32>,
    scale: f64,
}

/// A rectangle in overlay CSS pixels.
#[derive(Deserialize, Clone, Copy, Debug)]
pub struct CssRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl CssRect {
    fn contains(&self, (x, y): (f64, f64)) -> bool {
        x >= self.x && y >= self.y && x <= self.x + self.width && y <= self.y + self.height
    }
}

#[derive(Default)]
struct OverlayState {
    /// The area most recently applied to the window.
    applied: Mutex<Option<Area>>,
    /// The displays as last sent to the frontend, the window frame they were
    /// measured in, and the physical layout behind them.
    screens: Mutex<Option<(ScreensPayload, Frame, Layout)>>,
    /// Set once the frontend has shown the window.
    shown: AtomicBool,
    /// Set when the window moved, so the cursor watcher re-reads its geometry.
    geometry_stale: AtomicBool,
    /// Where cursor updates are sent at full rate; `None` means everywhere.
    focus: Mutex<Option<Vec<CssRect>>>,
    /// The window that had the keyboard focus before a popup menu opened.
    #[cfg(windows)]
    saved_foreground: Mutex<Option<isize>>,
}

/// Process-level tweaks that must run before the windowing system starts.
pub fn prepare_environment() {
    // Wayland doesn't let apps position their windows, keep them on top or read
    // the global cursor position, and the overlay needs all three. Prefer
    // XWayland when it's available (GTK falls back to Wayland if it isn't),
    // unless the user picked a backend themselves.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some() && std::env::var_os("GDK_BACKEND").is_none() {
        // SAFETY: runs at the very start of `main`, before any other thread exists.
        unsafe { std::env::set_var("GDK_BACKEND", "x11,wayland") };
    }
}

/// Fits the (still hidden) overlay to the displays, keeps it fitted, and
/// starts the cursor watcher.
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    app.manage(OverlayState::default());
    let window = app
        .get_webview_window(WINDOW_LABEL)
        .expect("the overlay window is declared in tauri.conf.json");
    if let Some(layout) = refit(&window, true) {
        publish(&window, &layout);
    }
    // Before the window is ever shown (see `overlay_ready`).
    #[cfg(windows)]
    {
        window.set_ignore_cursor_events(true)?;
        set_non_rude(&window);
    }

    // Moving to another monitor or changing the display scale also changes the
    // work area in physical pixels; refit soon instead of at the next poll.
    let (wake, wakeups) = mpsc::channel::<()>();
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::ScaleFactorChanged { .. } => {
            mark_geometry_stale(&handle);
            let _ = wake.send(());
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => mark_geometry_stale(&handle),
        _ => {}
    });

    let handle = app.clone();
    thread::Builder::new()
        .name("overlay-refit".into())
        .spawn(move || {
            let mut forced: Vec<Instant> = Vec::new();
            loop {
                let force = match wakeups.recv_timeout(REFIT_INTERVAL) {
                    Ok(()) => {
                        thread::sleep(SCALE_CHANGE_SETTLE);
                        while wakeups.try_recv().is_ok() {}
                        forced.retain(|at| at.elapsed() < FORCED_REFIT_WINDOW);
                        let allowed = forced.len() < MAX_FORCED_REFITS;
                        if allowed {
                            forced.push(Instant::now());
                        }
                        allowed
                    }
                    Err(RecvTimeoutError::Timeout) => false,
                    Err(RecvTimeoutError::Disconnected) => break,
                };
                let Some(window) = handle.get_webview_window(WINDOW_LABEL) else {
                    break;
                };
                if let Some(layout) = refit(&window, force) {
                    publish(&window, &layout);
                }
            }
        })?;

    let handle = app.clone();
    thread::Builder::new()
        .name("overlay-cursor".into())
        .spawn(move || watch_cursor(handle))?;
    Ok(())
}

fn mark_geometry_stale(app: &AppHandle) {
    if let Some(state) = app.try_state::<OverlayState>() {
        state.geometry_stale.store(true, Ordering::Relaxed);
    }
}

/// Moves and resizes the overlay to cover the target area if it changed (or
/// always, when `force` is set), and returns the layout it was fitted to.
fn refit(window: &WebviewWindow, force: bool) -> Option<Layout> {
    let layout = target_layout(window)?;
    let area = layout.area;
    let state = window.state::<OverlayState>();
    let applied = *state.applied.lock().unwrap() == Some(area);
    // On Windows, also check where the window really is: tao resizes it by
    // itself when its DPI changes.
    if !force && applied && (!cfg!(windows) || window_covers(window, area)) {
        return Some(layout);
    }
    // Don't hold the lock here: applying dispatches to the main thread.
    match apply_area(window, area) {
        Ok(()) => *state.applied.lock().unwrap() = Some(area),
        Err(err) => eprintln!("ponkotsu: failed to fit the overlay to {area:?}: {err}"),
    }
    state.geometry_stale.store(true, Ordering::Relaxed);
    Some(layout)
}

fn window_covers(window: &WebviewWindow, area: Area) -> bool {
    let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return true;
    };
    position == PhysicalPosition::new(area.x, area.y)
        && size == PhysicalSize::new(area.width, area.height)
}

/// What the overlay should cover: on Windows the bounding box of every
/// display's work area, elsewhere (and with one display) the primary display's
/// work area, or the whole display if the platform doesn't report a usable work
/// area. In debug builds, `PONKOTSU_OVERLAY_STRIP` can shrink a single display
/// to a strip (see [`dev_strip_height`]).
fn target_layout(window: &WebviewWindow) -> Option<Layout> {
    let primary = window.primary_monitor().ok().flatten();
    let mut monitors = window.available_monitors().unwrap_or_default();
    if monitors.is_empty() {
        monitors.extend(
            primary
                .clone()
                .or_else(|| window.current_monitor().ok().flatten()),
        );
    }
    let displays = monitors
        .iter()
        .enumerate()
        .map(|(i, monitor)| {
            let (position, size, work) = (monitor.position(), monitor.size(), monitor.work_area());
            Display {
                id: monitor
                    .name()
                    .cloned()
                    .unwrap_or_else(|| format!("display{}", i + 1)),
                primary: primary
                    .as_ref()
                    .is_some_and(|p| p.position() == position && p.size() == size),
                scale: monitor.scale_factor(),
                bounds: Area {
                    x: position.x,
                    y: position.y,
                    width: size.width,
                    height: size.height,
                },
                work: Area {
                    x: work.position.x,
                    y: work.position.y,
                    width: work.size.width,
                    height: work.size.height,
                },
            }
        })
        .collect();
    screens::layout_from(
        displays,
        cfg!(windows),
        dev_strip_height(),
        dev_full_monitor(),
    )
}

/// The window's client area (physical px) and scale factor, as it really is.
fn frame(window: &WebviewWindow) -> Option<Frame> {
    let origin = window.inner_position().ok()?;
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    (scale.is_finite() && scale > 0.0).then_some(Frame {
        x: origin.x,
        y: origin.y,
        width: size.width,
        height: size.height,
        scale,
    })
}

/// Sends the displays to the overlay page if they changed since last time,
/// measured against where the window really is. Returns the current payload.
fn publish(window: &WebviewWindow, layout: &Layout) -> Option<ScreensPayload> {
    let frame = frame(window)?;
    let (size, screens) = screens::screens_css(layout, frame);
    let state = window.state::<OverlayState>();
    let payload = {
        let mut published = state.screens.lock().unwrap();
        if let Some((payload, at, stored)) = published.as_mut()
            && payload.same_as(frame.scale, size, &screens)
        {
            // Same layout in CSS px (say, the whole desktop shifted): nothing
            // moves for the frontend, but later remaps start from here.
            *at = frame;
            *stored = layout.clone();
            return Some(payload.clone());
        }
        let (seq, remap) = match published.as_ref() {
            Some((payload, at, _)) => (payload.seq + 1, Remap::between(*at, frame)),
            None => (0, Remap::IDENTITY),
        };
        let payload = ScreensPayload {
            seq,
            scale: frame.scale,
            size,
            screens,
            remap,
        };
        *published = Some((payload.clone(), frame, layout.clone()));
        payload
    };
    if let Err(err) = window.emit_to(WINDOW_LABEL, SCREENS_EVENT, payload.clone()) {
        eprintln!("ponkotsu: failed to send the displays: {err}");
    }
    Some(payload)
}

/// The latest published layout: its `seq`, the window frame it was measured
/// in, and the displays in physical px. Used by the window tracker.
#[cfg(windows)]
pub fn current_layout(app: &AppHandle) -> Option<(u64, Frame, Layout)> {
    let state = app.try_state::<OverlayState>()?;
    let published = state.screens.lock().unwrap();
    published
        .as_ref()
        .map(|(payload, frame, layout)| (payload.seq, *frame, layout.clone()))
}

/// Dev-only measurement switch, read once: `PONKOTSU_OVERLAY_STRIP=<px>` makes
/// the overlay cover only the bottom `<px>` (CSS px) of the work area, at full
/// width and on the same floor line. Anything higher up is clipped. Only with
/// one display (ignored when the overlay spans several), and only in debug
/// builds: release builds ignore it.
#[cfg(debug_assertions)]
fn dev_strip_height() -> Option<f64> {
    const VAR: &str = "PONKOTSU_OVERLAY_STRIP";
    static STRIP: std::sync::OnceLock<Option<f64>> = std::sync::OnceLock::new();
    *STRIP.get_or_init(|| {
        let raw = std::env::var(VAR).ok()?;
        match raw.trim().parse::<f64>() {
            Ok(px) if px.is_finite() && px >= 1.0 => {
                eprintln!(
                    "ponkotsu: {VAR}: the overlay covers only the bottom {px} px of the work area"
                );
                Some(px)
            }
            _ => {
                eprintln!(
                    "ponkotsu: {VAR}={raw:?} ignored: expected a height in CSS px, such as 300"
                );
                None
            }
        }
    })
}

#[cfg(not(debug_assertions))]
fn dev_strip_height() -> Option<f64> {
    None
}

/// Dev-only QA switch, read once: `PONKOTSU_OVERLAY_FULL_MONITOR=1` makes the
/// overlay cover the primary display's whole bounds (taskbar included) as one
/// screen, whatever other displays exist: the layout an auto-hidden taskbar
/// gives. It shows whether Windows treats the overlay as a full-screen app
/// (see `set_non_rude`). Debug builds only: release builds ignore it.
#[cfg(debug_assertions)]
fn dev_full_monitor() -> bool {
    const VAR: &str = "PONKOTSU_OVERLAY_FULL_MONITOR";
    static FULL: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *FULL.get_or_init(|| {
        let on = std::env::var(VAR)
            .is_ok_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
        if on {
            eprintln!(
                "ponkotsu: {VAR}: the overlay covers the primary display's whole bounds as one screen"
            );
        }
        on
    })
}

#[cfg(not(debug_assertions))]
fn dev_full_monitor() -> bool {
    false
}

fn apply_area(window: &WebviewWindow, area: Area) -> tauri::Result<()> {
    let size = PhysicalSize::new(area.width, area.height);
    // GTK shrinks non-resizable windows to their content's natural size;
    // pinning min = max = target makes it keep ours.
    #[cfg(target_os = "linux")]
    {
        window.set_max_size(None::<PhysicalSize<u32>>)?;
        window.set_min_size(Some(size))?;
        window.set_max_size(Some(size))?;
    }
    window.set_position(PhysicalPosition::new(area.x, area.y))?;
    window.set_size(size)?;
    Ok(())
}

fn geometry(window: &WebviewWindow) -> Option<Geometry> {
    let origin = window.inner_position().ok()?;
    let scale = window.scale_factor().ok()?;
    (scale.is_finite() && scale > 0.0).then_some(Geometry { origin, scale })
}

/// The cursor relative to the overlay in CSS px, or `None` if unknown.
fn cursor_in(window: &WebviewWindow, geometry: Geometry) -> Option<(f64, f64)> {
    let (x, y) = global_cursor(window)?;
    Some((
        (x - f64::from(geometry.origin.x)) / geometry.scale,
        (y - f64::from(geometry.origin.y)) / geometry.scale,
    ))
}

/// The global cursor position in physical pixels.
///
/// On Windows this reads it directly (it's thread-safe and exactly what tao
/// does), which saves the watcher a round trip to the main thread 30 times a
/// second.
#[cfg(windows)]
fn global_cursor(_window: &WebviewWindow) -> Option<(f64, f64)> {
    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetCursorPos(point: *mut Point) -> i32;
    }
    let mut point = Point { x: 0, y: 0 };
    // SAFETY: GetCursorPos only writes to the POINT it is given.
    let ok = unsafe { GetCursorPos(&mut point) } != 0;
    ok.then_some((f64::from(point.x), f64::from(point.y)))
}

#[cfg(not(windows))]
fn global_cursor(window: &WebviewWindow) -> Option<(f64, f64)> {
    let cursor = window.cursor_position().ok()?;
    // On native Wayland the position is always reported as (0, 0).
    if cfg!(target_os = "linux") && cursor.x == 0.0 && cursor.y == 0.0 {
        return None;
    }
    Some((cursor.x, cursor.y))
}

/// Samples the cursor and emits [`CURSOR_EVENT`] whenever it changes: at full
/// rate inside the focus area, at most every [`UNFOCUSED_INTERVAL`] outside.
fn watch_cursor(app: AppHandle) {
    let mut sent: Option<Option<(f64, f64)>> = None;
    let mut sent_at: Option<Instant> = None;
    let mut sent_in_focus = true;
    let mut cached: Option<Geometry> = None;
    let mut tick: u32 = 0;
    loop {
        thread::sleep(CURSOR_INTERVAL);
        let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
            break;
        };
        let state = window.state::<OverlayState>();
        if !state.shown.load(Ordering::Relaxed) {
            continue;
        }
        if cached.is_none()
            || tick.is_multiple_of(GEOMETRY_REFRESH_TICKS)
            || state.geometry_stale.swap(false, Ordering::Relaxed)
        {
            cached = geometry(&window);
        }
        tick = tick.wrapping_add(1);

        let position = cached.and_then(|geometry| cursor_in(&window, geometry));
        if sent == Some(position) {
            continue;
        }
        let in_focus = match (position, state.focus.lock().unwrap().as_deref()) {
            (Some(point), Some(areas)) => areas.iter().any(|area| area.contains(point)),
            _ => true,
        };
        // Leaving the focus area is reported at once, so hit tests don't go stale.
        let due = in_focus
            || sent_in_focus
            || sent_at.is_none_or(|at| at.elapsed() >= UNFOCUSED_INTERVAL);
        if due && app.emit(CURSOR_EVENT, position).is_ok() {
            sent = Some(position);
            sent_at = Some(Instant::now());
            sent_in_focus = in_focus;
        }
    }
}

/// Sets where the frontend needs full-rate cursor updates (overlay CSS px),
/// typically around each duck. `None` means everywhere (the default).
#[tauri::command]
pub fn set_cursor_focus(window: WebviewWindow, areas: Option<Vec<CssRect>>) {
    *window.state::<OverlayState>().focus.lock().unwrap() = areas;
}

/// Shows the overlay and makes it click-through. Called once by the frontend
/// after its first render.
#[tauri::command]
pub fn overlay_ready(window: WebviewWindow) -> Result<(), String> {
    // Windows: click-through and out of full-screen detection BEFORE showing
    // (setup did both already; repeating is cheap and keeps the order safe).
    #[cfg(windows)]
    {
        window
            .set_ignore_cursor_events(true)
            .map_err(|e| e.to_string())?;
        set_non_rude(&window);
        window.show().map_err(|e| e.to_string())?;
    }
    // Elsewhere only after `show()`: on Linux the native window must exist first.
    #[cfg(not(windows))]
    {
        window.show().map_err(|e| e.to_string())?;
        window
            .set_ignore_cursor_events(true)
            .map_err(|e| e.to_string())?;
    }
    window
        .state::<OverlayState>()
        .shown
        .store(true, Ordering::Relaxed);
    Ok(())
}

/// The displays in overlay CSS px, as last sent with [`SCREENS_EVENT`].
#[tauri::command]
pub fn overlay_screens(window: WebviewWindow) -> Option<ScreensPayload> {
    if let Some((payload, _, _)) = window
        .state::<OverlayState>()
        .screens
        .lock()
        .unwrap()
        .as_ref()
    {
        return Some(payload.clone());
    }
    publish(&window, &target_layout(&window)?)
}

/// Tells the Windows shell the overlay is never a full-screen app, even though
/// it can cover a whole display (it would otherwise quieten notifications and
/// drop the taskbar behind other windows). Must be set before showing.
#[cfg(windows)]
fn set_non_rude(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let name: Vec<u16> = "NonRudeHWND\0".encode_utf16().collect();
    // SAFETY: stores a flag under a property name on our own window; the
    // string is NUL-terminated and outlives the call.
    let ok = unsafe { win32::SetPropW(hwnd.0 as isize, name.as_ptr(), 1) } != 0;
    if !ok {
        eprintln!("ponkotsu: couldn't opt the overlay out of full-screen detection");
    }
}

/// The global cursor position relative to the overlay's top-left corner, in
/// CSS pixels, or `None` if it can't be determined. The point may lie outside
/// the overlay (for example over the taskbar).
#[tauri::command]
pub fn overlay_cursor(window: WebviewWindow) -> Option<(f64, f64)> {
    cursor_in(&window, geometry(&window)?)
}

/// Remembers which window has the keyboard focus. Call it before showing a
/// popup menu: on Windows the menu has to activate the overlay, which would
/// otherwise keep the focus after the menu closes. No-op elsewhere.
#[tauri::command]
pub fn save_focus(window: WebviewWindow) {
    #[cfg(windows)]
    {
        let own = window.hwnd().map(|hwnd| hwnd.0 as isize).ok();
        // SAFETY: plain Win32 query without arguments.
        let foreground = unsafe { win32::GetForegroundWindow() };
        let saved = (foreground != 0 && Some(foreground) != own).then_some(foreground);
        *window
            .state::<OverlayState>()
            .saved_foreground
            .lock()
            .unwrap() = saved;
    }
    #[cfg(not(windows))]
    let _ = window;
}

/// Gives the keyboard focus back to the window saved by [`save_focus`], if
/// the overlay still has it. Call it after the popup menu closed.
#[tauri::command]
pub fn restore_focus(window: WebviewWindow) {
    #[cfg(windows)]
    {
        let saved = window
            .state::<OverlayState>()
            .saved_foreground
            .lock()
            .unwrap()
            .take();
        let own = window.hwnd().map(|hwnd| hwnd.0 as isize).ok();
        // SAFETY: plain Win32 calls; a stale handle just makes the call fail.
        unsafe {
            if let Some(saved) = saved
                && Some(win32::GetForegroundWindow()) == own
            {
                win32::SetForegroundWindow(saved);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = window;
}

#[cfg(windows)]
mod win32 {
    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn GetForegroundWindow() -> isize;
        pub fn SetForegroundWindow(hwnd: isize) -> i32;
        pub fn SetPropW(hwnd: isize, name: *const u16, data: isize) -> i32;
    }
}
