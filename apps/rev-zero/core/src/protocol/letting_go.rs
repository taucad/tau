//! How much is kept of what only grows, and how long the words may be that an agent gives.

/// A list that only grows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum GrowingList {
    /// What an agent did for one request.
    Steps,
    /// Agents that have finished, and that nobody writes to again.
    Finished,
    /// What an agent can take back.
    OwnChanges,
    /// The pictures of the last messages, until the disk has them.
    SentPictures,
    /// The pictures that agents saw, on the disk. One is about a hundred kilobytes.
    SeenOnDisk,
    /// The pictures that the person sent, on the disk, apart from those so that neither takes the other's room. One is about
    /// three hundred kilobytes.
    SentOnDisk,
}

/// How many of the oldest go when a list has `count`. The newest always stay.
#[cfg_attr(not(kani), uniffi::export)]
pub fn oldest_that_go(list: GrowingList, count: u32) -> u32 {
    let most = match list {
        GrowingList::Steps => 80,
        GrowingList::Finished => 60,
        GrowingList::OwnChanges => 50,
        GrowingList::SentPictures => 6,
        GrowingList::SeenOnDisk => 120,
        GrowingList::SentOnDisk => 80,
    };
    count.saturating_sub(most)
}

/// The most tasks that the list of a session has. More would not be read.
pub const MOST_TASKS: u32 = 12;

#[cfg_attr(not(kani), uniffi::export)]
pub fn most_tasks() -> u32 {
    MOST_TASKS
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn is_task_list(count: u32) -> bool {
    0 < count && count <= MOST_TASKS
}

/// The longest title that an agent may give a session, in letters.
pub const LONGEST_TITLE: u32 = 60;

#[cfg_attr(not(kani), uniffi::export)]
pub fn is_session_title(letters: u32) -> bool {
    0 < letters && letters <= LONGEST_TITLE
}

/// The room that a model on the device has for the project memory, in letters.
pub const SHORT_MEMORY: u32 = 1_200;

/// What is left of the room for the memory when an entry of so many letters is told, or `None` when it does not fit. It
/// then leaves its place to those that do.
#[cfg_attr(not(kani), uniffi::export)]
pub fn room_after_entry(room: Option<u32>, letters: u32) -> Option<u32> {
    room.unwrap_or(SHORT_MEMORY).checked_sub(letters)
}
