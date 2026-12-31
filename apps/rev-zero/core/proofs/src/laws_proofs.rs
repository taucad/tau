//! The laws as the program has them, held against what `specs/physics` proves of them. Whole numbers stand for numbers here,
//! because they add and multiply without rounding. They are small, so that nothing overflows, and there are as many
//! components as a law of the app needs in one: two of slip, or three of a push.

use crate::laws::check::{Facts, Why, alike, among, is_known};
use crate::laws::curve::{Knot, at, rises};
use crate::laws::quantity::Dim;
use crate::laws::rules::*;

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
#[kani::unwind(6)]
fn a_curve_that_rises_never_falls() {
    let [start, value, slope, x, y] = small::<5>(2);
    let knots: [Knot<i32>; 2] = std::array::from_fn(|_| {
        let [at, value, one, two] = small::<4>(2);
        Knot { at, value, more: [one, two, 0, 0] }
    });
    let count = crate::any_below(3);
    let knots = &knots[..count];
    kani::assume(rises(start, value, slope, knots) && x <= y);
    assert!(at(start, value, slope, knots, x) <= at(start, value, slope, knots, y));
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
