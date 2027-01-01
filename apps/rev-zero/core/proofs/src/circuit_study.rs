//! What is decided when a circuit is worked out at rest: which states are tried, that an answer is one, and what is said
//! of it.
//!
//! The numbers here are small whole ones. They add and multiply without rounding as the fractions do that the app uses, and
//! the functions are the same for both. That the corners are enough, for an island of any size, is
//! `specs/electronics/Corners.lean`.
use crate::laws::rules::{Now, State};
use crate::protocol::circuit::Stands;
use crate::protocol::circuit_study::*;

impl Exact for i32 {
    fn nought() -> Self {
        0
    }
    fn one() -> Self {
        1
    }
    fn plus(&self, other: &Self) -> Self {
        self + other
    }
    fn times(&self, other: &Self) -> Self {
        self * other
    }
    fn minus(&self) -> Self {
        -self
    }
}

fn small() -> i32 {
    within(7)
}

fn within(most: i8) -> i32 {
    let number: i8 = kani::any();
    kani::assume((-most..=most).contains(&number));
    i32::from(number)
}

fn smalls<const N: usize>() -> [i32; N] {
    std::array::from_fn(|_| small())
}

fn any_stands() -> Stands {
    match kani::any::<u8>() % 3 {
        0 => Stands::Passed,
        1 => Stands::Failed,
        _ => Stands::NotKnown,
    }
}

// ---- States

/// Each choice of an end for each range is one corner, for up to as many ranges as are tried, and no two corners make the
/// same choice.
#[kani::proof]
#[kani::unwind(14)]
fn each_corner_comes_once() {
    let ranges: usize = kani::any();
    kani::assume(ranges <= MOST_RANGES);
    let (one, other): (u32, u32) = (kani::any(), kani::any());
    kani::assume(u64::from(one) < states(&[], ranges) && u64::from(other) < states(&[], ranges));
    if (0..ranges).all(|range| is_at_most(one, range) == is_at_most(other, range)) {
        assert!(one == other);
    }
    // And any choice is one of them.
    let wanted: [bool; MOST_RANGES] = kani::any();
    let mut state = 0;
    for range in 0..ranges {
        state |= u32::from(wanted[range]) << range;
    }
    assert!(u64::from(state) < states(&[], ranges));
    assert!((0..ranges).all(|range| is_at_most(state, range) == wanted[range]));
    kani::cover!(ranges == MOST_RANGES && one != other);
}

/// The same with the ways of three things, each a switch or a pin of up to three ways: any choice of a way for each and of
/// an end for each range is one state, and no two states are alike.
#[kani::proof]
#[kani::unwind(6)]
#[kani::solver(minisat)]
fn each_state_comes_once() {
    let ways: [u32; 3] = kani::any();
    let ranges: usize = kani::any();
    kani::assume(ways.iter().all(|ways| (1..=3).contains(ways)) && ranges <= 3);
    let (one, other): (u32, u32) = (kani::any(), kani::any());
    let all = states(&ways, ranges);
    kani::assume(u64::from(one) < all && u64::from(other) < all);
    let is_same = (0..3).all(|which| way(one, ranges, &ways, which) == way(other, ranges, &ways, which));
    if is_same && (0..ranges).all(|range| is_at_most(one, range) == is_at_most(other, range)) {
        assert!(one == other);
    }
    let wanted: [u32; 3] = kani::any();
    let corner: u32 = kani::any();
    kani::assume((0..3).all(|which| wanted[which] < ways[which]) && corner < 1 << ranges);
    let state = (((wanted[2] * ways[1] + wanted[1]) * ways[0] + wanted[0]) << ranges) | corner;
    assert!(u64::from(state) < all);
    assert!((0..3).all(|which| way(state, ranges, &ways, which) == wanted[which]));
    assert!((0..ranges).all(|range| is_at_most(state, range) == is_at_most(corner, range)));
    kani::cover!(all == 216 && one != other);
}

