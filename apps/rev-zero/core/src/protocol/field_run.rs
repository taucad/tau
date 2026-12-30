//! How long the graphics processor works on an analysis at a time, and when it must not.
//!
//! The solver goes in batches of steps. Between two of them this rule is asked what comes next. The pictures on screen
//! wait while a batch runs, so a batch is short; the system ends an app that uses the graphics processor from the
//! background, so nothing begins there; and a solve that no longer gets anywhere ends.

/// The longest a batch should take, in microseconds. A picture at 60 a second has 16,667.
pub const FIELD_BATCH: u32 = 8_000;
/// The most steps in a batch, and in one correction.
pub const FIELD_BATCH_STEPS: u32 = 16;
pub const FIELD_STEPS: u32 = 400;
/// Steps in a row that may bring nothing before it gives up. They are not counted in batches: what is missing first grows
/// tenfold in a bracket and is back after seven steps, which is seven batches on a slow phone.
pub const FIELD_PATIENCE: u32 = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum FieldPhase {
    /// Nothing runs, and nothing is wanted.
    Resting,
    /// A batch of this many steps is with the graphics processor.
    Working { steps: u32 },
    /// Wanted, but the app is away or the phone too hot. Nothing runs.
    Waiting,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct FieldRun {
    pub phase: FieldPhase,
    pub is_away: bool,
    pub is_hot: bool,
    /// Somebody else can go on with it, so it never waits.
    pub has_other: bool,
    /// The person or the model no longer wants it. What runs is let run out.
    pub is_stopped: bool,
    pub done: u32,
    /// How much is missing, in millionths of what was missing at the start; the least so far.
    pub least: u32,
    /// Steps since `least` was found.
    pub idle: u32,
    /// Steps of the next batch.
    pub pace: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum FieldEvent {
    Asked,
    /// The batch is done. `missing` is in millionths, or nothing if it is no number.
    Done { missing: Option<u32>, microseconds: u32, goal: u32 },
    /// The graphics processor gave the batch up.
    Failed,
    Stopped,
    Away { is_away: bool },
    Hot { is_hot: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum FieldEffect {
    None,
    /// Hand it a batch of this many steps.
    Run { steps: u32 },
    /// Hand the correction to the core, which judges it.
    Finish,
    /// No correction. The processor does the rest.
    GiveUp,
    /// Nobody wants it any more.
    Drop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct FieldStep {
    pub next: FieldRun,
    pub effect: FieldEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn field_run_initial(is_away: bool, is_hot: bool, has_other: bool) -> FieldRun {
    FieldRun { phase: FieldPhase::Resting, is_away, is_hot, has_other, is_stopped: false, done: 0, least: 1_000_000, idle: 0, pace: 1 }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn field_run(state: FieldRun, event: FieldEvent) -> FieldStep {
    let rest = |effect| FieldStep { next: field_run_initial(state.is_away, state.is_hot, state.has_other), effect };
    let quiet = |next| FieldStep { next, effect: FieldEffect::None };
    let works = matches!(state.phase, FieldPhase::Working { .. });
    match event {
        FieldEvent::Asked if state.phase == FieldPhase::Resting => go_on(field_run_initial(state.is_away, state.is_hot, state.has_other)),
        FieldEvent::Asked => quiet(state),
        FieldEvent::Stopped if state.phase == FieldPhase::Waiting => rest(FieldEffect::Drop),
        FieldEvent::Stopped => quiet(FieldRun { is_stopped: works, ..state }),
        FieldEvent::Away { is_away } => turn(FieldRun { is_away, ..state }),
        FieldEvent::Hot { is_hot } => turn(FieldRun { is_hot, ..state }),
        FieldEvent::Failed if works => rest(if state.is_stopped { FieldEffect::Drop } else { FieldEffect::GiveUp }),
        FieldEvent::Done { missing, microseconds, goal } => {
            let FieldPhase::Working { steps } = state.phase else { return quiet(state) };
            if state.is_stopped {
                return rest(FieldEffect::Drop);
            }
            let Some(missing) = missing else { return rest(FieldEffect::GiveUp) };
            let done = state.done.saturating_add(steps);
            // A hundredth less than the least so far is progress.
            let better = missing < state.least - state.least / 100;
            let idle = if better { 0 } else { state.idle.saturating_add(steps) };
            if missing <= goal {
                return rest(FieldEffect::Finish);
            }
            if done >= FIELD_STEPS || idle >= FIELD_PATIENCE {
                return rest(FieldEffect::GiveUp);
            }
            let least = state.least.min(missing);
            go_on(FieldRun { done, least, idle, pace: pace(steps, microseconds), ..state })
        }
        FieldEvent::Failed => quiet(state),
    }
}

/// As many steps as fit into a batch, and at most twice as many as last time.
fn pace(steps: u32, microseconds: u32) -> u32 {
    let one = (microseconds / steps.max(1)).max(1);
    (FIELD_BATCH / one).clamp(1, FIELD_BATCH_STEPS).min(steps.saturating_mul(2).max(1))
}

fn go_on(state: FieldRun) -> FieldStep {
    if state.is_away || state.is_hot {
        if state.has_other {
            return FieldStep { next: field_run_initial(state.is_away, state.is_hot, true), effect: FieldEffect::GiveUp };
        }
        return FieldStep { next: FieldRun { phase: FieldPhase::Waiting, ..state }, effect: FieldEffect::None };
    }
    let steps = state.pace.clamp(1, FIELD_BATCH_STEPS).min(FIELD_STEPS.saturating_sub(state.done).max(1));
    FieldStep { next: FieldRun { phase: FieldPhase::Working { steps }, ..state }, effect: FieldEffect::Run { steps } }
}

/// The app came back or cooled down, or the other way round. A batch that runs is let run out.
fn turn(state: FieldRun) -> FieldStep {
    if state.phase == FieldPhase::Waiting { go_on(state) } else { FieldStep { next: state, effect: FieldEffect::None } }
}

/// Numbers in the matrices of a grid's cubes from which on the graphics processor is worth asking. This is a little less
/// than the smallest grid that a phone has solved faster with it: 33,005 nodes of a solid, 0.28 s and not 0.34 s.
pub const FIELD_WORTH: u64 = 290_000;

/// Whether a grid is large enough for it. Each of the `values` of a node acts on each of its neighbour's.
pub fn field_is_worth(nodes: u64, values: u64) -> bool {
    nodes.saturating_mul(values).saturating_mul(values) >= FIELD_WORTH
}
