//! The app's ordering rules, as pure transitions.
//!
//! Everything here takes a state and an event and returns the next state and one
//! effect. The app runs these functions as they are, and `proofs/` checks the same
//! source with Kani, for every state and event rather than for examples. Put a rule
//! here when getting its order wrong would show stale geometry, lose an edit or
//! resurrect a session. The module has no dependencies so the prover can read it.

// ---------------------------------------------------------------- builds ----

/// Which revision of the model is wanted, building, attempted and on screen.
///
/// A build is not interrupted for a newer revision, or a slider that keeps moving would
/// never show anything. Revisions that arrive during a build are collapsed into one: the
/// newest. Dragging a slider never builds a queue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct BuildSchedule {
    pub wanted: u64,
    pub building: Option<u64>,
    /// The last revision that finished, whether it worked or not.
    pub finished: u64,
    /// The revision whose geometry is on screen.
    pub shown: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum BuildEvent {
    /// The source or a parameter changed.
    Changed,
    Finished { revision: u64, succeeded: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct BuildStep {
    pub next: BuildSchedule,
    /// Start building this revision now.
    pub start: Option<u64>,
    /// Put the finished build on screen.
    pub show: bool,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn build_schedule_initial() -> BuildSchedule {
    BuildSchedule { wanted: 0, building: None, finished: 0, shown: 0 }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn build_schedule_step(state: BuildSchedule, event: BuildEvent) -> BuildStep {
    let mut next = state;
    let mut show = false;
    match event {
        BuildEvent::Changed => next.wanted = state.wanted.saturating_add(1),
        BuildEvent::Finished { revision, succeeded } => {
            // Only the build in flight can finish; anything else is a stray callback.
            if state.building == Some(revision) {
                next.building = None;
                next.finished = revision;
                if succeeded {
                    next.shown = revision;
                    show = true;
                }
            }
        }
    }
    let start = (next.building.is_none() && next.finished != next.wanted).then_some(next.wanted);
    if start.is_some() {
        next.building = start;
    }
    BuildStep { next, start, show }
}

// --------------------------------------------------------------- sign-in ----

/// Custody of the one rotating refresh token.
///
/// Refresh tokens are single use: sending one twice ends the sign-in at the API.
/// `epoch` counts sign-ins, so an answer that belongs to an earlier one is ignored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SessionState {
    pub epoch: u64,
    pub signed_in: bool,
    pub refreshing: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RefreshOutcome {
    /// New tokens arrived.
    Renewed,
    /// The API said the sign-in is over.
    Refused,
    /// No answer; the same token may be tried again.
    Unreachable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SessionEvent {
    SignedIn,
    SignedOut,
    /// A request needs a fresh access token.
    TokenNeeded,
    RefreshEnded { epoch: u64, outcome: RefreshOutcome },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SessionEffect {
    None,
    /// Send the stored refresh token, labelled with this epoch.
    Refresh { epoch: u64 },
    /// Keep the tokens that just arrived.
    Store,
    /// Delete the stored tokens.
    Erase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SessionStep {
    pub next: SessionState,
    pub effect: SessionEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn session_step(state: SessionState, event: SessionEvent) -> SessionStep {
    let signed_out = SessionState { epoch: state.epoch, signed_in: false, refreshing: false };
    let (next, effect) = match event {
        SessionEvent::SignedIn => (
            SessionState { epoch: state.epoch.saturating_add(1), signed_in: true, refreshing: false },
            SessionEffect::Store,
        ),
        SessionEvent::SignedOut => (signed_out, SessionEffect::Erase),
        SessionEvent::TokenNeeded if state.signed_in && !state.refreshing => (
            SessionState { refreshing: true, ..state },
            SessionEffect::Refresh { epoch: state.epoch },
        ),
        SessionEvent::RefreshEnded { epoch, outcome }
            if epoch == state.epoch && state.signed_in && state.refreshing =>
        {
            match outcome {
                RefreshOutcome::Renewed => (SessionState { refreshing: false, ..state }, SessionEffect::Store),
                RefreshOutcome::Refused => (signed_out, SessionEffect::Erase),
                RefreshOutcome::Unreachable => (SessionState { refreshing: false, ..state }, SessionEffect::None),
            }
        }
        _ => (state, SessionEffect::None),
    };
    SessionStep { next, effect }
}

/// What to do with the address the sign-in page came back with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SignInAnswer {
    /// Exchange its code for tokens.
    Exchange,
    /// It answers some other request. Nothing in it is used, not even its message.
    Foreign,
    /// The page ended without a sign-in.
    Declined,
}

/// `is_ours` means it carries the random state this attempt sent.
#[cfg_attr(not(kani), uniffi::export)]
pub fn sign_in_answer(is_ours: bool, has_code: bool, has_error: bool) -> SignInAnswer {
    match (is_ours, has_code, has_error) {
        (false, _, _) => SignInAnswer::Foreign,
        (true, true, false) => SignInAnswer::Exchange,
        (true, _, _) => SignInAnswer::Declined,
    }
}

// --------------------------------------------------- spoken conversation ----

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TalkPhase {
    Off,
    /// Connecting. The microphone is not on yet.
    Opening,
    Live,
}

/// A spoken conversation, and the work it asked the assistant for.
///
/// The voice only talks; the assistant changes the model, one request at a time. `epoch` counts
/// conversations, so an answer that belongs to an earlier one is ignored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TalkState {
    pub phase: TalkPhase,
    pub epoch: u64,
    /// The assistant is at work on a spoken request. It goes on when the person hangs up.
    pub working: bool,
    /// A newer request takes its place as soon as it has stopped.
    pub waiting: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TalkEvent {
    /// The person pressed the button.
    Pressed,
    /// The voice is ready.
    Opened { epoch: u64 },
    /// The connection or the sound failed, or the other end hung up.
    Lost { epoch: u64 },
    /// The app went to the background, or something else needs the microphone.
    Left,
    /// The voice hands a request over.
    Asked { epoch: u64 },
    /// The assistant finished, failed or was stopped.
    WorkEnded,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TalkEffect {
    None,
    /// Connect, labelled with this epoch.
    Open { epoch: u64 },
    /// Switch the microphone on.
    Listen,
    /// Switch the microphone off and hang up.
    Close,
    /// Give the assistant the newest request.
    Work,
    /// Stop the assistant, whose request was corrected.
    StopWork,
    /// Tell the voice how the work ended.
    Report,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TalkStep {
    pub next: TalkState,
    pub effect: TalkEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn talk_initial() -> TalkState {
    TalkState { phase: TalkPhase::Off, epoch: 0, working: false, waiting: false }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn talk_step(state: TalkState, event: TalkEvent) -> TalkStep {
    let is_on = state.phase != TalkPhase::Off;
    let off = (TalkState { phase: TalkPhase::Off, ..state }, TalkEffect::Close);
    let (next, effect) = match event {
        TalkEvent::Pressed if !is_on => {
            let epoch = state.epoch.saturating_add(1);
            (TalkState { phase: TalkPhase::Opening, epoch, ..state }, TalkEffect::Open { epoch })
        }
        TalkEvent::Pressed | TalkEvent::Left if is_on => off,
        TalkEvent::Lost { epoch } if is_on && epoch == state.epoch => off,
        TalkEvent::Opened { epoch } if state.phase == TalkPhase::Opening && epoch == state.epoch => {
            (TalkState { phase: TalkPhase::Live, ..state }, TalkEffect::Listen)
        }
        TalkEvent::Asked { epoch } if state.phase == TalkPhase::Live && epoch == state.epoch => {
            if !state.working {
                (TalkState { working: true, ..state }, TalkEffect::Work)
            } else if !state.waiting {
                (TalkState { waiting: true, ..state }, TalkEffect::StopWork)
            } else {
                // The work is stopping already, and the newest words will be used.
                (state, TalkEffect::None)
            }
        }
        TalkEvent::WorkEnded if state.waiting => (TalkState { waiting: false, ..state }, TalkEffect::Work),
        TalkEvent::WorkEnded if state.working => {
            let effect = if state.phase == TalkPhase::Live { TalkEffect::Report } else { TalkEffect::None };
            (TalkState { working: false, ..state }, effect)
        }
        _ => (state, TalkEffect::None),
    };
    TalkStep { next, effect }
}

// ------------------------------------------------------------ agent turns ----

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
    /// Too many steps, or the same failure again and again.
    GiveUp,
}

/// Progress of one agent turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TurnState {
    pub steps: u32,
    /// Tool failures in a row.
    pub failures: u32,
    /// Times the findings were sent back.
    pub repairs: u32,
    pub verdict: Verdict,
    /// The findings behind `verdict` were sent back already.
    pub told: bool,
}

pub const MAXIMUM_TURN_STEPS: u32 = 24;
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
    TurnState { steps: 0, failures: 0, repairs: 0, verdict: Verdict::Sound, told: false }
}

/// The model answered.
#[cfg_attr(not(kani), uniffi::export)]
pub fn turn_step(state: TurnState, wants_tools: bool, stopped: bool) -> TurnStep {
    let next = TurnState { steps: state.steps.saturating_add(1), ..state };
    if stopped {
        TurnStep { next, decision: TurnDecision::Stopped }
    } else if !wants_tools {
        settle(next)
    } else if next.steps >= MAXIMUM_TURN_STEPS || next.failures >= MAXIMUM_FAILURES_IN_A_ROW {
        TurnStep { next, decision: TurnDecision::GiveUp }
    } else {
        TurnStep { next, decision: TurnDecision::RunTools }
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
        Verdict::Doubtful | Verdict::Broken
            if !state.told && state.repairs < MAXIMUM_REPAIRS && state.steps < MAXIMUM_TURN_STEPS =>
        {
            let next = TurnState { repairs: state.repairs + 1, told: true, ..state };
            return TurnStep { next, decision: TurnDecision::Repair };
        }
        // Told, and it stands by the model: a lid that sits apart may be what was wanted.
        Verdict::Doubtful if state.told => TurnDecision::Finish,
        Verdict::Doubtful | Verdict::Broken => TurnDecision::FinishFlawed,
    };
    TurnStep { next: state, decision }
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
/// So a name can neither leave the project's folder nor reach a file the app keeps there.
pub fn names_model_file(path: &[u8]) -> bool {
    let Some(at) = path.iter().position(|byte| *byte == b'.') else { return false };
    let (stem, ending) = path.split_at(at);
    let known = ending == b".scad" || ending == b".field" || ending == b".usda" || ending == b".ts";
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
    last != b'/'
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

// ------------------------------------------- changing values without a model ----

/// Which way a value goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Course {
    Up,
    Down,
    To,
}

/// What a value may be. Whole ten-thousandths, so that nothing is lost to rounding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub least: i64,
    pub most: i64,
    /// Zero when any value will do.
    pub step: i64,
}

/// Whether a reading may be acted on without asking the assistant. In thousandths: which value is
/// meant, and which way it goes. A wrong change is seen at once and one tap takes it back, so it
/// need not be certain, but it has to be likelier than everything else together by far.
pub fn is_sure(target: u32, way: u32) -> bool {
    target >= 800 && way >= 700
}

/// The value to set, or `None` when the request does not fit.
///
/// A value the person said (`exact`) is used as it is or not at all. One they left open is moved to a
/// round step, by at least one, and stops at the end of the range.
pub fn fit(now: i64, wanted: i64, course: Course, exact: bool, span: Span) -> Option<i64> {
    let value = if exact {
        wanted
    } else {
        let step = span.step.max(1);
        // Counted from the end the value moves away from, so that an end is always a step.
        let moved = match course {
            Course::To => return None,
            Course::Up => now.checked_add(wanted.checked_sub(now)?.max(step))?,
            Course::Down => now.checked_sub(now.checked_sub(wanted)?.max(step))?,
        };
        let steps = moved.checked_sub(span.least)?.checked_add(step / 2)?.div_euclid(step);
        let round = span.least.checked_add(steps.checked_mul(step)?)?;
        // Rounding must not turn the change around.
        let round = if (course == Course::Up && round > now) || (course == Course::Down && round < now) { round } else { moved };
        round.max(span.least).min(span.most)
    };
    let goes = match course {
        Course::Up => value > now,
        Course::Down => value < now,
        Course::To => value != now,
    };
    (goes && span.least <= value && value <= span.most).then_some(value)
}

/// A request that is tried on the device before the assistant is asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuickPhase {
    /// The words are being read.
    Reading,
    /// The values are changed and the model is being built. `revision` is the change.
    Building { revision: u64 },
    /// The values stand, and the request is answered.
    Answered,
    /// The assistant has it.
    Handed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuickEvent {
    /// Whether every word was understood, the revision it was read against, and the one now.
    Read { understood: bool, base: u64, current: u64 },
    /// The values were set.
    Changed { revision: u64 },
    /// The model was built with them, or could not be.
    Built { succeeded: bool, current: u64 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuickEffect {
    None,
    /// Set the values, as one step that Undo takes back.
    Change,
    /// Say what changed.
    Answer,
    /// Ask the assistant.
    Hand,
    /// Take the values back, then ask the assistant.
    TakeBackAndHand,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct QuickStep {
    pub next: QuickPhase,
    pub effect: QuickEffect,
}

/// Values that break the model are taken back before the assistant sees it, unless the person has
/// changed something since: their change is never undone.
#[cfg_attr(not(kani), uniffi::export)]
pub fn quick_step(phase: QuickPhase, event: QuickEvent) -> QuickStep {
    use QuickEffect::*;
    let step = |next, effect| QuickStep { next, effect };
    match (phase, event) {
        (QuickPhase::Reading, QuickEvent::Read { understood: true, base, current }) if base == current => step(QuickPhase::Reading, Change),
        (QuickPhase::Reading, QuickEvent::Read { .. }) => step(QuickPhase::Handed, Hand),
        (QuickPhase::Reading, QuickEvent::Changed { revision }) => step(QuickPhase::Building { revision }, None),
        (QuickPhase::Building { .. }, QuickEvent::Built { succeeded: true, .. }) => step(QuickPhase::Answered, Answer),
        (QuickPhase::Building { revision }, QuickEvent::Built { current, .. }) if revision == current => step(QuickPhase::Handed, TakeBackAndHand),
        (QuickPhase::Building { .. }, QuickEvent::Built { .. }) => step(QuickPhase::Handed, Hand),
        _ => step(phase, None),
    }
}

// ------------------------------------------------------ choosing a model ----

/// How much a request asks of the model that answers it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Demand {
    /// A question, a command, or one value to change.
    Quick,
    /// One ordinary object to make or reshape.
    Standard,
    /// Many parts, precision, or a fault that is hard to find.
    Demanding,
}

/// Turn likelihoods, in thousandths, into one answer. Too strong a model costs a little and too
/// weak a one costs the person their result, so `Quick` has to be nearly certain.
#[cfg_attr(not(kani), uniffi::export)]
pub fn demand(quick: u32, demanding: u32) -> Demand {
    if demanding >= 500 {
        Demand::Demanding
    } else if quick >= 700 {
        Demand::Quick
    } else {
        Demand::Standard
    }
}

/// A model that could answer. Their order is the order of preference.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ModelOffer {
    /// The heaviest work it is meant for.
    pub suits: Demand,
    /// It is on offer, not paused, and did not fail a moment ago.
    pub can_answer: bool,
}

/// The model to ask, as its place in the list: the first one meant for this work, else the
/// first of the next stronger kind, else of the next weaker. `None` only when none can answer.
pub fn pick_model(offers: &[ModelOffer], demand: Demand) -> Option<usize> {
    let order = match demand {
        Demand::Quick => [Demand::Quick, Demand::Standard, Demand::Demanding],
        Demand::Standard => [Demand::Standard, Demand::Demanding, Demand::Quick],
        Demand::Demanding => [Demand::Demanding, Demand::Standard, Demand::Quick],
    };
    order.iter().find_map(|kind| offers.iter().position(|offer| offer.can_answer && offer.suits == *kind))
}

#[cfg(not(kani))]
#[uniffi::export(name = "pick_model")]
fn pick_model_exported(offers: Vec<ModelOffer>, demand: Demand) -> Option<u32> {
    pick_model(&offers, demand).and_then(|place| u32::try_from(place).ok())
}

// -------------------------------------------------------------- the room ----

/// How the model is held in the room.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RoomPhase {
    /// In front of the camera, until a surface is found.
    Hanging,
    /// Set down where no surface was known. It comes down on the first one found under it.
    Floating,
    /// On a surface, at rest.
    Standing,
    /// On a surface, under a finger that slides it.
    Held,
}

/// Where the model stands, and what the last looks at the room agree on.
///
/// ARKit keeps measuring a surface after it is found, and each look is a little different. A model that followed
/// every look would never lie still, and one that followed none would hover and seem to slide as the camera moves.
/// So a model at rest is moved only when many looks in a row agree, and then once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomPlacement {
    pub phase: RoomPhase,
    /// The height that the last looks agree on, in the terms of `RoomEvent::Look`.
    pub seen: i32,
    /// How many looks in a row agree on it.
    pub looks: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RoomEvent {
    /// One look for a level surface, about ten a second. `height` is in millimetres: in the room before the model
    /// stands, and from the foot of the model after. `is_whole` is a plane ARKit has found, not a patch it guesses.
    Look { height: Option<i32>, is_whole: bool },
    /// The person wants it here. `on_surface` says whether one is known at this place.
    SetDown { on_surface: bool },
    /// A finger begins to slide the model, and lets go.
    Grasped,
    Released,
    /// Hang in front of the camera again.
    PlaceAgain,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RoomEffect {
    None,
    /// Put the model on the surface of this look or tap.
    Stand,
    /// Leave the model in the air where it hangs.
    Float,
    /// Bring the model up by this many millimetres, or down.
    Shift { by: i32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomStep {
    pub next: RoomPlacement,
    pub effect: RoomEffect,
}

/// A difference smaller than this is not worth moving a model at rest for.
pub const ROOM_REST: u32 = 4;
/// A difference larger than this is another surface, not a better measurement of the same one.
pub const ROOM_REACH: u32 = 120;
/// A step this high under a sliding model is another surface to go to.
pub const ROOM_LEDGE: u32 = 20;
/// Looks that must agree: on a whole plane, on a guessed patch, and to move a model at rest.
pub const ROOM_LOOKS_WHOLE: u8 = 4;
pub const ROOM_LOOKS_PATCH: u8 = 8;
pub const ROOM_LOOKS_REST: u8 = 10;
pub const ROOM_LOOKS_HELD: u8 = 2;

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_initial() -> RoomPlacement {
    RoomPlacement { phase: RoomPhase::Hanging, seen: 0, looks: 0 }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_step(state: RoomPlacement, event: RoomEvent) -> RoomStep {
    let fresh = |phase| RoomPlacement { phase, seen: 0, looks: 0 };
    let (next, effect) = match (event, state.phase) {
        (RoomEvent::PlaceAgain, _) => (fresh(RoomPhase::Hanging), RoomEffect::None),
        (RoomEvent::SetDown { on_surface: true }, RoomPhase::Hanging | RoomPhase::Floating) => {
            (fresh(RoomPhase::Standing), RoomEffect::Stand)
        }
        (RoomEvent::SetDown { on_surface: false }, RoomPhase::Hanging) => (fresh(RoomPhase::Floating), RoomEffect::Float),
        (RoomEvent::Grasped, RoomPhase::Standing) => (fresh(RoomPhase::Held), RoomEffect::None),
        (RoomEvent::Released, RoomPhase::Held) => (fresh(RoomPhase::Standing), RoomEffect::None),
        (RoomEvent::Look { height, is_whole }, _) => return look(state, height, is_whole),
        _ => (state, RoomEffect::None),
    };
    RoomStep { next, effect }
}

fn look(state: RoomPlacement, height: Option<i32>, is_whole: bool) -> RoomStep {
    let stands = matches!(state.phase, RoomPhase::Standing | RoomPhase::Held);
    // What counts at all, how close looks must be to agree, and how many it takes.
    let (counts, spread, needed) = match (state.phase, height) {
        (_, None) => (false, 0, 1),
        (RoomPhase::Hanging | RoomPhase::Floating, Some(_)) => {
            (true, 15, if is_whole { ROOM_LOOKS_WHOLE } else { ROOM_LOOKS_PATCH })
        }
        (RoomPhase::Standing, Some(by)) => {
            (is_whole && (ROOM_REST..=ROOM_REACH).contains(&by.unsigned_abs()), 3, ROOM_LOOKS_REST)
        }
        (RoomPhase::Held, Some(by)) => (is_whole && by.unsigned_abs() >= ROOM_LEDGE, 15, ROOM_LOOKS_HELD),
    };
    let Some(height) = height.filter(|_| counts) else {
        return RoomStep { next: RoomPlacement { seen: 0, looks: 0, ..state }, effect: RoomEffect::None };
    };
    // Compared with the first look of the run, so that a surface which creeps does not agree with itself.
    let agrees = state.looks > 0 && height.abs_diff(state.seen) <= spread;
    let next = if agrees {
        RoomPlacement { looks: state.looks.saturating_add(1), ..state }
    } else {
        RoomPlacement { seen: height, looks: 1, ..state }
    };
    if next.looks < needed {
        return RoomStep { next, effect: RoomEffect::None };
    }
    let phase = if stands { state.phase } else { RoomPhase::Standing };
    let effect = if stands { RoomEffect::Shift { by: height } } else { RoomEffect::Stand };
    RoomStep { next: RoomPlacement { phase, seen: 0, looks: 0 }, effect }
}

// ---------------------------------------------------------------- memory ----

/// What to give back when the system reports memory pressure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct MemoryPlan {
    pub engine_cache_bytes: u64,
    pub gpu_bytes: u64,
}

const MEBIBYTE: u64 = 1 << 20;

/// Split what the process may still use between the geometry cache and GPU
/// buffers, leaving at least half for everything else. `available` is the
/// system's own figure for this process, not the device's total.
#[cfg_attr(not(kani), uniffi::export)]
pub fn memory_plan(available: u64) -> MemoryPlan {
    let share = |divisor: u64, most: u64| (available / divisor).min(most * MEBIBYTE);
    MemoryPlan { engine_cache_bytes: share(8, 256), gpu_bytes: share(4, 768) }
}

// --------------------------------------------------------------- storage ----

/// Whether a long boolean's current group takes another operand. `size` counts the operands in
/// it and `last` is a byte of the newest one's name.
///
/// Groups end where the operands say so, not at fixed positions. A feature added at the front
/// would shift every fixed group, and every step would run again.
pub fn joins_group(size: u32, last: u8) -> bool {
    size < 2 || (size < 4 && last & 1 == 1)
}

/// What the last build still has to put on disk.
///
/// Shapes go first and the build that names them last, so a crash in between leaves spare
/// shapes and never a build without its shapes. A newer build replaces the list: the values a
/// slider passed through are never written.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SaveState {
    /// Shapes not written yet.
    pub shapes: u32,
    /// The build itself is not written yet.
    pub build: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SaveEvent {
    /// A build finished, with this many shapes that are not on disk.
    Built { shapes: u32 },
    /// The host has a quiet moment.
    Quiet,
    /// A shape could not be written, so nothing may name it.
    ShapeFailed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SaveEffect {
    None,
    WriteShape,
    WriteBuild,
}

pub fn save_step(state: SaveState, event: SaveEvent) -> (SaveState, SaveEffect) {
    match event {
        SaveEvent::Built { shapes } => (SaveState { shapes, build: true }, SaveEffect::None),
        SaveEvent::Quiet if state.shapes > 0 => {
            (SaveState { shapes: state.shapes - 1, ..state }, SaveEffect::WriteShape)
        }
        SaveEvent::Quiet if state.build => (SaveState { build: false, ..state }, SaveEffect::WriteBuild),
        SaveEvent::Quiet => (state, SaveEffect::None),
        SaveEvent::ShapeFailed => (SaveState { build: false, ..state }, SaveEffect::None),
    }
}

/// Bytes of geometry to keep on disk: a tenth of what is free or already ours, at most 1 GiB.
#[cfg_attr(not(kani), uniffi::export)]
pub fn storage_budget(free: u64, ours: u64) -> u64 {
    (free.saturating_add(ours) / 10).min(1024 * MEBIBYTE)
}

/// Going over stored files from the newest to the oldest: the total with this one, or `None`
/// when it has to go.
pub fn keep_stored(total: u64, size: u64, budget: u64) -> Option<u64> {
    total.checked_add(size).filter(|total| *total <= budget)
}

// ---------------------------------------------------- installing a model ----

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

// ---------------------------------------------------------- model memory ----

/// Memory kept free beside a loaded model, for the 3D view.
pub const MODEL_HEADROOM: u64 = 384 << 20;
/// What Rev0 itself needs before any model.
pub const APP_FLOOR: u64 = 512 << 20;

/// Which model may be in memory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Holder {
    Nobody,
    /// The small model that says how demanding a request is.
    Decider,
    Language,
}

/// A language model and the decider are never in memory together.
///
/// The language model holds the memory from the moment it is asked for, so nothing can take it
/// while the decider is dropped, the memory is measured or the model loads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ModelMemory {
    pub holder: Holder,
    /// The language model is in memory, or on its way there.
    pub loaded: bool,
    /// Someone waits for its answer.
    pub answering: bool,
    /// The system reported pressure during this answer.
    pub warned: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum MemoryEvent {
    DecisionAsked,
    LanguageAsked,
    /// The memory left after `Free` was compared with what the model needs.
    Measured { fits: bool },
    LoadFailed,
    /// The answer is there, failed or was stopped.
    AnswerEnded,
    /// The system reported memory pressure.
    Warning,
    /// The app left the screen.
    Background,
    /// The model was idle long enough, or another one is wanted.
    Rested,
    /// The model's files are being deleted.
    Deleted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum MemoryEffect {
    None,
    /// Run the decider.
    Decide,
    /// Say no at once.
    Refuse,
    /// Drop the decider and every cache. For a new model, measure next.
    Free,
    /// Load the model, then answer.
    Load,
    Answer,
    /// It does not fit now. Say so.
    Deny,
    Unload,
    /// Stop the answer, unload, and say so.
    Stop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct MemoryStep {
    pub state: ModelMemory,
    pub effect: MemoryEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn model_memory_initial() -> ModelMemory {
    ModelMemory { holder: Holder::Nobody, loaded: false, answering: false, warned: false }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn model_memory_step(state: ModelMemory, event: MemoryEvent) -> MemoryStep {
    let initial = model_memory_initial();
    let (state, effect) = match (state.holder, event) {
        (Holder::Language, MemoryEvent::DecisionAsked) => (state, MemoryEffect::Refuse),
        (_, MemoryEvent::DecisionAsked) => (ModelMemory { holder: Holder::Decider, ..initial }, MemoryEffect::Decide),

        (Holder::Language, MemoryEvent::LanguageAsked) if state.answering => (state, MemoryEffect::Refuse),
        (Holder::Language, MemoryEvent::LanguageAsked) if state.loaded => {
            (ModelMemory { answering: true, ..state }, MemoryEffect::Answer)
        }
        (_, MemoryEvent::LanguageAsked) => {
            (ModelMemory { holder: Holder::Language, answering: true, ..initial }, MemoryEffect::Free)
        }
        (Holder::Language, MemoryEvent::Measured { fits }) if !state.loaded => {
            if fits { (ModelMemory { loaded: true, ..state }, MemoryEffect::Load) } else { (initial, MemoryEffect::Deny) }
        }
        (Holder::Language, MemoryEvent::LoadFailed) => (initial, MemoryEffect::Unload),
        (Holder::Language, MemoryEvent::AnswerEnded) if state.answering => {
            // Stopped before anything was loaded, so there is nothing to hold on to.
            let next = if state.loaded { ModelMemory { answering: false, warned: false, ..state } } else { initial };
            (next, MemoryEffect::None)
        }

        (Holder::Language, MemoryEvent::Warning) if state.answering && !state.warned => {
            (ModelMemory { warned: true, ..state }, MemoryEffect::Free)
        }
        (Holder::Language, MemoryEvent::Warning | MemoryEvent::Background | MemoryEvent::Deleted) if state.answering => {
            (initial, MemoryEffect::Stop)
        }
        (Holder::Language, MemoryEvent::Rested) if state.answering => (state, MemoryEffect::None),
        (
            Holder::Language,
            MemoryEvent::Warning | MemoryEvent::Background | MemoryEvent::Deleted | MemoryEvent::Rested,
        )
        | (Holder::Decider, MemoryEvent::Warning | MemoryEvent::Background) => (initial, MemoryEffect::Unload),
        _ => (state, MemoryEffect::None),
    };
    MemoryStep { state, effect }
}

/// Whether a model that needs `need` bytes may be loaded now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_fits(available: u64, need: u64) -> bool {
    need.checked_add(MODEL_HEADROOM).is_some_and(|wanted| available >= wanted)
}

/// Whether it could ever be loaded on this device, so whether to offer it at all. `ceiling` is what
/// the process could use at launch.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_could_fit(ceiling: u64, need: u64) -> bool {
    need.checked_add(APP_FLOOR).is_some_and(|wanted| ceiling >= wanted)
}

/// Bytes the runtime may keep for reuse between steps of an answer.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_cache(available: u64) -> u64 {
    (available / 16).clamp(16 * MEBIBYTE, 256 * MEBIBYTE)
}

// ------------------------------------------------------------ the window ----

/// How much of a request is sent, from the richest to nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Cut {
    Whole,
    /// Without earlier requests.
    NoHistory,
    /// Without them, and with the open model as its values only.
    ValuesOnly,
    /// Nothing is sent, and the person is told.
    TooLong,
}

/// Tokens in each part of a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ContextNeed {
    /// The instruction, the step schema and the examples.
    pub fixed: u32,
    pub request: u32,
    /// The last step and its result.
    pub last: u32,
    /// Earlier requests.
    pub history: u32,
    /// The open model, whole.
    pub screen: u32,
    /// The open model as its values only.
    pub values: u32,
    /// Room for the answer.
    pub reply: u32,
}

/// The richest request that fits.
#[cfg_attr(not(kani), uniffi::export)]
pub fn context_plan(window: u32, need: ContextNeed) -> Cut {
    [Cut::Whole, Cut::NoHistory, Cut::ValuesOnly]
        .into_iter()
        .find(|cut| context_size(need, *cut) <= u64::from(window))
        .unwrap_or(Cut::TooLong)
}

/// One level down, for a runtime that says the plan was still too long.
#[cfg_attr(not(kani), uniffi::export)]
pub fn context_shorter(cut: Cut) -> Cut {
    match cut {
        Cut::Whole => Cut::NoHistory,
        Cut::NoHistory => Cut::ValuesOnly,
        Cut::ValuesOnly | Cut::TooLong => Cut::TooLong,
    }
}

/// Tokens a request takes at this level, with room for its answer.
#[cfg_attr(not(kani), uniffi::export)]
pub fn context_size(need: ContextNeed, cut: Cut) -> u64 {
    let (history, screen) = match cut {
        Cut::Whole => (need.history, need.screen),
        Cut::NoHistory => (0, need.screen),
        Cut::ValuesOnly => (0, need.values),
        Cut::TooLong => return 0,
    };
    let always = u64::from(need.fixed) + u64::from(need.request) + u64::from(need.last) + u64::from(need.reply);
    always + u64::from(history) + u64::from(screen)
}

/// A guess on the safe side, for a runtime that cannot count.
#[cfg_attr(not(kani), uniffi::export)]
pub fn estimated_tokens(bytes: u32) -> u32 {
    bytes / 3 + 1
}

// ------------------------------------------------ where a request may go ----

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Route {
    Device,
    Tau,
    /// Nothing is sent, and the person is told why.
    Nowhere,
}

/// Where a request goes. `chosen`: the person picked a model on this device. `named`: Auto would
/// use one. `ready`: it can answer now.
///
/// A person who chose a model on the device was told that nothing leaves it, so a hosted model
/// never stands in for it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn route(chosen: bool, named: bool, ready: bool) -> Route {
    match (chosen, named, ready) {
        (true, _, true) | (false, true, true) => Route::Device,
        (true, _, false) => Route::Nowhere,
        (false, _, _) => Route::Tau,
    }
}
