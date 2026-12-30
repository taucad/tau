//! Each harness covers every value of its types unless it says a bound.

use crate::protocol::units::*;

pub(crate) fn any_unit() -> ModelUnit {
    let at: usize = kani::any();
    kani::assume(at < ModelUnit::ALL.len());
    ModelUnit::ALL[at]
}

/// Any answer at all. The two proofs below hold whatever the fractions of two units come to.
pub(crate) fn any_times(_: (i64, i64), _: (i64, i64)) -> Option<(i64, i64)> {
    if kani::any() { Some((kani::any(), kani::any())) } else { None }
}
pub(crate) fn any_shared(_: i64, _: i64) -> i64 {
    let part = kani::any();
    kani::assume(part > 0);
    part
}

/// Nothing is converted into another quantity, whatever the number.
#[kani::proof]
#[kani::stub(crate::protocol::units::times, any_times)]
#[kani::stub(crate::protocol::units::shared, any_shared)]
fn only_the_same_quantity_is_converted() {
    let (from, to) = (any_unit(), any_unit());
    kani::assume(from.quantity() != to.quantity());
    assert!(converted(kani::any(), kani::any(), from, to).is_none());
    assert!(shown(kani::any(), from, to, kani::any()).is_none());
}

/// The nearest whole number is off by a half at most. Bounds here: 12 bits over 6. `specs/units/Nearest.lean` has it for all.
#[kani::proof]
fn nearest_is_nearest() {
    let (n, d): (i16, u8) = (kani::any(), kani::any());
    kani::assume(0 < d && d < 1 << 6 && n.unsigned_abs() < 1 << 12);
    let (n, d) = (i64::from(n), i64::from(d));
    let off = nearest(n, d).unwrap() * d - n;
    assert!(-d < 2 * off && 2 * off <= d);
}

/// Neither fails by itself, for any number and any units.
#[kani::proof]
#[kani::unwind(60)]
fn scaling_never_overflows() {
    let (value, n, d) = (kani::any(), kani::any(), kani::any());
    let _ = scaled(value, (n, d));
}

/// Seeing a value in another unit, and typing just what is seen, shows the same again: it cannot creep, however often.
/// Bounds here: 16 bits of thousandths and 8 bits of ticks, one pair of units each. `specs/units/Nearest.lean` has it for all.
fn no_creeping(model: ModelUnit, liked: ModelUnit, digits: u8) {
    let ticks = i64::from(kani::any::<i16>()) * 1_000 + i64::from(kani::any::<i8>());
    let first = shown(ticks, model, liked, digits).unwrap();
    let back = converted(first.mantissa, tens(digits), liked, model).unwrap();
    assert!(shown(back, model, liked, digits) == Some(first));
}
#[kani::proof]
#[kani::unwind(60)]
fn millimetres_in_millimetres_do_not_creep() {
    no_creeping(ModelUnit::Millimetre, ModelUnit::Millimetre, 2);
}
#[kani::proof]
#[kani::unwind(60)]
fn millimetres_in_inches_do_not_creep() {
    no_creeping(ModelUnit::Millimetre, ModelUnit::Inch, 3);
}

/// Every step of the model's own slider is shown whole when its digits allow it.
/// Bounds: 16 bits of thousandths of a unit.
#[kani::proof]
fn a_step_is_shown_whole() {
    let (step, least) = (i64::from(kani::any::<i16>()) * 1_000, i64::from(kani::any::<i16>()) * 1_000);
    let digits = digits_in_full(step, least);
    assert!(digits <= MOST_DIGITS);
    if step % 100 == 0 && least % 100 == 0 {
        assert!(step % (TICKS / tens(digits)) == 0 && least % (TICKS / tens(digits)) == 0);
    }
}
