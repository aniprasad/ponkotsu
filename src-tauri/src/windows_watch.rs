//! Window tracking for "sitting on windows" (Windows only: elsewhere
//! [`windows_supported`] is false and the rest are no-ops).
//!
//! The overlay page says what it needs with [`set_window_tracking`]:
//! - `off` (the default): nothing runs at all: no thread, no hooks, no events.
//! - `watch` (someone sits on a window): a few rare WinEvent hooks (foreground,
//!   move/size, minimize, show/hide/destroy, cloak) plus a 4 Hz poll, and
//!   ~60 Hz while any window moves.
//! - `fast` (someone is falling, thrown or held): ~60 Hz.
//!
//! A scan of every window takes ~0.05 ms. Snapshots go to the overlay page as
//! [`WINDOWS_EVENT`] only when something changed, and [`windows_snapshot`]
//! makes one on demand. Coordinates are the overlay CSS px of the screens
//! layout `layoutSeq` (see `screens.rs`).
//!
//! Privacy: positions, sizes and a few flags only. Never titles, contents or
//! process names; nothing is logged or leaves the PC. Class names are read only
//! to recognise the shell's desktop, taskbars, menus and tooltips, and process
//! ids only to recognise Ponkotsu's own windows.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::screens::RectCss;

/// Event with a [`WindowsPayload`], sent to the overlay page when it changes.
pub const WINDOWS_EVENT: &str = "overlay-windows";

/// Where a window's caption buttons are (overlay CSS px from `side`).
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct CaptionZone {
    pub side: &'static str,
    pub width: f64,
}

/// One window as the frontend sees it (`WindowInfo` in `src/overlay/types.ts`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct WindowCss {
    pub id: i64,
    pub rect: RectCss,
    pub eligible: bool,
    pub maximized: bool,
    pub fullscreen: bool,
    pub focused: bool,
    pub moving: bool,
    pub topmost: bool,
    pub transient: bool,
    pub caption_zone: CaptionZone,
}

/// The desktop's windows, front to back (`WindowSnapshot` in `src/overlay/types.ts`,
/// with the backend's own screens `layoutSeq`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct WindowsPayload {
    pub seq: u64,
    pub layout_seq: u64,
    pub windows: Vec<WindowCss>,
}

/// What the overlay page needs (see the module docs).
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Off,
    Watch,
    Fast,
}

/// Whether the desktop's windows can be tracked here.
#[tauri::command]
pub fn windows_supported() -> bool {
    cfg!(windows)
}

/// A fresh snapshot of the desktop's windows, or `None` where unsupported.
#[tauri::command]
pub async fn windows_snapshot(app: AppHandle) -> Option<WindowsPayload> {
    #[cfg(windows)]
    {
        win::snapshot(&app)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        None
    }
}

/// Which window updates the overlay page needs. `ids` are the windows someone
/// sits on (any window moving already speeds the updates up, so they're only
/// informational for now).
#[tauri::command]
pub fn set_window_tracking(app: AppHandle, mode: Mode, ids: Option<Vec<i64>>) {
    let _ = ids;
    #[cfg(windows)]
    win::set_tracking(&app, mode);
    #[cfg(not(windows))]
    let _ = (app, mode);
}

/// Prepares the tracker (the thread itself only starts when first needed).
pub fn setup(app: &AppHandle) {
    #[cfg(windows)]
    win::setup(app);
    #[cfg(not(windows))]
    let _ = app;
}

/// Asks for a rescan soon (the QA helper moved one of its windows).
#[cfg(all(windows, debug_assertions))]
pub fn nudge(app: &AppHandle) {
    win::nudge(app);
}

/// Turning what the scan read into what the frontend sees. Pure, so it's
/// unit-tested everywhere.
#[cfg(any(windows, test))]
mod facts {
    use super::{CaptionZone, WindowCss};
    use crate::screens::{self, Area, Display, Frame};

