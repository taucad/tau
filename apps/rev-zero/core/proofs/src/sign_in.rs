use crate::protocol::*;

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

/// A code is spent only when it answers this attempt and nothing went wrong, and a stranger's
/// answer is never shown as the page's own.
#[kani::proof]
fn only_our_own_answer_signs_in() {
    let (is_ours, has_code, has_error) = (kani::any(), kani::any(), kani::any());
    let answer = sign_in_answer(is_ours, has_code, has_error);
    assert!((answer == SignInAnswer::Exchange) == (is_ours && has_code && !has_error));
    assert!((answer == SignInAnswer::Foreign) == !is_ours);
}
