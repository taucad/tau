//! The assistant's turns: when to go on, check, repair and stop.

/// What is known about the model the assistant is changing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Verdict {
    /// Changed since it was last measured.
    Unchecked,
    Sound,
    /// It differs from what was meant. Only the assistant can say whether that is a mistake.
    Doubtful,
    /// It does not build, or what is on screen is not what the model says.
    Broken,
}

/// Why the agent loop goes on or ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TurnDecision {
    /// Run the tools the model asked for and send their results.
    RunTools,
    /// The model thinks it is done, but its last change was not measured. Measure it.
    Check,
    /// Send the findings back; the model gets to correct itself.
    Repair,
    /// Done, and nothing is wrong that the model was not told about.
    Finish,
    /// Done, but a fault remains. The person must be told, whatever the model said.
    FinishFlawed,
    /// The person pressed stop.
    Stopped,
    /// One failure after another. Work that gets somewhere has no limit.
    GiveUp,
}

/// Progress of one agent turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TurnState {
    /// Tool failures in a row.
    pub failures: u32,
    /// Times the findings were sent back.
    pub repairs: u32,
    pub verdict: Verdict,
    /// The findings behind `verdict` were sent back already.
    pub told: bool,
}

pub const MAXIMUM_FAILURES_IN_A_ROW: u32 = 5;
pub const MAXIMUM_REPAIRS: u32 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TurnStep {
    pub next: TurnState,
    pub decision: TurnDecision,
}

/// A turn begins with nothing changed, so there is nothing to check.
#[cfg_attr(not(kani), uniffi::export)]
pub fn turn_initial() -> TurnState {
    TurnState { failures: 0, repairs: 0, verdict: Verdict::Sound, told: false }
}

/// The model answered.
#[cfg_attr(not(kani), uniffi::export)]
pub fn turn_step(state: TurnState, wants_tools: bool, stopped: bool) -> TurnStep {
    if stopped {
        TurnStep { next: state, decision: TurnDecision::Stopped }
    } else if !wants_tools {
        settle(state)
    } else if state.failures >= MAXIMUM_FAILURES_IN_A_ROW {
        TurnStep { next: state, decision: TurnDecision::GiveUp }
    } else {
        TurnStep { next: state, decision: TurnDecision::RunTools }
    }
}

/// The check that `Check` asked for ended with `verdict`.
#[cfg_attr(not(kani), uniffi::export)]
pub fn turn_checked(state: TurnState, verdict: Verdict, stopped: bool) -> TurnStep {
    // A check that reached no verdict must not ask for another one.
    let verdict = if verdict == Verdict::Unchecked { Verdict::Broken } else { verdict };
    let next = TurnState { verdict, told: false, ..state };
    if stopped { TurnStep { next, decision: TurnDecision::Stopped } } else { settle(next) }
}

/// What to do when the model wants to end the turn.
fn settle(state: TurnState) -> TurnStep {
    let decision = match state.verdict {
        Verdict::Unchecked => TurnDecision::Check,
        Verdict::Sound => TurnDecision::Finish,
        Verdict::Doubtful | Verdict::Broken if !state.told && state.repairs < MAXIMUM_REPAIRS => {
            let next = TurnState { repairs: state.repairs + 1, told: true, ..state };
            return TurnStep { next, decision: TurnDecision::Repair };
        }
        // Told, and it stands by the model: a lid that sits apart may be what was wanted.
        Verdict::Doubtful if state.told => TurnDecision::Finish,
        Verdict::Doubtful | Verdict::Broken => TurnDecision::FinishFlawed,
    };
    TurnStep { next: state, decision }
}

/// The person's words went in during the turn. They are a new request, so it has as much room as any other. What is known
/// about the model stays as it is.
#[cfg_attr(not(kani), uniffi::export)]
pub fn turn_heard(state: TurnState) -> TurnState {
    TurnState { failures: 0, repairs: 0, ..state }
}

/// Count one tool result. `changed` means the tool changed the model.
#[cfg_attr(not(kani), uniffi::export)]
pub fn turn_tool_result(state: TurnState, failed: bool, changed: bool) -> TurnState {
    let next = TurnState { failures: if failed { state.failures.saturating_add(1) } else { 0 }, ..state };
    if changed { TurnState { verdict: Verdict::Unchecked, told: false, ..next } } else { next }
}

/// Whether the assistant may write a file of this name in a project: a model's or an assembly's,
/// with letters, digits, `-`, `_` and folders in its path, and one dot, before its ending.
///
/// So a name can neither leave the project's folder nor reach a file the app keeps there. The copies of parts from a library are
/// not theirs to write (`part_may_write`). Whether a folder on the way is a link is asked where the disk is.
pub fn names_model_file(path: &[u8]) -> bool {
    let Some(at) = path.iter().position(|byte| *byte == b'.') else { return false };
    let (stem, ending) = path.split_at(at);
    let known = ending == b".scad" || ending == b".field" || ending == b".usda" || ending == b".ts" || ending == b".tsx";
    if path.len() > MAXIMUM_PATH || !known {
        return false;
    }
    let mut last = b'/';
    for byte in stem {
        let fits = if *byte == b'/' { last != b'/' } else { byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_') };
        if !fits {
            return false;
        }
        last = *byte;
    }
    last != b'/' && super::part_may_write(path, |_| false)
}

const MAXIMUM_PATH: usize = 120;

/// Whether an edit prepared against `base` may land on a document now at `current`.
///
/// The agent works from the source it last read. If the person moved a control
/// since, its edit is refused with the new source instead of undoing theirs.
#[cfg_attr(not(kani), uniffi::export)]
pub fn edit_is_current(base: u64, current: u64) -> bool {
    base == current
}