    pub const WS_CAPTION: u32 = 0x00C0_0000;
    pub const WS_THICKFRAME: u32 = 0x0004_0000;
    pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
    pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    pub const WS_EX_APPWINDOW: u32 = 0x0004_0000;
    pub const WS_EX_LAYOUTRTL: u32 = 0x0040_0000;

    /// Three caption buttons of 46 epx (Windows 10 and 11), plus a margin.
    const CAPTION_ZONE_EPX: f64 = 154.0;
    /// The smallest window (CSS px) a character can sit on.
    const MIN_ELIGIBLE: (f64, f64) = (100.0, 50.0);

    /// Whose window it is. The overlay itself is never listed.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Owner {
        Other,
        /// Ponkotsu's own (the settings window): it covers characters, never carries them.
        Ponkotsu,
        /// A QA test window: like any app window.
        QaTest,
    }

    /// What the shell window class says about it.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum Shell {
        None,
        Taskbar,
        Menu,
        Tooltip,
    }

    /// What the scan read about one window (physical px).
    #[derive(Clone, Copy, Debug)]
    pub struct Facts {
        pub id: isize,
        pub rect: Area,
        pub style: u32,
        pub ex_style: u32,
        pub owned: bool,
        pub maximized: bool,
        pub owner: Owner,
        pub shell: Shell,
        pub focused: bool,
        pub moving: bool,
    }

    /// How many physical px two rectangles share.
    pub fn overlap(a: Area, b: Area) -> i64 {
        let left = i64::from(a.x).max(i64::from(b.x));
        let top = i64::from(a.y).max(i64::from(b.y));
        let right = (i64::from(a.x) + i64::from(a.width)).min(i64::from(b.x) + i64::from(b.width));
        let bottom =
            (i64::from(a.y) + i64::from(a.height)).min(i64::from(b.y) + i64::from(b.height));
        if right > left && bottom > top {
            (right - left) * (bottom - top)
        } else {
            0
        }
    }

    fn covers(outer: Area, inner: Area) -> bool {
        outer.x <= inner.x
            && outer.y <= inner.y
            && i64::from(outer.x) + i64::from(outer.width)
                >= i64::from(inner.x) + i64::from(inner.width)
            && i64::from(outer.y) + i64::from(outer.height)
                >= i64::from(inner.y) + i64::from(inner.height)
    }

    fn pixels(a: Area) -> u64 {
        u64::from(a.width) * u64::from(a.height)
    }

    pub fn describe(f: &Facts, displays: &[Display], frame: Frame) -> WindowCss {
        // Its display: the one it overlaps most (DWM scales DPI-unaware windows to it).
        let display = displays
            .iter()
            .map(|d| (overlap(d.bounds, f.rect), d))
            .filter(|(shared, _)| *shared > 0)
            .max_by_key(|(shared, _)| *shared)
            .map(|(_, d)| d);
        let display_scale = display.map_or(frame.scale, |d| d.scale);
        let fullscreen = display.is_some_and(|d| covers(f.rect, d.bounds));
        let caption = (f.style & WS_CAPTION) == WS_CAPTION;
        let sizable = (f.style & WS_THICKFRAME) != 0;
        let tool = (f.ex_style & WS_EX_TOOLWINDOW) != 0;
        let app_window = (f.ex_style & WS_EX_APPWINDOW) != 0;
        let topmost = (f.ex_style & WS_EX_TOPMOST) != 0;
        let small = display.is_some_and(|d| pixels(f.rect) * 2 < pixels(d.work));
        let transient = matches!(f.shell, Shell::Menu | Shell::Tooltip)
            || (!caption && (tool || f.owned || topmost) && small);
        let rect = screens::to_css(f.rect, frame);
        let eligible = !transient
            && f.shell == Shell::None
            && f.owner != Owner::Ponkotsu
            && !tool
            && (!f.owned || app_window)
            && (caption || sizable || app_window)
            && rect.width >= MIN_ELIGIBLE.0
            && rect.height >= MIN_ELIGIBLE.1;
        WindowCss {
            id: f.id as i64,
            rect,
            eligible,
            maximized: f.maximized,
            fullscreen,
            focused: f.focused,
            moving: f.moving,
            topmost,
            transient,
            caption_zone: CaptionZone {
                side: if (f.ex_style & WS_EX_LAYOUTRTL) != 0 {
                    "left"
                } else {
                    "right"
                },
                width: CAPTION_ZONE_EPX * display_scale / frame.scale,
            },
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use crate::screens::RectCss;

        const WS_POPUP: u32 = 0x8000_0000;
        const APP: u32 = WS_CAPTION | WS_THICKFRAME;

        fn area(x: i32, y: i32, width: u32, height: u32) -> Area {
            Area {
                x,
                y,
                width,
                height,
            }
        }

        fn two_displays() -> Vec<Display> {
            vec![
                Display {
                    id: "1".into(),
                    primary: true,
                    scale: 1.0,
                    bounds: area(0, 0, 2560, 1440),
                    work: area(0, 0, 2560, 1392),
                },
                Display {
                    id: "2".into(),
                    primary: false,
                    scale: 1.0,
                    bounds: area(2560, 199, 1920, 1080),
                    work: area(2560, 199, 1920, 1032),
                },
            ]
        }

        fn frame(scale: f64) -> Frame {
            Frame {
                x: 0,
                y: 0,
                width: 4480,
                height: 1392,
                scale,
            }
        }

        fn app(rect: Area) -> Facts {
            Facts {
                id: 42,
                rect,
                style: APP,
                ex_style: 0,
                owned: false,
                maximized: false,
                owner: Owner::Other,
                shell: Shell::None,
                focused: false,
                moving: false,
            }
        }

        #[test]
        fn a_normal_app_window_can_carry_characters() {
            let w = describe(&app(area(687, 350, 1186, 733)), &two_displays(), frame(1.0));
            assert!(w.eligible && !w.transient && !w.fullscreen && !w.topmost);
            assert_eq!(
                w.rect,
                RectCss {
                    x: 687.0,
                    y: 350.0,
                    width: 1186.0,
                    height: 733.0
                }
            );
            assert_eq!(
                w.caption_zone,
                CaptionZone {
                    side: "right",
                    width: 154.0
                }
            );
            // Popups with a caption (custom title bars, dialogs of their own) count too.
            let popup = Facts {
                style: APP | WS_POPUP,
                ..app(area(0, 0, 409, 237))
            };
            assert!(describe(&popup, &two_displays(), frame(1.0)).eligible);
        }

        #[test]
        fn what_never_carries_characters() {
            let rect = area(100, 100, 800, 600);
            let displays = two_displays();
            let never = [
                Facts {
                    ex_style: WS_EX_TOOLWINDOW,
                    ..app(rect)
                },
                Facts {
                    owned: true,
                    ..app(rect)
                },
                Facts {
                    style: WS_POPUP,
                    ..app(rect)
                },
                Facts {
                    owner: Owner::Ponkotsu,
                    ..app(rect)
                },
                Facts {
                    shell: Shell::Taskbar,
                    ..app(area(0, 1392, 2560, 48))
                },
                app(area(100, 100, 90, 600)),
                app(area(100, 100, 800, 40)),
            ];
            for f in never {
                assert!(!describe(&f, &displays, frame(1.0)).eligible, "{f:?}");
            }
            // Owned windows on the taskbar count; QA test windows count.
            let app_owned = Facts {
                owned: true,
                ex_style: WS_EX_APPWINDOW,
                ..app(rect)
            };
            assert!(describe(&app_owned, &displays, frame(1.0)).eligible);
            assert!(
                describe(
                    &Facts {
                        owner: Owner::QaTest,
                        ..app(rect)
                    },
                    &displays,
                    frame(1.0)
                )
                .eligible
            );
            // The settings window still covers characters: it's listed, not transient.
            let settings = describe(
                &Facts {
                    owner: Owner::Ponkotsu,
                    ..app(rect)
                },
                &displays,
                frame(1.0),
            );
            assert!(!settings.transient);
        }

        #[test]
        fn menus_tooltips_and_small_captionless_popups_are_transient() {
            let displays = two_displays();
            let small = area(500, 500, 300, 200);
            for f in [
                Facts {
                    shell: Shell::Menu,
                    style: WS_POPUP,
                    ..app(small)
                },
                Facts {
                    shell: Shell::Tooltip,
                    style: WS_POPUP,
                    ..app(small)
                },
                Facts {
                    style: WS_POPUP,
                    ex_style: WS_EX_TOOLWINDOW,
                    ..app(small)
                },
                Facts {
                    style: WS_POPUP,
                    owned: true,
                    ..app(small)
                },
                Facts {
                    style: WS_POPUP,
                    ex_style: WS_EX_TOPMOST,
                    ..app(small)
                },
            ] {
                let w = describe(&f, &displays, frame(1.0));
                assert!(w.transient && !w.eligible, "{f:?}");
            }
            // A big caption-less popup (a borderless app) isn't transient: it covers.
            let big = Facts {
                style: WS_POPUP,
                ex_style: WS_EX_TOPMOST,
                ..app(area(0, 0, 2000, 1200))
            };
            assert!(!describe(&big, &displays, frame(1.0)).transient);
            // A captioned tool window isn't transient either (a floating palette).
            let palette = Facts {
                ex_style: WS_EX_TOOLWINDOW,
                ..app(small)
            };
            assert!(!describe(&palette, &displays, frame(1.0)).transient);
        }

        #[test]
        fn fullscreen_maximized_focus_and_motion_are_reported() {
            let displays = two_displays();
            let full = Facts {
                style: WS_POPUP,
                ..app(area(2560, 199, 1920, 1080))
            };
            assert!(describe(&full, &displays, frame(1.0)).fullscreen);
            let maxed = Facts {
                maximized: true,
                ..app(area(0, 0, 2560, 1392))
            };
            let w = describe(&maxed, &displays, frame(1.0));
            assert!(w.maximized && !w.fullscreen && w.eligible);
            let w = describe(
                &Facts {
                    focused: true,
                    moving: true,
                    ..app(area(10, 10, 500, 400))
                },
                &displays,
                frame(1.0),
            );
            assert!(w.focused && w.moving);
        }

        #[test]
        fn caption_zone_follows_rtl_and_the_windows_own_display_scale() {
            let rtl = Facts {
                ex_style: WS_EX_LAYOUTRTL,
                ..app(area(10, 10, 500, 400))
            };
            assert_eq!(
                describe(&rtl, &two_displays(), frame(1.0))
                    .caption_zone
                    .side,
                "left"
            );
            // A window on a 150% display, with the overlay at 100% or at 200%.
            let mut mixed = two_displays();
            mixed[1].scale = 1.5;
            let on_second = app(area(3000, 300, 800, 600));
            assert_eq!(
                describe(&on_second, &mixed, frame(1.0)).caption_zone.width,
                231.0
            );
            assert_eq!(
                describe(&on_second, &mixed, frame(2.0)).caption_zone.width,
                115.5
            );
            // CSS rects follow the overlay's own scale and origin.
            let offset = Frame {
                x: -1920,
                y: 0,
                width: 4480,
                height: 1392,
                scale: 2.0,
            };
            let w = describe(&app(area(0, 100, 800, 600)), &mixed, offset);
            assert_eq!(
                w.rect,
                RectCss {
                    x: 960.0,
                    y: 50.0,
                    width: 400.0,
                    height: 300.0
                }
            );
        }

        #[test]
        fn overlap_counts_shared_pixels_only() {
            assert_eq!(overlap(area(0, 0, 10, 10), area(5, 5, 10, 10)), 25);
            assert_eq!(overlap(area(0, 0, 10, 10), area(10, 0, 10, 10)), 0);
            assert_eq!(overlap(area(-5, -5, 10, 10), area(0, 0, 10, 10)), 25);
        }
    }
}

