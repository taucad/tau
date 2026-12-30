use crate::analysis::{self as rules, Hunt, Next, Standing};
use crate::any_below;

/// Any place whose numbers leave room for one more grid.
fn any_place() -> [u32; 3] {
    let at: [u32; 3] = kani::any();
    kani::assume(at.iter().all(|v| *v < u32::MAX / 2));
    at
}

/// A place and its number say the same, and no number is as large as `NONE`. For every grid with up to 63 cubes along
/// each edge: a solver of bits cannot divide larger numbers that it does not know.
#[kani::proof]
#[kani::unwind(13)]
fn a_number_is_a_place() {
    let (size, at): ([u32; 3], [u32; 3]) = (kani::any(), kani::any());
    kani::assume((0..3).all(|x| size[x] <= 16 && at[x] < size[x]));
    let number = rules::number(size, at);
    assert!(number < size[0] * size[1] * size[2]);
    assert!(rules::place(size, number) == at);
}

/// A grid that fits has cubes, and fewer than 2^32 nodes. For edges of up to 65,535 cubes; a longer one is refused
/// whenever the nodes of a single layer already are too many, by the same sum.
#[kani::proof]
#[kani::unwind(5)]
fn a_grid_that_fits_can_be_numbered() {
    let cells: [u16; 3] = kani::any();
    if rules::fits(cells.map(u32::from)) {
        assert!(cells.iter().all(|n| *n > 0));
        let nodes = cells.iter().fold(1u64, |all, n| all * (u64::from(*n) + 1));
        assert!(nodes <= u64::from(u32::MAX));
    }
}

/// What a node takes from the coarser grid is the mean of its parents, and their mean place is its own. So a field that
/// grows evenly comes through unchanged, and so does a part that only moves.
#[kani::proof]
#[kani::unwind(9)]
fn parents_lie_evenly_round_a_node() {
    let (at, x) = (any_place(), any_below(3));
    let sum: u64 = rules::parents(at).iter().map(|p| u64::from(p[x])).sum();
    assert!(2 * sum == 8 * u64::from(at[x]));
}

/// Every parent of a cube's corner is a corner of the coarse cube that holds this cube. So where there is a cube, no
/// parent is ever missing from the coarser grid.
#[kani::proof]
#[kani::unwind(9)]
fn no_parent_is_missing() {
    let cube = any_place();
    let step = rules::corner(any_below(8));
    let parent = rules::parents(std::array::from_fn(|x| cube[x] + step[x]))[any_below(8)];
    assert!((0..3).all(|x| parent[x] == cube[x] / 2 || parent[x] == cube[x] / 2 + 1));
}

/// Going down hands each node's rest to exactly those that it takes from on the way up, in the same shares. Without
/// this the correction would not be its own mirror image, and conjugate gradients could go wrong.
#[kani::proof]
#[kani::unwind(13)]
fn down_mirrors_up() {
    let (fine, coarse, slot) = (any_place(), any_place(), any_below(27));
    let parents = rules::parents(fine);
    if rules::child(coarse, slot) == Some(fine) {
        // One part in so many going down, and as many eighths going up.
        assert!(rules::part(slot) as usize * parents.iter().filter(|p| **p == coarse).count() == 8);
        // In one slot only.
        let other = any_below(27);
        assert!(other == slot || rules::child(coarse, other) != Some(fine));
    }
    let parent = parents[any_below(8)];
    let step = |x: usize| (fine[x] + 1 - 2 * parent[x]) as usize;
    assert!((0..3).all(|x| fine[x] + 1 >= 2 * parent[x] && step(x) < 3));
    assert!(rules::child(parent, step(0) + 3 * step(1) + 9 * step(2)) == Some(fine));
}

fn any_standing() -> Standing {
    Standing { left: kani::any(), before: kani::any(), goal: kani::any(), slow: kani::any(), stop: kani::any() }
}

/// An answer is given only when what is left is within the goal, whatever the numbers, also when they are none.
/// Whoever says stop gets no answer.
#[kani::proof]
fn only_a_good_answer_is_given() {
    let now = any_standing();
    match rules::next(now) {
        Next::Done => assert!(!now.stop && now.left <= now.goal),
        Next::Stopped => assert!(now.stop),
        Next::Round(_) | Next::NotSettled => assert!(!now.stop && !(now.left <= now.goal)),
    }
}

/// Every solve ends: a round either halved what was left, or uses up some of the patience, which never comes back.
#[kani::proof]
fn a_solve_ends() {
    let now = any_standing();
    if let Next::Round(slow) = rules::next(now) {
        assert!(now.left.is_finite() && slow <= rules::PATIENCE && slow >= now.slow);
        assert!(slow > now.slow || now.left <= 0.5 * now.before);
    }
}

fn any_hunt() -> Hunt {
    Hunt { wanted: kani::any(), good: kani::any(), rounds: kani::any(), stop: kani::any() }
}

/// Modes come out only when each one that was asked for is good, and never after a stop.
#[kani::proof]
fn only_good_modes_are_given() {
    let now = any_hunt();
    match rules::hunt(now) {
        Next::Done => assert!(!now.stop && now.good >= now.wanted),
        Next::Stopped => assert!(now.stop),
        Next::Round(_) | Next::NotSettled => assert!(!now.stop && now.good < now.wanted),
    }
}

/// Every search ends: it goes on only while there are rounds left, and each round uses one up.
#[kani::proof]
fn a_search_for_modes_ends() {
    let now = any_hunt();
    if let Next::Round(_) = rules::hunt(now) {
        assert!(now.rounds < rules::LONGEST_HUNT);
        let later = Hunt { rounds: rules::LONGEST_HUNT, ..now };
        assert!(!matches!(rules::hunt(later), Next::Round(_)));
    }
}
