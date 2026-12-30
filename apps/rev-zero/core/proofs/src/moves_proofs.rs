//! What is said about how a slider moves a surface follows from the builds that were looked at, whatever they show.

use crate::moves::{ASTRAY, CLOSER, FURTHER, Found, Search, Seen, UNEVEN, Why, agree, counts, turns};

/// The first two looks, as often as they may move closer, and those further out.
const LOOKS: usize = 2 * (CLOSER as usize + 1) + FURTHER as usize;

fn any_seen() -> Seen {
    match kani::any::<u8>() % 4 {
        0 => Seen::Still,
        1 => Seen::Moved,
        2 => Seen::Other,
        _ => Seen::Fails,
    }
}

fn same(seen: Seen) -> bool {
    matches!(seen, Seen::Still | Seen::Moved)
}

/// Every search ends, and what it says is true of every build out to the one that was kept:
/// - a rate rests on two builds of the same step that kept their faces and of which the second went twice as far,
/// - every build from there to the last that was kept has those faces too, so the range is never longer than what was seen,
/// - where nothing is said to move, nothing did in any of them,
/// - and a reason for no rate is what the last builds showed.
///
/// The builds may show anything, and the slider may end anywhere.
#[kani::proof]
#[kani::unwind(12)]
fn what_is_said_was_seen() {
    let mut search = Search::START;
    // What was seen since the step was last made smaller.
    let (mut first, mut second, mut even) = (None, None, false);
    let (mut kept, mut is_broken, mut all_still) = (0_u8, false, true);
    let (mut last, mut ended) = (Seen::Still, false);
    for _ in 0..LOOKS {
        if let Search::Done(_) = search {
            break;
        }
        ended = kani::any();
        if ended {
            search = search.end();
            continue;
        }
        let (seen, is_even) = (any_seen(), kani::any());
        last = seen;
        if search.keeps(seen) {
            assert!(!is_broken);
            kept += 1;
            all_still &= seen == Seen::Still;
        }
        match search {
            Search::First { .. } => {
                (first, second, even, kept, is_broken) = (Some(seen), None, false, 0, false);
                all_still = seen == Seen::Still;
            }
            Search::Second { .. } => (second, even) = (Some(seen), is_even),
            _ => is_broken |= !search.keeps(seen),
        }
        search = search.next(seen, is_even);
    }
    let Search::Done(found) = search else { panic!("the search goes on") };
    match found {
        Found::Rate { closer, still } => {
            assert!(closer <= CLOSER && kept >= 1);
            assert!(even && same(first.unwrap()) && same(second.unwrap()));
            assert!(still == all_still);
        }
        Found::None(Why::Faces) => assert!(last == Seen::Other),
        Found::None(Why::Fails) => assert!(last == Seen::Fails),
        Found::None(Why::Jumps) => assert!(same(last) && !even),
        Found::None(Why::End) => assert!(ended),
        Found::None(Why::Counts | Why::Volume) => panic!("nothing here can tell"),
    }
}

/// A value with a rate on both sides counts nothing, and neither does one between two whole numbers. So no more than one
/// rate is ever taken back.
#[kani::proof]
fn a_count_has_an_edge() {
    let (sides, whole): ([bool; 2], bool) = (kani::any(), kani::any());
    if counts(whole, sides, kani::any(), kani::any()) {
        assert!(whole && sides[0] != sides[1]);
    }
    assert!(!turns(Found::Rate { closer: kani::any(), still: kani::any() }));
}

/// Amounts that are called alike are finite and near one another.
#[kani::proof]
fn what_agrees_is_near() {
    let (a, b, size, least): (f64, f64, f64, f64) = kani::any();
    // A size is a sum of what is never below 0.
    kani::assume(size >= 0.0);
    let share = if kani::any() { UNEVEN } else { ASTRAY };
    if agree(a, b, [size, share], least) {
        assert!(a.is_finite() && b.is_finite());
        assert!((a - b).abs() <= least || (a - b).abs() <= size);
    }
}