/// Nothing is called whole beyond the limits: twelve ranges, and as many states as a study asks for.
#[kani::proof]
#[kani::unwind(4)]
fn whole_is_within_the_limits() {
    let ways: [u32; 2] = kani::any();
    kani::assume(ways.iter().all(|ways| (1..=15).contains(ways)));
    let (ranges, most): (usize, u64) = (kani::any(), kani::any());
    let is_whole = is_tried_whole(&ways, ranges, most);
    // No count within the limit is lost, and none beyond it is taken for less.
    let is_within = ranges <= MOST_RANGES && (u64::from(ways[0] * ways[1]) << ranges) <= most;
    assert!(is_whole == is_within);
    kani::cover!(is_whole && ranges == MOST_RANGES);
    kani::cover!(!is_whole && ranges <= MOST_RANGES);
}

/// A count that no number holds is beyond every limit that one can hold.
#[kani::proof]
#[kani::unwind(5)]
fn a_count_without_a_number_is_beyond() {
    let most: u64 = kani::any();
    assert!(most == u64::MAX || !is_tried_whole(&[u32::MAX; 3], 0, most));
}

// ---- The answer

/// The answer that is handed out makes every equation hold, whatever the solver found. Here three equations of two terms
/// over two numbers, all of them any.
#[kani::proof]
#[kani::unwind(10)]
fn only_an_answer_is_handed_out() {
    let (times, is, found): ([i32; 6], [i32; 3], [i32; 2]) = (smalls(), smalls(), smalls());
    let rows: [Row<i32>; 3] = std::array::from_fn(|at| Row { terms: vec![(0, times[2 * at]), (1, times[2 * at + 1])], is: is[at] });
    let holds = (0..3).all(|at| times[2 * at] * found[0] + times[2 * at + 1] * found[1] == is[at]);
    assert!(is_answer(&rows, &found) == holds);
    match answered(&rows, |_| Some(found.to_vec())) {
        Some(answer) => assert!(holds && answer.len() == 2 && answer[0] == found[0] && answer[1] == found[1]),
        None => assert!(!holds),
    }
    kani::cover!(holds && found[0] != 0 && found[1] != 0 && times[0] != 0);
    kani::cover!(!holds);
}

/// No answer comes of none, and one that is too short is none.
#[kani::proof]
#[kani::unwind(4)]
fn no_answer_is_made_up() {
    let rows = [Row { terms: vec![(0, small()), (1, small())], is: small() }];
    assert!(answered(&rows, |_| None).is_none());
    assert!(answered(&rows, |_| Some(vec![small()])).is_none());
}

/// What a row says of two rates and two efforts.
fn row_holds(row: &Row<i32>, unknowns: &[i32; 4]) -> bool {
    row.terms.iter().map(|(at, times)| times * unknowns[*at as usize]).sum::<i32>() == row.is
}

/// The equation of each measure is the law of the physical core at rest, `Now::admits`, for a part of two measures of which
/// each is one coordinate less another or a coordinate alone. The first two unknowns are the rates, the last two the efforts.
fn says_the_law(says: Says<i32>, now: Now<'_, i32>, unknowns: [i32; 4], by: [i32; 2]) {
    let [first, second, ..] = unknowns;
    let rates = [first + by[0] * second, by[1] * second];
    let line = Line { measures: vec![vec![(0, 1), (1, by[0])], vec![(1, by[1])]], says };
    let is_law = row_holds(&law(&line, 0, 2), &unknowns) && row_holds(&law(&line, 1, 3), &unknowns);
    // The value of a measure that is set runs with the clock, so at rest nothing is asked of it here.
    let state = State { h: &[0, 0], r: &rates, a: &[0, 0], e: &unknowns[2..] };
    assert!(is_law == now.admits(state));
    kani::cover!(is_law && rates[0] != 0 && rates[1] != 0);
    kani::cover!(!is_law);
}

#[kani::proof]
#[kani::unwind(10)]
fn an_answering_part_says_its_law() {
    let (slope, unknowns, by): (i32, [i32; 4], [i32; 2]) = (within(3), std::array::from_fn(|_| within(3)), std::array::from_fn(|_| within(3)));
    let answer = [slope * (unknowns[0] + by[0] * unknowns[1]), slope * by[1] * unknowns[1]];
    says_the_law(Says::Answers(slope), Now::Responds { still: &[0, 0], answer: &answer }, unknowns, by);
}

