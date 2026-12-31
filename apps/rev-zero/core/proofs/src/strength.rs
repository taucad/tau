use crate::protocol::{
    STRENGTH_ALL, STRENGTH_LEAST, StrengthLasts, StrengthSeen, StrengthState, StudyMet, cubes_across,
    strength_again, strength_crushed, strength_first, strength_lasts, strength_met, strength_off, strength_range, strength_state,
    strength_verdict, strength_warm,
};

/// The cubes never get smaller than there is room for, and less than twice as large.
#[kani::proof]
fn a_thin_part_is_whole_cubes_thick() {
    let most: u32 = kani::any();
    match cubes_across(most) {
        None => assert!(most == 0),
        Some(cubes) => {
            assert!(0 < cubes && cubes <= most && most - cubes <= 1);
            assert!(cubes == 1 || cubes % 2 == 0);
            assert!(u64::from(cubes) * 2 > u64::from(most));
        }
    }
}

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

/// A part is called under what its material takes only if nothing speaks against it: no place is crushed, the number has an
/// end, a sharp corner is in a material that bends first and does not part, and the true number is under.
#[kani::proof]
fn under_is_said_only_when_nothing_speaks_against_it() {
    let seen: StrengthSeen = kani::any();
    let truth: u32 = kani::any();
    if strength_verdict(seen) == StrengthState::Under {
        assert!(!seen.is_crushed);
        assert!(!seen.is_corner || (seen.bends_first && !seen.parts));
        let off = seen.off.unwrap();
        let away = u64::from(seen.hard.abs_diff(truth));
        kani::assume(away * u64::from(STRENGTH_ALL) <= u64::from(seen.hard) * u64::from(off));
        assert!(truth < STRENGTH_ALL);
    }
}

/// How far off the number can be is passed on as it was read, or not at all, and "too close" needs it.
#[kani::proof]
fn no_doubt_is_made_up_or_made_smaller() {
    let seen: StrengthSeen = kani::any();
    let off = strength_off(seen);
    assert!(off.is_none() || off == seen.off);
    assert!(off.is_some() || matches!(strength_verdict(seen), StrengthState::Over | StrengthState::Unknown));
}

/// No way to give way is nearer than the one that is named, and one is named whenever the table knows any. What cannot be
/// counted is never passed over.
#[kani::proof]
#[kani::unwind(5)]
fn the_nearest_way_to_give_way_is_named() {
    let reached: [Option<f64>; 3] = kani::any();
    match strength_first(reached) {
        None => assert!(reached.iter().all(Option::is_none)),
        Some((at, hard)) => {
            assert!(reached[at].is_some_and(|own| own == hard || own.is_nan()));
            assert!(reached.iter().flatten().all(|other| *other <= hard || (other.is_nan() && hard == f64::INFINITY)));
        }
    }
}

/// A press that is over what the table has, or cannot be counted, is crushed unless the material bends first.
#[kani::proof]
fn a_press_that_is_too_hard_is_never_passed_over() {
    let (bends_first, breaks, press): (bool, f64, f64) = (kani::any(), kani::any(), kani::any());
    assert!(strength_crushed(bends_first, Some(breaks), press) == (!bends_first && !(press <= breaks)));
    assert!(!strength_crushed(bends_first, None, press));
}

/// Somebody is told that the part takes its load only when it is under what the material takes and the sums are known to
/// be good. That it does not is told whether or not they are.
#[kani::proof]
fn yes_needs_a_bound_and_no_does_not() {
    let seen: StrengthSeen = kani::any();
    let (has_strength, is_bound): (bool, bool) = (kani::any(), kani::any());
    let state = has_strength.then(|| strength_verdict(seen));
    let met = strength_met(state, is_bound);
    assert!((met == StudyMet::Yes) == (is_bound && state == Some(StrengthState::Under)));
    assert!((met == StudyMet::No) == (state == Some(StrengthState::Over)));
}

/// Each solve is asked for a quarter of what the last one was asked for, or less, or for the least there is, and after that
/// for nothing. So 20 are enough from anything up to a whole load.
#[kani::proof]
fn a_study_stops_asking_for_better_sums() {
    let (ask, less): (f64, f64) = (kani::any(), kani::any());
    kani::assume(ask <= 1.0);
    match strength_again(ask, less) {
        None => assert!(!(ask > STRENGTH_LEAST)),
        Some(next) => {
            assert!(next >= STRENGTH_LEAST && next < ask);
            assert!(next == STRENGTH_LEAST || next <= ask * 0.25);
        }
    }
}

/// Nothing is said of the stress in a part that is hotter than its strength is known for, or whose warmth cannot be
/// counted.
#[kani::proof]
fn what_is_too_hot_is_not_judged() {
    let (hottest, keeps, off): (f64, f64, Option<f64>) = (kani::any(), kani::any(), kani::any());
    if strength_warm(hottest, keeps, off).is_some() {
        assert!(hottest <= keeps && off.is_some());
    }
}
