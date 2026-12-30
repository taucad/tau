//! A trial that the assistant asks for: a question to physics, with an answer in words and numbers.
//!
//! It runs by itself, beside what the person sees. First everything is let go and settles. Then, if that was asked, the
//! ground leans further and further, or something is pulled harder and harder. The rules here say how far that has gone,
//! when it is over, and what may be said of it. "It stays" is the one sentence that must never be wrong for want of time.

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
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum AttemptStage {
    /// Everything was let go.
    Settling,
    /// The ground leans further with each frame, or the pull grows.
    Loading,
    /// Something went. The load stays as it is, to see where that thing ends.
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
    /// The share of the most that was asked for, from 0 to [`ATTEMPT_WHOLE`].
    pub load: u32,
    /// The load at which something began to stir and did not come to rest again.
    pub stirs: Option<u32>,
    /// Something went further than counts as staying.
    pub gone: bool,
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
    /// One frame more. `is_still`: nothing has moved for a while, whether something is pulled or not.
    Frame { way: AttemptWay, is_still: bool },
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

/// How many frames the load takes to grow. A lean is slow, so that the angle at which something goes is not passed by
/// before it has visibly gone.
pub fn attempt_loads(kind: AttemptKind) -> u32 {
    match kind {
        AttemptKind::Stand => 0,
        AttemptKind::Tilt => 900,
        AttemptKind::Pull => 600,
    }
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

pub fn attempt_begins(kind: AttemptKind) -> AttemptState {
    AttemptState { kind, stage: AttemptStage::Settling, frames: 0, load: 0, stirs: None, gone: false, end: None }
}

pub fn attempt_step(state: AttemptState, event: AttemptEvent) -> AttemptState {
    use AttemptStage::*;
    let over = |end| AttemptState { stage: Over, end: Some(end), ..state };
    // What was seen to go has gone, however the run ends.
    let cut_short = || match state.stage {
        Settling if state.gone => over(AttemptEnd::Falls),
        Watching => over(AttemptEnd::Goes { at: state.stirs.unwrap_or(state.load) }),
        _ => over(AttemptEnd::Unknown),
    };
    let (way, is_still) = match event {
        _ if state.stage == Over => return state,
        AttemptEvent::Late => return cut_short(),
        // Where things are after that is not to be trusted, so neither is that they went.
        AttemptEvent::Lost if state.stage == Settling => return over(AttemptEnd::Unknown),
        AttemptEvent::Lost => return cut_short(),
        AttemptEvent::Frame { way, is_still } => (way, is_still),
    };
    let frames = state.frames + 1;
    match state.stage {
        Settling => {
            // One that comes back to where it was has not fallen: a thing that rocks and stands up again stays.
            let gone = way == AttemptWay::Goes;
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
        Loading => {
            let whole = attempt_loads(state.kind);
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
        Watching if is_still || frames >= ATTEMPT_WATCHES => {
            AttemptState { stage: Over, frames, end: Some(AttemptEnd::Goes { at: state.stirs.unwrap_or(state.load) }), ..state }
        }
        Watching => AttemptState { frames, ..state },
        Over => state,
    }
}
