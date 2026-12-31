//! A finger on the model: every change of what it does is felt and marked, and nothing is ever in a hand by mistake.

use crate::protocol::*;

fn any_stage() -> TouchStage {
    match kani::any::<u8>() % 5 {
        0 => TouchStage::Rest,
        1 => TouchStage::Over,
        2 => TouchStage::Down,
        3 => TouchStage::Held,
        _ => TouchStage::View,
    }
}

fn any_touch() -> TouchState {
    TouchState {
        stage: any_stage(),
        part: kani::any(),
        can_move: kani::any(),
        physics: kani::any(),
        touch: kani::any(),
        is_at_end: kani::any(),
        has_moved: kani::any(),
    }
}

fn any_event() -> TouchEvent {
    match kani::any::<u8>() % 10 {
        0 => TouchEvent::Hovered { part: kani::any(), can_move: kani::any() },
        1 => TouchEvent::Left,
        2 => TouchEvent::Landed { part: kani::any(), can_move: kani::any(), physics: kani::any() },
        3 => TouchEvent::Joined,
        4 => TouchEvent::Rested { touch: kani::any() },
        5 => TouchEvent::Moved { far: kani::any() },
        6 => TouchEvent::Followed { is_at_end: kani::any(), has_moved: kani::any() },
        7 => TouchEvent::Lifted,
        8 => TouchEvent::Lost,
        _ => TouchEvent::Cleared,
    }
}

/// Only what can move is in a hand or answers a pointer. Only what is in a hand is at an end or has moved. At rest and
/// while fingers move the view, nothing is remembered of a part.
fn touch_holds(t: &TouchState) -> bool {
    let is_held = t.stage == TouchStage::Held;
    (!matches!(t.stage, TouchStage::Held | TouchStage::Over) || t.can_move)
        && (is_held || (!t.is_at_end && !t.has_moved))
        && (t.stage != TouchStage::Rest || (!t.can_move && !t.physics && t.part == 0))
        && (t.stage != TouchStage::Over || !t.physics)
}

fn any_good_touch() -> TouchState {
    let touch = any_touch();
    kani::assume(touch_holds(&touch));
    touch
}

#[kani::proof]
fn touch_invariant_is_inductive() {
    assert!(touch_holds(&touch_initial()));
    assert!(touch_holds(&touch_step(any_good_touch(), any_event()).touch));
}

/// A hold begins in one way only: with the act that hands the part over and the feel that says so, in the same step.
/// So no part ever starts to follow a finger unfelt, and nothing is felt that did not happen.
#[kani::proof]
fn a_hold_never_begins_unfelt() {
    let before = any_good_touch();
    let step = touch_step(before, any_event());
    let begins = before.stage != TouchStage::Held && step.touch.stage == TouchStage::Held;
    assert!(begins == (step.act == TouchAct::Take));
    assert!(begins == (step.feel == TouchFeel::Took));
    // And it begins only under a finger that is down and has decided nothing else.
    assert!(!begins || before.stage == TouchStage::Down);
}

/// What ends a hold says so, once, and nothing else does. With the proof above, takes and releases follow each other in
/// turn for a run of any length: nothing is taken twice, and nothing is let go that nobody had.
#[kani::proof]
fn every_hold_ends_with_one_release() {
    let before = any_good_touch();
    let step = touch_step(before, any_event());
    let ends = before.stage == TouchStage::Held && step.touch.stage != TouchStage::Held;
    assert!(ends == matches!(step.act, TouchAct::Release { .. }));
}

/// The part in a hand is the one the finger landed on, and it could move then. No event between landing and leaving
/// changes which part it is, whether physics was on, or the number of the landing.
#[kani::proof]
fn the_part_in_a_hand_is_the_one_touched() {
    let before = any_good_touch();
    let step = touch_step(before, any_event());
    let on = |stage| matches!(stage, TouchStage::Down | TouchStage::Held);
    if on(before.stage) && on(step.touch.stage) {
        assert!(step.touch.part == before.part && step.touch.touch == before.touch);
        assert!(step.touch.can_move == before.can_move && step.touch.physics == before.physics);
    }
    assert!(step.touch.stage != TouchStage::Held || step.touch.can_move);
}

