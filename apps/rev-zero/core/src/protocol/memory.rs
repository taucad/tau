//! How much memory finished geometry may take.

/// What to give back when the system reports memory pressure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct MemoryPlan {
    pub engine_cache_bytes: u64,
    pub gpu_bytes: u64,
}

pub(super) const MEBIBYTE: u64 = 1 << 20;

/// Split what the process may still use between the geometry cache and GPU
/// buffers, leaving at least half for everything else. `available` is the
/// system's own figure for this process, not the device's total.
#[cfg_attr(not(kani), uniffi::export)]
pub fn memory_plan(available: u64) -> MemoryPlan {
    let share = |divisor: u64, most: u64| (available / divisor).min(most * MEBIBYTE);
    MemoryPlan { engine_cache_bytes: share(8, 256), gpu_bytes: share(4, 768) }
}
