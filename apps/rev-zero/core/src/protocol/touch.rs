//! A finger on the model, from the moment it lands to the moment it leaves: whether it turns the view, has taken hold of a
//! part, or was a tap.
//!
//! One rule for a model at rest and for one with physics on, for the viewer and the room, for a finger, a pencil and a
//! pointer. Its beats are the same everywhere. A finger that lands on something that can move is answered at once, by the
//! part itself. A finger that rests there for a moment has the part, which is felt and marked. From then on the part
//! follows, an end is felt once, and when the finger leaves nothing is in a hand any more.
//!
//! Only one thing differs. With physics on, a finger that moves off at once pulls too, because a pull changes nothing until
//! it is kept. Without physics the same move turns the view, because there a hand changes the model itself, and nobody is
//! to change a model by looking at it.
//!
//! The app draws what `touch_marks` says, does what a step's `act` says and lets the hand feel its `feel`. It decides none
//! of this itself.

/// How long a finger rests on a part before it has it, in milliseconds. The system waits as long before it gives a touch
/// in a list to the button under it, so every hand knows the beat.
pub const TOUCH_REST: u32 = 150;
/// How far a finger goes before it turns the view, in tenths of a point. The system's own measure for a drag.
pub const TOUCH_TURNS: u32 = 100;
/// How far it goes before it pulls, with physics on. Less than a turn, so that a pull is never a turn first, and more
/// than a finger trembles when it only taps.
pub const TOUCH_PULLS: u32 = 60;
/// The least and the most of a finger's width that counts when it lands beside something thin, in tenths of a point.
pub const TOUCH_NEAR_LEAST: u32 = 120;
pub const TOUCH_NEAR_MOST: u32 = 220;

const _: () = assert!(TOUCH_PULLS < TOUCH_TURNS);
const _: () = assert!(TOUCH_NEAR_LEAST <= TOUCH_NEAR_MOST);

/// What a finger is doing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TouchStage {
    /// Nothing is on the model.
    Rest,
    /// A pointer or a pencil is above something that can move, and nothing is down.
    Over,
    /// A finger has landed and has decided nothing yet.
    Down,
    /// The finger has the part, and the part follows it.
    Held,
    /// Fingers move the view, or wait to leave. None of them takes anything any more.
    View,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TouchState {
    pub stage: TouchStage,
    /// What the finger or the pointer is on, in `Over`, `Down` and `Held`.
    pub part: u32,
    /// Whether a hand can move that part (`touch_can_move`).
    pub can_move: bool,
    /// Whether physics was on when the finger landed.
    pub physics: bool,
    /// Each landing has a number of its own, so that the clock of an earlier one is known as late.
    pub touch: u32,
    /// The part can go no further: its joint is at an end, or the pull is as hard as it gets.
    pub is_at_end: bool,
    /// The part is no longer where it was taken.
    pub has_moved: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TouchEvent {
    /// A pointer or a pencil is above this, with nothing down.
    Hovered { part: u32, can_move: bool },
    /// It is above the model no more.
    Left,
    /// A finger lands. `part` is what `touch_pick` chose for it.
    Landed { part: u32, can_move: bool, physics: bool },
    /// Another finger lands beside the first.
    Joined,
    /// `TOUCH_REST` has passed since this landing.
    Rested { touch: u32 },
    /// The first finger is this far from where it landed, in tenths of a point.
    Moved { far: u32 },
    /// The part went after the finger. Whether it is at an end now, and whether it is somewhere else than when taken.
    Followed { is_at_end: bool, has_moved: bool },
    /// The first finger left.
    Lifted,
    /// The system took the touch away, or what the finger was on is gone: another drawing, the end of physics, another screen.
    Lost,
    /// No finger is on the model any more.
    Cleared,
}

/// What the app does once for a step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TouchAct {
    None,
    /// Send `Rested` with this number after `TOUCH_REST`, and have the hand's feel ready by then.
    Wait { touch: u32 },
    /// The finger has the part from here on: the joint follows it, or the solver pulls.
    Take,
    /// Nothing has it any more. `put_back` is for a joint whose hold was taken away: it goes back to where it was taken,
    /// because nothing was meant.
    Release { put_back: bool },
    /// The finger turns the view from here on. `passed` says that it began on something that a rest would have taken.
    Turn { passed: bool },
    /// The finger left without having done anything else: a tap, for `tap_step`.
    Tap,
}

