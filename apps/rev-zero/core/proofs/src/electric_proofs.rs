use crate::any_below;
use crate::electric::{self as rules, Flows, HALVINGS, Then, Tried};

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

/// What resists less than a conductor conducts too, a number that is none never does, and only a metal does unsaid.
#[kani::proof]
fn what_resists_less_conducts() {
    let (more, less, is_metal): (f64, f64, bool) = (kani::any(), kani::any(), kani::any());
    if rules::conducts(Some(more), is_metal) && less <= more {
        assert!(rules::conducts(Some(less), is_metal));
    }
    assert!(!rules::conducts(Some(f64::NAN), is_metal));
    assert!(rules::conducts(None, is_metal) == is_metal);
}

/// What counts as air never does more than what is noticed, and a number that is none is not noticed.
#[kani::proof]
fn what_passes_more_is_noticed() {
    let (more, less): (f64, f64) = (kani::any(), kani::any());
    if rules::is_noticed(less) && more >= less {
        assert!(rules::is_noticed(more));
    }
    assert!(!rules::is_noticed(f64::NAN) && !rules::is_noticed(1.0));
}

/// A part that is named has its voltage, and “all” puts none on what does not conduct.
#[kani::proof]
fn a_named_part_has_its_voltage() {
    let conducts = kani::any();
    assert!(rules::is_wired(true, conducts));
    assert!(rules::is_wired(false, conducts) == conducts);
}

/// A current is worked out only with a way out, a second place, and something that drives it.
#[kani::proof]
fn a_current_has_a_way_and_a_cause() {
    let (held, fed, is_alike): (usize, usize, bool) = (kani::any(), kani::any(), kani::any());
    let has_way = held >= 1 && (held >= 2 || fed >= 1);
    let is_driven = fed >= 1 || !is_alike;
    assert!((rules::flows(held, fed, is_alike) == Flows::Yes) == (has_way && is_driven));
}

/// A bound is claimed only where Lean proves one: for two places, or for voltages alone.
#[kani::proof]
fn a_bound_is_claimed_only_where_there_is_one() {
    let (held, fed): (usize, usize) = (kani::any(), kani::any());
    let is_volts_alone = fed == 0;
    let is_from_one_to_the_other = held == 1 && fed == 1;
    assert!(rules::is_bounded(held, fed) == (is_volts_alone || is_from_one_to_the_other));
}

/// Turned to a share of what is true, a bound is never lost: it stays a number that is not below nothing, and it is
/// endless whenever all of what came out may be wrong, or nobody knows.
#[kani::proof]
fn a_bound_is_never_lost() {
    let part: f64 = kani::any();
    kani::assume(!(part < 0.0));
    let off = rules::of_true(part);
    assert!(off >= 0.0);
    if !(part < 1.0) {
        assert!(off == f64::INFINITY);
    }
}

/// From the moment that is found on, everything is near the end, and the moment before is not.
#[kani::proof]
#[kani::unwind(10)]
fn what_rests_stays_at_rest() {
    let near: [bool; 8] = kani::any();
    let from = rules::rests_from(near.len(), |at| near[at]);
    assert!(from < near.len());
    let at: usize = kani::any();
    kani::assume(at >= from && at < near.len() - 1);
    assert!(near[at]);
    assert!(from == 0 || !near[from - 1]);
}

/// A circuit is always followed for a time that is more than nothing and ends, and longer than its slowest part takes.
#[kani::proof]
fn waiting_ends() {
    let slowest: f64 = kani::any();
    kani::assume(slowest >= 0.0);
    let long = rules::waits(slowest);
    assert!(long > 0.0 && long <= 1e6);
    assert!(slowest > 1e4 || long >= slowest);
}
