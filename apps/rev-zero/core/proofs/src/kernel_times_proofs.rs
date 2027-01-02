//! Proofs of `core/src/kernel_times.rs`.

use crate::kernel_times::*;

/// Longer than anybody waits: about twelve days in microseconds.
const LONG: u64 = 1 << 40;

fn any_time() -> StepTime {
    let time = StepTime { asked: kani::any(), made: kani::any(), took: kani::any(), longest: kani::any() };
    kani::assume(time.asked <= LONG && time.made <= time.asked && time.took <= LONG && time.longest <= time.took);
    time
}

fn any_kind() -> StepKind {
    KINDS[kani::any_where(|at: &usize| *at < KINDS.len())]
}

/// Each kind has a row of its own, so no two are added together and none is left out.
#[kani::proof]
fn each_kind_has_its_own_row() {
    let (a, b) = (any_kind(), any_kind());
    assert!(KINDS[place(a)] == a);
    assert!((place(a) == place(b)) == (a == b));
}

/// A step goes to the row of its kind, whole, and the other rows stay as they were.
#[kani::proof]
#[kani::unwind(9)]
fn a_step_is_counted_once() {
    let mut kinds: [StepTime; KINDS.len()] = [any_time(), any_time(), any_time(), any_time(), any_time(), any_time(), any_time(), any_time()];
    let before = kinds;
    let (kind, step) = (any_kind(), any_time());
    put(&mut kinds, kind, step);
    let now = kinds[place(kind)];
    let was = before[place(kind)];
    assert!(now.took == was.took + step.took && now.asked == was.asked + step.asked && now.made == was.made + step.made);
    assert!(now.longest == was.longest.max(step.longest) && now.longest <= now.took && now.made <= now.asked);
    let other = kani::any_where(|at: &usize| *at < KINDS.len() && *at != place(kind));
    assert!(kinds[other] == before[other]);
}

/// It does not matter in which order times are put together. `sum` goes through the rows one after another, so with the proof
/// above it grows by just the step that was put to one of them.
#[kani::proof]
fn the_order_does_not_matter() {
    let (a, b, c) = (any_time(), any_time(), any_time());
    assert!(a.and(b) == b.and(a));
    assert!(a.and(b).and(c) == a.and(b.and(c)));
    assert!(a.and(StepTime::default()) == a);
}

/// All rows are in the sum: whichever one has a step, it is there.
#[kani::proof]
#[kani::unwind(9)]
fn no_row_is_left_out() {
    let mut kinds = [StepTime::default(); KINDS.len()];
    let (kind, step) = (any_kind(), any_time());
    put(&mut kinds, kind, step);
    assert!(sum(&kinds) == step);
}

/// The script, the steps and what was measured come to the whole run, and never to more where the steps fit into it.
#[kani::proof]
fn the_parts_of_a_run_come_to_the_whole() {
    let (run, steps, measured): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
    kani::assume(run <= LONG && steps <= LONG && measured <= LONG);
    let own = script(run, steps, measured);
    assert!(own <= run);
    assert!(steps + measured > run || own + steps + measured == run);
}
