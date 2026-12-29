//! Which entry of the project memory makes room for a new one.

/// How many entries a project remembers. One bit of a `u32` stands for each.
pub const MOST_REMEMBERED: u32 = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum MemoryRoom {
    Free,
    /// This one goes, and whoever wrote the new one is told.
    Drops { place: u32 },
    /// Every entry is to be kept, so the new one is refused.
    Full,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn most_remembered() -> u32 {
    MOST_REMEMBERED
}

/// Room for one more beside `count` entries, the oldest first. The bit of `kept` at an entry's place says that it is to be
/// kept. The oldest of the others makes room, and only when there is none.
#[cfg_attr(not(kani), uniffi::export)]
pub fn memory_room(count: u32, kept: u32) -> MemoryRoom {
    if count < MOST_REMEMBERED {
        return MemoryRoom::Free;
    }
    match (!kept).trailing_zeros() {
        place if place < MOST_REMEMBERED => MemoryRoom::Drops { place },
        _ => MemoryRoom::Full,
    }
}