/// What the hand feels. Each is something the person did, never something the model does by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TouchFeel {
    None,
    /// It has the part.
    Took,
    /// The part can go no further.
    End,
    /// A joint was let go somewhere else than it was taken: the model has a new value.
    Set,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TouchStep {
    pub touch: TouchState,
    pub act: TouchAct,
    pub feel: TouchFeel,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_rest() -> u32 {
    TOUCH_REST
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_initial() -> TouchState {
    TouchState { stage: TouchStage::Rest, part: 0, can_move: false, physics: false, touch: 0, is_at_end: false, has_moved: false }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_step(touch: TouchState, event: TouchEvent) -> TouchStep {
    use TouchStage::*;
    let stay = TouchStep { touch, act: TouchAct::None, feel: TouchFeel::None };
    let to = |stage, act, feel| TouchStep { touch: TouchState { stage, is_at_end: false, has_moved: false, ..touch }, act, feel };
    let rest = TouchStep { touch: TouchState { touch: touch.touch, ..touch_initial() }, act: TouchAct::None, feel: TouchFeel::None };
    let take = to(Held, TouchAct::Take, TouchFeel::Took);
    // A joint that was let go where it was not before is a new value of the model. A pull leaves nothing behind.
    let let_go = |after: TouchState| {
        let feel = if !touch.physics && touch.has_moved { TouchFeel::Set } else { TouchFeel::None };
        TouchStep { touch: after, act: TouchAct::Release { put_back: false }, feel }
    };
    match (touch.stage, event) {
        (Rest | Over, TouchEvent::Hovered { part, can_move: true }) => {
            TouchStep { touch: TouchState { stage: Over, part, can_move: true, ..rest.touch }, ..stay }
        }
        (Rest | Over, TouchEvent::Hovered { can_move: false, .. }) | (Over, TouchEvent::Left) => rest,
        (Rest | Over, TouchEvent::Landed { part, can_move, physics }) => {
            let number = touch.touch.wrapping_add(1);
            TouchStep {
                touch: TouchState { stage: Down, part, can_move, physics, touch: number, is_at_end: false, has_moved: false },
                act: if can_move { TouchAct::Wait { touch: number } } else { TouchAct::None },
                feel: TouchFeel::None,
            }
        }
        // Two fingers move the view. The first one keeps what it already holds, and takes nothing that it does not.
        (Down, TouchEvent::Joined | TouchEvent::Landed { .. }) => to(View, TouchAct::Turn { passed: false }, TouchFeel::None),
        (Down, TouchEvent::Rested { touch: number }) if number == touch.touch && touch.can_move => take,
        (Down, TouchEvent::Moved { far }) if touch.can_move && touch.physics && far >= TOUCH_PULLS => take,
        (Down, TouchEvent::Moved { far }) if far >= TOUCH_TURNS => to(View, TouchAct::Turn { passed: touch.can_move }, TouchFeel::None),
        (Down, TouchEvent::Lifted) => to(View, TouchAct::Tap, TouchFeel::None),
        (Down, TouchEvent::Lost) => to(View, TouchAct::None, TouchFeel::None),
        (Held, TouchEvent::Followed { is_at_end, has_moved }) => TouchStep {
            touch: TouchState { is_at_end, has_moved, ..touch },
            act: TouchAct::None,
            feel: if is_at_end && !touch.is_at_end { TouchFeel::End } else { TouchFeel::None },
        },
        (Held, TouchEvent::Lifted) => let_go(to(View, TouchAct::None, TouchFeel::None).touch),
        (Held, TouchEvent::Lost) => to(View, TouchAct::Release { put_back: !touch.physics }, TouchFeel::None),
        (Held, TouchEvent::Cleared) => let_go(rest.touch),
        (Down | View, TouchEvent::Cleared) => rest,
        _ => stay,
    }
}

/// What is drawn on the model for a finger.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TouchMark {
    None,
    /// The part answers: it can be taken. It grows over `TOUCH_REST`, and is whole at once where a move already pulls.
    Answer,
    /// The part is in a hand: its colour, the point that was taken hold of, the line to the finger, and its name and
    /// value beside the finger.
    Held,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TouchMarks {
    pub mark: TouchMark,
    /// The part that is marked, when one is.
    pub part: u32,
    /// The answer is whole from the start, because the first move already pulls.
    pub is_whole: bool,
    /// The point taken hold of shows that the part goes no further.
    pub is_at_end: bool,
}

/// The marks are a function of the state alone, so nothing is ever marked that no finger is on, and nothing is ever in
/// a hand unmarked.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_marks(touch: TouchState) -> TouchMarks {
    let mark = match touch.stage {
        TouchStage::Held => TouchMark::Held,
        TouchStage::Over | TouchStage::Down if touch.can_move => TouchMark::Answer,
        _ => TouchMark::None,
    };
    TouchMarks {
        mark,
        part: touch.part,
        is_whole: mark == TouchMark::Answer && (touch.stage == TouchStage::Over || touch.physics),
        is_at_end: mark == TouchMark::Held && touch.is_at_end,
    }
}

/// What the app knows of the part under a finger.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct TouchFacts {
    /// Physics is on and shows the parts where it has them.
    pub physics: bool,
    /// Physics can move the part: it is no part of the ground, or something in the file pulls at it.
    pub is_loose: bool,
    /// A joint with a slider moves the part.
    pub has_joint: bool,
    /// The model may not be changed by hand here: an earlier version, one of several that are compared, a result on it.
    pub is_locked: bool,
}

/// Whether a hand can move a part now. With physics on the solver has the joints, so their sliders wait, and what is
/// locked can still be pulled, because a pull changes nothing.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_can_move(facts: TouchFacts) -> bool {
    if facts.physics { facts.is_loose } else { facts.has_joint && !facts.is_locked }
}

