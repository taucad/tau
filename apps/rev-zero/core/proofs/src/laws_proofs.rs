//! The laws as the program has them, held against what `specs/physics` proves of them. Whole numbers stand for numbers here,
//! because they add and multiply without rounding. They are small, so that nothing overflows, and there are as many
//! components as a law of the app needs in one: two of slip, or three of a push.

use crate::laws::check::{Facts, Why, alike, among, is_known};
use crate::laws::corner::{Corner, around};
use crate::laws::curve::{Knot, at, rises};
use crate::laws::hand::{at_end, is_joined, spread};
use crate::laws::quantity::Dim;
use crate::laws::rules::*;
use crate::laws::same::unmatched;
use crate::laws::takes::{hand, is_within};

impl Number for i32 {
    const ZERO: Self = 0;
}

/// Numbers from -`most` to `most`.
fn small<const N: usize>(most: i8) -> [i32; N] {
    std::array::from_fn(|_| {
        let number: i8 = kani::any();
        kani::assume(-most <= number && number <= most);
        i32::from(number)
    })
}

fn any_dim() -> Dim {
    Dim { length: kani::any(), mass: kani::any(), time: kani::any(), warmth: kani::any(), current: kani::any(), angle: kani::any() }
}

/// What the efforts do is what the law keeps and what it loses, less what it brings in, and a sound law never loses less than
/// nothing: `law_power` and `law_loses`, of the program itself.
fn pays<const K: usize>(law: Now<'_, i32>, state: State<'_, i32>) {
    kani::assume(law.admits(state));
    let State { r, a, e, .. } = state;
    assert!(dot(e, r) == law.keeps(r, a) + law.loses(r, e) - law.brings(r, e));
    if law.is_sound(r) {
        assert!(law.loses(r, e) >= 0);
        if let Now::Passes(_) = law {
            assert!(law.loses(r, e) == 0);
        }
    }
}

#[kani::proof]
#[kani::unwind(10)]
fn what_responds_pays() {
    let (still, answer) = (small::<2>(2), small::<2>(2));
    let [h, r, a, e] = [small::<2>(2), small(2), small(2), small(2)];
    pays::<2>(Now::Responds { still: &still, answer: &answer }, State { h: &h, r: &r, a: &a, e: &e });
}

#[kani::proof]
#[kani::unwind(4)]
fn what_carries_pays() {
    let [m] = small(7);
    let [h, r, a] = [small::<2>(7), small(7), small(7)];
    let e = small::<2>(49);
    pays::<2>(Now::Carries(m), State { h: &h, r: &r, a: &a, e: &e });
}

#[kani::proof]
#[kani::unwind(4)]
fn what_rubs_pays() {
    let [most] = small(5);
    let [h, r, a, e] = [small::<2>(5), small(5), small(5), small(5)];
    pays::<2>(Now::Rubs(most), State { h: &h, r: &r, a: &a, e: &e });
}

/// One component: the effort is within the most, it is all of the most against a motion, and against one about to begin.
#[kani::proof]
#[kani::unwind(6)]
fn what_rubs_is_against_the_motion() {
    let [most, h, r, a, e] = small::<5>(7);
    kani::assume(most >= 0);
    let rubs = Now::Rubs(most).admits(State { h: &[h], r: &[r], a: &[a], e: &[e] });
    let motion = if r == 0 { a } else { r };
    assert!(rubs == (-most <= e && e <= most && (motion == 0 || e == most * motion.signum())));
}

#[kani::proof]
#[kani::unwind(4)]
fn what_bounds_pays() {
    let [lo, hi] = small(7);
    let (has_lo, has_hi): (bool, bool) = kani::any();
    let [h, r, a, e] = [small::<2>(7), small(7), small(7), small(7)];
    let law = Now::Bounds { lo: has_lo.then_some(lo), hi: has_hi.then_some(hi) };
    pays::<2>(law, State { h: &h, r: &r, a: &a, e: &e });
}