#[cfg(windows)]
mod win {
    use std::{
        cell::{Cell, RefCell},
        collections::{HashMap, HashSet},
        ffi::c_void,
        sync::{Mutex, OnceLock},
        thread,
        time::{Duration, Instant},
    };

    use tauri::{AppHandle, Emitter, Manager};

    use super::{
        Mode, WINDOWS_EVENT, WindowCss, WindowsPayload,
        facts::{self, Facts, Owner, Shell},
    };
    use crate::{
        overlay,
        screens::{Area, Display, Frame},
        win32::{self, Msg, Rect},
    };

    /// A window counts as moving this long after its last move.
    const MOVING_FOR: Duration = Duration::from_millis(300);
    const WATCH_POLL_MS: u32 = 250;
    const FAST_POLL_MS: u32 = 16;
    /// Wakes the watcher: the mode changed, or a QA window moved.
    const WAKE: u32 = win32::WM_APP + 1;
    /// Wakes the watcher: a hook saw something.
    const HOOKED: u32 = win32::WM_APP + 2;
    const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
    const WINEVENT_OUTOFCONTEXT: u32 = 0;
    const WINEVENT_SKIPOWNPROCESS: u32 = 2;
    const EVENT_SYSTEM_MOVESIZESTART: u32 = 0x000A;
    const EVENT_SYSTEM_MOVESIZEEND: u32 = 0x000B;
    const EVENT_OBJECT_DESTROY: u32 = 0x8001;
    /// Foreground; move/size; minimize; destroy, show and hide; cloak.
    const HOOKS: [(u32, u32); 5] = [
        (0x0003, 0x0003),
        (EVENT_SYSTEM_MOVESIZESTART, EVENT_SYSTEM_MOVESIZEEND),
        (0x0016, 0x0017),
        (EVENT_OBJECT_DESTROY, 0x8003),
        (0x8017, 0x8018),
    ];

