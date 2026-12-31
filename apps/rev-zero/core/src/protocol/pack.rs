//! Which content pack the assistant works with, and what in it is about a model.

/// The shape of a pack that this app reads.
pub const PACK_SCHEMA: i64 = 1;
/// A larger answer is no pack.
pub const PACK_MOST_BYTES: u64 = 256 << 10;
/// How often a newer one is looked for, in seconds.
pub const PACK_EVERY: i64 = 3_600;

/// Whether a file is a pack that can be used. Without a model or instructions the assistant could do nothing.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pack_counts(bytes: u64, schema: i64, has_model: bool, has_instructions: bool) -> bool {
    bytes < PACK_MOST_BYTES && schema == PACK_SCHEMA && has_model && has_instructions
}

/// Whether another pack takes the place of the one in use. Only a higher version does, so a pack never goes back.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pack_replaces(version: i64, in_use: i64) -> bool {
    version > in_use
}

/// Whether it is time to look for a newer one. `since` is how many seconds ago that was. Below zero the clock was set back,
/// and nobody knows.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pack_is_due(since: Option<i64>) -> bool {
    since.is_none_or(|since| !(0..PACK_EVERY).contains(&since))
}

/// Which of several beginnings of a model's name counts: the longest that fits, and the first of two as long. `fits` has the
/// length of each that fits.
pub fn longest_fit(fits: &[Option<u32>]) -> Option<usize> {
    let mut best: Option<(usize, u32)> = None;
    for (place, length) in fits.iter().enumerate() {
        match (*length, best) {
            (Some(length), Some((_, most))) if length <= most => {}
            (Some(length), _) => best = Some((place, length)),
            (None, _) => {}
        }
    }
    best.map(|(place, _)| place)
}

/// Whether a pause of the pack holds: only on the service it was written for, and only until its end. Both times are seconds
/// since 1970.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pause_holds(is_staging: bool, until: i64, now: i64) -> bool {
    is_staging && until > now
}
