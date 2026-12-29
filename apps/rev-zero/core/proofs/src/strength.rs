use crate::protocol::{STRENGTH_ALL, StrengthLasts, StrengthState, strength_lasts, strength_range, strength_state};

/// A number that is as near as was said lies in the range.
#[kani::proof]
fn the_range_holds_every_number_it_could_be() {
    let (hard, off, truth): (u32, u32, u32) = (kani::any(), kani::any(), kani::any());
    let away = u64::from(hard.abs_diff(truth));
    kani::assume(away * u64::from(STRENGTH_ALL) <= u64::from(hard) * u64::from(off));
    let (least, most) = strength_range(hard, off);
    assert!(least <= u64::from(truth) && u64::from(truth) <= most);
}

/// Whatever the true number is in the range, what is said of it is true.
#[kani::proof]
fn what_is_said_holds_for_every_number_in_the_range() {
    let (least, most, truth): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
    kani::assume(least <= truth && truth <= most);
    let all = u64::from(STRENGTH_ALL);
    match strength_state(least, Some(most)) {
        StrengthState::Under => assert!(truth < all),
        StrengthState::Over => assert!(truth > all),
        StrengthState::TooClose => assert!(least <= all && all <= most),
        StrengthState::Unknown => assert!(false),
    }
}

/// A number that nobody knows the end of never says that a part is under what its material takes. It can only grow, so
/// over stays over.
#[kani::proof]
fn a_number_that_grows_never_says_under() {
    let least: u64 = kani::any();
    let state = strength_state(least, None);
    assert!(state == StrengthState::Unknown || state == StrengthState::Over);
    assert!((state == StrengthState::Over) == (least > u64::from(STRENGTH_ALL)));
}

/// More stress never makes a part look better.
#[kani::proof]
fn harder_is_never_better() {
    let (least, most, more_least, more_most): (u64, u64, u64, u64) =
        (kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(least <= most && least <= more_least && most <= more_most);
    if strength_state(more_least, Some(more_most)) == StrengthState::Under {
        assert!(strength_state(least, Some(most)) == StrengthState::Under);
    }
}

/// The two trials that are named are there and lie on either side of the stress, for up to four trials. A stress
/// outside of what was tried is never read off a line between two.
#[kani::proof]
#[kani::unwind(6)]
fn a_life_is_read_between_the_right_trials() {
    let all: [f64; 4] = kani::any();
    let many: usize = kani::any();
    kani::assume(many <= 4);
    let trials = &all[..many];
    kani::assume(trials.iter().all(|t| *t > 0.0 && t.is_finite()) && trials.windows(2).all(|w| w[0] > w[1]));
    let stress: f64 = kani::any();
    match strength_lasts(stress, trials) {
        StrengthLasts::Unknown => assert!(many == 0),
        StrengthLasts::Fewer => assert!(!(stress <= trials[0])),
        StrengthLasts::AtLeast => assert!(stress <= trials[many - 1]),
        StrengthLasts::After(at) => assert!(at + 1 < many && stress <= trials[at] && stress > trials[at + 1]),
    }
}
