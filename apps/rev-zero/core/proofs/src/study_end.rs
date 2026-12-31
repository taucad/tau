use crate::protocol::*;

fn any_met() -> Option<StudyMet> {
    match kani::any::<u8>() % 4 {
        0 => None,
        1 => Some(StudyMet::Yes),
        2 => Some(StudyMet::No),
        _ => Some(StudyMet::TooClose),
    }
}

fn any_side() -> LimitSide {
    if kani::any() { LimitSide::Above } else { LimitSide::Below }
}

/// What was seen of the limits so far, however many they are.
#[derive(Clone, Copy)]
struct Seen {
    any: bool,
    /// One that is not kept.
    broken: bool,
    /// One of which nobody can say.
    unsure: bool,
}

/// Each answer is said exactly when it is true.
fn holds(end: StudyEnd, seen: Seen) -> bool {
    let is_whole = seen.any || !(seen.broken || seen.unsure);
    is_whole
        && match end {
            StudyEnd::NoLimit => !seen.any,
            StudyEnd::Kept => seen.any && !seen.broken && !seen.unsure,
            StudyEnd::Broken => seen.broken,
            StudyEnd::Unknown => seen.unsure && !seen.broken,
        }
}

fn any_end() -> StudyEnd {
    match kani::any::<u8>() % 4 {
        0 => StudyEnd::NoLimit,
        1 => StudyEnd::Kept,
        2 => StudyEnd::Broken,
        _ => StudyEnd::Unknown,
    }
}

/// For any number of limits, in any order: "kept" is said when there is one and all are, and "broken" when one is not.
#[kani::proof]
fn what_is_said_of_all_limits_is_true_of_each() {
    let begins = Seen { any: false, broken: false, unsure: false };
    assert!(holds(StudyEnd::NoLimit, begins));
    let (end, seen) = (any_end(), Seen { any: kani::any(), broken: kani::any(), unsure: kani::any() });
    kani::assume(holds(end, seen));
    let met = any_met();
    let after = Seen {
        any: true,
        broken: seen.broken || met == Some(StudyMet::No),
        unsure: seen.unsure || met.is_none() || met == Some(StudyMet::TooClose),
    };
    assert!(holds(study_end_step(end, met), after));
}

/// The way a wrong "it keeps every limit" could come about: one number whose true value does not keep to its limit. Then it
/// is not said, whatever came before and whatever the true value is, as long as it is within the reach of the number.
/// The limits are put beside it by [`judged`], as for the checks of a project.
#[kani::proof]
#[kani::solver(cadical)]
fn a_limit_that_is_not_kept_is_never_said_to_be() {
    let (least, most, limit, truth): (f64, f64, f64, f64) = (kani::any(), kani::any(), kani::any(), kani::any());
    let side = any_side();
    kani::assume(truth >= least && truth <= most);
    let keeps = if side == LimitSide::Below { truth <= limit } else { truth >= limit };
    let met = judged(&[Some(TestAgainst { reach: Some((least, most)), side, limit })]);
    assert!(keeps || study_end_step(any_end(), Some(met)) != StudyEnd::Kept);
    assert!(!keeps || met != StudyMet::No, "and what is said to be broken is");
}

/// Without knowing between which two numbers the truth is, or with ends that are no numbers, nothing is claimed of it.
#[kani::proof]
#[kani::solver(cadical)]
fn a_number_that_nobody_can_place_leaves_all_open() {
    let reach: Option<(f64, f64)> = if kani::any() { None } else { Some((kani::any(), kani::any())) };
    kani::assume(reach.is_none_or(|(least, most)| !(least <= most)));
    let met = judged(&[Some(TestAgainst { reach, side: any_side(), limit: kani::any() })]);
    assert!(met == StudyMet::TooClose && study_end_step(any_end(), Some(met)) != StudyEnd::Kept);
}

/// A part that gives way is never said to keep what was asked of it, and a limit that nobody gave is never a reason to say
/// that all are kept.
#[kani::proof]
fn a_part_that_gives_way_keeps_nothing() {
    let (end, met) = (any_end(), any_met());
    let Some(met) = met else { return };
    let after = study_end_own(end, met);
    assert!((after == StudyEnd::Kept) == (end == StudyEnd::Kept && met == StudyMet::Yes));
    assert!((after == StudyEnd::Broken) == (end == StudyEnd::Broken || met == StudyMet::No));
    assert!(after == StudyEnd::NoLimit || end != StudyEnd::NoLimit || met == StudyMet::No);
}

/// The engine's word can only make an answer stricter: it never makes a limit kept, and nothing that was judged is turned round.
#[kani::proof]
fn the_engine_is_heard_only_when_it_says_no() {
    let (own, engine) = (any_met(), any_met());
    let Some(own) = own else { return };
    let met = study_heard(own, engine);
    assert!((met == StudyMet::Yes) == (own == StudyMet::Yes));
    assert!(met != StudyMet::No || own == StudyMet::No || engine == Some(StudyMet::No));
    assert!(own == StudyMet::TooClose || met == own);
}

/// The picture is of a field that is there, there is one whenever there is a field, and it is of what is broken if that has
/// one.
#[kani::proof]
fn the_picture_shows_what_has_to_be_mended() {
    let (broken, unsure): (Option<u32>, Option<u32>) = (kani::any(), kani::any());
    let fields: u32 = kani::any();
    let shown = study_shown(broken, unsure, fields);
    assert!(shown.is_some() == (fields > 0));
    assert!(shown.is_none_or(|field| field < fields));
    if let Some(broken) = broken.filter(|field| *field < fields) {
        assert!(shown == Some(broken));
    }
}
