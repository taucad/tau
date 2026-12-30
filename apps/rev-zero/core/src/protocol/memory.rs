//! How much memory finished geometry may take.

/// What to give back when the system reports memory pressure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct MemoryPlan {
    pub engine_cache_bytes: u64,
    pub gpu_bytes: u64,
    /// For the models of projects that were left, ready to be shown again.
    pub ready_bytes: u64,
}

pub(super) const MEBIBYTE: u64 = 1 << 20;

/// Split what the process may still use between the geometry cache, GPU
/// buffers and models that are kept ready, leaving at least half for everything else. `available` is the
/// system's own figure for this process, not the device's total.
#[cfg_attr(not(kani), uniffi::export)]
pub fn memory_plan(available: u64) -> MemoryPlan {
    let share = |divisor: u64, most: u64| (available / divisor).min(most * MEBIBYTE);
    MemoryPlan { engine_cache_bytes: share(8, 256), gpu_bytes: share(4, 768), ready_bytes: share(16, 192) }
}

/// How many models of projects that were left may be kept, however small they are.
pub const MAXIMUM_READY: u32 = 12;

/// Whether one more model is kept ready beside `count` others that take `kept` bytes. The app asks for one after the
/// other, from the project that was left last.
#[cfg_attr(not(kani), uniffi::export)]
pub fn keeps_ready(count: u32, kept: u64, bytes: u64, budget: u64) -> bool {
    count < MAXIMUM_READY && kept <= budget && bytes <= budget - kept
}

/// Bytes of an engine's room for what checks found. A check can make again what it lacks, so it never has more than a
/// third.
pub fn found_share(room: usize) -> usize {
    room / 3
}

/// Bytes that are left for shapes, when what all checks found takes `found`.
pub fn made_share(room: usize, found: usize) -> usize {
    room - found.min(found_share(room))
}
