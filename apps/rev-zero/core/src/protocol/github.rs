//! A person's GitHub repositories: which answers may be shown, which address completes a connection, and what may be
//! done to a repository.

/// The list of repositories comes in pages, and a person can sign out, disconnect or ask again before the last of them.
/// `epoch` counts readings, so a page that belongs to an earlier one is ignored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ReadingState {
    pub epoch: u64,
    pub reading: bool,
    /// A page of this reading is on screen already.
    pub shown: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ReadingEvent {
    /// The page was opened or pulled down, or the connection changed.
    Asked,
    Arrived { epoch: u64, is_last: bool },
    Failed { epoch: u64 },
    /// The person signed out. What was read is not theirs to see any more.
    Cleared,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ReadingEffect {
    None,
    /// Read from the first page on, labelled with this epoch.
    Fetch { epoch: u64 },
    /// Put this page in the place of what an earlier reading left.
    Replace,
    /// Put this page after those before it.
    Add,
    /// Say that it failed. What is on screen stays.
    Report,
    Forget,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ReadingStep {
    pub next: ReadingState,
    pub effect: ReadingEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn reading_step(state: ReadingState, event: ReadingEvent) -> ReadingStep {
    let is_ours = |epoch: u64| state.reading && epoch == state.epoch;
    let (next, effect) = match event {
        ReadingEvent::Asked => {
            let epoch = state.epoch.wrapping_add(1);
            (ReadingState { epoch, reading: true, shown: false }, ReadingEffect::Fetch { epoch })
        }
        ReadingEvent::Arrived { epoch, is_last } if is_ours(epoch) => (
            ReadingState { reading: !is_last, shown: true, ..state },
            if state.shown { ReadingEffect::Add } else { ReadingEffect::Replace },
        ),
        ReadingEvent::Failed { epoch } if is_ours(epoch) => {
            (ReadingState { reading: false, ..state }, ReadingEffect::Report)
        }
        ReadingEvent::Cleared => {
            (ReadingState { epoch: state.epoch, reading: false, shown: false }, ReadingEffect::Forget)
        }
        _ => (state, ReadingEffect::None),
    };
    ReadingStep { next, effect }
}

/// What to do with the address the GitHub page came back with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ConnectAnswer {
    /// Send its proof to Tau, which then keeps the connection.
    Complete,
    /// It answers some other attempt. Nothing in it is used.
    Foreign,
    /// GitHub or the person said no.
    Declined,
}

/// `is_ours` means it names the attempt this app started.
#[cfg_attr(not(kani), uniffi::export)]
pub fn connect_answer(is_ours: bool, has_proof: bool, has_error: bool) -> ConnectAnswer {
    match (is_ours, has_proof, has_error) {
        (false, _, _) => ConnectAnswer::Foreign,
        (true, true, false) => ConnectAnswer::Complete,
        (true, _, _) => ConnectAnswer::Declined,
    }
}

/// What the person's account may do to a repository, as GitHub says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RepositoryAccess {
    Unknown,
    Read,
    Write,
}

/// What Rev0 offers for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RepositoryOffer {
    /// Changes can be sent back.
    Change,
    /// It can be opened, but GitHub would refuse a change.
    Look,
    Nothing,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn repository_offer(access: RepositoryAccess, is_archived: bool, is_disabled: bool) -> RepositoryOffer {
    match access {
        _ if is_disabled => RepositoryOffer::Nothing,
        RepositoryAccess::Unknown => RepositoryOffer::Nothing,
        RepositoryAccess::Write if !is_archived => RepositoryOffer::Change,
        RepositoryAccess::Read | RepositoryAccess::Write => RepositoryOffer::Look,
    }
}

/// What an answer of GitHub is worth.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum GitHubAnswer {
    /// Its content can be read.
    Whole,
    /// It is not there, or nobody may say that it is.
    Missing,
    Busy,
    Unreachable,
}

/// `status` is `None` when what answered was no web server.
#[cfg_attr(not(kani), uniffi::export)]
pub fn github_answer(status: Option<i64>) -> GitHubAnswer {
    match status {
        Some(200) => GitHubAnswer::Whole,
        Some(401 | 404) => GitHubAnswer::Missing,
        Some(403 | 429) => GitHubAnswer::Busy,
        _ => GitHubAnswer::Unreachable,
    }
}

/// Whether a packed version is small enough to be read into memory: no more than 64 MB.
#[cfg_attr(not(kani), uniffi::export)]
pub fn packed_version_fits(size: Option<i64>) -> bool {
    size.is_some_and(|size| (0..=64 << 20).contains(&size))
}
