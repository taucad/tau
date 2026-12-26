//! Saving a project, and what finished geometry stays on disk.

use super::memory::MEBIBYTE;

/// Whether a long boolean's current group takes another operand. `size` counts the operands in
/// it and `last` is a byte of the newest one's name.
///
/// Groups end where the operands say so, not at fixed positions. A feature added at the front
/// would shift every fixed group, and every step would run again.
pub fn joins_group(size: u32, last: u8) -> bool {
    size < 2 || (size < 4 && last & 1 == 1)
}

/// What the last build still has to put on disk.
///
/// Shapes go first and the build that names them last, so a crash in between leaves spare
/// shapes and never a build without its shapes. A newer build replaces the list: the values a
/// slider passed through are never written.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SaveState {
    /// Shapes not written yet.
    pub shapes: u32,
    /// The build itself is not written yet.
    pub build: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SaveEvent {
    /// A build finished, with this many shapes that are not on disk.
    Built { shapes: u32 },
    /// The host has a quiet moment.
    Quiet,
    /// A shape could not be written, so nothing may name it.
    ShapeFailed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SaveEffect {
    None,
    WriteShape,
    WriteBuild,
}

pub fn save_step(state: SaveState, event: SaveEvent) -> (SaveState, SaveEffect) {
    match event {
        SaveEvent::Built { shapes } => (SaveState { shapes, build: true }, SaveEffect::None),
        SaveEvent::Quiet if state.shapes > 0 => {
            (SaveState { shapes: state.shapes - 1, ..state }, SaveEffect::WriteShape)
        }
        SaveEvent::Quiet if state.build => (SaveState { build: false, ..state }, SaveEffect::WriteBuild),
        SaveEvent::Quiet => (state, SaveEffect::None),
        SaveEvent::ShapeFailed => (SaveState { build: false, ..state }, SaveEffect::None),
    }
}

/// Bytes of geometry to keep on disk: a tenth of what is free or already ours, at most 1 GiB.
#[cfg_attr(not(kani), uniffi::export)]
pub fn storage_budget(free: u64, ours: u64) -> u64 {
    (free.saturating_add(ours) / 10).min(1024 * MEBIBYTE)
}

/// Going over stored files from the newest to the oldest: the total with this one, or `None`
/// when it has to go.
pub fn keep_stored(total: u64, size: u64, budget: u64) -> Option<u64> {
    total.checked_add(size).filter(|total| *total <= budget)
}
