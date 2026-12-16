//! The QA test-window helper (debug builds on Windows only).
//!
//! Small, untitled, non-activating test windows that QA drives over CDP
//! (`window.ponkotsu.qa.testWindow` in dev builds), to test sitting on windows
//! with neither the user's own windows nor any OS input. They never take the
//! focus and never appear on the taskbar. They all close 60 s after the last
//! command, and when the app exits.

use serde::Deserialize;
use tauri::AppHandle;

/// One command. Positions and sizes are overlay CSS px of the window's outer
/// rectangle (Windows adds ~7 px of invisible border at the sides and bottom;
/// snapshots report the visible frame).
#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(tag = "op", rename_all = "camelCase")]
#[cfg_attr(not(all(windows, debug_assertions)), allow(dead_code))]
pub enum QaOp {
    Open {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    Move {
        id: i64,
        x: f64,
        y: f64,
    },
    Resize {
        id: i64,
        width: f64,
        height: f64,
    },
    /// Glides there at ~60 moves a second, like a window being dragged.
    Animate {
        id: i64,
        x: f64,
        y: f64,
        ms: u64,
    },
    Minimize {
        id: i64,
    },
    Restore {
        id: i64,
    },
    /// Maximized as far as Windows reports it (`IsZoomed`), without activating it.
    Maximize {
        id: i64,
    },
    Unmaximize {
        id: i64,
    },
    /// To the top of the (non-topmost) z-order, without activating it.
    Raise {
        id: i64,
    },
    Lower {
        id: i64,
    },
    Close {
        id: i64,
    },
    CloseAll,
}

/// Runs one QA command. Returns the new window's id for `open`.
#[tauri::command]
pub async fn qa_test_window(app: AppHandle, command: QaOp) -> Result<Option<i64>, String> {
    #[cfg(all(windows, debug_assertions))]
    {
        win::run(&app, command)
    }
    #[cfg(not(all(windows, debug_assertions)))]
    {
        let _ = (app, command);
        Err("The QA test window exists only in debug builds on Windows.".into())
    }
}

/// The QA test windows that are open (always empty in release builds).
#[cfg(windows)]
pub fn test_windows() -> Vec<isize> {
    #[cfg(debug_assertions)]
    {
        win::ids()
    }
    #[cfg(not(debug_assertions))]
    {
        Vec::new()
    }
}

#[cfg(all(windows, debug_assertions))]
mod win {
    use std::{
        collections::HashMap,
        ffi::c_void,
        sync::{Mutex, mpsc},
        thread,
        time::{Duration, Instant},
    };

    use tauri::AppHandle;

    use super::QaOp;
    use crate::{
        overlay,
        screens::{Area, Frame},
        win32::{self, Msg, Rect},
    };

    const WAKE: u32 = win32::WM_APP + 1;
    const IDLE_CLOSE: Duration = Duration::from_secs(60);
    const STEP_MS: u32 = 16;
    const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;
    const WS_MAXIMIZE: u32 = 0x0100_0000;
    const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const SW_SHOWNOACTIVATE: i32 = 4;
    const SW_SHOWMINNOACTIVE: i32 = 7;
    const HWND_TOP: isize = 0;
    const HWND_BOTTOM: isize = 1;
    const WM_MOUSEACTIVATE: u32 = 0x0021;
    const MA_NOACTIVATE: isize = 3;
    const COLOR_WINDOW: isize = 5;

    type WndProc = unsafe extern "system" fn(isize, u32, usize, isize) -> isize;

    #[repr(C)]
    struct WndClassExW {
        size: u32,
        style: u32,
        wnd_proc: Option<WndProc>,
        class_extra: i32,
        window_extra: i32,
        instance: isize,
        icon: isize,
        cursor: isize,
        background: isize,
        menu_name: *const u16,
        class_name: *const u16,
        small_icon: isize,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn RegisterClassExW(class: *const WndClassExW) -> u16;
        fn CreateWindowExW(
            ex_style: u32,
            class: *const u16,
            title: *const u16,
            style: u32,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            parent: isize,
            menu: isize,
            instance: isize,
            param: *const c_void,
        ) -> isize;
        fn DestroyWindow(hwnd: isize) -> i32;
        fn IsWindow(hwnd: isize) -> i32;
        fn DefWindowProcW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn SetWindowPos(
            hwnd: isize,
            after: isize,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            flags: u32,
        ) -> i32;
        fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetModuleHandleW(name: *const u16) -> isize;
    }

