//! Proofs, not tests: each harness covers every state and event of its types.
//!
//! The protocol is included by path, so what is proved is the shipped source and
//! there is no second copy to fall out of date. Each machine is proved by
//! induction: the invariant holds at the start, and one step from *any* state that
//! satisfies it leads to another that does. That covers runs of every length.

#![cfg(kani)]
#![allow(dead_code)]

#[path = "../../src/protocol.rs"]
mod protocol;

use protocol::*;

// ---------------------------------------------------------------- builds ----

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

// --------------------------------------------------------------- sign-in ----

fn any_session() -> SessionState {
    SessionState { epoch: kani::any(), signed_in: kani::any(), refreshing: kani::any() }
}

fn any_outcome() -> RefreshOutcome {
    match kani::any::<u8>() % 3 {
        0 => RefreshOutcome::Renewed,
        1 => RefreshOutcome::Refused,
        _ => RefreshOutcome::Unreachable,
    }
}

fn any_session_event() -> SessionEvent {
    match kani::any::<u8>() % 4 {
        0 => SessionEvent::SignedIn,
        1 => SessionEvent::SignedOut,
        2 => SessionEvent::TokenNeeded,
        _ => SessionEvent::RefreshEnded { epoch: kani::any(), outcome: any_outcome() },
    }
}

#[kani::proof]
fn only_a_signed_in_session_refreshes() {
    let state = any_session();
    kani::assume(state.signed_in || !state.refreshing);
    let step = session_step(state, any_session_event());
    assert!(step.next.signed_in || !step.next.refreshing);
}

/// The same refresh token is never in flight twice.
#[kani::proof]
fn refresh_token_is_never_sent_twice() {
    let state = any_session();
    let step = session_step(state, any_session_event());
    if let SessionEffect::Refresh { epoch } = step.effect {
        assert!(state.signed_in && !state.refreshing && step.next.refreshing && epoch == state.epoch);
    }
}

/// A late answer cannot sign anyone back in, whichever sign-in it came from.
#[kani::proof]
fn signing_out_is_final() {
    let state = any_session();
    let out = session_step(state, SessionEvent::SignedOut).next;
    let late = SessionEvent::RefreshEnded { epoch: kani::any(), outcome: any_outcome() };
    let step = session_step(out, late);
    assert!(!step.next.signed_in && step.effect == SessionEffect::None);
}

/// An answer to an earlier sign-in's refresh never touches the current one.
#[kani::proof]
fn earlier_sign_in_cannot_disturb_this_one() {
    let state = any_session();
    let epoch: u64 = kani::any();
    kani::assume(epoch != state.epoch);
    let step = session_step(state, SessionEvent::RefreshEnded { epoch, outcome: any_outcome() });
    assert!(step.next == state && step.effect == SessionEffect::None);
}

// ------------------------------------------------------------ agent turns ----

/// Every turn ends: the step count rises each time and tools stop at the limit.
#[kani::proof]
fn turns_are_bounded() {
    let state = TurnState { steps: kani::any(), failures: kani::any() };
    let step = turn_step(state, kani::any(), kani::any());
    if step.decision == TurnDecision::RunTools {
        assert!(step.next.steps > state.steps && step.next.steps < MAXIMUM_TURN_STEPS);
        assert!(state.failures < MAXIMUM_FAILURES_IN_A_ROW);
    }
}

#[kani::proof]
fn stop_always_wins() {
    let state = TurnState { steps: kani::any(), failures: kani::any() };
    assert!(turn_step(state, kani::any(), true).decision == TurnDecision::Stopped);
}

#[kani::proof]
fn stale_edits_never_land() {
    let (base, current): (u64, u64) = (kani::any(), kani::any());
    kani::assume(current > base);
    assert!(!edit_is_current(base, current));
}

// ---------------------------------------------------------------- memory ----

#[kani::proof]
fn caches_leave_half_the_memory_free() {
    let available: u64 = kani::any();
    let plan = memory_plan(available);
    // Neither term can overflow: both are at most a quarter of a u64.
    assert!(plan.engine_cache_bytes + plan.gpu_bytes <= available / 2);
}
