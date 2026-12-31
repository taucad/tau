//! A trial: the model with physics on, until it is stopped or kept.
//!
//! A trial belongs to one drawing. It says where each part of that drawing is, by its place in the list of parts, so it
//! means nothing for any other. The scene's history knows nothing of a trial until it is kept, and then it is one change.
//! Three rules stand here: what a trial is doing, how fast its frames are shown, and when a joint that can break does.

/// What a trial is doing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TrialStage {
    /// The screen shows the scene.
    Off,
    /// The model is being read for the solver. The screen still shows the scene.
    Preparing,
    /// The solver works.
    Running,
    /// Everything has come to rest. The solver waits for a hand, and nothing is drawn anew.
    Resting,
    /// The scene has been asked to take over where things are now.
    Keeping,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TrialState {
    pub stage: TrialStage,
    /// Each start has a number of its own, so that an answer to an earlier one is known as late.
    pub run: u32,
    /// The drawing that the trial was read from.
    pub drawing: u32,
    /// The drawing of the scene that is newest.
    pub newest: u32,
    /// Something is in a hand, or a pull has been moved and not let go.
    pub is_held: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TrialEvent {
    /// "Turn on physics".
    Try,
    /// "Start over": from the start.
    Again,
    /// "Put back", or the screen is left.
    Stop,
    /// "Keep".
    Keep,
    /// The scene has another drawing.
    Drawn { drawing: u32 },
    /// The solver has the model.
    Ready { run: u32 },
    /// The model cannot be tried, or the solver lost its way. The app says why.
    Failed { run: u32 },
    /// Nothing moves any more.
    Still { run: u32 },
    /// A finger took hold of something, or of a pull.
    Took,
    LetGo,
    /// The slider of a program's value was moved.
    Slid,
    /// The scene has taken it over.
    Kept { run: u32 },
    /// The scene did not take it, because it is no longer what the trial began with.
    NotKept { run: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TrialEffect {
    None,
    /// Let go of the run before, if there is one, show the scene, and read this drawing.
    Prepare { run: u32, drawing: u32 },
    /// Let the solver work.
    Work { run: u32 },
    /// Let the solver wait.
    Wait { run: u32 },
    /// Stop the solver, and ask the scene for one change that puts things where they are now.
    Keep { run: u32 },
    /// Let go of the run and show the scene.
    End,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TrialStep {
    pub trial: TrialState,
    pub effect: TrialEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_initial(drawing: u32) -> TrialState {
    TrialState { stage: TrialStage::Off, run: 0, drawing, newest: drawing, is_held: false }
}

/// Whether the parts are drawn where the trial has them, and not where the scene does.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_is_shown(trial: TrialState) -> bool {
    matches!(trial.stage, TrialStage::Running | TrialStage::Resting | TrialStage::Keeping) && trial.drawing == trial.newest
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_can_be_kept(trial: TrialState) -> bool {
    matches!(trial.stage, TrialStage::Running | TrialStage::Resting) && !trial.is_held
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_step(trial: TrialState, event: TrialEvent) -> TrialStep {
    use TrialStage::*;
    let stay = TrialStep { trial, effect: TrialEffect::None };
    let to = |stage, effect| TrialStep { trial: TrialState { stage, ..trial }, effect };
    let is_tried = matches!(trial.stage, Running | Resting);
    match event {
        TrialEvent::Try if trial.stage == Off => start(trial),
        TrialEvent::Again if is_tried => start(trial),
        TrialEvent::Stop if trial.stage != Off => end(trial),
        TrialEvent::Keep if trial_can_be_kept(trial) => to(Keeping, TrialEffect::Keep { run: trial.run }),
        TrialEvent::Drawn { drawing } if drawing != trial.newest => {
            let seen = TrialState { newest: drawing, ..trial };
            match trial.stage {
                Off => TrialStep { trial: TrialState { drawing, ..seen }, effect: TrialEffect::None },
                // It may be the very change that keeps the trial. The scene's answer says so.
                Keeping => TrialStep { trial: seen, effect: TrialEffect::None },
                Preparing | Running | Resting => start(seen),
            }
        }
        TrialEvent::Ready { run } if run == trial.run && trial.stage == Preparing => to(Running, TrialEffect::Work { run }),
        TrialEvent::Failed { run } if run == trial.run && matches!(trial.stage, Preparing | Running) => end(trial),
        TrialEvent::Still { run } if run == trial.run && trial.stage == Running && !trial.is_held => {
            to(Resting, TrialEffect::Wait { run })
        }
        TrialEvent::Took if is_tried => TrialStep {
            trial: TrialState { stage: Running, is_held: true, ..trial },
            effect: if trial.stage == Resting { TrialEffect::Work { run: trial.run } } else { TrialEffect::None },
        },
        // What has come to rest has something to do again.
        TrialEvent::Slid if trial.stage == Resting => to(Running, TrialEffect::Work { run: trial.run }),
        TrialEvent::LetGo => TrialStep { trial: TrialState { is_held: false, ..trial }, effect: TrialEffect::None },
        TrialEvent::Kept { run } if run == trial.run && trial.stage == Keeping => end(trial),
        TrialEvent::NotKept { run } if run == trial.run && trial.stage == Keeping => {
            if trial.drawing == trial.newest { to(Resting, TrialEffect::Wait { run }) } else { start(trial) }
        }
        _ => stay,
    }
}

/// What is written over the buttons of a trial. The words are the app's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TrialHint {
    None,
    /// The model is being read.
    Reading,
    /// Physics is on, and a finger can pull.
    Pull,
    /// The same, and nothing falls by itself.
    NothingFalls,
}

/// Whoever has pulled at something knows how it goes, and is told nothing more.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_hint(stage: TrialStage, has_moved: bool, has_pulled: bool) -> TrialHint {
    match stage {
        TrialStage::Preparing => TrialHint::Reading,
        TrialStage::Resting if !has_moved && !has_pulled => TrialHint::NothingFalls,
        TrialStage::Running | TrialStage::Resting if !has_pulled => TrialHint::Pull,
        _ => TrialHint::None,
    }
}

/// A new run, of the drawing that is newest.
fn start(trial: TrialState) -> TrialStep {
    let run = trial.run.wrapping_add(1);
    TrialStep {
        trial: TrialState { stage: TrialStage::Preparing, run, drawing: trial.newest, is_held: false, ..trial },
        effect: TrialEffect::Prepare { run, drawing: trial.newest },
    }
}

fn end(trial: TrialState) -> TrialStep {
    TrialStep { trial: TrialState { stage: TrialStage::Off, drawing: trial.newest, is_held: false, ..trial }, effect: TrialEffect::End }
}

/// How long a frame of a trial lasts in the model's own time, in microseconds.
pub const TRIAL_FRAME: u32 = 16_667;
/// Frames that may wait to be shown. They hide a slow moment, and more would let the model answer a finger late.
pub const TRIAL_LEAD: u32 = 3;
/// Time lost, in microseconds, from which on people are told.
pub const TRIAL_LATE: u32 = 250_000;
/// No picture stands for longer than this in the model's time. After a longer gap the app was away.
const TRIAL_GAP: u32 = 100_000;

/// How the frames of a trial are shown. The solver makes one after the other and leaves none out. When it cannot keep
/// up, the model moves slower than life.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TrialPace {
    /// Frames that are made and not shown.
    pub ready: u32,
    /// How long the frame on the screen has been there.
    pub since: u32,
    /// Time that was lost lately. It is forgotten as fast as time passes without a loss.
    pub late: u32,
    pub is_slowed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TrialTick {
    pub pace: TrialPace,
    /// How many frames to go on. The last of them is shown.
    pub frames: u32,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_pace() -> TrialPace {
    TrialPace { ready: 0, since: 0, late: 0, is_slowed: false }
}

/// How many frames the solver is to make now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_wants(pace: TrialPace) -> u32 {
    TRIAL_LEAD.saturating_sub(pace.ready)
}

/// The solver made a frame.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_made(pace: TrialPace) -> TrialPace {
    TrialPace { ready: (pace.ready + 1).min(TRIAL_LEAD), ..pace }
}

/// The screen is about to show a picture, `by` microseconds after the last.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_tick(pace: TrialPace, by: u32) -> TrialTick {
    let by = by.min(TRIAL_GAP);
    let since = pace.since + by;
    let due = since / TRIAL_FRAME;
    let frames = due.min(pace.ready);
    let lost = (due - frames) * TRIAL_FRAME;
    let late = if lost > 0 { (pace.late + lost).min(2 * TRIAL_LATE) } else { pace.late.saturating_sub(by) };
    let is_slowed = if pace.is_slowed { late > 0 } else { late >= TRIAL_LATE };
    TrialTick { pace: TrialPace { ready: pace.ready - frames, since: since % TRIAL_FRAME, late, is_slowed }, frames }
}

/// Whether a joint that can break still holds. MuJoCo has no such joint, so the trial switches one off when the force in
/// it goes over what it bears. What is broken stays so until the trial starts again. A force that is no number says nothing.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_joint_holds(held: bool, force: f64, bears: f64) -> bool {
    held && !(force.abs() > bears)
}

/// How hard to pull a tendon that a finger took hold of and moved. It does not matter which way, because a tendon can only
/// pull. `most` is all the tendon can do, and is pulled with once the finger has gone as far as `reach`. Half as far is a quarter
/// of that: a few newtons bend a finger, and many more bend the wrist with it.
pub fn trial_tendon_pull(most: f32, moved: f32, reach: f32) -> f32 {
    if moved >= reach {
        most
    } else if moved > 0.0 {
        let share = (moved / reach).min(1.0);
        most * (share * share)
    } else {
        0.0
    }
}
