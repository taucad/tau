//! Offering a finished example beside the assistant's own work.

/// Whether an example is shown to the person. The likelihood is in thousandths. A wrong offer only takes a moment to
/// pass over, so it need not be as sure as what the app does by itself.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_offer(is_example: bool, likelihood: u32) -> bool {
    is_example && likelihood >= 700
}

/// Whether an offer may still be shown or taken: only for the request that is worked on now, and only while it is.
/// Taking it stops that work, so an offer from before must never do so.
#[cfg_attr(not(kani), uniffi::export)]
pub fn offer_stands(offered_for: u64, current: u64, is_working: bool) -> bool {
    is_working && offered_for == current
}