    type Reply = mpsc::Sender<Result<Option<i64>, String>>;
    type Job = (QaOp, Frame, Vec<Area>, Reply);

    /// The QA thread: where the test windows live, and how to reach it.
    static QA: Mutex<Option<(mpsc::Sender<Job>, u32)>> = Mutex::new(None);
    /// The test windows that are open.
    static IDS: Mutex<Vec<isize>> = Mutex::new(Vec::new());
    /// To tell the window watcher about glide steps.
    static APP: Mutex<Option<AppHandle>> = Mutex::new(None);

    pub fn ids() -> Vec<isize> {
        IDS.lock().unwrap().clone()
    }

    pub fn run(app: &AppHandle, command: QaOp) -> Result<Option<i64>, String> {
        APP.lock().unwrap().get_or_insert_with(|| app.clone());
        let (_, frame, layout) =
            overlay::current_layout(app).ok_or("the overlay has no screens layout yet")?;
        let works = layout.displays.iter().map(|d| d.work).collect();
        let (jobs, thread) = qa_thread()?;
        let (reply, answer) = mpsc::channel();
        jobs.send((command, frame, works, reply))
            .map_err(|_| "the QA thread has stopped")?;
        // SAFETY: posts a message without pointers to the QA thread.
        unsafe { win32::PostThreadMessageW(thread, WAKE, 0, 0) };
        let result = answer
            .recv_timeout(Duration::from_secs(3))
            .map_err(|_| "the QA thread didn't answer".to_string())?;
        crate::windows_watch::nudge(app);
        result
    }

    fn qa_thread() -> Result<(mpsc::Sender<Job>, u32), String> {
        let mut qa = QA.lock().unwrap();
        if let Some(qa) = qa.as_ref() {
            return Ok(qa.clone());
        }
        let (jobs, inbox) = mpsc::channel();
        let (ready, started) = mpsc::channel();
        thread::Builder::new()
            .name("qa-windows".into())
            .spawn(move || main_loop(inbox, ready))
            .map_err(|e| e.to_string())?;
        let thread = started
            .recv_timeout(Duration::from_secs(3))
            .map_err(|_| "the QA thread didn't start".to_string())?;
        *qa = Some((jobs.clone(), thread));
        Ok((jobs, thread))
    }

    #[derive(Default)]
    struct Test {
        /// Its rectangle before a QA maximize.
        restore: Option<Rect>,
        /// A glide in progress.
        glide: Option<Glide>,
    }

