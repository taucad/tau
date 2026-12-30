//! Each harness covers every value of its types unless it says a bound.

use crate::protocol::{steps::*, units::*};
use crate::units::any_unit;

/// A slider never leaves its ends, for every number there is.
#[kani::proof]
fn a_slider_stays_between_its_ends() {
    let ends = Ends { least: kani::any(), most: kani::any() };
    match snapped(kani::any(), ends, kani::any()) {
        Some(value) => assert!(ends.least <= value && value <= ends.most),
        None => assert!(ends.least > ends.most),
    }
}

/// It rests on a step or on the most, no other step is nearer, and it does not move again. Bounds: 10 bits of room, 6 of step.
#[kani::proof]
#[kani::solver(kissat)]
fn a_slider_rests_on_the_nearest_step() {
    let (least, room, value, step): (i8, u16, i16, u8) = (kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(0 < step && step < 1 << 6 && room < 1 << 10);
    let (least, step) = (i64::from(least), i64::from(step));
    let ends = Ends { least, most: least + i64::from(room) };
    let value = i64::from(value);
    let at = snapped(value, ends, step).unwrap();
    assert!((at - least) % step == 0 || at == ends.most);
    let held = value.clamp(ends.least, ends.most);
    let off = (at - held).abs();
    assert!(2 * off <= step);
    assert!(off <= (ends.most - held) && off <= (held - ends.least));
    assert!(snapped(at, ends, step) == Some(at));
}

/// An end that goes by another value only takes room away, and holds from then on, however many come after it.
#[kani::proof]
fn an_end_only_takes_room_away() {
    let own = Ends { least: kani::any(), most: kani::any() };
    let (is_most, at): (bool, i64) = (kani::any(), kani::any());
    match tightened(own, is_most, at) {
        Some(ends) => {
            assert!(own.least <= ends.least && ends.least <= ends.most && ends.most <= own.most);
            assert!(if is_most { ends.most <= at } else { ends.least >= at });
        }
        None => assert!(own.least > own.most || if is_most { at < own.least } else { at > own.most }),
    }
}

/// Working one out never fails by itself.
#[kani::proof]
fn an_end_is_always_a_number() {
    let _ = Bound { is_most: kani::any(), times: kani::any(), plus: kani::any(), other: kani::any() }.at();
}

/// A slider without ends of its own has room, holds the value the model was written with, and a step above nothing.
#[kani::proof]
#[kani::unwind(50)]
fn usual_ends_hold_the_written_value() {
    let unit = if kani::any() { Some(any_unit()) } else { None };
    let written = i64::from(kani::any::<i32>()) * 1_000;
    // “-3 teeth” is nothing a model has.
    kani::assume(unit.is_none_or(|unit| unit.quantity() != Quantity::Count) || written >= 0);
    let ends = ends_in(unit, written);
    assert!(ends.least <= written && written <= ends.most && ends.least < ends.most);
    if matches!(unit, Some(ModelUnit::Degree | ModelUnit::Piece)) {
        assert!(step_in(unit, None, ends) == TICKS);
    }
}

/// A rule's end is kept, for every number there is: the slider never goes past what the rule allows, nor past its own ends.
#[kani::proof]
fn a_rule_is_never_passed() {
    let own = Ends { least: kani::any(), most: kani::any() };
    let (is_most, at): (bool, i64) = (kani::any(), kani::any());
    match inward(own, kani::any(), is_most, at) {
        Some(ends) => {
            assert!(own.least <= ends.least && ends.least <= ends.most && ends.most <= own.most);
            assert!(if is_most { ends.most <= at } else { ends.least >= at });
        }
        None => assert!(own.least > own.most || if is_most { at < own.least } else { at > own.most }),
    }
}

/// And it takes no step away that the rule allows. Bounds: 8 bits of room, 5 of step.
#[kani::proof]
fn a_rule_takes_no_more_than_it_must() {
    let (room, step, at, k): (u8, u8, i16, u8) = (kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(0 < step && step < 1 << 5);
    let (own, step, at) = (Ends { least: 0, most: i64::from(room) }, i64::from(step), i64::from(at));
    let place = i64::from(k) * step;
    let is_most: bool = kani::any();
    kani::assume(place <= own.most && if is_most { place <= at } else { place >= at });
    let ends = inward(own, step, is_most, at).unwrap();
    assert!(ends.least <= place && place <= ends.most);
}
