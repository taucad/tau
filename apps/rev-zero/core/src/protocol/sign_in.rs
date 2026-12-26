//! Staying signed in, and which answer signs in.

/// Custody of the one rotating refresh token.
///
/// Refresh tokens are single use: sending one twice ends the sign-in at the API.
/// `epoch` counts sign-ins, so an answer that belongs to an earlier one is ignored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SessionState {
    pub epoch: u64,
    pub signed_in: bool,
    pub refreshing: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RefreshOutcome {
    /// New tokens arrived.
    Renewed,
    /// The API said the sign-in is over.
    Refused,
    /// No answer; the same token may be tried again.
    Unreachable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SessionEvent {
    SignedIn,
    SignedOut,
    /// A request needs a fresh access token.
    TokenNeeded,
    RefreshEnded { epoch: u64, outcome: RefreshOutcome },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SessionEffect {
    None,
    /// Send the stored refresh token, labelled with this epoch.
    Refresh { epoch: u64 },
    /// Keep the tokens that just arrived.
    Store,
    /// Delete the stored tokens.
    Erase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SessionStep {
    pub next: SessionState,
    pub effect: SessionEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn session_step(state: SessionState, event: SessionEvent) -> SessionStep {
    let signed_out = SessionState { epoch: state.epoch, signed_in: false, refreshing: false };
    let (next, effect) = match event {
        SessionEvent::SignedIn => (
            SessionState { epoch: state.epoch.saturating_add(1), signed_in: true, refreshing: false },
            SessionEffect::Store,
        ),
        SessionEvent::SignedOut => (signed_out, SessionEffect::Erase),
        SessionEvent::TokenNeeded if state.signed_in && !state.refreshing => (
            SessionState { refreshing: true, ..state },
            SessionEffect::Refresh { epoch: state.epoch },
        ),
        SessionEvent::RefreshEnded { epoch, outcome }
            if epoch == state.epoch && state.signed_in && state.refreshing =>
        {
            match outcome {
                RefreshOutcome::Renewed => (SessionState { refreshing: false, ..state }, SessionEffect::Store),
                RefreshOutcome::Refused => (signed_out, SessionEffect::Erase),
                RefreshOutcome::Unreachable => (SessionState { refreshing: false, ..state }, SessionEffect::None),
            }
        }
        _ => (state, SessionEffect::None),
    };
    SessionStep { next, effect }
}

/// What to do with the address the sign-in page came back with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SignInAnswer {
    /// Exchange its code for tokens.
    Exchange,
    /// It answers some other request. Nothing in it is used, not even its message.
    Foreign,
    /// The page ended without a sign-in.
    Declined,
}

/// `is_ours` means it carries the random state this attempt sent.
#[cfg_attr(not(kani), uniffi::export)]
pub fn sign_in_answer(is_ours: bool, has_code: bool, has_error: bool) -> SignInAnswer {
    match (is_ours, has_code, has_error) {
        (false, _, _) => SignInAnswer::Foreign,
        (true, true, false) => SignInAnswer::Exchange,
        (true, _, _) => SignInAnswer::Declined,
    }
}
