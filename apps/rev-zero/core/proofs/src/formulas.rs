//! Each harness covers every value of its types unless it says a bound. That a formula whose units go together means the
//! same in every unit is proved in `specs/geometry/Quantity.lean`.

use crate::protocol::{formulas::*, units::ModelUnit};
use crate::units::any_unit;

fn any_powers() -> Powers {
    Powers(kani::any())
}

/// A product has the powers of both, in either order, and dividing it by one leaves the other.
#[kani::proof]
#[kani::unwind(7)]
fn dividing_undoes_multiplying() {
    let (a, b) = (any_powers(), any_powers());
    assert!(a.times(b) == b.times(a));
    if let Some(both) = a.times(b) {
        assert!(both.over(b) == Some(a));
        assert!((0..6).all(|at| i16::from(both.0[at]) == i16::from(a.0[at]) + i16::from(b.0[at])));
    }
}

/// The root of a square is what was squared, and an area has the root of a length.
#[kani::proof]
#[kani::unwind(10)]
fn a_root_undoes_a_square() {
    let a = any_powers();
    if let Some(square) = a.raised(2, 1) {
        assert!(Some(square) == a.times(a));
        assert!(square.raised(1, 2) == Some(a));
    }
    assert!(Powers::of(ModelUnit::SquareMillimetre).raised(1, 2) == Some(Powers::of(ModelUnit::Millimetre)));
}

/// The unit that is named for some powers has just these.
#[kani::proof]
#[kani::unwind(60)]
fn a_named_unit_counts_the_same() {
    let powers = any_powers();
    if let Some(unit) = powers.unit() {
        assert!(Powers::of(unit) == powers);
    }
    let unit = any_unit();
    assert!(Powers::of(unit) == Powers::NONE || Powers::of(unit).unit().is_some_and(|found| found.quantity() == unit.quantity()));
}

/// A term `start + slope * x`, with what is said of it. It goes evenly, or not at all.
struct Line {
    start: i32,
    slope: i32,
    follows: Follows,
}

impl Line {
    fn any() -> Self {
        let (start, slope): (i8, i8) = (kani::any(), kani::any());
        kani::assume(-8 <= start && start < 8 && -8 <= slope && slope < 8);
        let follows = if kani::any() { Follows::Evenly } else { Follows::Not };
        kani::assume(slope == 0 || follows == Follows::Evenly);
        Self { start: start.into(), slope: slope.into(), follows }
    }

    fn at(&self, x: i32) -> i32 {
        self.start + self.slope * x
    }
}

/// What is said to go evenly does, and what is said not to follow stays. Bounds: whole numbers of 4 bits.
#[kani::proof]
fn what_goes_evenly_is_a_line() {
    let (a, b) = (Line::any(), Line::any());
    let is_product: bool = kani::any();
    let (said, of): (Follows, fn(i32, i32) -> i32) = if is_product { (a.follows.times(b.follows), |a, b| a * b) } else { (a.follows.plus(b.follows), |a, b| a + b) };
    let x: i32 = kani::any();
    kani::assume(-8 <= x && x < 8);
    let at = |x: i32| of(a.at(x), b.at(x));
    match said {
        Follows::Not => assert!(at(x) == at(0)),
        Follows::Evenly => assert!(at(x) == at(0) + x * (at(1) - at(0))),
        Follows::Otherwise => {}
    }
}

/// On the side of the end that is allowed the rule holds, and past it not. Bounds: whole numbers of 5 bits, so that every
/// number here is told apart from its neighbours by far more than rounding.
#[kani::proof]
#[kani::solver(kissat)]
fn a_rule_ends_where_it_turns() {
    let small = || {
        let value: i8 = kani::any();
        kani::assume(-16 < value && value < 16);
        value
    };
    let (start, slope, x) = (small(), small(), small());
    let is_under: bool = kani::any();
    let gap = i32::from(start) + i32::from(slope) * i32::from(x);
    match end(start.into(), f64::from(start) + f64::from(slope), is_under) {
        Some((is_most, at)) => {
            let is_allowed = if is_most { f64::from(x) <= at } else { f64::from(x) >= at };
            assert!(is_allowed == if is_under { gap <= 0 } else { gap >= 0 });
        }
        None => assert!(slope == 0),
    }
}

/// What is worked out next waits for nothing, and only a circle stops it: from each value there is a way on to another one.
/// Bounds: five values, with any of them following any.
#[kani::proof]
#[kani::unwind(7)]
fn only_a_circle_stops_it() {
    let all: [[bool; 5]; 5] = kani::any();
    let count = crate::any_below(6);
    match ready(count, |one, other| all[one][other]) {
        Some(one) => assert!(one < count && !(0..count).any(|other| all[one][other])),
        None => assert!((0..count).all(|one| (0..count).any(|other| all[one][other]))),
    }
}
