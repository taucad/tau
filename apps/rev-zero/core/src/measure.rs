//! How the app counts what it measures about itself.
//!
//! Decisions about speed rest on these figures, so the counting is proved like any other rule. The
//! module has no dependencies so the prover can read it.

/// Refreshes of the screen that passed without a new picture between two pictures, `gap` apart.
/// Both are in microseconds.
///
/// Pictures are never exactly a refresh apart, so a gap counts as the nearest whole number of them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn missed_refreshes(gap: u32, refresh: u32) -> u32 {
    if refresh == 0 {
        return 0;
    }
    nearest(gap / refresh, gap % refresh, refresh).saturating_sub(1)
}

/// `whole` refreshes and a `rest` of one, rounded to the nearest whole number. A half goes up.
pub(crate) fn nearest(whole: u32, rest: u32, refresh: u32) -> u32 {
    // Not `rest * 2`, which can overflow.
    whole.saturating_add(u32::from(rest >= refresh - refresh / 2))
}

/// Where in a sorted list of `count` values the first one is that at least `percent` in a hundred
/// do not exceed. `None` for an empty list.
#[cfg_attr(not(kani), uniffi::export)]
pub fn percentile_place(count: u16, percent: u8) -> Option<u16> {
    let needed = (u32::from(count) * u32::from(percent.min(100))).div_ceil(100);
    // At most `count`, so it fits.
    count.checked_sub(1).map(|_| (needed.max(1) - 1) as u16)
}
