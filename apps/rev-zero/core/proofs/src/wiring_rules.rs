//! The bound of the volts errs only to the careful side where it decides (`protocol/wiring_rules.rs`).
//!
//! Here: the two places where `bounds` and `survives` decide between a number, "not known" and a pass. That the bound
//! itself is right is the theorem of `specs/wiring/Bound.lean`. Not proved here: that `bounds` has an answer for every
//! circuit, and each other rule of wiring. Those are package ELC-W4's.
use crate::protocol::circuit::Stands;
use crate::protocol::wiring_rules::{holds_limit, side, wider};

/// A current that is given is nought or more, and is a number. Ohms are nought or more, or without end where no way of
/// resistors leads to a held metal.
fn given_and_ohms() -> (f64, f64) {
    let (given, ohms): (f64, f64) = (kani::any(), kani::any());
    kani::assume(given >= 0.0 && given.is_finite() && ohms >= 0.0);
    (given, ohms)
}

/// A side of the bound is a number only along a way of resistors, or where nothing is given and something keeps the metal
/// on that side. The number is then what is given times the ohms: never below nought, never without end, and nought where
/// nothing is given.
#[kani::proof]
fn a_side_is_known_only_with_a_way_or_with_nothing_given() {
    let (given, ohms) = given_and_ohms();
    let is_kept: bool = kani::any();
    match side(given, ohms, is_kept) {
        Some(far) => {
            assert!(ohms.is_finite() || (given == 0.0 && is_kept));
            assert!(far >= 0.0 && far.is_finite());
            assert!(given != 0.0 || far == 0.0);
            assert!(!ohms.is_finite() || far == given * ohms);
        }
        None => assert!(given != 0.0 || !is_kept),
    }
    kani::cover!(side(given, ohms, is_kept).is_some_and(|far| far > 0.0));
    kani::cover!(side(given, ohms, is_kept).is_none() && ohms.is_finite());
}

/// No limit passes on a bound that is not known, nor on one beyond it. What is not known is said to be so, and is no
/// failure either.
#[kani::proof]
fn no_limit_passes_what_is_not_known_or_beyond() {
    let limit: f64 = kani::any();
    let got: Option<f64> = if kani::any() { Some(kani::any()) } else { None };
    let is_most: bool = kani::any();
    let stands = holds_limit(limit, got, is_most);
    match got {
        None => assert!(stands == Stands::NotKnown),
        Some(got) => {
            assert!(stands != Stands::NotKnown);
            assert!(stands != Stands::Passed || (is_most && got <= limit) || (!is_most && got >= limit));
            // A number that is none, as nought over nought gives, never passes.
            assert!(!(got.is_nan() || limit.is_nan()) || stands == Stands::Failed);
        }
    }
}

/// What two holds say of one metal is taken together: the wider range has both in it.
#[kani::proof]
fn a_wider_range_holds_both() {
    let (old, new): ([f64; 2], [f64; 2]) = (kani::any(), kani::any());
    kani::assume(old.iter().chain(new.iter()).all(|volts| !volts.is_nan()));
    let both = wider(Some(old), new);
    assert!(both[0] <= old[0] && both[0] <= new[0] && both[1] >= old[1] && both[1] >= new[1]);
    assert!(wider(None, new) == new);
}