    /// What a window's class says (read once per window).
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Kind {
        Desktop,
        Shell(Shell),
    }

    pub struct Watch {
        state: Mutex<Shared>,
        thread: OnceLock<u32>,
        overlay: isize,
        own_pid: u32,
    }

    #[derive(Default)]
    struct Shared {
        mode: Mode,
        seq: u64,
        /// The last snapshot sent: its screens layout seq and windows.
        last: Option<(u64, Vec<WindowCss>)>,
        /// Each window's last rect and when it last changed.
        motion: HashMap<isize, (Area, Option<Instant>)>,
        kinds: HashMap<isize, Kind>,
    }

    thread_local! {
        static THREAD: Cell<u32> = const { Cell::new(0) };
        static PENDING: Cell<bool> = const { Cell::new(false) };
        /// The window in a user move/size loop, or 0.
        static MOVING: Cell<isize> = const { Cell::new(0) };
        /// The windows in the last snapshot (destroy events for others are ignored).
        static LISTED: RefCell<HashSet<isize>> = RefCell::new(HashSet::new());
    }

    pub fn setup(app: &AppHandle) {
        let overlay = app
            .get_webview_window(overlay::WINDOW_LABEL)
            .and_then(|window| window.hwnd().ok())
            .map_or(0, |hwnd| hwnd.0 as isize);
        app.manage(Watch {
            state: Mutex::new(Shared::default()),
            thread: OnceLock::new(),
            overlay,
            // SAFETY: plain query.
            own_pid: unsafe { win32::GetCurrentProcessId() },
        });
    }