#[kani::proof]
#[kani::unwind(10)]
fn a_passing_part_says_its_law() {
    // Of three factors in a row each is small, since the prover has to see that their order does not matter.
    let table: [i32; 4] = std::array::from_fn(|_| within(2));
    says_the_law(Says::Passes(table.to_vec()), Now::Passes(&table), std::array::from_fn(|_| within(2)), std::array::from_fn(|_| within(1)));
}

#[kani::proof]
#[kani::unwind(6)]
fn a_giving_part_says_its_law() {
    let given: [i32; 2] = smalls();
    says_the_law(Says::Gives(given.to_vec()), Now::Gives(&given), smalls(), smalls());
}

#[kani::proof]
#[kani::unwind(10)]
fn a_setting_part_says_its_law() {
    let set: [i32; 2] = smalls();
    says_the_law(Says::Sets(set.to_vec()), Now::Sets { value: &[0, 0], rate: &set, second: &[0, 0] }, smalls(), smalls());
}

/// Whether a row has just these two terms, with these factors.
fn is_sum(row: &Row<i32>, terms: [(u32, i32); 2]) -> bool {
    row.is == 0 && row.terms.len() == 2 && row.terms[0].0 == terms[0].0 && row.terms[0].1 == terms[0].1 && row.terms[1].0 == terms[1].0 && row.terms[1].1 == terms[1].1
}

/// At each coordinate the efforts cancel, each as many times as its measure moves with the coordinate, and each measure's by
/// its own number. Two parts, the second with two measures, at any one of two coordinates.
#[kani::proof]
#[kani::unwind(5)]
fn the_efforts_cancel_at_each_coordinate() {
    let [a, b, c, d] = smalls();
    let lines = [
        Line { measures: vec![vec![(0, a), (1, b)]], says: Says::Answers(0) },
        Line { measures: vec![vec![(1, c)], vec![(0, d)]], says: Says::Answers(0) },
    ];
    if kani::any() {
        assert!(is_sum(&cancels(0, 2, &lines), [(2, a), (4, d)]));
    } else {
        assert!(is_sum(&cancels(1, 2, &lines), [(2, b), (3, c)]));
    }
}

// ---- What may be said

/// The product of two ranges holds each product of a number of the one with a number of the other, and both its ends occur.
#[kani::proof]
#[kani::unwind(5)]
fn a_product_holds_every_product() {
    let (one, other): ([i32; 2], [i32; 2]) = (smalls(), smalls());
    let (x, y) = (small(), small());
    kani::assume(one[0] <= x && x <= one[1] && other[0] <= y && y <= other[1]);
    let [least, most] = product(&one, &other);
    assert!(least <= x * y && x * y <= most);
    let all = [one[0] * other[0], one[0] * other[1], one[1] * other[0], one[1] * other[1]];
    assert!(all.contains(&least) && all.contains(&most));
    kani::cover!(least < 0 && most > 0);
}

/// What passes keeps its limits whatever occurs, and what fails has a state that breaks them.
#[kani::proof]
fn a_range_is_judged_by_what_occurs() {
    let (met, within, least, most): ([i32; 2], [i32; 2], i32, i32) = (smalls(), smalls(), small(), small());
    kani::assume(within[0] <= met[0] && met[0] <= met[1] && met[1] <= within[1]);
    let (has_least, has_most, is_met): (bool, bool, bool) = (kani::any(), kani::any(), kani::any());
    let stands = judge(is_met.then_some(&met), &within, [has_least.then_some(&least), has_most.then_some(&most)]);
    let is_beyond = |number: i32| (has_least && number < least) || (has_most && number > most);
    let x = small();
    kani::assume(within[0] <= x && x <= within[1]);
    match stands {
        Stands::Passed => assert!(!is_beyond(x)),
        Stands::Failed => assert!(is_met && (is_beyond(met[0]) || is_beyond(met[1]))),
        Stands::NotKnown => assert!(is_beyond(within[0]) || is_beyond(within[1])),
    }
    kani::cover!(stands == Stands::NotKnown && is_met);
}

/// A state in which a part pulls its supply below its return, or a diode blocks, is beyond its point or drops volts without a
/// current, is never taken for one that occurs. Every other is.
#[kani::proof]
fn only_what_can_stand_occurs() {
    let (amperes, supply, back, most) = (small(), small(), small(), small());
    assert!(draws_so(&amperes, &supply, &back) != (amperes > 0 && supply < back));
    let has_drop: bool = kani::any();
    let is_wrong = amperes < 0 || amperes > most || (has_drop && amperes == 0);
    assert!(conducts_so(&amperes, &most, has_drop) != is_wrong);
}

