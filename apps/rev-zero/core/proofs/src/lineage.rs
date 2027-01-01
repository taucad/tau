//! Work that goes on inside a session is never overlooked. For four sessions, however they stand to each other, also in a
//! circle; each more repeats the step.

use crate::protocol::*;

const ALL: usize = 4;

fn a_family() -> [Option<usize>; ALL] {
    let starters: [Option<usize>; ALL] = kani::any();
    for starter in starters.iter().flatten() {
        kani::assume(*starter < ALL);
    }
    starters
}

fn a_place() -> usize {
    let place = kani::any();
    kani::assume(place < ALL);
    place
}

/// One that was started stands inside its starter, and inside everything that the starter stands in.
#[kani::proof]
#[kani::unwind(6)]
fn inside_goes_all_the_way_up() {
    let starters = a_family();
    let (inner, outer) = (a_place(), a_place());
    assert!(!is_inside(&starters, inner, inner));
    if let Some(above) = starters[inner] {
        assert!(above == inner || is_inside(&starters, inner, above));
        if is_inside(&starters, above, outer) && inner != outer {
            assert!(is_inside(&starters, inner, outer));
        }
    } else {
        assert!(!is_inside(&starters, inner, outer));
    }
}

/// Where no circle is, each stands one deeper than the one that started it, and nobody is as deep as there are sessions.
#[kani::proof]
#[kani::unwind(6)]
fn each_stands_one_deeper() {
    let starters = a_family();
    for (place, starter) in starters.iter().enumerate() {
        // A starter was there first.
        kani::assume(starter.is_none_or(|starter| starter < place));
    }
    let of = a_place();
    assert!(depth(&starters, of) == starters[of].map_or(0, |above| depth(&starters, above) + 1));
    assert!(depth(&starters, of) < ALL);
}

/// Work that goes on or needs the person is found under a heading at least as pressing, beside whatever failed. And no
/// heading is made up.
#[kani::proof]
#[kani::unwind(6)]
fn work_inside_is_never_overlooked() {
    let starters = a_family();
    let stand: [ThreadStands; ALL] = kani::any();
    let (of, probe) = (a_place(), a_place());
    let found = heading(&starters, &stand, of);
    let pressing = |stands: ThreadStands| matches!(stands, ThreadStands::Open { status: Status::NeedsYou | Status::Working });
    assert!(found >= stand[of]);
    if stand[of] != ThreadStands::Resolved && is_inside(&starters, probe, of) && pressing(stand[probe]) {
        assert!(found >= stand[probe]);
    }
    assert!(found == stand[of] || pressing(found));
    // What went wrong inside is for the one that started it, and nothing inside opens a resolved one.
    assert!(found != (ThreadStands::Open { status: Status::Failed }) || stand[of] == found);
    assert!(stand[of] != ThreadStands::Resolved || found == ThreadStands::Resolved);
}