    pub fn set_tracking(app: &AppHandle, mode: Mode) {
        let Some(watch) = app.try_state::<Watch>() else {
            return;
        };
        let changed = {
            let mut shared = watch.state.lock().unwrap();
            let changed = shared.mode != mode;
            shared.mode = mode;
            changed
        };
        if !changed {
            return;
        }
        if watch.thread.get().is_none() && mode != Mode::Off {
            start(app, &watch);
        }
        wake(&watch);
    }

    #[cfg(debug_assertions)]
    pub fn nudge(app: &AppHandle) {
        if let Some(watch) = app.try_state::<Watch>() {
            wake(&watch);
        }
    }

    fn wake(watch: &Watch) {
        if let Some(&thread) = watch.thread.get() {
            // SAFETY: posts a message without pointers to our own watcher thread.
            unsafe { win32::PostThreadMessageW(thread, WAKE, 0, 0) };
        }
    }

    fn start(app: &AppHandle, watch: &Watch) {
        let handle = app.clone();
        let (ready, started) = std::sync::mpsc::channel();
        let spawned = thread::Builder::new()
            .name("window-watch".into())
            .spawn(move || run(handle, ready));
        match spawned {
            Ok(_) => {
                if let Ok(thread) = started.recv_timeout(Duration::from_secs(2)) {
                    let _ = watch.thread.set(thread);
                }
            }
            Err(err) => eprintln!("ponkotsu: couldn't start the window watcher: {err}"),
        }
    }