/// How far from its middle a finger still counts as on something, in tenths of a point. `radius` is what the screen
/// says of this finger, and 0 when it says nothing.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_near(radius: u32) -> u32 {
    radius.clamp(TOUCH_NEAR_LEAST, TOUCH_NEAR_MOST)
}

/// What a finger is on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct TouchPick {
    /// It is on something.
    pub is_on: bool,
    pub part: u32,
    pub can_move: bool,
}

/// A finger is wider than a tendon. `under` is what its middle is on. `beside` is the nearest thing that can move, `off`
/// tenths of a point from the middle, when there is one. What can move and lies under the finger wins over what cannot
/// and lies under its middle, so something thin is not missed by a hair. What can move and is under the middle always wins.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_pick(under: TouchPick, beside: TouchPick, off: u32, radius: u32) -> TouchPick {
    let nothing = TouchPick { is_on: false, part: 0, can_move: false };
    let under = if under.is_on { under } else { nothing };
    if under.can_move {
        under
    } else if beside.is_on && beside.can_move && off <= touch_near(radius) {
        beside
    } else {
        under
    }
}

/// Whether the line from the point taken hold of to the finger is drawn. It is how far the part is from where the finger
/// asks it to be: the stretch of a pull, or a joint that can go no further. A shorter one would only flicker.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_line(length: u32) -> bool {
    length >= TOUCH_LINE_LEAST
}

/// In tenths of a point.
pub const TOUCH_LINE_LEAST: u32 = 80;

/// Whether a joint in a hand is at an end. One that was at an end when it was taken, as a shut lid is, is there only once
/// the finger asks for more and the line to it is seen. Otherwise every lid would knock as soon as it is touched.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_at_end(is_at_limit: bool, has_left: bool, line: u32) -> bool {
    is_at_limit && (has_left || touch_line(line))
}

