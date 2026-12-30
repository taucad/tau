//! When the picture of a project goes to Tau Cloud, and when a device asks for the picture of one that it does not have.
//!
//! The list of projects says when each was changed, and nothing of its picture, which follows some time after the change:
//! when the model has come to rest, or on the day that a device learns to send pictures. So a picture that was fetched is
//! asked for again, at first soon and then ever less often. Times are in seconds.

/// What a device knows of the picture that it has of one of its own projects.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct PreviewKept {
    /// How often it was drawn here. None is for a picture from before this was counted: it may be older than another device's.
    pub drawn: u64,
    /// The newest of those that the cloud has taken.
    pub sent: u64,
    /// The cloud has a picture, of this device or another.
    pub is_there: bool,
    /// When the cloud last did not take it.
    pub refused: Option<u64>,
}

/// What to do with the picture of a project.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PreviewSending {
    Nothing,
    /// Send it, but only if the cloud has none.
    IfNone,
    /// Send it in the place of the one that is there.
    InPlace,
}

/// How a sending ended. A connection that broke is none of these: nothing is known, and it is sent again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PreviewSent {
    /// It is there now, or for `IfNone` another one was there already.
    Taken,
    Refused,
}

/// Seconds between two tries where nothing says that there is anything new.
pub const PREVIEW_PAUSE: u64 = 300;

/// Whether so much time has passed since then. A clock that was set back does not hold anything up.
fn has_passed(since: u64, pause: u64, now: u64) -> bool {
    now < since || now - since >= pause
}

/// A new picture was drawn and is on the disk.
#[cfg_attr(not(kani), uniffi::export)]
pub fn preview_drawn(kept: PreviewKept) -> PreviewKept {
    PreviewKept { drawn: kept.drawn.saturating_add(1), refused: None, ..kept }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn preview_sending(kept: PreviewKept, now: u64) -> PreviewSending {
    if kept.refused.is_some_and(|refused| !has_passed(refused, PREVIEW_PAUSE, now)) {
        PreviewSending::Nothing
    } else if kept.drawn > kept.sent {
        PreviewSending::InPlace
    } else if kept.is_there {
        PreviewSending::Nothing
    } else {
        PreviewSending::IfNone
    }
}

/// The sending of the picture that was the newest at `drawn` is over. One that was drawn meanwhile is still to be sent.
#[cfg_attr(not(kani), uniffi::export)]
pub fn preview_after_sending(kept: PreviewKept, drawn: u64, end: PreviewSent, now: u64) -> PreviewKept {
    match end {
        PreviewSent::Taken => PreviewKept { sent: kept.sent.max(drawn.min(kept.drawn)), is_there: true, refused: None, ..kept },
        // A new one has not been refused.
        PreviewSent::Refused if drawn == kept.drawn => PreviewKept { refused: Some(now), ..kept },
        PreviewSent::Refused => kept,
    }
}

/// The last time a device asked for the picture of a project that it does not have.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct PreviewAsked {
    /// When the project was changed, as the list had it then.
    pub changed: u64,
    pub at: u64,
    /// It got a picture.
    pub was_there: bool,
}

/// Whether to ask for the picture of a project that was last changed at `changed`.
#[cfg_attr(not(kani), uniffi::export)]
pub fn preview_is_due(last: Option<PreviewAsked>, changed: u64, now: u64) -> bool {
    let Some(last) = last else { return true };
    // A new one that did not come is no reason to ask without a pause.
    if last.changed != changed && last.was_there {
        return true;
    }
    has_passed(last.at, preview_pause(last), now)
}

/// As long again as the change was old. So a picture is never out of date for longer than the change had been there, and
/// a project that rests for a year is asked for some twenty times in it.
pub fn preview_pause(last: PreviewAsked) -> u64 {
    if last.was_there { last.at.saturating_sub(last.changed).max(PREVIEW_PAUSE) } else { PREVIEW_PAUSE }
}