    pub fn snapshot(app: &AppHandle) -> Option<WindowsPayload> {
        let watch = app.try_state::<Watch>()?;
        let (layout_seq, frame, layout) = overlay::current_layout(app)?;
        let mut shared = watch.state.lock().unwrap();
        let windows = scan(&watch, &mut shared, frame, &layout.displays, 0);
        shared.seq += 1;
        shared.last = Some((layout_seq, windows.clone()));
        Some(WindowsPayload {
            seq: shared.seq,
            layout_seq,
            windows,
        })
    }

    fn run(app: AppHandle, ready: std::sync::mpsc::Sender<u32>) {
        // SAFETY: plain queries and a message loop on this thread.
        let thread = unsafe { win32::GetCurrentThreadId() };
        THREAD.with(|t| t.set(thread));
        let mut msg = Msg::default();
        // Create this thread's message queue before anyone posts to it.
        unsafe { win32::PeekMessageW(&mut msg, 0, 0, 0, win32::PM_NOREMOVE) };
        let _ = ready.send(thread);
        let watch = app.state::<Watch>();
        let mut hooks: Vec<isize> = Vec::new();
        let (mut timer, mut interval) = (0usize, 0u32);
        loop {
            // WinEvent callbacks run inside GetMessageW; they post HOOKED to wake us.
            // SAFETY: `msg` is ours; this thread's own message loop.
            if unsafe { win32::GetMessageW(&mut msg, 0, 0, 0) } <= 0 {
                break;
            }
            match msg.message {
                WAKE | win32::WM_TIMER => {}
                HOOKED => PENDING.with(|p| p.set(false)),
                // SAFETY: a message this thread received.
                _ => unsafe {
                    win32::DispatchMessageW(&msg);
                },
            }
            let mode = watch.state.lock().unwrap().mode;
            if mode == Mode::Off {
                for hook in hooks.drain(..) {
                    // SAFETY: a hook this thread installed.
                    unsafe { win32::UnhookWinEvent(hook) };
                }
                MOVING.with(|m| m.set(0));
                if timer != 0 {
                    // SAFETY: our own thread timer.
                    unsafe { win32::KillTimer(0, timer) };
                    (timer, interval) = (0, 0);
                }
                continue;
            }
            if hooks.is_empty() {
                hooks = install();
            }
            let moving = update(&app, &watch);
            let want = if mode == Mode::Fast || moving {
                FAST_POLL_MS
            } else {
                WATCH_POLL_MS
            };
            if want != interval {
                // SAFETY: a thread timer (no window, no callback): WM_TIMER comes to this loop.
                timer = unsafe { win32::SetTimer(0, timer, want, std::ptr::null()) };
                interval = want;
            }
        }
    }