/// A power passes only when none that can occur is beyond the limit, and fails only for one that does occur. Between the
/// two it is not known.
#[kani::proof]
fn a_limit_inside_the_range_is_not_judged() {
    let (met, above, limit, real) = (small(), small(), small(), small());
    kani::assume(met <= real && real <= above);
    match judge_power(&met, &above, &limit) {
        Stands::Passed => assert!(real <= limit),
        Stands::Failed => assert!(real > limit),
        Stands::NotKnown => assert!(met <= limit && limit < above),
    }
    kani::cover!(judge_power(&met, &above, &limit) == Stands::NotKnown);
}

fn any_went() -> Went {
    let went = Went {
        is_held: kani::any(),
        is_answered: kani::any(),
        is_covered: kani::any(),
        is_fed: kani::any(),
        tried: kani::any(),
        of: kani::any(),
    };
    kani::assume(went.tried <= went.of);
    went
}

/// A part passes only where every power up to the greatest, in all air up to the warmest, keeps it within its limit, and fails only
/// where the coolest air does not help.
#[kani::proof]
fn no_part_passes_that_could_get_too_warm() {
    let (met, above, watts, per_watt) = (small(), small(), small(), small());
    let (cool, warm, air, limit) = (small(), small(), small(), small());
    kani::assume(0 <= met && met <= watts && watts <= above && per_watt >= 0 && cool <= air && air <= warm);
    match judge_power(&warmed(&met, &per_watt, &cool), &warmed(&above, &per_watt, &warm), &limit) {
        Stands::Passed => assert!(warmed(&watts, &per_watt, &air) <= limit),
        Stands::Failed => assert!(warmed(&watts, &per_watt, &air) > limit),
        Stands::NotKnown => {}
    }
    kani::cover!(judge_power(&warmed(&met, &per_watt, &cool), &warmed(&above, &per_watt, &warm), &limit) == Stands::NotKnown);
}

/// Nothing passes but on its own numbers, with something that holds it, with every state tried and answered, and with each
/// regulator that it stands on fed (ELC-I19). What is not clear is never called failed.
#[kani::proof]
fn nothing_passes_on_what_is_missing() {
    let (own, went) = (any_stands(), any_went());
    let stands = stands(own, went);
    let is_whole = went.is_answered && went.is_covered && went.tried == went.of;
    if stands == Stands::Passed {
        assert!(own == Stands::Passed && went.is_held && went.is_fed && is_whole);
    }
    if went.is_held && !went.is_fed {
        assert!(stands == Stands::NotKnown);
    }
    if !went.is_held {
        assert!(stands == Stands::Failed);
    }
    if stands == Stands::Failed && went.is_held {
        assert!(own == Stands::Failed && went.is_fed && is_whole);
    }
    kani::cover!(stands == Stands::Passed);
    kani::cover!(stands == Stands::NotKnown && own == Stands::Passed);
}

/// "In every state" is said only of a whole count in which each state has its answer and the ranges cover what lies between
/// them. The assumed numbers are always said, and as many as there are (ELC-I8).
#[kani::proof]
fn every_state_is_said_only_of_all() {
    let (went, assumed): (Went, u32) = (any_went(), kani::any());
    let said = beside(went, assumed);
    assert!(said.assumed == assumed);
    match said.speaks {
        Speaks::EveryState(count) => {
            assert!(count == went.of && went.tried == went.of);
            assert!(went.is_held && went.is_answered && went.is_covered && went.is_fed);
        }
        Speaks::States { tried, of } => assert!(tried == went.tried && of == went.of),
        Speaks::OfNone => assert!(!went.is_held || !went.is_answered),
    }
    // What passes speaks of every state.
    if stands(any_stands(), went) == Stands::Passed {
        assert!(matches!(said.speaks, Speaks::EveryState(_)));
    }
    kani::cover!(matches!(said.speaks, Speaks::EveryState(_)));
    kani::cover!(matches!(said.speaks, Speaks::States { .. }));
}
