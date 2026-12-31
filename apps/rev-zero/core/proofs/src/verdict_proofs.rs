//! Proofs of `core/examples/physics/verdict.rs`: the check of the examples passes only what was measured and is right.

use crate::verdict::{Event, Tally, Verdict, is_inside, is_paid};

fn any_event() -> Event {
    if kani::any() { Event::Measured { is_inside: kani::any() } } else { Event::Broke }
}

/// A value inside its band is a number, and so is everything that it is held against, for any bits whatever.
#[kani::proof]
fn only_a_number_is_inside_a_band() {
    let (found, expected, band): (f64, f64, f64) = (kani::any(), kani::any(), kani::any());
    if is_inside(found, expected, band) {
        assert!(found.is_finite() && expected.is_finite() && band.is_finite());
        assert!(band >= 0.0);
        assert!((found - expected).abs() <= band);
    }
}

/// And a number that is no further off is let through, so the check does not fail what is right.
#[kani::proof]
fn what_is_no_further_off_is_inside() {
    let (found, expected, band): (f64, f64, f64) = (kani::any(), kani::any(), kani::any());
    kani::assume(found.is_finite() && expected.is_finite() && band.is_finite());
    assert!(is_inside(found, expected, band) == ((found - expected).abs() <= band));
}

/// No run whose energy came from nowhere is let through, for any bits whatever, and one with nothing amiss always is.
#[kani::proof]
fn energy_from_nowhere_is_not_paid() {
    let (unpaid, lost, band): (f64, f64, f64) = (kani::any(), kani::any(), kani::any());
    let paid = is_paid(unpaid, lost, band);
    if paid {
        assert!(unpaid.abs() <= band && lost >= -band);
    }
    if unpaid == 0.0 && lost.is_finite() && lost >= 0.0 && band.is_finite() && band >= 0.0 {
        assert!(paid);
    }
    kani::cover!(paid && lost < 0.0);
}

/// What a tally says of all that happened: by induction, from an example that has not begun, over any number of events.
#[kani::proof]
fn a_tally_forgets_nothing() {
    assert!(Tally::default() == Tally { inside: false, outside: false, broke: false });
    // What really happened before, of which the tally is true.
    let before = Tally { inside: kani::any(), outside: kani::any(), broke: kani::any() };
    let event = any_event();
    let after = before.after(event);
    assert!(after.inside == (before.inside || event == Event::Measured { is_inside: true }));
    assert!(after.outside == (before.outside || event == Event::Measured { is_inside: false }));
    assert!(after.broke == (before.broke || event == Event::Broke));
}

/// An example passes only when something was measured, all of it was inside its band and nothing broke. One that is listed
/// as failing never passes, and the check stops when it broke or has come right.
#[kani::proof]
fn only_what_was_measured_and_is_right_passes() {
    let tally = Tally { inside: kani::any(), outside: kani::any(), broke: kani::any() };
    let is_listed: bool = kani::any();
    let verdict = tally.verdict(is_listed);
    assert!((verdict == Verdict::Passes) == (tally.inside && !tally.outside && !tally.broke && !is_listed));
    assert!((verdict == Verdict::FailsAsListed) == (tally.outside && !tally.broke && is_listed));
    kani::cover!(verdict == Verdict::Passes);
    kani::cover!(verdict == Verdict::FailsAsListed);
    kani::cover!(verdict == Verdict::Fails && is_listed);
}
