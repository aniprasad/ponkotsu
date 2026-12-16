//! How long since the user last touched the keyboard or mouse: the OS idle
//! time, and nothing else. Ponkotsu never reads which keys are pressed and
//! never hooks the keyboard; this only asks the OS for the time of the last
//! input event.
//!
//! A background thread samples it every [`SAMPLE_INTERVAL`] and sends it to
//! the overlay as [`USER_IDLE_EVENT`]. Supported on Windows and macOS. Where
//! the OS can't tell (Linux), nothing is sent and [`user_idle`] returns
//! `None`, which the frontend treats as "unknown".

use std::{thread, time::Duration};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::overlay;

/// Event sent to the overlay with a [`UserIdle`] payload.
pub const USER_IDLE_EVENT: &str = "user-idle";

/// How often the idle time is sampled and sent.
const SAMPLE_INTERVAL: Duration = Duration::from_secs(2);

/// Whether this platform reports the idle time.
const SUPPORTED: bool = cfg!(any(windows, target_os = "macos"));

/// Payload of [`USER_IDLE_EVENT`].
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct UserIdle {
    /// Seconds since the last keyboard or mouse input, or `None` if unknown.
    pub seconds: Option<f64>,
}

/// Starts sending [`USER_IDLE_EVENT`] to the overlay (only where supported).
pub fn start_sampler(app: &AppHandle) {
    if !SUPPORTED {
        return;
    }
    let app = app.clone();
    let spawned = thread::Builder::new()
        .name("user-idle".into())
        .spawn(move || {
            loop {
                thread::sleep(SAMPLE_INTERVAL);
                let payload = UserIdle { seconds: sample() };
                if let Err(err) = app.emit_to(overlay::WINDOW_LABEL, USER_IDLE_EVENT, payload) {
                    eprintln!("ponkotsu: failed to emit {USER_IDLE_EVENT}: {err}");
                }
            }
        });
    if let Err(err) = spawned {
        eprintln!("ponkotsu: could not start the idle sampler: {err}");
    }
}

/// Seconds since the user's last keyboard or mouse input anywhere (never
/// which keys), or `None` where the platform can't tell.
#[tauri::command]
pub fn user_idle() -> Option<f64> {
    sample()
}

/// The idle time, rounded to a tenth of a second.
fn sample() -> Option<f64> {
    idle_seconds()
        .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
        .map(|seconds| (seconds * 10.0).round() / 10.0)
}

#[cfg(windows)]
fn idle_seconds() -> Option<f64> {
    #[repr(C)]
    struct LastInputInfo {
        size: u32,
        time: u32,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetLastInputInfo(info: *mut LastInputInfo) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetTickCount() -> u32;
    }
    let mut info = LastInputInfo {
        size: size_of::<LastInputInfo>() as u32,
        time: 0,
    };
    // SAFETY: GetLastInputInfo only writes to the LASTINPUTINFO it is given,
    // whose size field is set as required.
    if unsafe { GetLastInputInfo(&mut info) } == 0 {
        return None;
    }
    // SAFETY: no arguments. Read after the last input time, so it's never earlier.
    let now = unsafe { GetTickCount() };
    Some(f64::from(ticks_since(now, info.time)) / 1000.0)
}

/// Milliseconds from tick count `then` to `now`, across the tick count's
/// wrap-around (every 49.7 days).
#[cfg_attr(not(windows), allow(dead_code))]
fn ticks_since(now: u32, then: u32) -> u32 {
    now.wrapping_sub(then)
}

#[cfg(target_os = "macos")]
fn idle_seconds() -> Option<f64> {
    /// `kCGEventSourceStateHIDSystemState`: input from the hardware.
    const HID_SYSTEM_STATE: i32 = 1;
    /// `kCGAnyInputEventType`.
    const ANY_INPUT_EVENT: u32 = !0;
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
    }
    // SAFETY: a read-only query with constant arguments.
    Some(unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, ANY_INPUT_EVENT) })
}

#[cfg(not(any(windows, target_os = "macos")))]
fn idle_seconds() -> Option<f64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticks_wrap_around() {
        assert_eq!(ticks_since(5_000, 2_000), 3_000);
        assert_eq!(ticks_since(5, u32::MAX - 4), 10);
        assert_eq!(ticks_since(7, 7), 0);
    }

    #[test]
    fn payload_matches_the_frontend_contract() {
        let json = |seconds| serde_json::to_string(&UserIdle { seconds }).unwrap();
        assert_eq!(json(None), r#"{"seconds":null}"#);
        assert_eq!(json(Some(12.5)), r#"{"seconds":12.5}"#);
    }

    #[test]
    fn sample_is_known_exactly_where_supported() {
        let sampled = sample();
        assert_eq!(sampled.is_some(), SUPPORTED);
        assert!(sampled.is_none_or(|seconds| seconds >= 0.0));
    }
}
