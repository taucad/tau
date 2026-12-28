//! What becomes of a request whose connection breaks because the app left the screen.

/// What to do when a connection ends before the reply is whole. Nothing of such a reply was acted on, so asking for it
/// again repeats no change to the model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum BrokenLine {
    /// The network failed in front of the person. Say so.
    Tell,
    /// Ask for the same step again.
    AskAgain,
    /// Ask again once the app is back on the screen.
    Wait,
    /// It was cut off too often. Let the person decide whether to go on.
    Offer,
}

/// How often one step is asked for again without a word from the person, because each time can cost credit.
pub const MAXIMUM_PICK_UPS: u32 = 3;

/// `left` is whether the app was off the screen at any time since the step was asked for.
#[cfg_attr(not(kani), uniffi::export)]
pub fn line_broke(left: bool, is_away: bool, pick_ups: u32) -> BrokenLine {
    if !left && !is_away {
        BrokenLine::Tell
    } else if pick_ups >= MAXIMUM_PICK_UPS {
        BrokenLine::Offer
    } else if is_away {
        BrokenLine::Wait
    } else {
        BrokenLine::AskAgain
    }
}
