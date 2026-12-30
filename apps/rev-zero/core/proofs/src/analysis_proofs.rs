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

/// A cube of a solid that moves as a whole is not strained: its corners differ from the first one by exactly nothing,
/// in single precision too.
#[kani::proof]
#[kani::unwind(25)]
fn a_cube_that_moves_as_a_whole_is_not_strained() {
    let moved: [f32; 3] = kani::any();
    kani::assume(moved.iter().all(|v| v.is_finite()));
    let values: [f32; 24] = std::array::from_fn(|q| moved[q % 3]);
    assert!(rules::from_first::<_, 3, 24>(&values)[any_below(24)] == 0.0);
}

/// The first corner takes what the others leave, along each axis, so a cube never pushes itself along.
#[kani::proof]
#[kani::unwind(25)]
fn a_cube_does_not_push_itself_along() {
    let pushes: [i8; 24] = kani::any();
    let mut pushes = pushes.map(i32::from);
    let before = pushes;
    rules::balance::<_, 3, 24>(&mut pushes);
    let (axis, other) = (any_below(3), 3 + any_below(21));
    assert!((0..8).map(|c| pushes[3 * c + axis]).sum::<i32>() == 0);
    assert!(pushes[other] == before[other]);
}

/// A small turn does not stretch: what a step along one axis moves along another, a step along the other moves back
/// along the first. That is all that strain is made of, because a turn adds up over the axes. And each turn moves
/// something.
#[kani::proof]
#[kani::unwind(5)]
fn a_turn_does_not_stretch() {
    let at: [i16; 3] = kani::any();
    let at = at.map(i32::from);
    let (one, other, turn) = (any_below(3), any_below(3), any_below(3));
    let step = |axis: usize, long: i32| std::array::from_fn::<i32, 3, _>(|x| if x == axis { long } else { 0 });
    let long = at[0];
    assert!(rules::turned(step(one, long), other)[turn] == -rules::turned(step(other, long), one)[turn]);
    assert!(rules::turned(at, one)[turn] == (0..3).map(|x| rules::turned(step(x, at[x]), one)[turn]).sum::<i32>());
    let next = (turn + 1) % 3;
    assert!(rules::turned(step(next, long), (turn + 2) % 3)[turn] == long);
}

/// The pairs of corners are the twelve edges of a cube, each once, so what hangs together is found.
#[kani::proof]
#[kani::unwind(5)]
fn edges_join_corners_side_by_side() {
    let (i, j) = (any_below(12), any_below(12));
    let [a, b] = rules::EDGES[i];
    assert!(b < 8 && a < b && (a ^ b).is_power_of_two());
    assert!(i == j || rules::EDGES[j][0] != a || rules::EDGES[j][1] != b);
}

/// Boxes grow until one holds the whole part.
#[kani::proof]
fn the_next_box_is_larger() {
    let size: u32 = kani::any();
    assert!(size == u32::MAX || rules::larger(size) > size);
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

/// Air never gets through a wall at a node: what stays there hangs together by faces, nothing comes in that was not
/// there, and something stays if anything was there.
#[kani::proof]
#[kani::unwind(9)]
fn what_stays_at_a_node_hangs_together() {
    let holds: [u8; 8] = kani::any();
    let holds = holds.map(u32::from);
    let stays = rules::together(holds);
    assert!((0..8).all(|c| !stays[c] || holds[c] > 0));
    assert!((0..8).any(|c| stays[c]) == holds.iter().any(|h| *h > 0));
    // No way to share them out in two has every face between the two free.
    let side: [bool; 8] = kani::any();
    let is_split = (0..8).any(|c| stays[c] && side[c]) && (0..8).any(|c| stays[c] && !side[c]);
    let touches = (0..8).any(|c| [1, 2, 4].iter().any(|x| stays[c] && stays[c ^ x] && side[c] != side[c ^ x]));
    assert!(!is_split || touches);
}

/// What a grid is said to be off by is never more than its last step changed, and never less than half of that. Half is
/// said only when the step before was three times as large.
#[kani::proof]
fn a_grid_is_off_by_what_its_last_step_says() {
    let (now, before): (f64, f64) = (kani::any(), kani::any());
    kani::assume(now >= 0.0 && now <= 1e6 && before >= 0.0 && before <= 1e6);
    let off = rules::still_off(now, if kani::any() { Some(before) } else { None });
    assert!(off == now || (off == now / 2.0 && before >= 3.0 * now));
}