/// A bound holds a thing between its sides, pushes it away from the side that it is at and never pulls it there, and lets
/// it leave without an effort. Held from both sides at one place, it stays and may be pushed either way.
#[kani::proof]
#[kani::unwind(7)]
fn what_bounds_only_pushes() {
    let [lo, hi, h, r, a, e] = small::<6>(7);
    let state = State { h: &[h], r: &[r], a: &[a], e: &[e] };
    let admits = |lo, hi| Now::Bounds { lo, hi }.admits(state);
    if admits(Some(lo), None) {
        assert!(h >= lo && e <= 0 && (h == lo || e == 0) && (h != lo || r >= 0) && ((r <= 0 && (r < 0 || a <= 0)) || e == 0));
    }
    if admits(None, Some(hi)) {
        assert!(h <= hi && e >= 0 && (h == hi || e == 0) && (h != hi || r <= 0));
    }
    assert!(admits(Some(lo), Some(lo)) == (h == lo && r == 0 && a == 0));
    assert!(admits(None, None) == (e == 0));
}

#[kani::proof]
#[kani::unwind(6)]
fn what_passes_pays() {
    let table = small::<4>(5);
    let [h, r, a] = [small::<2>(5), small(5), small(5)];
    let e = small::<2>(50);
    pays::<2>(Now::Passes(&table), State { h: &h, r: &r, a: &a, e: &e });
}

#[kani::proof]
#[kani::unwind(10)]
fn what_comes_from_outside_is_counted() {
    let [h, r, a, e] = [small::<2>(7), small(7), small(7), small(7)];
    let state = State { h: &h, r: &r, a: &a, e: &e };
    let [value, rate, second] = [small::<2>(7), small(7), small(7)];
    if kani::any() {
        pays::<2>(Now::Gives(&value), state);
    } else {
        pays::<2>(Now::Sets { value: &value, rate: &rate, second: &second }, state);
    }
}

/// A part is there from its beginning on and up to its end.
#[kani::proof]
fn a_part_is_there_in_its_time() {
    let [begins, ends, time] = small::<3>(100);
    assert!(is_here(None, None, time));
    assert!(is_here(Some(begins), None, time) == (begins <= time));
    assert!(is_here(Some(begins), Some(ends), time) == (begins <= time && time < ends));
}

/// A stored curve that is said to rise never falls, across its knots as well.
#[kani::proof]
#[kani::unwind(7)]
fn a_curve_that_rises_never_falls() {
    let [start, value, slope, x, y] = small::<5>(2);
    let knots: [Knot<i32>; 2] = std::array::from_fn(|_| {
        let [at, value, one, two] = small::<4>(2);
        Knot { at, value, more: [one, two, 0, 0, 0] }
    });
    let count = crate::any_below(3);
    let knots = &knots[..count];
    kani::assume(rises(start, value, slope, knots) && x <= y);
    assert!(at(start, value, slope, knots, x) <= at(start, value, slope, knots, y));
}

/// A rounded corner is on the one line where it begins and on the other where it ends. Between them it is beyond both, by no
/// more than the bend of half the corner, so it never leaves what two lines that meet there say by more than that.
#[kani::proof]
#[kani::unwind(8)]
fn a_corner_joins_two_lines() {
    let [time, place, before, half, bends, x] = small::<6>(2);
    kani::assume(0 < half && time - half <= x);
    let corner = Corner { time, at: place, before, half, bends };
    let knots = around(corner);
    let curve = |x| at(time - half, knots[0].value, before, &knots, x);
    let one = |x| place + before * (x - time);
    let other = |x| place + corner.after() * (x - time);
    assert!(curve(time - half) == one(time - half) && curve(time + half) == other(time + half));
    if x <= time + half {
        for line in [one(x), other(x)] {
            let beyond = curve(x) - line;
            assert!(if bends < 0 { beyond <= 0 } else { 0 <= beyond });
        }
        let nearer = if x <= time { one(x) } else { other(x) };
        assert!((curve(x) - nearer).abs() <= bends.abs() * half * half);
        // The slope of the piece at `x` goes evenly from the one line's to the other's.
        let slope = |x| knots[0].more[0] + 2 * knots[0].more[1] * (x - knots[0].at);
        assert!(slope(time - half) == before && slope(time + half) == corner.after());
    } else {
        assert!(curve(x) == other(x));
    }
}

