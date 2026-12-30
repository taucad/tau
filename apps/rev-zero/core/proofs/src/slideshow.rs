use crate::protocol::*;

/// Any that can come about.
fn any_slides() -> Slides {
    let slides = Slides {
        count: kani::any(),
        place: kani::any(),
        has_bar: kani::any(),
        is_zoomed: kani::any(),
        is_drawing: kani::any(),
        is_closed: kani::any(),
    };
    kani::assume(holds(slides));
    slides
}

fn any_event() -> SlideEvent {
    match kani::any::<u8>() % 6 {
        0 => SlideEvent::Turned { place: kani::any() },
        1 => SlideEvent::Zoomed { is_larger: kani::any() },
        2 => SlideEvent::Tapped,
        3 => SlideEvent::Pencil,
        4 => SlideEvent::Shared,
        _ => SlideEvent::Closed,
    }
}

/// There is a picture in sight, and whoever draws sees the way back.
fn holds(slides: Slides) -> bool {
    slides.place < slides.count && (!slides.is_drawing || slides.has_bar) && !(slides.is_closed && slides.is_drawing)
}

#[kani::proof]
fn a_picture_is_always_in_sight() {
    assert!(holds(slides_begin(kani::any(), kani::any())));
    assert!(holds(slide_step(any_slides(), any_event()).slides));
}

/// What was drawn is handed over once, however often the system says that the viewer has gone.
#[kani::proof]
fn what_was_drawn_goes_over_once() {
    let slides = any_slides();
    let event = any_event();
    let step = slide_step(slides, event);
    assert!((step.effect == SlideEffect::HandOver) == (event == SlideEvent::Closed && !slides.is_closed));
    assert!(!slides.is_closed || step.slides == slides);
}

/// A finger that draws turns no page and closes nothing, and one that moves a zoomed picture does not close it.
#[kani::proof]
fn a_finger_that_draws_only_draws() {
    let slides = any_slides();
    if slides.is_drawing {
        assert!(!slides_turn(slides));
        assert!(slide_step(slides, SlideEvent::Turned { place: kani::any() }).slides == slides);
        assert!(slide_step(slides, SlideEvent::Tapped).slides == slides);
    }
    if slides.is_drawing || slides.is_zoomed {
        assert!(!slides_leave(slides, kani::any(), kani::any()));
    }
}

/// A swipe straight down closes a picture as it opens, and one to a side or up never does.
#[kani::proof]
fn a_swipe_down_closes() {
    let begun = slides_begin(kani::any(), kani::any());
    let (right, down): (f64, f64) = (kani::any(), kani::any());
    if down > 0.0 {
        assert!(slides_leave(begun, 0.0, down));
    }
    let slides = any_slides();
    if slides_leave(slides, right, down) {
        assert!(down > 0.0 && down > right.abs());
        // The cross and the swipe end alike.
        assert!(slide_step(slides, SlideEvent::Closed).slides.is_closed);
    }
}

/// The next picture is as large as the screen, so a swipe down closes there too.
#[kani::proof]
fn another_picture_is_not_zoomed() {
    let slides = any_slides();
    let next = slide_step(slides, SlideEvent::Turned { place: kani::any() }).slides;
    assert!(next.place == slides.place || !next.is_zoomed);
}

/// Nothing lies over the sheet that shares a picture, and it is the one in sight that is shared.
#[kani::proof]
fn sharing_puts_the_pens_away() {
    let slides = any_slides();
    let next = slide_step(slides, SlideEvent::Shared).slides;
    assert!(!next.is_drawing && next.place == slides.place && next.is_closed == slides.is_closed);
}

/// The number is one of those there are, and one picture alone is not counted.
#[kani::proof]
fn the_number_is_true() {
    let slides = any_slides();
    match slides_number(slides) {
        Some(number) => assert!(slides.count > 1 && number >= 1 && number <= slides.count && number - 1 == slides.place),
        None => assert!(slides.count == 1),
    }
}

/// A second tap undoes the first, and the pencil goes as it came.
#[kani::proof]
fn a_second_tap_undoes_the_first() {
    let slides = any_slides();
    for event in [SlideEvent::Tapped, SlideEvent::Pencil] {
        let twice = slide_step(slide_step(slides, event).slides, event).slides;
        assert!(twice.is_drawing == slides.is_drawing);
        assert!(event == SlideEvent::Pencil || twice == slides);
    }
}