/// A rest takes, with physics on and off alike. It is the one gesture that works everywhere.
#[kani::proof]
fn a_rest_takes_in_either_way() {
    let before = any_good_touch();
    kani::assume(before.stage == TouchStage::Down && before.can_move);
    let step = touch_step(before, TouchEvent::Rested { touch: before.touch });
    assert!(step.touch.stage == TouchStage::Held && step.touch.part == before.part);
}

/// Without physics a finger that moves never takes anything, however far it goes. A model is not changed by looking
/// at it. The only way to a hold there is the rest of this very landing.
#[kani::proof]
fn a_sweep_never_changes_a_model() {
    let before = any_good_touch();
    kani::assume(!before.physics);
    let event = any_event();
    let step = touch_step(before, event);
    if before.stage != TouchStage::Held && step.touch.stage == TouchStage::Held {
        assert!(event == TouchEvent::Rested { touch: before.touch });
    }
    // A sweep that began on something that a rest would have taken says so, for the app to teach the rest.
    if let TouchAct::Turn { passed } = touch_step(before, TouchEvent::Moved { far: kani::any() }).act {
        assert!(passed == before.can_move);
    }
}

/// With physics on, a finger on something loose pulls as soon as it moves, and never turns the view first.
#[kani::proof]
fn a_pull_begins_as_the_finger_moves() {
    let before = any_good_touch();
    kani::assume(before.stage == TouchStage::Down && before.can_move && before.physics);
    let far = kani::any();
    let step = touch_step(before, TouchEvent::Moved { far });
    assert!((step.touch.stage == TouchStage::Held) == (far >= TOUCH_PULLS));
    assert!(step.touch.stage != TouchStage::View);
}

/// A finger on what cannot move turns the view once it has gone far enough, and takes nothing, with physics or without.
#[kani::proof]
fn what_cannot_move_is_never_taken() {
    let before = any_good_touch();
    kani::assume(before.stage == TouchStage::Down && !before.can_move);
    let event = any_event();
    let step = touch_step(before, event);
    assert!(step.touch.stage != TouchStage::Held && step.feel == TouchFeel::None);
    if let TouchEvent::Moved { far } = event {
        assert!((step.touch.stage == TouchStage::View) == (far >= TOUCH_TURNS));
    }
}

/// A clock that belongs to an earlier landing changes nothing, and each landing has a number that the one before had not.
#[kani::proof]
fn a_late_clock_changes_nothing() {
    let before = any_good_touch();
    let number = kani::any();
    kani::assume(number != before.touch);
    let late = touch_step(before, TouchEvent::Rested { touch: number });
    assert!(late.touch == before && late.act == TouchAct::None && late.feel == TouchFeel::None);

    let landing = TouchEvent::Landed { part: kani::any(), can_move: kani::any(), physics: kani::any() };
    let landed = touch_step(before, landing);
    if landed.touch.stage == TouchStage::Down && before.stage != TouchStage::Down {
        assert!(landed.touch.touch != before.touch);
        // The clock is started for the landing that it will be held against, and only where it can take something.
        assert!((landed.act == TouchAct::Wait { touch: landed.touch.touch }) == landed.touch.can_move);
    }
}

/// Fingers that move the view never take a part, and a second finger neither takes one nor takes one away. Whoever
/// turned the model has to lift every finger before one of them can hold something.
#[kani::proof]
fn a_turn_never_becomes_a_hold() {
    let before = any_good_touch();
    let event = any_event();
    let step = touch_step(before, event);
    if before.stage == TouchStage::View {
        assert!(matches!(step.touch.stage, TouchStage::View | TouchStage::Rest));
        assert!(step.act == TouchAct::None && step.feel == TouchFeel::None);
    }
    if matches!(event, TouchEvent::Joined) {
        assert!(step.act != TouchAct::Take && !matches!(step.act, TouchAct::Release { .. }));
        assert!(before.stage != TouchStage::Held || step.touch == before);
    }
}

