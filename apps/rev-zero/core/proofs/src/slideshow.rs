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

/// Anything a screen can measure.
fn points() -> f64 {
    let points: f64 = kani::any();
    kani::assume(points.is_finite() && points.abs() < 1e6);
    points
}

/// Any that can come about: `a_pull_knows_its_way` shows that every step keeps to it.
fn any_pull() -> SlidePull {
    let pull = SlidePull { down: points(), turn: points(), is_leaving: kani::any() };
    kani::assume(pull_holds(pull));
    pull
}

fn pull_holds(pull: SlidePull) -> bool {
    if pull.is_leaving {
        pull.down <= pull.turn && pull.down >= pull.turn - SLIDE_TREMBLE
    } else {
        pull.down >= pull.turn && pull.down <= pull.turn + SLIDE_TREMBLE
    }
}

#[kani::proof]
fn a_pull_knows_its_way() {
    assert!(pull_holds(slide_pull_begin(points())));
    let (pull, down) = (any_pull(), points());
    let next = slide_pull_move(pull, down);
    assert!(pull_holds(next) && next.down == down);
    // Nobody turns round by going on, and whoever goes far enough the other way always does.
    assert!(!(down > pull.turn + SLIDE_TREMBLE) || next.is_leaving);
    assert!(!(down < pull.turn - SLIDE_TREMBLE) || !next.is_leaving);
    assert!(!(pull.is_leaving && down >= pull.down) || next.is_leaving);
    assert!(!(!pull.is_leaving && down <= pull.down) || !next.is_leaving);
}

/// Away closes it and back restores it, at any distance, also when the finger rests before it lets go.
#[kani::proof]
fn the_way_of_the_finger_decides() {
    let (pull, speed) = (any_pull(), points());
    let closes = slide_lets_go(pull, speed);
    if speed >= SLIDE_REST && pull.down > 0.0 {
        assert!(closes);
    }
    if speed <= -SLIDE_REST {
        assert!(!closes);
    }
    if speed.abs() < SLIDE_REST {
        assert!(!closes || pull.is_leaving);
        assert!(closes || !pull.is_leaving || pull.down < SLIDE_LEAST);
    }
    // One that is where it was, or above, is not away.
    assert!(!closes || pull.down > 0.0);
}

/// It starts as it stood, so that nothing jumps under the finger, and never gets too small to hold or is lost to sight.
#[kani::proof]
fn a_held_picture_begins_as_it_was() {
    let height = points();
    let at_rest = SlideHeld { scale: 1.0, ground: 1.0, bar: 1.0 };
    assert!(slide_held(0.0, height) == at_rest);
    let down = points();
    let held = slide_held(down, height);
    assert!(down > 0.0 || held == at_rest);
    assert!(held.scale >= 0.59 && held.scale <= 1.0);
    assert!(held.ground >= 0.19 && held.ground <= 1.0);
    assert!(held.bar >= 0.0 && held.bar <= 1.0);
    // At its full size it follows the finger to the point.
    assert!(slide_shift(down, height, 1.0) == down);
}

/// A flying picture leaves no gap in the place it flies to, and is no larger there than it has to be.
#[kani::proof]
fn a_small_picture_is_filled() {
    let side = || {
        let side: u16 = kani::any();
        // In points. No screen is as large as 4,096.
        kani::assume(side > 0 && side < 4_096);
        f64::from(side)
    };
    let (picture, room) = (SlideSize { width: side(), height: side() }, SlideSize { width: side(), height: side() });
    let whole = slide_filling(picture, room);
    assert!(whole.width >= room.width && whole.height >= room.height);
    assert!(whole.width == room.width || whole.height == room.height);
}
