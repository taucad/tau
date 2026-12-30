use crate::any_below;
use crate::electric::{self as rules, HALVINGS, Then, Tried};

/// A step is kept only when it was good enough, whatever the numbers, also when they are none.
#[kani::proof]
fn only_a_good_step_is_kept() {
    let tried = Tried { off: kani::any(), halved: kani::any() };
    match rules::then(tried) {
        Then::Longer | Then::Same => assert!(tried.off <= 1.0),
        Then::Halve(_) | Then::GiveUp => assert!(!(tried.off <= 1.0)),
    }
}

/// A step is not halved for ever: each halving counts one up, and at the last it gives up.
#[kani::proof]
fn halving_ends() {
    let tried = Tried { off: kani::any(), halved: kani::any() };
    match rules::then(tried) {
        Then::Halve(many) => assert!(many == tried.halved + 1 && many <= HALVINGS),
        Then::GiveUp => assert!(tried.halved >= HALVINGS),
        Then::Longer | Then::Same => {}
    }
}

/// Two conductors in one cube are refused whenever nothing that counts is between them, and a gap that is there is not.
#[kani::proof]
fn what_touches_is_refused() {
    let share: [f32; 3] = kani::any();
    kani::assume(share.iter().all(|s| (0.0..=1.0).contains(s)));
    let touch = rules::touch(share[0], share[1], share[2]);
    assert!(touch == rules::touch(share[1], share[0], share[2]));
    if share[0] > 0.0 && share[1] > 0.0 {
        assert!(touch == (share[2] < rules::APART));
    } else {
        assert!(!touch);
    }
}

/// After a wire, its two ends belong together, whatever belonged together before still does, and nothing else does that
/// was not joined by it. For any grouping of six points, and so for any wire after any others.
#[kani::proof]
#[kani::unwind(7)]
fn a_wire_joins_its_ends_and_no_others() {
    const MANY: usize = 6;
    let before: [usize; MANY] = kani::any();
    let (one, other, p, q) = (any_below(MANY), any_below(MANY), any_below(MANY), any_below(MANY));
    let mut after = before;
    rules::wire(&mut after, one, other);
    let is = |a: usize, b: usize| before[a] == before[b];
    let joined = is(p, q) || (is(p, one) && is(q, other)) || (is(p, other) && is(q, one));
    assert!(after[one] == after[other]);
    assert!((after[p] == after[q]) == joined);
}