/// The powers of a product are the sums, a quotient undoes a product, and an effort times what it acts on is an energy.
#[kani::proof]
fn what_a_product_counts() {
    let (one, other) = (any_dim(), any_dim());
    if let Some(both) = one.times(other) {
        assert!(both.over(other) == Some(one) && other.times(one) == Some(both));
        assert!(both.length == one.length + other.length && both.angle == one.angle + other.angle);
    }
    if let Some(effort) = one.effort() {
        assert!(effort.times(one) == Some(Dim::ENERGY));
    }
    assert!(one.times(Dim::NONE) == Some(one));
}

/// As many parts as are looked at together.
const SOME: usize = 3;

fn any_facts() -> [Facts; SOME] {
    std::array::from_fn(|_| Facts { id: kani::any(), size: kani::any(), has_most: kani::any(), group: kani::any() })
}

/// Where nothing is wrong with any part, every number is one part's, what can let go has a group, and in each group
/// something says when.
#[kani::proof]
#[kani::unwind(5)]
fn what_is_read_is_whole() {
    let all = any_facts();
    if (0..SOME).all(|i| among(&all, i).is_none()) {
        let (i, j) = (crate::any_below(SOME), crate::any_below(SOME));
        assert!(i == j || all[i].id != all[j].id);
        assert!(!all[i].has_most || all[i].group.is_some());
        assert!(all[i].group.is_none() || (0..SOME).any(|k| all[k].group == all[i].group && all[k].has_most));
    }
}

/// And nothing is refused without the reason that is told.
#[kani::proof]
#[kani::unwind(5)]
fn a_refusal_is_true() {
    let all = any_facts();
    let i = crate::any_below(SOME);
    match among(&all, i) {
        Some(Why::Twice) => assert!((0..i).any(|j| all[j].id == all[i].id)),
        Some(Why::Alone) => assert!(all[i].has_most && all[i].group.is_none()),
        Some(Why::Never) => assert!((0..SOME).all(|j| all[j].group != all[i].group || !all[j].has_most)),
        Some(_) => assert!(false),
        None => {}
    }
    let (part, component): (u32, u8) = kani::any();
    assert!(is_known(&all, part, component) == (0..SOME).any(|j| all[j].id == part && (component as usize) < all[j].size));
}

/// What counts the same is found, and what does not is not.
#[kani::proof]
#[kani::unwind(5)]
fn what_stands_together_counts_the_same() {
    let dims: [Dim; SOME] = std::array::from_fn(|_| any_dim());
    let found = alike(dims.into_iter());
    assert!(found.is_some() == (dims[0] == dims[1] && dims[1] == dims[2]));
    assert!(found.is_none_or(|found| found == dims[0]));
}

/// Where nothing is left over, two lists of the same length have the same things as often. So words that a solver is given
/// have every part of the model, and as often.
#[kani::proof]
#[kani::unwind(8)]
fn what_is_matched_is_all_there() {
    let (ours, theirs): ([u8; SOME], [u8; SOME]) = kani::any();
    let what: u8 = kani::any();
    let often = |list: &[u8; SOME]| list.iter().filter(|one| **one == what).count();
    if unmatched(SOME, SOME, |i, j| ours[i] == theirs[j]).is_none() {
        assert!(often(&ours) == often(&theirs));
    } else {
        kani::cover!(often(&ours) == often(&theirs));
    }
}

/// And what is said to be missing is.
#[kani::proof]
#[kani::unwind(8)]
fn what_is_missing_is_told() {
    let (ours, theirs): ([u8; SOME], [u8; SOME]) = kani::any();
    if let Some(at) = unmatched(SOME, SOME, |i, j| ours[i] == theirs[j]) {
        let often = |list: &[u8]| list.iter().filter(|one| **one == ours[at]).count();
        assert!(often(&ours[..=at]) > often(&theirs));
    }
}

