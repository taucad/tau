//! A trial that the assistant asks for: a question to physics, with an answer in words and numbers.
//!
//! It runs by itself, beside what the person sees. First everything is let go and settles. Then, if that was asked, the
//! ground leans further and further, or something is pulled harder and harder, or a value of a board's program goes to where
//! it was sent. The rules here say how far that has gone, when it is over, and what may be said of it. "It stays" and "it
//! arrives" are the sentences that must never be wrong for want of time.

/// What is asked. More than one word of it would make the assistant guess which it needs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum AttemptKind {
    /// Does everything stay when it is let go?
    Stand,
    /// How far can the ground lean before something goes?
    Tilt,
    /// How hard can a part be pulled, or pushed, before it goes?
    Pull,
    /// Where does a servo go when a value of its board's program is moved, as a person moves the slider?
    Drive,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum AttemptStage {
    /// Everything was let go.
    Settling,
    /// The ground leans further with each frame, or the pull grows, or the value goes on.
    Loading,
    /// Something went, or the value is where it was sent. The load stays as it is, to see where that thing ends.
    Watching,
    Over,
}

/// What may be said when it is over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum AttemptEnd {
    /// Nothing went, all the way to the end of what was asked.
    Stays,
    /// It stayed when it was let go, and went under this share of the load.
    Goes { at: u32 },
    /// It did not stay when it was let go, so nothing more was asked of it.
    Falls,
    /// Every servo that the value turns is where the program sends it, and has been since so many frames after the value
    /// began to move.
    Arrives { after: u32 },
    /// The value is where it was sent, and a servo is not, or there is none that it turns.
    Short,
    /// Time ran out, or the solver lost its way, before there was an answer.
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct AttemptState {
    pub kind: AttemptKind,
    pub stage: AttemptStage,
    /// Frames made in this stage.
    pub frames: u32,
    /// How many frames the load takes to grow.
    pub loads: u32,
    /// The share of the most that was asked for, from 0 to [`ATTEMPT_WHOLE`]. A value is on its way for as long as this is
    /// nought, and goes by `frames` of `loads`.
    pub load: u32,
    /// The load at which something began to stir and did not come to rest again.
    pub stirs: Option<u32>,
    /// Something went further than counts as staying.
    pub gone: bool,
    /// The frame, counted from when the value began to move, since which the servos are where they were sent.
    pub there: Option<u32>,
    pub end: Option<AttemptEnd>,
}

/// How far the thing that went furthest is from where it was when this stage began.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AttemptWay {
    /// As far as a solver creeps, and nobody sees.
    None,
    /// It has begun to go, or gives a little.
    Stirs,
    /// It went.
    Goes,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AttemptEvent {
    /// One frame more. `is_still`: nothing has moved for a while, whether something is pulled or not. `is_there`: the value turns
    /// a servo, and each that it turns is where it is sent in the end.
    Frame { way: AttemptWay, is_still: bool, is_there: bool },
    /// It takes longer than anybody waits.
    Late,
    /// The solver cannot go on.
    Lost,
}

/// The whole load.
pub const ATTEMPT_WHOLE: u32 = 1_000;
/// Ten seconds in which things settle. What has not gone by then stays.
pub const ATTEMPT_SETTLES: u32 = 600;
/// Two seconds in which one sees where the thing goes.
pub const ATTEMPT_WATCHES: u32 = 120;
/// Ten seconds in which a servo gets to where it is sent, once the value is there. A program may be slow to follow its value.
pub const ATTEMPT_ARRIVES: u32 = 600;
/// A second in which a servo that stands still may not have begun yet: its program hears of the value with its next tick, and
/// "still" looks back over a while.
pub const ATTEMPT_BEGINS: u32 = 60;
/// The longest that a value may take, twenty seconds.
pub const ATTEMPT_SLOWEST: u32 = 1_200;

/// How many frames the load takes to grow. A lean is slow, so that the angle at which something goes is not passed by
/// before it has visibly gone. A value takes the `frames` that it was given, and one at least.
pub fn attempt_loads(kind: AttemptKind, frames: u32) -> u32 {
    match kind {
        AttemptKind::Stand => 0,
        AttemptKind::Tilt => 900,
        AttemptKind::Pull => 600,
        AttemptKind::Drive => frames.clamp(1, ATTEMPT_SLOWEST),
    }
}

/// How long is watched at most, once the load is what it stays at.
pub fn attempt_watches(kind: AttemptKind) -> u32 {
    if kind == AttemptKind::Drive { ATTEMPT_ARRIVES } else { ATTEMPT_WATCHES }
}

/// Radians, here two degrees, that a servo may be off and count as there.
const THERE: f64 = 0.034_9;

/// Whether a servo is where it is sent, by how far it is off in radians. A number that is none is not there.
pub fn attempt_is_there(off: f64) -> bool {
    off.abs() <= THERE
}

