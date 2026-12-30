//! How the app counts what it measures about itself.
//!
//! Decisions about speed rest on these figures, so the counting is proved like any other rule. The
//! module has no dependencies so the prover can read it.

/// Refreshes of the screen that passed without a new picture between two pictures, `gap` apart.
/// Both are in microseconds.
///
/// Pictures are never exactly a refresh apart, so a gap counts as the nearest whole number of them.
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

/// A picture that came after another one, while something moved.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct PictureWait {
    /// Refreshes in between that showed nothing new.
    pub missed: u32,
    /// Anyone sees such a wait.
    pub stutters: bool,
}

/// How a picture counts that came `gap` seconds after the one before, on a screen that shows `rate` a second. `None` when it
/// does not count: after a minute nothing was moving any more.
#[cfg_attr(not(kani), uniffi::export)]
pub fn picture_wait(gap: f64, rate: i64) -> Option<PictureWait> {
    let refresh = refresh_time(rate)?;
    is_wait(gap).then(|| PictureWait { missed: missed_refreshes((gap * 1_000_000.0) as u32, refresh), stutters: is_stutter(gap) })
}

/// In microseconds, or `None` for a screen that shows nothing.
pub(crate) fn refresh_time(rate: i64) -> Option<u32> {
    (rate > 0).then(|| (1_000_000 / rate) as u32)
}

pub(crate) fn is_wait(gap: f64) -> bool {
    gap > 0.0 && gap < 60.0
}

/// Over 50 ms.
pub(crate) fn is_stutter(gap: f64) -> bool {
    gap > 0.05
}

/// How many of the newest times are kept.
pub const MOST_TIMES: u16 = 256;

/// Where the next time goes among those that are kept, after `count` of them: at the end while there is room, then in place of
/// the oldest.
#[cfg_attr(not(kani), uniffi::export)]
pub fn time_place(count: u64) -> u16 {
    (count % u64::from(MOST_TIMES)) as u16
}
