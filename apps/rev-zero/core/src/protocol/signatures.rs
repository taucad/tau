//! When a device's signatures count, and when a change that goes to GitHub is signed at all.

/// How a device stands on the account's list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DeviceStanding {
    Absent,
    Listed,
    /// Someone took it off the list, from this device or another one.
    Removed,
}

/// What a device does to be on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DeviceJoin {
    Stay,
    Join,
    /// Join with new keys. The old ones never come back.
    StartOver,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn device_join(standing: DeviceStanding) -> DeviceJoin {
    match standing {
        DeviceStanding::Listed => DeviceJoin::Stay,
        DeviceStanding::Absent => DeviceJoin::Join,
        DeviceStanding::Removed => DeviceJoin::StartOver,
    }
}

/// How a device stands that is named by some lines of the list. One removal counts more than any other line.
pub fn standing_among(lines: impl IntoIterator<Item = bool>) -> DeviceStanding {
    lines.into_iter().fold(DeviceStanding::Absent, |standing, is_removed| match standing {
        DeviceStanding::Removed => DeviceStanding::Removed,
        _ if is_removed => DeviceStanding::Removed,
        _ => DeviceStanding::Listed,
    })
}

/// How GitHub shows what this device sends to an account.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum GitHubMark {
    On,
    /// The person has not let Tau add keys, or connected before it asked.
    Permission,
    /// The address in the key is not one of the person's.
    Address,
    /// The person deleted the key on GitHub, and it stays away until they want it back.
    Deleted,
}

/// Whether a change to GitHub is signed. A signature that GitHub cannot place looks worse there than none.
#[cfg_attr(not(kani), uniffi::export)]
pub fn signs_for_github(mark: Option<GitHubMark>, has_key: bool) -> bool {
    has_key && mark == Some(GitHubMark::On)
}

/// Whether the person is asked beside a project to turn the mark on: only where it needs them, and once.
#[cfg_attr(not(kani), uniffi::export)]
pub fn asks_for_mark(mark: Option<GitHubMark>, has_declined: bool) -> bool {
    mark == Some(GitHubMark::Permission) && !has_declined
}

/// Whether the person counts as having declined it. `came_back`: from GitHub's page, just now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn has_declined_mark(mark: Option<GitHubMark>, before: bool, came_back: bool) -> bool {
    match mark {
        Some(GitHubMark::On) => false,
        Some(GitHubMark::Permission) => before || came_back,
        _ => before,
    }
}

/// Whether a kept key for a GitHub account can go on. It holds the person's name there and belongs to this device's place on
/// the list, so a new name or a new place needs a new key.
#[cfg_attr(not(kani), uniffi::export)]
pub fn account_key_fits(is_same_person: bool, is_same_device: bool) -> bool {
    is_same_person && is_same_device
}