/// A force as the rule counts it, in thousandths of the unit it came in. What is no number is no force.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_force(force: f32) -> u32 {
    if !force.is_finite() {
        return 0;
    }
    // A cast from a float stops at the largest whole number, so a huge force is a large one and never a small one.
    (force.abs() * 1000.0) as u32
}

/// Whether a pull is as hard as it gets, with both in thousandths by `touch_force`. It arrives at 98 of 100 parts of
/// the most and leaves below 90, so a force that trembles at the top is one end and not many. On something soft the
/// force builds up while the finger stands still and drops at once when the part runs free. No most is no end.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_at_most(force: u32, most: u32, was: bool) -> bool {
    if most == 0 {
        return false;
    }
    let (force, most) = (u64::from(force), u64::from(most));
    if was { force * 10 >= most * 9 } else { force * 100 >= most * 98 }
}

/// How hard a part is pulled when somebody asks for it in words, in newtons: as hard as they said, and never harder than a
/// finger may pull it. `None` when that is no pull at all.
pub fn touch_asked(wanted: f64, most: f64) -> Option<f64> {
    let given = if wanted <= most { wanted } else { most };
    (wanted > 0.0 && most > 0.0 && given.is_finite()).then_some(given)
}

/// How a part lights up while it answers and nobody has it yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TouchGlow {
    /// A finger rests on it, and has it when the glow is whole.
    Growing,
    /// A pointer is above it, or the first move already pulls.
    Whole,
    /// A finger went over it and turns the view.
    Passing,
    /// Physics was turned on, and this is what can be pulled.
    Once,
}

/// How long a glow that ends by itself is seen, in milliseconds.
pub const GLOW_PASSES: u32 = 350;
pub const GLOW_ONCE: u32 = 1_000;
/// How long the one of physics takes to come, and to go.
const GLOW_COMES: u32 = 200;
const GLOW_GOES: u32 = 500;

const _: () = assert!(GLOW_COMES + GLOW_GOES <= GLOW_ONCE);

/// How bright a glow is, `since` milliseconds after it began: 1000 is whole, and `None` is over. `is_calm` is for people
/// who asked for less motion. For them what lights up by itself stands still for as long, and goes.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_glow(glow: TouchGlow, since: u32, is_calm: bool) -> Option<u32> {
    match glow {
        TouchGlow::Growing if since < TOUCH_REST => Some(since * 1_000 / TOUCH_REST),
        TouchGlow::Growing | TouchGlow::Whole => Some(1_000),
        TouchGlow::Passing => (since < GLOW_PASSES).then(|| (GLOW_PASSES - since) * 1_000 / GLOW_PASSES),
        TouchGlow::Once if since >= GLOW_ONCE => None,
        TouchGlow::Once if is_calm => Some(1_000),
        TouchGlow::Once if since < GLOW_COMES => Some(since * 1_000 / GLOW_COMES),
        TouchGlow::Once => Some(((GLOW_ONCE - since) * 1_000 / GLOW_GOES).min(1_000)),
    }
}

/// Whether to say "Hold a part to move it" now: a finger went over something that a rest would have taken, and nobody
/// has held a part yet.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_teaches(act: TouchAct, has_held: bool) -> bool {
    !has_held && act == TouchAct::Turn { passed: true }
}

/// Where the name and the value of what is held stand, by their middle. All in tenths of a point, from the top left.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TouchSpot {
    pub across: i32,
    pub down: i32,
}

/// From the middle of the finger to the nearest edge of the words. A fingertip hides less than this.
pub const CHIP_CLEAR: i32 = 380;
/// From the words to the edge of the view.
pub const CHIP_EDGE: i32 = 80;

/// Above the finger, which hides what is under it and the hand what is below. Where the top row leaves no room there,
/// beside it on the side with more room, and where that is too narrow, below it. `top` is where the top row ends.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_chip(finger: TouchSpot, width: i32, height: i32, view_width: i32, view_height: i32, top: i32) -> TouchSpot {
    words_beside(finger, CHIP_CLEAR, width, height, view_width, view_height, top)
}

