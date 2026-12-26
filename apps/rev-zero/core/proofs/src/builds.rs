use crate::protocol::*;

fn any_schedule() -> BuildSchedule {
    BuildSchedule {
        wanted: kani::any(),
        building: kani::any(),
        finished: kani::any(),
        shown: kani::any(),
    }
}

fn any_build_event() -> BuildEvent {
    if kani::any() {
        BuildEvent::Changed
    } else {
        BuildEvent::Finished { revision: kani::any(), succeeded: kani::any() }
    }
}

/// Nothing on screen is newer than what finished, nothing builds backwards, and an
/// idle engine means the newest revision was attempted.
fn schedule_holds(s: &BuildSchedule) -> bool {
    s.shown <= s.finished
        && s.finished <= s.wanted
        && match s.building {
            Some(revision) => s.finished < revision && revision <= s.wanted,
            None => s.finished == s.wanted,
        }
}

#[kani::proof]
fn schedule_starts_settled() {
    assert!(schedule_holds(&build_schedule_initial()));
}

#[kani::proof]
fn schedule_invariant_is_inductive() {
    let state = any_schedule();
    // 2^64 edits are out of reach; the counter saturates rather than wraps.
    kani::assume(schedule_holds(&state) && state.wanted < u64::MAX);
    let step = build_schedule_step(state, any_build_event());
    assert!(schedule_holds(&step.next));
}

#[kani::proof]
fn screen_never_goes_back() {
    let state = any_schedule();
    kani::assume(schedule_holds(&state) && state.wanted < u64::MAX);
    let step = build_schedule_step(state, any_build_event());
    assert!(step.next.shown >= state.shown);
    assert!(step.show == (step.next.shown != state.shown));
}

#[kani::proof]
fn one_build_at_a_time_and_always_the_newest() {
    let state = any_schedule();
    kani::assume(schedule_holds(&state) && state.wanted < u64::MAX);
    let event = any_build_event();
    let step = build_schedule_step(state, event);
    if let Some(revision) = step.start {
        assert!(revision == step.next.wanted && step.next.building == Some(revision));
        let ended = matches!(event, BuildEvent::Finished { revision, .. } if state.building == Some(revision));
        assert!(state.building.is_none() || ended);
    }
}

/// With no further edits, two finished builds always settle the screen.
#[kani::proof]
fn edits_settle_in_two_builds() {
    let mut state = any_schedule();
    kani::assume(schedule_holds(&state) && state.wanted < u64::MAX);
    for _ in 0..2 {
        if let Some(revision) = state.building {
            state = build_schedule_step(state, BuildEvent::Finished { revision, succeeded: true }).next;
        }
    }
    assert!(state.building.is_none() && state.finished == state.wanted);
}
