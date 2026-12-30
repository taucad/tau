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
