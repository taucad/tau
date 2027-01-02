//! Pictures as large as the screen, one a swipe away from the next (D580). What a finger does depends on how things stand: it
//! turns the page, moves a picture that is zoomed in, draws, or closes the whole.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Slides {
    /// How many there are.
    pub count: u32,
    /// The one in sight, from 0.
    pub place: u32,
    /// The name and the buttons are over the picture.
    pub has_bar: bool,
    pub is_zoomed: bool,
    pub is_drawing: bool,
    pub is_closed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SlideEvent {
    /// Another one came to rest in sight.
    Turned { place: u32 },
    /// The picture was made larger, or as large as the screen again.
    Zoomed { is_larger: bool },
    /// A tap on the picture.
    Tapped,
    /// The button with the pencil.
    Pencil,
    /// The button that shares it. The pens would lie over the system's sheet.
    Shared,
    /// It has left the screen, by the cross or a swipe down.
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SlideEffect {
    Nothing,
    /// What was drawn goes into the message.
    HandOver,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SlideStep {
    pub slides: Slides,
    pub effect: SlideEffect,
}

/// `place` is the picture that was tapped.
#[cfg_attr(not(kani), uniffi::export)]
pub fn slides_begin(count: u32, place: u32) -> Slides {
    let count = count.max(1);
    Slides { count, place: place.min(count - 1), has_bar: true, is_zoomed: false, is_drawing: false, is_closed: false }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn slide_step(slides: Slides, event: SlideEvent) -> SlideStep {
    let mut next = slides;
    let mut effect = SlideEffect::Nothing;
    match event {
        _ if slides.is_closed => {}
        // The next one is as large as the screen, however the last one was left.
        SlideEvent::Turned { place } if !slides.is_drawing && place < slides.count => {
            next.is_zoomed = slides.is_zoomed && place == slides.place;
            next.place = place;
        }
        SlideEvent::Turned { .. } => {}
        SlideEvent::Zoomed { is_larger } => next.is_zoomed = is_larger,
        // While drawing, a tap is a dot, and the way back has to stay in sight.
        SlideEvent::Tapped => next.has_bar = slides.is_drawing || !slides.has_bar,
        SlideEvent::Pencil => (next.is_drawing, next.has_bar) = (!slides.is_drawing, true),
        SlideEvent::Shared => next.is_drawing = false,
        SlideEvent::Closed => {
            (next.is_closed, next.is_drawing) = (true, false);
            effect = SlideEffect::HandOver;
        }
    }
    SlideStep { slides: next, effect }
}

/// Whether a swipe to the side brings another picture.
#[cfg_attr(not(kani), uniffi::export)]
pub fn slides_turn(slides: Slides) -> bool {
    slides.count > 1 && !slides.is_drawing && !slides.is_closed
}

/// Whether a finger that sets out this way closes it: mostly down, on a picture that it can neither move nor draw on.
#[cfg_attr(not(kani), uniffi::export)]
pub fn slides_leave(slides: Slides, right: f64, down: f64) -> bool {
    !slides.is_zoomed && !slides.is_drawing && !slides.is_closed && down > 0.0 && down > right && down > -right
}

/// The number of the picture in "2 of 4". One alone has none.
#[cfg_attr(not(kani), uniffi::export)]
pub fn slides_number(slides: Slides) -> Option<u32> {
    (slides.count > 1).then_some(slides.place.saturating_add(1))
}

/// A picture under a finger that may put it back into its place (D1450). Measured in points from where the finger set out.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SlidePull {
    /// How far down it is.
    pub down: f64,
    /// The farthest it went the way it is going.
    pub turn: f64,
    /// It goes away from where it was, and not back.
    pub is_leaving: bool,
}

/// A finger trembles by this much without turning round.
pub const SLIDE_TREMBLE: f64 = 8.0;
/// A picture that is hardly moved stays, when the finger rests before it lets go.
pub const SLIDE_LEAST: f64 = 40.0;
/// Points a second. A finger that is slower than this rests.
pub const SLIDE_REST: f64 = 60.0;

#[cfg_attr(not(kani), uniffi::export)]
pub fn slide_pull_begin(down: f64) -> SlidePull {
    SlidePull { down, turn: down, is_leaving: true }
}

/// The finger is at `down` now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn slide_pull_move(pull: SlidePull, down: f64) -> SlidePull {
    let turn = if pull.is_leaving { pull.turn.max(down) } else { pull.turn.min(down) };
    let has_turned = if pull.is_leaving { down < turn - SLIDE_TREMBLE } else { down > turn + SLIDE_TREMBLE };
    if has_turned {
        SlidePull { down, turn: down, is_leaving: !pull.is_leaving }
    } else {
        SlidePull { down, turn, is_leaving: pull.is_leaving }
    }
}

/// Whether the picture goes back into its place when the finger lets go at `speed`, in points a second downwards. The way the
/// finger goes decides, however far the picture is. For one that rests it is the way it went last.
#[cfg_attr(not(kani), uniffi::export)]
pub fn slide_lets_go(pull: SlidePull, speed: f64) -> bool {
    if speed >= SLIDE_REST {
        pull.down > 0.0
    } else if speed <= -SLIDE_REST {
        false
    } else {
        pull.is_leaving && pull.down >= SLIDE_LEAST
    }
}

/// How a picture and what lies round it look on the way.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SlideHeld {
    /// Its size, as a share of that at rest.
    pub scale: f64,
    /// How much its ground hides of the page below.
    pub ground: f64,
    /// How much is seen of the row at the top.
    pub bar: f64,
}

/// A picture that is `down` from its place, on a screen of this height. It is smallest half a screen down.
#[cfg_attr(not(kani), uniffi::export)]
pub fn slide_held(down: f64, height: f64) -> SlideHeld {
    let room = (height * 0.5).max(1.0);
    let share = if down > 0.0 { (down / room).min(1.0) } else { 0.0 };
    SlideHeld { scale: 1.0 - 0.4 * share, ground: 1.0 - 0.8 * share, bar: (1.0 - 4.0 * share).max(0.0) }
}

/// How far the middle of a picture moves, so that the spot under the finger stays under it while the picture gets smaller.
/// `moved` is how far the finger moved, `from_middle` how far from the middle it took hold.
#[cfg_attr(not(kani), uniffi::export)]
pub fn slide_shift(moved: f64, from_middle: f64, scale: f64) -> f64 {
    moved + from_middle * (1.0 - scale)
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SlideSize {
    pub width: f64,
    pub height: f64,
}

/// How large all of a picture is where a small one shows a part of it that fills `room`. The picture flies between the two, so
/// the small one has to show just what the large one does there.
#[cfg_attr(not(kani), uniffi::export)]
pub fn slide_filling(picture: SlideSize, room: SlideSize) -> SlideSize {
    if picture.width * room.height > picture.height * room.width {
        SlideSize { width: (picture.width * room.height / picture.height).max(room.width), height: room.height }
    } else {
        SlideSize { width: room.width, height: (picture.height * room.width / picture.width).max(room.height) }
    }
}
