//! What a model reads of a conversation it goes on with, and how fast its own words come on the screen.

/// How many entries are told of at most, the newest ones.
pub const RECOUNTED: usize = 20;

/// An entry of a conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SaidBefore {
    pub is_person: bool,
    /// The app told of a fault. That is no part of what was said.
    pub is_fault: bool,
    /// It was said to a model on this device.
    pub stays_here: bool,
}

/// Whether a model reads an entry at all. What was said to a model on this device stays out of what goes to Tau.
pub fn is_recounted(entry: SaidBefore, to_tau: bool) -> bool {
    !entry.is_fault && !(to_tau && entry.stays_here)
}

/// From which entry to before which one it reads, leaving out those that are not recounted. The person speaks first, because
/// a model refuses a conversation that it began. The answer to the last request is the end: one without an answer is left
/// out, since the request that follows is the person's as well.
pub fn recounted_range(entries: &[SaidBefore], to_tau: bool, most: usize) -> (usize, usize) {
    // Nobody was found yet, so the first is past the end.
    let (mut first, mut end, mut count) = (entries.len(), 0, 0);
    let mut at = entries.len();
    while at > 0 && count < most {
        at -= 1;
        let entry = entries[at];
        if !is_recounted(entry, to_tau) {
            continue;
        }
        count += 1;
        if !entry.is_person && end == 0 {
            end = at + 1;
        }
        if entry.is_person {
            first = at;
        }
    }
    // Without the person before the last answer there is nothing to read.
    if first < end { (first, end) } else { (0, 0) }
}

/// How many letters of an answer come on the screen at the next step, of those that have arrived. More of them wait, the
/// faster it goes, so the screen is never far behind.
#[cfg_attr(not(kani), uniffi::export)]
pub fn letters_written(waiting: u32) -> u32 {
    waiting.min((waiting / 4).max(4))
}