/// Letting go always lets go: whatever went before, once no finger is on the model nothing is in a hand, nothing is
/// marked, and what was held has been released on the way, exactly once.
#[kani::proof]
fn letting_go_always_lets_go() {
    let before = any_good_touch();
    let last = if kani::any() { TouchEvent::Lifted } else { TouchEvent::Lost };
    let left = if kani::any() { touch_step(before, last) } else { TouchStep { touch: before, act: TouchAct::None, feel: TouchFeel::None } };
    let cleared = touch_step(left.touch, TouchEvent::Cleared);
    // A pointer that is only above the model stays above it. It was never down.
    let is_above = before.stage == TouchStage::Over && left.touch.stage == TouchStage::Over;
    assert!(cleared.touch.stage == if is_above { TouchStage::Over } else { TouchStage::Rest });
    assert!(touch_marks(cleared.touch).mark != TouchMark::Held);
    assert!(is_above || touch_marks(cleared.touch).mark == TouchMark::None);
    let releases = u8::from(matches!(left.act, TouchAct::Release { .. })) + u8::from(matches!(cleared.act, TouchAct::Release { .. }));
    assert!(releases == u8::from(before.stage == TouchStage::Held));
    // The first finger leaving is enough to let go of the part, also while others stay down.
    if before.stage == TouchStage::Held {
        assert!(touch_step(before, last).touch.stage == TouchStage::View);
    }
}

/// A touch is a tap only when it did nothing else: it neither took a part nor turned the view, and no second finger
/// came. So what was felt as a hold never also selects.
#[kani::proof]
fn a_hold_is_never_a_tap() {
    let before = any_good_touch();
    let event = any_event();
    let step = touch_step(before, event);
    assert!((step.act == TouchAct::Tap) == (before.stage == TouchStage::Down && event == TouchEvent::Lifted));
}

/// An end is felt as the part arrives there, once. It is not felt again while the part stays, and never outside a hand.
#[kani::proof]
fn an_end_is_felt_once() {
    let before = any_good_touch();
    let event = any_event();
    let step = touch_step(before, event);
    let arrives = before.stage == TouchStage::Held && !before.is_at_end && matches!(event, TouchEvent::Followed { is_at_end: true, .. });
    assert!((step.feel == TouchFeel::End) == arrives);
    if arrives {
        let has_moved = kani::any();
        assert!(touch_step(step.touch, TouchEvent::Followed { is_at_end: true, has_moved }).feel == TouchFeel::None);
    }
}

/// The hand feels that a value was set only when one was: a joint, without physics, let go somewhere else than it was
/// taken. A pull leaves nothing behind, and a hold that was taken away puts the joint back and says nothing.
#[kani::proof]
fn only_a_new_value_is_felt_as_set() {
    let before = any_good_touch();
    let event = any_event();
    let step = touch_step(before, event);
    let sets = before.stage == TouchStage::Held && !before.physics && before.has_moved && matches!(event, TouchEvent::Lifted | TouchEvent::Cleared);
    assert!((step.feel == TouchFeel::Set) == sets);
    let taken_away = before.stage == TouchStage::Held && event == TouchEvent::Lost;
    assert!((step.act == TouchAct::Release { put_back: true }) == (taken_away && !before.physics));
}

/// Every feel belongs to a step in which the stage or the end changed. Nothing is felt while nothing changes, and no
/// step is felt in two ways, because a step has one feel.
#[kani::proof]
fn nothing_is_felt_while_nothing_changes() {
    let before = any_good_touch();
    let step = touch_step(before, any_event());
    if step.feel != TouchFeel::None {
        assert!(step.touch.stage != before.stage || step.touch.is_at_end != before.is_at_end);
    }
}

