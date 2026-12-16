//! Overall CPU usage, sampled on a background thread so that [`cpu_usage`]
//! is just an atomic read.

use std::{
    sync::atomic::{AtomicU32, Ordering},
    thread,
    time::Duration,
};

use sysinfo::System;

/// How often the CPU usage is sampled.
const SAMPLE_INTERVAL: Duration = Duration::from_secs(1);

/// Latest overall CPU usage in percent (0-100), stored as `f32` bits.
static USAGE: AtomicU32 = AtomicU32::new(0);

pub fn start_sampler() {
    let spawned = thread::Builder::new().name("cpu-sampler".into()).spawn(|| {
        let mut system = match System::new() {
            Ok(system) => system,
            Err(err) => {
                eprintln!("ponkotsu: CPU usage unavailable: {err}");
                return;
            }
        };
        // Usage is computed from the difference between two refreshes.
        system.refresh_cpu_usage();
        loop {
            thread::sleep(SAMPLE_INTERVAL.max(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL));
            system.refresh_cpu_usage();
            let usage = system.global_cpu_usage();
            if usage.is_finite() {
                USAGE.store(usage.clamp(0.0, 100.0).to_bits(), Ordering::Relaxed);
            }
        }
    });
    if let Err(err) = spawned {
        eprintln!("ponkotsu: could not start the CPU sampler: {err}");
    }
}

/// Overall CPU usage in percent (0-100), at most about a second old.
#[tauri::command]
pub fn cpu_usage() -> f32 {
    f32::from_bits(USAGE.load(Ordering::Relaxed))
}
