//! When a signature is good, and when to seal. Pure functions: a state and what happened in, a decision out.
//! `proofs.rs` proves them for every input.

/// Whose key signed, by the account's list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner {
    /// On the list of the account that may have written this.
    Theirs,
    /// On that list, and since taken off: the device was lost or replaced.
    Removed,
    /// On no list that counts here.
    Unknown,
}

/// What checking one signature found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Found {
    /// There is none.
    Nothing,
    /// One in a form this software does not know.
    Foreign,
    /// One that does not fit the content, or of a seal, only one half fits.
    Wrong,
    /// Every part of it fits.
    Fits(Owner),
}

/// What is known about the best seal over a version.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cover {
    pub signature: Found,
    /// The version it names is this one or a later one that has this one before it.
    pub reaches: bool,
    /// The SHA-256 name in it is the one computed from the content that is here.
    pub same_content: bool,
}

/// What a person is told about a version.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Signed by the person and sealed for good.
    Sealed,
    /// Signed by the person.
    Signed,
    /// Signed by a device that was removed, and no device that is still there vouches for it.
    RemovedDevice,
    /// Signed by someone or something else.
    Stranger,
    Unsigned,
    /// Changed after it was signed.
    Changed,
}

/// A device that was removed vouches for nothing by itself: its clock could say anything. What it signed counts again
/// as soon as another device seals the history, which the device that removes it does at once.
pub fn judge(version: Found, seal: Option<Cover>) -> Verdict {
    let sealed = matches!(
        seal,
        Some(Cover {
            signature: Found::Fits(Owner::Theirs),
            reaches: true,
            same_content: true
        })
    );
    // A good seal over other content under the same Git name: someone made two contents share a name.
    let swapped = matches!(
        seal,
        Some(Cover {
            signature: Found::Fits(Owner::Theirs),
            reaches: true,
            same_content: false
        })
    );
    match version {
        _ if swapped => Verdict::Changed,
        Found::Wrong => Verdict::Changed,
        Found::Fits(Owner::Theirs | Owner::Removed) if sealed => Verdict::Sealed,
        Found::Fits(Owner::Theirs) => Verdict::Signed,
        Found::Fits(Owner::Removed) => Verdict::RemovedDevice,
        Found::Fits(Owner::Unknown) | Found::Foreign => Verdict::Stranger,
        Found::Nothing => Verdict::Unsigned,
    }
}

/// No change for this long is a pause.
pub const QUIET_SECONDS: u32 = 5 * 60;
/// Work without a pause is sealed this often.
pub const LONGEST_SECONDS: u32 = 60 * 60;

/// The versions of one project that no seal covers yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Unsealed {
    pub count: u32,
    /// Seconds since the oldest of them and since the newest.
    pub oldest: u32,
    pub newest: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Moment {
    /// Time passed, or a version was saved.
    Any,
    /// The project closes, or the app leaves the screen.
    Leaving,
    /// A link is made or someone is let in.
    Sharing,
    /// Another device was removed from the account.
    DeviceRemoved,
}

pub fn should_seal(unsealed: Unsealed, moment: Moment) -> bool {
    match moment {
        // Also over versions that only the removed device sealed.
        Moment::DeviceRemoved => true,
        _ if unsealed.count == 0 => false,
        Moment::Leaving | Moment::Sharing => true,
        Moment::Any => unsealed.newest >= QUIET_SECONDS || unsealed.oldest >= LONGEST_SECONDS,
    }
}