/// Words that keep `clear` from a point, and stay whole in the view and under the top row.
pub(super) fn words_beside(finger: TouchSpot, clear: i32, width: i32, height: i32, view_width: i32, view_height: i32, top: i32) -> TouchSpot {
    let (half, tall) = (width / 2, height / 2);
    let least = half + CHIP_EDGE;
    let within = |across: i32| across.min(view_width - least).max(least);
    let above = finger.down - clear - tall;
    if above - tall >= top {
        return TouchSpot { across: within(finger.across), down: above.min(view_height - tall) };
    }
    let is_left = finger.across * 2 > view_width;
    let beside = if is_left { finger.across - clear - half } else { finger.across + clear + half };
    if within(beside) == beside {
        return TouchSpot { across: beside, down: finger.down.min(view_height - tall).max(top + tall) };
    }
    TouchSpot { across: within(finger.across), down: (finger.down + clear + tall).max(top + tall) }
}

/// A whole turn, in thousandths of a degree.
pub const TOUCH_TURN: u32 = 360_000;

/// A way drawn shorter than this on the screen, in tenths of a point, is a smudge and is left out: a slide seen from
/// its end, or a small part far off.
pub const TOUCH_WAY_LEAST: u32 = 240;

/// What is drawn of how far a part can go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TouchTrack {
    None,
    /// Part of a circle about the joint's axis, with a stop at each end.
    Arc,
    /// A whole circle with no stops, for what turns all the way round.
    Circle,
    /// A straight line along the joint's axis, with a stop at each end.
    Line,
}

/// The way of a joint as the model has it: where it ends, where the part is and where it was when it was taken.
/// Thousandths of a degree if it turns, thousandths of a millimetre if it slides.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct TouchWay {
    pub turns: bool,
    pub low: i32,
    pub high: i32,
    pub now: i32,
    pub was: i32,
}

/// How far the part can go, counted from where it is: the renderer draws it through the point that was taken, `back`
/// behind it and `on` ahead of it, so the point is always on what is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TouchTravel {
    pub track: TouchTrack,
    pub back: u32,
    pub on: u32,
    /// Where the part was when it was taken, from where it is now. The stretch between is what a hand has changed.
    pub was: i64,
    /// At full strength, because the part is in a hand. Otherwise it is faint: an answer, or a part that is selected.
    pub is_whole: bool,
    pub is_at_low: bool,
    pub is_at_high: bool,
}

/// How far a part can go is drawn for what a finger is on and for what is selected, and for nothing else. A joint
/// with no way to go has none, and what goes all the way round has no ends.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_travel(mark: TouchMark, is_selected: bool, way: TouchWay) -> TouchTravel {
    let none = TouchTravel { track: TouchTrack::None, back: 0, on: 0, was: 0, is_whole: false, is_at_low: false, is_at_high: false };
    if (mark == TouchMark::None && !is_selected) || way.low >= way.high {
        return none;
    }
    let (low, high) = (i64::from(way.low), i64::from(way.high));
    let now = i64::from(way.now).clamp(low, high);
    let was = i64::from(way.was).clamp(low, high) - now;
    let is_whole = mark == TouchMark::Held;
    let turn = i64::from(TOUCH_TURN);
    if way.turns && high - low >= turn {
        // The same place comes round again, so where it was is the nearer way round.
        let was = (was + turn / 2).rem_euclid(turn) - turn / 2;
        return TouchTravel { track: TouchTrack::Circle, back: TOUCH_TURN / 2, on: TOUCH_TURN / 2, was, ..TouchTravel { is_whole, ..none } };
    }
    TouchTravel {
        track: if way.turns { TouchTrack::Arc } else { TouchTrack::Line },
        // Both fit: the whole way is less than two to the thirty-second.
        back: (now - low) as u32,
        on: (high - now) as u32,
        was,
        is_whole,
        is_at_low: now == low,
        is_at_high: now == high,
    }
}

/// Whether a way of this length on the screen is drawn at all.
#[cfg_attr(not(kani), uniffi::export)]
pub fn touch_way_shows(length: u32) -> bool {
    length >= TOUCH_WAY_LEAST
}
