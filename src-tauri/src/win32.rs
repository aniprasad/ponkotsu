//! Raw Win32 declarations shared by the window tracker (`windows_watch.rs`) and
//! the QA test-window helper (`qa_window.rs`). Windows only.

use std::ffi::c_void;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Msg {
    pub hwnd: isize,
    pub message: u32,
    pub wparam: usize,
    pub lparam: isize,
    pub time: u32,
    pub pt: Point,
    pub private: u32,
}

pub type WinEventProc = unsafe extern "system" fn(isize, u32, isize, i32, i32, u32, u32);

pub const GW_HWNDNEXT: u32 = 2;
pub const GW_OWNER: u32 = 4;
pub const GA_ROOT: u32 = 2;
pub const GA_ROOTOWNER: u32 = 3;
pub const GWL_STYLE: i32 = -16;
pub const GWL_EXSTYLE: i32 = -20;
pub const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
pub const DWMWA_CLOAKED: u32 = 14;
pub const PM_NOREMOVE: u32 = 0;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_APP: u32 = 0x8000;

#[link(name = "user32")]
unsafe extern "system" {
    pub fn GetTopWindow(hwnd: isize) -> isize;
    pub fn GetWindow(hwnd: isize, cmd: u32) -> isize;
    pub fn IsWindowVisible(hwnd: isize) -> i32;
    pub fn IsIconic(hwnd: isize) -> i32;
    pub fn IsZoomed(hwnd: isize) -> i32;
    #[cfg(target_pointer_width = "64")]
    pub fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
    #[cfg(all(target_pointer_width = "64", debug_assertions))]
    pub fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
    #[cfg(target_pointer_width = "32")]
    pub fn GetWindowLongW(hwnd: isize, index: i32) -> i32;
    #[cfg(all(target_pointer_width = "32", debug_assertions))]
    pub fn SetWindowLongW(hwnd: isize, index: i32, value: i32) -> i32;
    pub fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    pub fn GetClassNameW(hwnd: isize, name: *mut u16, max: i32) -> i32;
    pub fn GetForegroundWindow() -> isize;
    pub fn GetAncestor(hwnd: isize, flags: u32) -> isize;
    pub fn GetWindowRect(hwnd: isize, rect: *mut Rect) -> i32;
    pub fn SetWinEventHook(
        min: u32,
        max: u32,
        module: isize,
        callback: Option<WinEventProc>,
        pid: u32,
        tid: u32,
        flags: u32,
    ) -> isize;
    pub fn UnhookWinEvent(hook: isize) -> i32;
    pub fn GetMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32) -> i32;
    pub fn PeekMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32, remove: u32) -> i32;
    pub fn DispatchMessageW(msg: *const Msg) -> isize;
    pub fn PostThreadMessageW(thread: u32, msg: u32, wparam: usize, lparam: isize) -> i32;
    pub fn SetTimer(hwnd: isize, id: usize, ms: u32, callback: *const c_void) -> usize;
    pub fn KillTimer(hwnd: isize, id: usize) -> i32;
}

#[link(name = "dwmapi")]
unsafe extern "system" {
    pub fn DwmGetWindowAttribute(hwnd: isize, attribute: u32, value: *mut c_void, size: u32)
    -> i32;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    pub fn GetCurrentThreadId() -> u32;
    pub fn GetCurrentProcessId() -> u32;
}

/// `GetWindowLongPtrW`, which is a macro for `GetWindowLongW` on 32-bit Windows.
///
/// # Safety
/// `hwnd` may be stale (the call then returns 0); nothing else is required.
pub unsafe fn window_long(hwnd: isize, index: i32) -> isize {
    #[cfg(target_pointer_width = "64")]
    // SAFETY: reads a value of a window; a stale handle just returns 0.
    unsafe {
        GetWindowLongPtrW(hwnd, index)
    }
    #[cfg(target_pointer_width = "32")]
    // SAFETY: as above.
    unsafe {
        GetWindowLongW(hwnd, index) as isize
    }
}

/// `SetWindowLongPtrW` (`SetWindowLongW` on 32-bit Windows).
///
/// # Safety
/// Only for windows this process owns.
#[cfg(debug_assertions)]
pub unsafe fn set_window_long(hwnd: isize, index: i32, value: isize) -> isize {
    #[cfg(target_pointer_width = "64")]
    // SAFETY: the caller owns the window.
    unsafe {
        SetWindowLongPtrW(hwnd, index, value)
    }
    #[cfg(target_pointer_width = "32")]
    // SAFETY: as above.
    unsafe {
        SetWindowLongW(hwnd, index, value as i32) as isize
    }
}