/// Metres and radians, here ten degrees, up to which a thing stays where it was put when it is let go. A phone that is put
/// on its stand by reckoning comes down a few millimetres and leans back a little before it rests.
pub const ATTEMPT_PUT: (f64, f64) = (1e-2, 0.174_6);
/// The same under a load, from where it came to rest. What gave less and held again did its work, and the load at which
/// something went is taken from its last moment of rest, not from here.
const HELD: (f64, f64) = (5e-3, 0.087_3);
/// From here on it stirs.
const STIR: (f64, f64) = (5e-4, 0.008_7);

/// What a way is, in metres and radians. A number that is none is a thing that went.
pub fn attempt_way(stage: AttemptStage, way: f64, turn: f64) -> AttemptWay {
    let within = |most: (f64, f64)| way <= most.0 && turn <= most.1;
    let most = if stage == AttemptStage::Settling { ATTEMPT_PUT } else { HELD };
    if within(STIR) {
        AttemptWay::None
    } else if within(most) {
        AttemptWay::Stirs
    } else {
        AttemptWay::Goes
    }
}

/// `frames` is how long a value takes to where it is sent. The others have their own time.
pub fn attempt_begins(kind: AttemptKind, frames: u32) -> AttemptState {
    let loads = attempt_loads(kind, frames);
    AttemptState { kind, stage: AttemptStage::Settling, frames: 0, loads, load: 0, stirs: None, gone: false, there: None, end: None }
}

pub fn attempt_step(state: AttemptState, event: AttemptEvent) -> AttemptState {
    use AttemptStage::*;
    let over = |end| AttemptState { stage: Over, end: Some(end), ..state };
    let is_drive = state.kind == AttemptKind::Drive;
    // What was seen to go has gone, however the run ends. A servo that was on its way has not arrived.
    let cut_short = || match state.stage {
        _ if is_drive => over(AttemptEnd::Unknown),
        Settling if state.gone => over(AttemptEnd::Falls),
        Watching => over(AttemptEnd::Goes { at: state.stirs.unwrap_or(state.load) }),
        _ => over(AttemptEnd::Unknown),
    };
    let (way, is_still, is_there) = match event {
        _ if state.stage == Over => return state,
        AttemptEvent::Late => return cut_short(),
        // Where things are after that is not to be trusted, so neither is that they went.
        AttemptEvent::Lost if state.stage == Settling => return over(AttemptEnd::Unknown),
        AttemptEvent::Lost => return cut_short(),
        AttemptEvent::Frame { way, is_still, is_there } => (way, is_still, is_there),
    };
    let frames = state.frames + 1;
    match state.stage {
        Settling => {
            // One that comes back to where it was has not fallen: a thing that rocks and stands up again stays.
            // A program moves its servos to where it begins, so nothing that goes meanwhile has fallen.
            let gone = way == AttemptWay::Goes && !is_drive;
            let next = AttemptState { frames, gone, ..state };
            if !is_still && frames < ATTEMPT_SETTLES {
                next
            } else if gone {
                AttemptState { stage: Over, end: Some(AttemptEnd::Falls), ..next }
            } else if state.kind == AttemptKind::Stand {
                AttemptState { stage: Over, end: Some(AttemptEnd::Stays), ..next }
            } else {
                AttemptState { stage: Loading, frames: 0, ..next }
            }
        }
        Loading if is_drive => {
            let next = AttemptState { frames, there: since(state.there, is_there, frames), ..state };
            if frames >= state.loads { AttemptState { stage: Watching, frames: 0, load: ATTEMPT_WHOLE, ..next } } else { next }
        }
        Loading => {
            let whole = state.loads;
            let load = if frames >= whole { ATTEMPT_WHOLE } else { frames * ATTEMPT_WHOLE / whole };
            // What gave a little and holds again has not begun to go. The last moment of rest is where it began.
            let stirs = match way {
                AttemptWay::None => None,
                AttemptWay::Stirs if is_still => Some(state.load),
                _ => state.stirs.or(Some(state.load)),
            };
            let next = AttemptState { frames, load, stirs, ..state };
            if way == AttemptWay::Goes {
                AttemptState { stage: Watching, frames: 0, gone: true, ..next }
            } else if frames >= whole {
                AttemptState { stage: Over, end: Some(AttemptEnd::Stays), ..next }
            } else {
                next
            }
        }
        Watching if is_drive => {
            let there = since(state.there, is_there, state.loads + frames);
            let next = AttemptState { frames, there, ..state };
            if !(is_still && frames >= ATTEMPT_BEGINS) && frames < ATTEMPT_ARRIVES {
                return next;
            }
            let end = there.map_or(AttemptEnd::Short, |after| AttemptEnd::Arrives { after });
            AttemptState { stage: Over, end: Some(end), ..next }
        }
        Watching if is_still || frames >= ATTEMPT_WATCHES => {
            AttemptState { stage: Over, frames, end: Some(AttemptEnd::Goes { at: state.stirs.unwrap_or(state.load) }), ..state }
        }
        Watching => AttemptState { frames, ..state },
        Over => state,
    }
}

/// The frame since which it is there. One that goes past and comes back is there from when it is back.
fn since(there: Option<u32>, is_there: bool, now: u32) -> Option<u32> {
    if is_there { there.or(Some(now)) } else { None }
}
