//! Reading is proved by induction: one byte from any state that holds the invariant leads to another that does, so text of
//! every length is covered.

use crate::protocol::{typed::*, units::ModelUnit};
use crate::units::any_unit;

fn is_sound(r: Reading) -> bool {
    let part = 0 <= r.n && r.n <= MOST_WHOLE && 1 <= r.d && r.d <= MOST_PART;
    let whole = 0 <= r.whole && r.whole <= MOST_WHOLE;
    let shape = match r.phase {
        Phase::Start | Phase::Signed | Phase::Whole | Phase::Gap => r.n == 0 && r.d == 1,
        Phase::Point => r.n == 0 && r.d == 1,
        // A power of ten: without it a step could leave the limits, and the first try at this proof said so.
        Phase::Parts => r.n < r.d && matches!(r.d, 10 | 100 | 1_000 | 10_000 | 100_000 | 1_000_000),
        Phase::Over | Phase::Slash => r.d == 1,
        Phase::Under => r.d <= MOST_UNDER,
        Phase::Done | Phase::Bad | Phase::TooMuch => true,
    };
    whole && part && shape
}

fn any_phase() -> Phase {
    let all = [
        Phase::Start, Phase::Signed, Phase::Whole, Phase::Point, Phase::Parts, Phase::Gap, Phase::Over, Phase::Slash, Phase::Under, Phase::Done,
        Phase::Bad, Phase::TooMuch,
    ];
    let at: usize = kani::any();
    kani::assume(at < all.len());
    all[at]
}

fn any_reading() -> Reading {
    let r = Reading { phase: any_phase(), minus: kani::any(), whole: kani::any(), n: kani::any(), d: kani::any() };
    kani::assume(is_sound(r));
    r
}

/// Text of any length and any bytes leaves a fraction within its limits and never overflows.
#[kani::proof]
fn reading_stays_sound() {
    assert!(is_sound(START));
    assert!(is_sound(read(any_reading(), kani::any())));
}

/// What cannot be read stays so, and a number that has ended takes nothing more in.
#[kani::proof]
fn what_ended_does_not_change() {
    let (before, byte) = (any_reading(), kani::any());
    let after = read(before, byte);
    if matches!(before.phase, Phase::Bad | Phase::TooMuch) {
        assert!(after == before);
    }
    if before.phase == Phase::Done {
        assert!(after.phase == Phase::Bad || after == before);
    }
    // A sign counts only at the start.
    assert!(after.minus == before.minus || before.phase == Phase::Start);
}

/// Every digit means its place: the value is ten times what it was and the digit, or that digit further down.
#[kani::proof]
fn a_digit_adds_its_own_worth() {
    let (before, digit): (Reading, u8) = (any_reading(), kani::any());
    kani::assume(digit <= 9);
    let after = read(before, b'0' + digit);
    let digit = i64::from(digit);
    match (before.phase, after.phase) {
        (Phase::Whole, Phase::Whole) => assert!(after.whole == before.whole * 10 + digit),
        (Phase::Point | Phase::Parts, Phase::Parts) if before.d < MOST_PART => assert!(after.d == before.d * 10 && after.n == before.n * 10 + digit),
        (Phase::Over, Phase::Over) => assert!(after.n == before.n * 10 + digit),
        (Phase::Under, Phase::Under) => assert!(after.d == before.d * 10 + digit),
        _ => {}
    }
}

/// A value of another quantity is never set.
#[kani::proof]
#[kani::stub(crate::protocol::units::times, crate::units::any_times)]
#[kani::stub(crate::protocol::units::shared, crate::units::any_shared)]
fn settling_keeps_the_quantity() {
    let (reading, model, liked) = (any_reading(), any_unit(), any_unit());
    let said: Option<ModelUnit> = if kani::any() { Some(any_unit()) } else { None };
    kani::assume(liked.quantity() == model.quantity());
    kani::assume(said.is_some_and(|said| said.quantity() != model.quantity()));
    assert!(settled(reading, said, model, liked).is_err());
}