    fn install() -> Vec<isize> {
        HOOKS
            .iter()
            .filter_map(|&(min, max)| {
                // SAFETY: an out-of-context hook: the callback runs on this thread
                // while it pumps messages.
                let hook = unsafe {
                    win32::SetWinEventHook(
                        min,
                        max,
                        0,
                        Some(on_event),
                        0,
                        0,
                        WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                    )
                };
                (hook != 0).then_some(hook)
            })
            .collect()
    }

    unsafe extern "system" fn on_event(
        _hook: isize,
        event: u32,
        hwnd: isize,
        id_object: i32,
        id_child: i32,
        _thread: u32,
        _time: u32,
    ) {
        // Only whole windows (OBJID_WINDOW, CHILDID_SELF).
        if hwnd == 0 || id_object != 0 || id_child != 0 {
            return;
        }
        match event {
            EVENT_SYSTEM_MOVESIZESTART => MOVING.with(|m| m.set(hwnd)),
            EVENT_SYSTEM_MOVESIZEEND => MOVING.with(|m| {
                if m.get() == hwnd {
                    m.set(0);
                }
            }),
            // Gone already: only windows we listed matter.
            EVENT_OBJECT_DESTROY => {
                if !LISTED.with(|l| l.borrow().contains(&hwnd)) {
                    return;
                }
            }
            // SAFETY: GetAncestor only reads; a stale handle returns 0.
            _ => {
                if unsafe { win32::GetAncestor(hwnd, win32::GA_ROOT) } != hwnd {
                    return;
                }
            }
        }
        if !PENDING.with(|p| p.replace(true)) {
            // SAFETY: posts a message without pointers to this very thread.
            unsafe { win32::PostThreadMessageW(THREAD.with(Cell::get), HOOKED, 0, 0) };
        }
    }

    /// Scans, sends the snapshot if it changed, and says whether anything moves.
    fn update(app: &AppHandle, watch: &Watch) -> bool {
        let Some((layout_seq, frame, layout)) = overlay::current_layout(app) else {
            return false;
        };
        let held = MOVING.with(Cell::get);
        let mut shared = watch.state.lock().unwrap();
        let windows = scan(watch, &mut shared, frame, &layout.displays, held);
        let moving = held != 0 || windows.iter().any(|w| w.moving);
        LISTED.with(|l| {
            let mut listed = l.borrow_mut();
            listed.clear();
            listed.extend(windows.iter().map(|w| w.id as isize));
        });
        if shared
            .last
            .as_ref()
            .is_some_and(|(seq, last)| *seq == layout_seq && *last == windows)
        {
            return moving;
        }
        shared.seq += 1;
        let payload = WindowsPayload {
            seq: shared.seq,
            layout_seq,
            windows: windows.clone(),
        };
        shared.last = Some((layout_seq, windows));
        drop(shared);
        if let Err(err) = app.emit_to(overlay::WINDOW_LABEL, WINDOWS_EVENT, payload) {
            eprintln!("ponkotsu: failed to send the windows: {err}");
        }
        moving
    }