/// What is in a hand is marked as held, with its own part. What can be taken answers from the landing, in the same
/// step, and is whole at once where the first move already pulls. Nothing is marked at rest or while the view turns.
#[kani::proof]
fn what_is_held_is_marked() {
    let touch = any_good_touch();
    let marks = touch_marks(touch);
    assert!((marks.mark == TouchMark::Held) == (touch.stage == TouchStage::Held));
    assert!((marks.mark == TouchMark::Answer) == (matches!(touch.stage, TouchStage::Over | TouchStage::Down) && touch.can_move));
    assert!(marks.mark == TouchMark::None || marks.part == touch.part);
    assert!(!marks.is_at_end || (touch.stage == TouchStage::Held && touch.is_at_end));
    assert!(!marks.is_whole || marks.mark == TouchMark::Answer);

    let (part, physics) = (kani::any(), kani::any());
    let landed = touch_step(touch, TouchEvent::Landed { part, can_move: true, physics });
    if matches!(touch.stage, TouchStage::Rest | TouchStage::Over) {
        let answer = touch_marks(landed.touch);
        assert!(answer.mark == TouchMark::Answer && answer.part == part && answer.is_whole == physics);
    }
}

/// With physics on only what is loose can be moved, whatever sliders the model has, because the solver has the joints.
/// Without it only what a joint moves, and nothing where the model may not be changed.
#[kani::proof]
fn only_what_can_move_is_offered() {
    let facts: TouchFacts = kani::any();
    let can = touch_can_move(facts);
    assert!(!facts.physics || can == facts.is_loose);
    assert!(facts.physics || can == (facts.has_joint && !facts.is_locked));
}

/// What can move and lies under the middle of the finger is what it is on. Something that cannot move gives way to
/// something that can, within the finger's width and no further. And a finger is on nothing that it was not given.
#[kani::proof]
fn a_finger_is_as_wide_as_a_finger() {
    let (under, beside): (TouchPick, TouchPick) = kani::any();
    let (off, radius): (u32, u32) = kani::any();
    let pick = touch_pick(under, beside, off, radius);
    let near = touch_near(radius);
    assert!(TOUCH_NEAR_LEAST <= near && near <= TOUCH_NEAR_MOST);
    if under.is_on && under.can_move {
        assert!(pick == under);
    } else if beside.is_on && beside.can_move && off <= near {
        assert!(pick == beside);
    } else {
        assert!(!pick.can_move && pick.is_on == under.is_on && (!pick.is_on || pick.part == under.part));
    }
    assert!(!pick.can_move || pick.is_on);
}

/// The line to the finger is drawn from a length on, and from every longer one.
#[kani::proof]
fn a_line_does_not_flicker() {
    let (shorter, longer): (u32, u32) = kani::any();
    kani::assume(shorter <= longer);
    assert!(!touch_line(shorter) || touch_line(longer));
    assert!(!touch_line(0) && touch_line(TOUCH_LINE_LEAST));
}

/// A pull that trembles near its most is at an end once: between nine tenths and the most the answer is what it was.
/// Above that it is at an end, below it is not, and it stays so for every force on the same side.
#[kani::proof]
fn a_pull_at_its_most_does_not_tremble() {
    let (force, most): (u32, u32) = kani::any();
    let was = kani::any();
    let now = touch_at_most(force, most, was);
    if most == 0 {
        assert!(!now);
        return;
    }
    let (wide, top) = (u64::from(force), u64::from(most));
    assert!(wide * 100 < top * 98 || now);
    assert!(wide * 10 >= top * 9 || !now);
    assert!(!(wide * 10 >= top * 9 && wide * 100 < top * 98) || now == was);
    let other: u32 = kani::any();
    assert!(!(now && other >= force) || touch_at_most(other, most, now));
    assert!(!(!now && other <= force) || !touch_at_most(other, most, now));
}

