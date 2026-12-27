//! Buying credit: when a purchase goes to Tau, and when Apple may forget it.

/// Where one purchase stands on its way from Apple to Tau.
///
/// Apple keeps a purchase open, and offers it again, until the app finishes it. Tau adds a purchase
/// once however often it arrives, so sending again is safe. Finishing before Tau has added it is not:
/// Apple would forget a purchase that was paid for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PurchaseState {
    /// Open at Apple, and not on its way.
    Open,
    /// Sent to Tau, which has not answered.
    Sending,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PurchaseEvent {
    /// Apple handed it over: just bought, or bought before and still open.
    Offered,
    /// Tau answered, or could not be reached. `added` only when Tau said that its credit is in.
    Answered { added: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PurchaseEffect {
    None,
    Send,
    /// Tell Apple that it was delivered.
    Finish,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct PurchaseStep {
    pub next: PurchaseState,
    pub effect: PurchaseEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn purchase_step(state: PurchaseState, event: PurchaseEvent) -> PurchaseStep {
    let (next, effect) = match (state, event) {
        (PurchaseState::Open, PurchaseEvent::Offered) => (PurchaseState::Sending, PurchaseEffect::Send),
        (PurchaseState::Sending, PurchaseEvent::Answered { added: true }) => (PurchaseState::Open, PurchaseEffect::Finish),
        // Apple still has it and offers it again later.
        (PurchaseState::Sending, PurchaseEvent::Answered { added: false }) => (PurchaseState::Open, PurchaseEffect::None),
        (PurchaseState::Sending, PurchaseEvent::Offered) | (PurchaseState::Open, PurchaseEvent::Answered { .. }) => {
            (state, PurchaseEffect::None)
        }
    };
    PurchaseStep { next, effect }
}
