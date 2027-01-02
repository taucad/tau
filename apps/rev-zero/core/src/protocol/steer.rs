//! A value under a hand, from the moment it is taken to the moment the model is built with it.
//!
//! A hand gives values faster than a model can be built. Two things follow, for a finger on a part and for a slider alike, in
//! the viewer and in the room:
//!
//! - **The picture never waits.** Where a value only moves parts, whoever draws them puts them where the newest value has them
//!   (`posing.rs`), whatever was built last. So the part is under the finger in the next picture, and a build that arrives
//!   changes nothing that is seen.
//! - **No value waits in a row.** The scene is asked for one value at a time, and then for the newest, so those that the hand
//!   has passed are never built. Where a value does nothing but move parts nothing is asked before the hand lifts.
//!
//! The app sends what happens through `steer_step` and does what comes of it.

/// A value while a hand has it, and until the scene has answered for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Steer {
    pub is_held: bool,
    /// All that this value does is move parts, which is drawn without a build.
    pub only_moves: bool,
    /// The newest value has not been sent to the scene.
    pub waits: bool,
    /// Values that the scene was sent and has not answered.
    pub asked: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SteerEvent {
    /// A hand takes the value.
    Took { only_moves: bool },
    /// It gives a new one.
    Moved,
    /// The scene has answered for one.
    Answered,
    /// The hand lets go, or something else is about to be asked of the scene, which has to come after this.
    Lifted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SteerStep {
    pub steer: Steer,
    /// Send the newest value to the scene now.
    pub sends: bool,
    /// And then that the hand has let go, which makes all of it one step to undo.
    pub lifts: bool,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn steer_initial() -> Steer {
    Steer { is_held: false, only_moves: false, waits: false, asked: 0 }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn steer_step(steer: Steer, event: SteerEvent) -> SteerStep {
    let mut next = steer;
    let mut lifts = false;
    match event {
        SteerEvent::Took { only_moves } if !steer.is_held => (next.is_held, next.only_moves) = (true, only_moves),
        SteerEvent::Moved if steer.is_held => next.waits = true,
        SteerEvent::Answered => next.asked = steer.asked.saturating_sub(1),
        SteerEvent::Lifted if steer.is_held => (next.is_held, lifts) = (false, true),
        _ => {}
    }
    // The last one goes at once, because the hand's lifting has to come after it.
    let sends = next.waits && (!next.is_held || (!next.only_moves && next.asked == 0));
    if sends {
        next.waits = false;
        next.asked = next.asked.saturating_add(1);
    }
    SteerStep { steer: next, sends, lifts }
}

/// Whether parts stay where a hand has put them, when a value is set. What the hand gave is drawn until something else changes
/// that value: then it is the scene's again, and the picture glides there as it does for any change.
#[cfg_attr(not(kani), uniffi::export)]
pub fn steer_keeps(is_from_hand: bool, is_same: bool) -> bool {
    is_from_hand || is_same
}

/// How long a joint takes, in milliseconds, from where the finger left it to the round number beside it.
pub const STEER_REST: u32 = 250;

/// Whether the picture can go by the scene alone again. Only then is nothing seen of it: no hand is on a joint, it has come to
/// rest, and the build in front has every value that the hand gave.
#[cfg_attr(not(kani), uniffi::export)]
pub fn steer_rests(is_held: bool, since: u32, is_built: bool) -> bool {
    !is_held && is_built && since >= STEER_REST
}

/// How much is left of the way from the finger to the round number so long after it lifted, in thousandths.
#[cfg_attr(not(kani), uniffi::export)]
pub fn steer_left(since: u32) -> u32 {
    let left = STEER_REST.saturating_sub(since);
    left * left * 1_000 / (STEER_REST * STEER_REST)
}