/// What is no number is no force, and a pull with no number in it is never at an end.
#[kani::proof]
fn what_is_no_number_pulls_nothing() {
    let (force, most): (f32, f32) = kani::any();
    let was = kani::any();
    if !force.is_finite() {
        assert!(touch_force(force) == 0);
    }
    if !force.is_finite() || !most.is_finite() {
        assert!(!touch_at_most(touch_force(force), touch_force(most), was));
    }
    // A force with a number in it counts the same whichever way it points.
    if force.is_finite() {
        assert!(touch_force(force) == touch_force(-force));
    }
}

/// A glow is never brighter than whole. What a finger rests on is whole at the very moment in which the finger has it, and
/// only gets brighter until then. What lights up by itself is over after its time, and stays over.
#[kani::proof]
fn a_glow_comes_and_goes() {
    let (glow, is_calm): (TouchGlow, bool) = kani::any();
    let (since, later): (u32, u32) = kani::any();
    kani::assume(since <= later);
    let (now, then) = (touch_glow(glow, since, is_calm), touch_glow(glow, later, is_calm));
    assert!(now.is_none_or(|bright| bright <= 1_000));
    assert!(now.is_some() || then.is_none());
    match glow {
        TouchGlow::Growing => assert!(now <= then && now.is_some() && (now == Some(1_000)) == (since >= TOUCH_REST)),
        TouchGlow::Whole => assert!(now == Some(1_000)),
        TouchGlow::Passing => assert!(now >= then && now.is_none() == (since >= GLOW_PASSES)),
        TouchGlow::Once => assert!(now.is_none() == (since >= GLOW_ONCE) && (!is_calm || now.is_none() || now == Some(1_000))),
    }
}

/// The rest is taught only where it would have helped, and to nobody who has held a part.
#[kani::proof]
fn the_rest_is_taught_where_it_would_have_helped() {
    let before = any_good_touch();
    let has_held = kani::any();
    let step = touch_step(before, any_event());
    if touch_teaches(step.act, has_held) {
        assert!(!has_held && before.stage == TouchStage::Down && before.can_move && !before.physics);
    }
}

/// The words beside a finger are never under it, never off the view and never under the top row, wherever the finger is and
/// however long they are, as long as they fit into the view at all.
#[kani::proof]
fn the_words_are_seen_beside_the_finger() {
    let size = || {
        let value: i32 = kani::any();
        kani::assume((0..=40_000).contains(&value));
        value
    };
    let (view_width, view_height, top, width, height) = (size(), size(), size(), size(), size());
    let finger = TouchSpot { across: size(), down: size() };
    kani::assume(finger.across <= view_width && finger.down <= view_height);
    kani::assume(width % 2 == 0 && height % 2 == 0);
    kani::assume(width + 2 * CHIP_EDGE <= view_width && top + 2 * (height + CHIP_CLEAR) <= view_height);
    let at = touch_chip(finger, width, height, view_width, view_height, top);
    assert!(at.across - width / 2 >= CHIP_EDGE && at.across + width / 2 <= view_width - CHIP_EDGE);
    assert!(at.down - height / 2 >= top && at.down + height / 2 <= view_height);
    let (across, down) = ((at.across - finger.across).abs(), (at.down - finger.down).abs());
    assert!(across >= width / 2 + CHIP_CLEAR || down >= height / 2 + CHIP_CLEAR);
}

/// A joint that arrives at an end is there at once. One that was taken at its end is there only when the finger asks for
/// more, and nothing is at an end that is not at its limit.
#[kani::proof]
fn a_shut_lid_does_not_knock() {
    let (is_at_limit, has_left, line): (bool, bool, u32) = kani::any();
    let is_at_end = touch_at_end(is_at_limit, has_left, line);
    assert!(!is_at_end || is_at_limit);
    assert!(!(is_at_limit && has_left) || is_at_end);
    assert!(!touch_at_end(is_at_limit, false, 0));
}