    /// Every visible top-level window, front to back, as the frontend sees it.
    fn scan(
        watch: &Watch,
        shared: &mut Shared,
        frame: Frame,
        displays: &[Display],
        held: isize,
    ) -> Vec<WindowCss> {
        let qa = crate::qa_window::test_windows();
        let now = Instant::now();
        let mut out = Vec::with_capacity(32);
        let mut seen: HashSet<isize> = HashSet::with_capacity(64);
        // SAFETY: read-only Win32 queries about top-level windows; a window that
        // disappears mid-scan just makes the calls fail or return 0.
        unsafe {
            let foreground = win32::GetForegroundWindow();
            let foreground_root = if foreground != 0 {
                win32::GetAncestor(foreground, win32::GA_ROOTOWNER)
            } else {
                0
            };
            let mut next = win32::GetTopWindow(0);
            let mut count = 0;
            while next != 0 && count < 8192 {
                count += 1;
                let hwnd = next;
                next = win32::GetWindow(hwnd, win32::GW_HWNDNEXT);
                if hwnd == watch.overlay
                    || win32::IsWindowVisible(hwnd) == 0
                    || win32::IsIconic(hwnd) != 0
                {
                    continue;
                }
                let ex_style = win32::window_long(hwnd, win32::GWL_EXSTYLE) as u32;
                if ex_style & WS_EX_TRANSPARENT != 0 {
                    continue;
                }
                let mut cloaked: u32 = 0;
                win32::DwmGetWindowAttribute(
                    hwnd,
                    win32::DWMWA_CLOAKED,
                    (&mut cloaked as *mut u32).cast::<c_void>(),
                    4,
                );
                if cloaked != 0 {
                    continue;
                }
                seen.insert(hwnd);
                let kind = *shared.kinds.entry(hwnd).or_insert_with(|| kind_of(hwnd));
                let Kind::Shell(shell) = kind else {
                    continue;
                };
                let Some(rect) = frame_rect(hwnd) else {
                    continue;
                };
                if !displays.iter().any(|d| facts::overlap(d.bounds, rect) > 0) {
                    continue;
                }
                let mut pid = 0u32;
                win32::GetWindowThreadProcessId(hwnd, &mut pid);
                let owner = if pid != watch.own_pid {
                    Owner::Other
                } else if qa.contains(&hwnd) {
                    Owner::QaTest
                } else {
                    Owner::Ponkotsu
                };
                let motion = shared.motion.entry(hwnd).or_insert((rect, None));
                if motion.0 != rect {
                    *motion = (rect, Some(now));
                }
                let moving = hwnd == held
                    || motion
                        .1
                        .is_some_and(|at| now.duration_since(at) < MOVING_FOR);
                let facts = Facts {
                    id: hwnd,
                    rect,
                    style: win32::window_long(hwnd, win32::GWL_STYLE) as u32,
                    ex_style,
                    owned: win32::GetWindow(hwnd, win32::GW_OWNER) != 0,
                    maximized: win32::IsZoomed(hwnd) != 0,
                    owner,
                    shell,
                    focused: hwnd == foreground || hwnd == foreground_root,
                    moving,
                };
                out.push(facts::describe(&facts, displays, frame));
            }
        }
        shared.motion.retain(|hwnd, _| seen.contains(hwnd));
        shared.kinds.retain(|hwnd, _| seen.contains(hwnd));
        out
    }

    /// The visible frame (no invisible resize borders, no shadow).
    fn frame_rect(hwnd: isize) -> Option<Area> {
        let mut r = Rect::default();
        // SAFETY: writes one RECT; on failure fall back to the window rect.
        let ok = unsafe {
            win32::DwmGetWindowAttribute(
                hwnd,
                win32::DWMWA_EXTENDED_FRAME_BOUNDS,
                (&mut r as *mut Rect).cast::<c_void>(),
                std::mem::size_of::<Rect>() as u32,
            ) == 0
                || win32::GetWindowRect(hwnd, &mut r) != 0
        };
        (ok && r.right > r.left && r.bottom > r.top).then(|| Area {
            x: r.left,
            y: r.top,
            width: (r.right - r.left) as u32,
            height: (r.bottom - r.top) as u32,
        })
    }

    /// Recognises the shell's own windows by class name (never kept or logged).
    fn kind_of(hwnd: isize) -> Kind {
        let mut buf = [0u16; 64];
        // SAFETY: writes at most 64 UTF-16 units into `buf`.
        let n = unsafe { win32::GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        let name = &buf[..usize::try_from(n).unwrap_or(0).min(buf.len())];
        let is = |class: &str| class.encode_utf16().eq(name.iter().copied());
        if is("Progman") || is("WorkerW") {
            Kind::Desktop
        } else if is("Shell_TrayWnd") || is("Shell_SecondaryTrayWnd") {
            Kind::Shell(Shell::Taskbar)
        } else if is("#32768") {
            Kind::Shell(Shell::Menu)
        } else if is("tooltips_class32") {
            Kind::Shell(Shell::Tooltip)
        } else {
            Kind::Shell(Shell::None)
        }
    }
}
