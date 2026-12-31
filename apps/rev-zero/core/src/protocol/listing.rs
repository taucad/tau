//! The page of projects is read from the disk, and what was just left or changed is on the page before the disk has it. This
//! says which of the two a project is listed by, so that the page never goes back to an older one.
//!
//! The app counts up with everything that happens to the list: a change, the end of a save, the beginning of a reading.

/// The last time a project was changed on the list by the app itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ListedChange {
    /// The count when it was changed, or when that was written.
    pub at: u64,
    /// Whether the disk has it.
    pub is_written: bool,
}

/// A save of what the list had at `saved` is over. A change that came after that has a save of its own.
#[cfg_attr(not(kani), uniffi::export)]
pub fn listed_after_save(change: ListedChange, saved: u64, now: u64) -> ListedChange {
    if change.at == saved { ListedChange { at: now, is_written: true } } else { change }
}

/// Whether the list has a project of the cloud that is not on this device. `is_here` is whether the disk has it, and
/// `is_gone` whether it was deleted here while the cloud may not know that yet.
#[cfg_attr(not(kani), uniffi::export)]
pub fn waits_in_cloud(is_open: bool, is_here: bool, is_gone: bool) -> bool {
    is_open && !is_here && !is_gone
}

/// Whether a reading of the disk that began at `began` has the project as it is now. Otherwise the list keeps its own.
#[cfg_attr(not(kani), uniffi::export)]
pub fn reading_is_newest(change: Option<ListedChange>, began: u64) -> bool {
    change.is_none_or(|change| change.is_written && change.at < began)
}
