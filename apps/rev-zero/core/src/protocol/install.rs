//! Downloading a model to this device, checking it and deleting it.

pub const MAXIMUM_MODEL_FILES: u32 = 16;
/// Failures in a row that pause a download.
pub const MAXIMUM_FETCH_FAILURES: u8 = 3;
/// Disk space a download never uses.
pub const STORAGE_RESERVE: u64 = 1 << 30;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum InstallPhase {
    Absent,
    /// One file is on its way.
    Fetching,
    /// It arrived, and its length and hash are being compared.
    Checking,
    Paused,
    Ready,
    /// It was ready, but its files are missing or would not load.
    Damaged,
    /// Its folder is being deleted.
    Removing,
}

/// Why a download is paused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Hold {
    None,
    /// The person paused it.
    Asked,
    /// There is too little room for it.
    Space,
    /// There is no Wi-Fi, and mobile data was not allowed.
    MobileData,
    Failed,
}

/// A downloaded model, from the first byte to its deletion.
///
/// Files come one at a time and in order, and one counts only after its hash matched. `epoch`
/// numbers a transfer together with the check of what it brought. Abandoning either changes the
/// number, so an answer that comes too late is ignored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct InstallState {
    pub phase: InstallPhase,
    pub hold: Hold,
    pub files: u32,
    /// Files checked and in place. It is also the place in the list of the file in hand.
    pub kept: u32,
    pub epoch: u32,
    /// Failures in a row.
    pub failures: u8,
    /// The person allowed mobile data for this model.
    pub mobile_data: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum FetchFailure {
    /// The transfer broke off. It may go on from where it was.
    Connection,
    /// The disk is full.
    Space,
    /// The server does not have the file. Asking again would not help.
    Refused,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum InstallEvent {
    /// Download, or download again.
    Start { files: u32, room: bool, wifi: bool },
    /// Resume, or try again.
    Resume { room: bool, wifi: bool },
    AllowMobileData { room: bool },
    Pause,
    /// The transfer finished and the file is set aside.
    Arrived { epoch: u32 },
    /// Its length and hash were compared.
    Checked { epoch: u32, matches: bool },
    Failed { epoch: u32, failure: FetchFailure },
    /// A ready model's files are missing or would not load.
    Spoiled,
    /// The person deleted it, or a newer one replaced it.
    Remove,
    /// The folder is gone.
    Removed,
}

/// `Fetch`, `Stop` and `Delete` also cancel everything older of this model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum InstallEffect {
    None,
    /// `fresh` means from the first byte, whatever arrived before.
    Fetch { file: u32, epoch: u32, mobile_data: bool, fresh: bool },
    Check { file: u32, epoch: u32 },
    Stop,
    /// Every file is in place. Write down that the model is ready.
    Finish,
    Delete,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct InstallStep {
    pub state: InstallState,
    pub effect: InstallEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn install_initial() -> InstallState {
    InstallState {
        phase: InstallPhase::Absent,
        hold: Hold::None,
        files: 0,
        kept: 0,
        epoch: 0,
        failures: 0,
        mobile_data: false,
    }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn install_step(state: InstallState, event: InstallEvent) -> InstallStep {
    use InstallPhase::{Absent, Checking, Damaged, Fetching, Paused, Ready, Removing};
    let unchanged = InstallStep { state, effect: InstallEffect::None };
    match (state.phase, event) {
        (Absent | Damaged, InstallEvent::Start { files, room, wifi }) if (1..=MAXIMUM_MODEL_FILES).contains(&files) => {
            begin(InstallState { files, kept: 0, ..state }, room, wifi, true)
        }
        (Paused, InstallEvent::Resume { room, wifi }) => begin(state, room, wifi, false),
        // A transfer is on its way and has to end with the room.
        (Fetching, InstallEvent::AllowMobileData { room: false }) => {
            abandon(InstallState { mobile_data: true, ..state }, Hold::Space)
        }
        (Fetching, InstallEvent::AllowMobileData { room }) => {
            begin(InstallState { mobile_data: true, ..state }, room, true, false)
        }
        (Paused, InstallEvent::AllowMobileData { room }) if state.hold == Hold::MobileData => {
            begin(InstallState { mobile_data: true, ..state }, room, true, false)
        }
        (Fetching | Checking, InstallEvent::Pause) => abandon(state, Hold::Asked),
        (Fetching, InstallEvent::Arrived { epoch }) if epoch == state.epoch => InstallStep {
            state: InstallState { phase: Checking, ..state },
            effect: InstallEffect::Check { file: state.kept, epoch },
        },
        (Checking, InstallEvent::Checked { epoch, matches: true }) if epoch == state.epoch && state.kept < state.files => {
            let kept = state.kept + 1;
            if kept < state.files {
                fetch(InstallState { kept, failures: 0, ..state }, true)
            } else {
                InstallStep { state: InstallState { phase: Ready, kept, ..state }, effect: InstallEffect::Finish }
            }
        }
        // What arrived is wrong, so none of it is used again.
        (Checking, InstallEvent::Checked { epoch, matches: false }) if epoch == state.epoch => retry(state, true),
        (Fetching, InstallEvent::Failed { epoch, failure }) if epoch == state.epoch => match failure {
            FetchFailure::Connection => retry(state, false),
            FetchFailure::Space => abandon(state, Hold::Space),
            FetchFailure::Refused => abandon(state, Hold::Failed),
        },
        (Ready, InstallEvent::Spoiled) => {
            InstallStep { state: InstallState { phase: Damaged, kept: 0, ..state }, effect: InstallEffect::None }
        }
        (Fetching | Checking | Paused | Ready | Damaged, InstallEvent::Remove) => InstallStep {
            state: InstallState {
                phase: Removing,
                hold: Hold::None,
                kept: 0,
                epoch: state.epoch.wrapping_add(1),
                ..state
            },
            effect: InstallEffect::Delete,
        },
        (Removing, InstallEvent::Removed) => {
            InstallStep { state: InstallState { epoch: state.epoch, ..install_initial() }, effect: InstallEffect::None }
        }
        _ => unchanged,
    }
}

/// Fetch the file in hand if there is room and a network it may use. Nothing is under way.
fn begin(state: InstallState, room: bool, wifi: bool, fresh: bool) -> InstallStep {
    let hold = if !room {
        Hold::Space
    } else if !wifi && !state.mobile_data {
        Hold::MobileData
    } else {
        return fetch(InstallState { failures: 0, ..state }, fresh);
    };
    InstallStep { state: InstallState { phase: InstallPhase::Paused, hold, ..state }, effect: InstallEffect::None }
}

fn fetch(state: InstallState, fresh: bool) -> InstallStep {
    let epoch = state.epoch.wrapping_add(1);
    InstallStep {
        state: InstallState { phase: InstallPhase::Fetching, hold: Hold::None, epoch, ..state },
        effect: InstallEffect::Fetch { file: state.kept, epoch, mobile_data: state.mobile_data, fresh },
    }
}

/// Pause, and give up the transfer or the check that is under way.
fn abandon(state: InstallState, hold: Hold) -> InstallStep {
    let epoch = state.epoch.wrapping_add(1);
    InstallStep { state: InstallState { phase: InstallPhase::Paused, hold, epoch, ..state }, effect: InstallEffect::Stop }
}

fn retry(state: InstallState, fresh: bool) -> InstallStep {
    let next = InstallState { failures: state.failures.saturating_add(1), ..state };
    if next.failures < MAXIMUM_FETCH_FAILURES { fetch(next, fresh) } else { abandon(next, Hold::Failed) }
}

/// What must be under way in this state. The app asks at launch and starts what is not.
#[cfg_attr(not(kani), uniffi::export)]
pub fn install_running(state: InstallState) -> InstallEffect {
    let InstallState { kept: file, epoch, mobile_data, .. } = state;
    match state.phase {
        InstallPhase::Fetching => InstallEffect::Fetch { file, epoch, mobile_data, fresh: false },
        InstallPhase::Checking => InstallEffect::Check { file, epoch },
        InstallPhase::Removing => InstallEffect::Delete,
        _ => InstallEffect::None,
    }
}

/// Whether `remaining` more bytes fit on a disk with `free` bytes left, with the reserve untouched.
#[cfg_attr(not(kani), uniffi::export)]
pub fn has_room(free: u64, remaining: u64) -> bool {
    remaining.checked_add(STORAGE_RESERVE).is_some_and(|wanted| free >= wanted)
}