/// A pull that somebody asks for in words is no harder than they said and no harder than a finger may pull there, and it is as
/// hard as one of the two. What is no number, or no pull, pulls nothing.
#[kani::proof]
fn nobody_asks_for_more_than_a_finger_may() {
    let (wanted, most): (f64, f64) = (kani::any(), kani::any());
    match touch_asked(wanted, most) {
        Some(given) => assert!(given > 0.0 && given.is_finite() && given <= wanted && given <= most && (given == wanted || given == most)),
        None => assert!(!(wanted > 0.0 && most > 0.0 && (wanted.is_finite() || most.is_finite()))),
    }
}

fn any_mark() -> TouchMark {
    match kani::any::<u8>() % 3 {
        0 => TouchMark::None,
        1 => TouchMark::Answer,
        _ => TouchMark::Held,
    }
}

/// How far a part can go is drawn only for what a finger is on or what is selected, and only for a joint that has a
/// way to go. It is at full strength exactly while the part is in a hand.
#[kani::proof]
fn how_far_is_shown_only_for_what_is_marked() {
    let (mark, is_selected, way): (_, bool, TouchWay) = (any_mark(), kani::any(), kani::any());
    let travel = touch_travel(mark, is_selected, way);
    let shown = travel.track != TouchTrack::None;
    assert!(shown == ((mark != TouchMark::None || is_selected) && way.low < way.high));
    assert!(travel.is_whole == (shown && mark == TouchMark::Held));
    assert!(shown || (travel.back == 0 && travel.on == 0 && travel.was == 0 && !travel.is_at_low && !travel.is_at_high));
    assert!(!shown || (travel.track == TouchTrack::Line) == !way.turns);
    assert!(touch_way_shows(TOUCH_WAY_LEAST) && !touch_way_shows(TOUCH_WAY_LEAST - 1));
}

/// The point that was taken is always on what is drawn, and so is where it was. What is drawn is as long as the
/// joint's way and no longer, wherever the part is said to be.
#[kani::proof]
fn the_part_is_on_its_way() {
    let (mark, is_selected, way): (_, bool, TouchWay) = (any_mark(), kani::any(), kani::any());
    let travel = touch_travel(mark, is_selected, way);
    let (back, on) = (i64::from(travel.back), i64::from(travel.on));
    assert!(-back <= travel.was && travel.was <= on);
    if matches!(travel.track, TouchTrack::Arc | TouchTrack::Line) {
        assert!(back + on == i64::from(way.high) - i64::from(way.low));
        if way.low <= way.now && way.now <= way.high {
            assert!(back == i64::from(way.now) - i64::from(way.low));
        }
        if way.low <= way.was && way.was <= way.high && way.low <= way.now && way.now <= way.high {
            assert!(travel.was == i64::from(way.was) - i64::from(way.now));
        }
    }
}

/// A stop is shown reached exactly when the part can go no further that way, which is when the hand feels an end.
/// What goes all the way round has no stops and is a whole turn.
#[kani::proof]
fn a_stop_on_the_way_is_the_end_that_is_felt() {
    let (mark, is_selected, way): (_, bool, TouchWay) = (any_mark(), kani::any(), kani::any());
    let travel = touch_travel(mark, is_selected, way);
    match travel.track {
        TouchTrack::None => {}
        TouchTrack::Circle => {
            assert!(way.turns && i64::from(way.high) - i64::from(way.low) >= i64::from(TOUCH_TURN));
            assert!(!travel.is_at_low && !travel.is_at_high && travel.back + travel.on == TOUCH_TURN);
        }
        TouchTrack::Arc | TouchTrack::Line => {
            assert!(!way.turns || i64::from(way.high) - i64::from(way.low) < i64::from(TOUCH_TURN));
            assert!(travel.is_at_low == (way.now <= way.low) && travel.is_at_low == (travel.back == 0));
            assert!(travel.is_at_high == (way.now >= way.high) && travel.is_at_high == (travel.on == 0));
            assert!(!(travel.is_at_low && travel.is_at_high));
        }
    }
}