    /// Moving a test window like a drag: from, to (physical px), when, how long.
    #[derive(Clone, Copy)]
    struct Glide {
        from: (i32, i32),
        to: (i32, i32),
        start: Instant,
        length: Duration,
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: isize,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize {
        // Clicking it never activates it.
        if msg == WM_MOUSEACTIVATE {
            return MA_NOACTIVATE;
        }
        // SAFETY: the default handling for our own window.
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    fn main_loop(inbox: mpsc::Receiver<Job>, ready: mpsc::Sender<u32>) {
        let class = wide("PonkotsuQaTestWindow");
        let title = wide("");
        // SAFETY: registers a window class whose strings outlive every window
        // (this thread owns them until it ends), then runs this thread's
        // message loop. Every window it touches was created here.
        unsafe {
            let instance = GetModuleHandleW(std::ptr::null());
            let info = WndClassExW {
                size: std::mem::size_of::<WndClassExW>() as u32,
                style: 0,
                wnd_proc: Some(wnd_proc),
                class_extra: 0,
                window_extra: 0,
                instance,
                icon: 0,
                cursor: 0,
                background: COLOR_WINDOW + 1,
                menu_name: std::ptr::null(),
                class_name: class.as_ptr(),
                small_icon: 0,
            };
            RegisterClassExW(&info);
            let mut msg = Msg::default();
            win32::PeekMessageW(&mut msg, 0, 0, 0, win32::PM_NOREMOVE);
            let _ = ready.send(win32::GetCurrentThreadId());
            let idle_timer = win32::SetTimer(0, 0, 1000, std::ptr::null());
            let mut step_timer = 0usize;
            let mut tests: HashMap<isize, Test> = HashMap::new();
            let mut last_command = Instant::now();
            while win32::GetMessageW(&mut msg, 0, 0, 0) > 0 {
                match msg.message {
                    WAKE => {
                        while let Ok((command, frame, works, reply)) = inbox.try_recv() {
                            last_command = Instant::now();
                            let made = (class.as_ptr(), title.as_ptr(), instance);
                            let _ = reply.send(execute(command, frame, &works, &mut tests, made));
                        }
                    }
                    win32::WM_TIMER if msg.wparam == idle_timer => {
                        if last_command.elapsed() >= IDLE_CLOSE {
                            for (hwnd, _) in tests.drain() {
                                DestroyWindow(hwnd);
                            }
                        }
                    }
                    win32::WM_TIMER if msg.wparam == step_timer => {
                        glide(&mut tests);
                        if let Some(app) = APP.lock().unwrap().as_ref() {
                            crate::windows_watch::nudge(app);
                        }
                    }
                    _ => {
                        win32::DispatchMessageW(&msg);
                    }
                }
                // Closed some other way (say, its close button): forget it.
                tests.retain(|&hwnd, _| IsWindow(hwnd) != 0);
                let gliding = tests.values().any(|t| t.glide.is_some());
                if gliding && step_timer == 0 {
                    step_timer = win32::SetTimer(0, 0, STEP_MS, std::ptr::null());
                } else if !gliding && step_timer != 0 {
                    win32::KillTimer(0, step_timer);
                    step_timer = 0;
                }
                *IDS.lock().unwrap() = tests.keys().copied().collect();
            }
        }
    }

    fn execute(
        command: QaOp,
        frame: Frame,
        works: &[Area],
        tests: &mut HashMap<isize, Test>,
        (class, title, instance): (*const u16, *const u16, isize),
    ) -> Result<Option<i64>, String> {
        let point = |x: f64, y: f64| {
            (
                (x * frame.scale).round() as i32 + frame.x,
                (y * frame.scale).round() as i32 + frame.y,
            )
        };
        let length = |v: f64| (v * frame.scale).round().max(1.0) as i32;
        let known = |id: i64| -> Result<isize, String> {
            let hwnd = id as isize;
            if tests.contains_key(&hwnd) {
                Ok(hwnd)
            } else {
                Err(format!("no QA test window {id}"))
            }
        };
        let quiet = SWP_NOACTIVATE | SWP_NOZORDER;
        // SAFETY: every window touched here was created by this thread and is
        // checked against `tests` first.
        unsafe {
            match command {
                QaOp::Open {
                    x,
                    y,
                    width,
                    height,
                } => {
                    let (px, py) = point(x, y);
                    let (w, h) = (length(width), length(height));
                    let hwnd = CreateWindowExW(
                        WS_EX_NOACTIVATE,
                        class,
                        title,
                        WS_OVERLAPPEDWINDOW,
                        px,
                        py,
                        w,
                        h,
                        0,
                        0,
                        instance,
                        std::ptr::null(),
                    );
                    if hwnd == 0 {
                        return Err("couldn't create the test window".into());
                    }
                    SetWindowPos(
                        hwnd,
                        HWND_TOP,
                        px,
                        py,
                        w,
                        h,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                    tests.insert(hwnd, Test::default());
                    Ok(Some(hwnd as i64))
                }
                QaOp::Move { id, x, y } => {
                    let hwnd = known(id)?;
                    let (px, py) = point(x, y);
                    SetWindowPos(hwnd, 0, px, py, 0, 0, quiet | SWP_NOSIZE);
                    Ok(None)
                }
                QaOp::Resize { id, width, height } => {
                    let hwnd = known(id)?;
                    SetWindowPos(
                        hwnd,
                        0,
                        0,
                        0,
                        length(width),
                        length(height),
                        quiet | SWP_NOMOVE,
                    );
                    Ok(None)
                }
                QaOp::Animate { id, x, y, ms } => {
                    let hwnd = known(id)?;
                    let mut r = Rect::default();
                    win32::GetWindowRect(hwnd, &mut r);
                    let glide = Glide {
                        from: (r.left, r.top),
                        to: point(x, y),
                        start: Instant::now(),
                        length: Duration::from_millis(ms.max(1)),
                    };
                    tests.entry(hwnd).or_default().glide = Some(glide);
                    Ok(None)
                }
                QaOp::Minimize { id } => {
                    ShowWindow(known(id)?, SW_SHOWMINNOACTIVE);
                    Ok(None)
                }
                QaOp::Restore { id } => {
                    ShowWindow(known(id)?, SW_SHOWNOACTIVATE);
                    Ok(None)
                }
                QaOp::Maximize { id } => {
                    let hwnd = known(id)?;
                    let style = win32::window_long(hwnd, win32::GWL_STYLE);
                    if style as u32 & WS_MAXIMIZE != 0 {
                        return Ok(None);
                    }
                    let mut r = Rect::default();
                    win32::GetWindowRect(hwnd, &mut r);
                    let here = Area {
                        x: r.left,
                        y: r.top,
                        width: (r.right - r.left).max(1) as u32,
                        height: (r.bottom - r.top).max(1) as u32,
                    };
                    let work = works
                        .iter()
                        .max_by_key(|w| overlap(**w, here))
                        .copied()
                        .unwrap_or(here);
                    win32::set_window_long(hwnd, win32::GWL_STYLE, style | WS_MAXIMIZE as isize);
                    SetWindowPos(
                        hwnd,
                        0,
                        work.x,
                        work.y,
                        work.width as i32,
                        work.height as i32,
                        quiet | SWP_FRAMECHANGED,
                    );
                    tests.entry(hwnd).or_default().restore = Some(r);
                    Ok(None)
                }
                QaOp::Unmaximize { id } => {
                    let hwnd = known(id)?;
                    let style = win32::window_long(hwnd, win32::GWL_STYLE);
                    win32::set_window_long(hwnd, win32::GWL_STYLE, style & !(WS_MAXIMIZE as isize));
                    if let Some(r) = tests.entry(hwnd).or_default().restore.take() {
                        SetWindowPos(
                            hwnd,
                            0,
                            r.left,
                            r.top,
                            r.right - r.left,
                            r.bottom - r.top,
                            quiet | SWP_FRAMECHANGED,
                        );
                    }
                    Ok(None)
                }
                QaOp::Raise { id } => {
                    SetWindowPos(
                        known(id)?,
                        HWND_TOP,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                    Ok(None)
                }
                QaOp::Lower { id } => {
                    SetWindowPos(
                        known(id)?,
                        HWND_BOTTOM,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                    Ok(None)
                }
                QaOp::Close { id } => {
                    let hwnd = known(id)?;
                    DestroyWindow(hwnd);
                    tests.remove(&hwnd);
                    Ok(None)
                }
                QaOp::CloseAll => {
                    for (hwnd, _) in tests.drain() {
                        DestroyWindow(hwnd);
                    }
                    Ok(None)
                }
            }
        }
    }

    /// One step of every glide in progress.
    fn glide(tests: &mut HashMap<isize, Test>) {
        for (&hwnd, test) in tests.iter_mut() {
            let Some(Glide {
                from,
                to,
                start,
                length,
            }) = test.glide
            else {
                continue;
            };
            let t = (start.elapsed().as_secs_f64() / length.as_secs_f64()).min(1.0);
            let x = from.0 + ((to.0 - from.0) as f64 * t).round() as i32;
            let y = from.1 + ((to.1 - from.1) as f64 * t).round() as i32;
            // SAFETY: a window this thread created.
            unsafe {
                SetWindowPos(
                    hwnd,
                    0,
                    x,
                    y,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE,
                )
            };
            if t >= 1.0 {
                test.glide = None;
            }
        }
    }

    fn overlap(a: Area, b: Area) -> i64 {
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
}