/// A solver is given all of a model, unchanged, exactly when it takes every part. Otherwise it is given nothing, and what is
/// named is each part that it does not take and no other: `given_is_all`, `given_iff_taken` and `refusal_names`.
#[kani::proof]
#[kani::unwind(5)]
fn a_model_is_handed_over_whole_or_not_at_all() {
    let takes: [bool; 3] = kani::any();
    let many: usize = kani::any();
    kani::assume(many <= takes.len());
    let model = &takes[..many];
    match hand(model, |is_taken| *is_taken) {
        Ok(given) => {
            assert!(std::ptr::eq(given, model));
            assert!(model.iter().all(|is_taken| *is_taken));
        }
        Err(left) => {
            assert!(!left.is_empty());
            assert!(left.windows(2).all(|two| two[0] < two[1]));
            assert!((0..many).all(|at| left.contains(&at) != model[at]));
            assert!(left.iter().all(|at| *at < many));
        }
    }
}

/// What a part needs is there only when each of it is.
#[kani::proof]
#[kani::unwind(5)]
fn nothing_needed_is_passed_over() {
    let (needed, there): ([u8; 3], [u8; 3]) = (kani::any(), kani::any());
    let (some, few): (usize, usize) = (kani::any(), kani::any());
    kani::assume(some <= 3 && few <= 3);
    let (needed, there) = (&needed[..some], &there[..few]);
    let one: usize = kani::any();
    kani::assume(one < some);
    if is_within(needed, there) {
        assert!((0..few).any(|at| there[at] == needed[one]));
    }
    if (0..some).all(|at| (0..few).any(|other| there[other] == needed[at])) {
        assert!(is_within(needed, there));
    }
}

/// What is found to stand still is the smallest set that has what stood still before and both or none of each pair:
/// `Joined` of `Words.lean`, no less and no more.
#[kani::proof]
#[kani::unwind(6)]
fn what_is_joined_stands_still() {
    const FRAMES: usize = 4;
    let before: [bool; FRAMES] = kani::any();
    let joined: [[usize; 2]; 3] = std::array::from_fn(|_| std::array::from_fn(|_| kani::any_where(|frame| *frame < FRAMES)));
    let mut stands = before;
    spread(&mut stands, &joined);
    let holds = |set: &[bool; FRAMES]| (0..FRAMES).all(|frame| !before[frame] || set[frame]) && (0..3).all(|pair| set[joined[pair][0]] == set[joined[pair][1]]);
    assert!(holds(&stands));
    let other: [bool; FRAMES] = kani::any();
    kani::assume(holds(&other));
    for frame in 0..FRAMES {
        assert!(!stands[frame] || other[frame]);
    }
    kani::cover!(stands[3] && !before[1] && !before[2] && !before[3]);
}

/// Two frames are joined only where each of the six ways is said, whatever else is.
#[kani::proof]
#[kani::unwind(9)]
fn six_ways_join() {
    let ways: [u8; 7] = kani::any();
    let is_said = |way: u8| (0..7).any(|at| ways[at] == way);
    assert!(is_joined(&ways) == (0..6).all(is_said));
    kani::cover!(is_joined(&ways));
}

/// What is at its end or past it is there, what is far from both is not, and what trembles by less than `near` is there once.
#[kani::proof]
fn an_end_is_felt_once() {
    let (value, lo, hi, near): (i64, i64, i64, i64) = kani::any();
    let was: bool = kani::any();
    let far = i64::from(i32::MAX);
    kani::assume([value, lo, hi].into_iter().all(|one| -far <= one && one <= far) && 0 <= near && near <= far);
    if value <= lo || value >= hi {
        assert!(at_end(value, [lo, hi], near, was));
    }
    if value > lo + 4 * near && value < hi - 4 * near {
        assert!(!at_end(value, [lo, hi], near, was));
    }
    if at_end(value, [lo, hi], near, false) {
        let next: i64 = kani::any_where(|next| -far <= *next && *next <= far);
        kani::assume((next - value).abs() <= near);
        assert!(at_end(next, [lo, hi], near, true));
    }
}
