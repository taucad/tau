//! Keeping what the app saves, when the disk or the Keychain does not take it (D578).
//!
//! Each thing that is saved whole (a project, its agents, the sign-in) has one of these. The app holds the newest that it was
//! asked to save until it is written, and whoever reads it meanwhile gets that one. So a full disk delays a save and does
//! not lose it. Only the end of the app does, while the disk still takes nothing: no program can keep what it cannot write.

/// The longest wait between two tries, in seconds.
pub const LONGEST_WAIT: u32 = 60;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Keeping {
    /// The newest is not written, and the app holds it.
    pub owed: bool,
    /// How often it was refused since something was last written.
    pub refusals: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum KeepEvent {
    /// There is something newer to save. The app holds it from now on.
    Asked,
    /// What the app holds is written.
    Written,
    /// It could not be.
    Refused,
    /// The wait is over, or the app is about to leave the screen.
    Again,
    /// The person deleted what this was part of.
    Gone,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum KeepEffect {
    /// Let go of what is held. Nothing waits.
    LetGo,
    /// Write what is held, and tell how that went.
    Write,
    /// Hold on to it and try again after this many seconds.
    Wait { seconds: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct KeepStep {
    pub next: Keeping,
    pub effect: KeepEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn keep_initial() -> Keeping {
    Keeping { owed: false, refusals: 0 }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn keep_step(state: Keeping, event: KeepEvent) -> KeepStep {
    match event {
        KeepEvent::Asked => KeepStep { next: Keeping { owed: true, ..state }, effect: KeepEffect::Write },
        KeepEvent::Again if state.owed => KeepStep { next: state, effect: KeepEffect::Write },
        KeepEvent::Refused if state.owed => {
            let seconds = 1u32.checked_shl(state.refusals.into()).map_or(LONGEST_WAIT, |seconds| seconds.min(LONGEST_WAIT));
            let next = Keeping { refusals: state.refusals.saturating_add(1), ..state };
            KeepStep { next, effect: KeepEffect::Wait { seconds } }
        }
        KeepEvent::Again | KeepEvent::Refused | KeepEvent::Written | KeepEvent::Gone => {
            KeepStep { next: keep_initial(), effect: KeepEffect::LetGo }
        }
    }
}

/// Whether the agents go on. What one was told is saved together with the answer that told it, so none acts on a "Kept" that
/// is not on the disk. `has_newer`: something changed while it was written, which is saved first.
#[cfg_attr(not(kani), uniffi::export)]
pub fn agents_go_on(is_written: bool, has_newer: bool) -> bool {
    is_written && !has_newer
}

/// Whether a file may be written over. One that is there and could not be read is set aside first, because it may be the
/// only copy of something.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_write_over(is_there: bool, is_read: bool) -> bool {
    !is_there || is_read
}

/// What the Keychain is asked to do with a secret.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SecretWrite {
    /// Put it in the place of the one that is there, in one go.
    Replace,
    Add,
    /// There is nothing more to try: the one from before is still there, if there was one.
    GiveUp,
}

/// The one before is never erased to make room: a failure in between would leave none, and a signing key cannot be made
/// again. `was_missing` is the answer to `Replace`, and nothing before that.
#[cfg_attr(not(kani), uniffi::export)]
pub fn secret_write(was_missing: Option<bool>) -> SecretWrite {
    match was_missing {
        None => SecretWrite::Replace,
        Some(true) => SecretWrite::Add,
        Some(false) => SecretWrite::GiveUp,
    }
}
