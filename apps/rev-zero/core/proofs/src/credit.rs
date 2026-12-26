use crate::protocol::*;

fn any_purchase() -> PurchaseState {
    if kani::any() { PurchaseState::Open } else { PurchaseState::Sending }
}

fn any_purchase_event() -> PurchaseEvent {
    if kani::any() { PurchaseEvent::Offered } else { PurchaseEvent::Answered { added: kani::any() } }
}

/// Apple is told to forget a purchase only on Tau's word that its credit is in.
#[kani::proof]
fn a_purchase_is_finished_only_when_its_credit_is_in() {
    let (state, event) = (any_purchase(), any_purchase_event());
    let finishes = purchase_step(state, event).effect == PurchaseEffect::Finish;
    assert!(finishes == (state == PurchaseState::Sending && event == PurchaseEvent::Answered { added: true }));
}

/// One purchase is never on its way twice at once.
#[kani::proof]
fn a_purchase_is_sent_once_at_a_time() {
    let state = any_purchase();
    let step = purchase_step(state, any_purchase_event());
    if step.effect == PurchaseEffect::Send {
        assert!(state == PurchaseState::Open && step.next == PurchaseState::Sending);
    }
    if step.next == PurchaseState::Sending {
        assert!(state == PurchaseState::Sending || step.effect == PurchaseEffect::Send);
    }
}

/// Whatever Tau answers, a purchase that was not added goes out again the next time Apple offers it.
#[kani::proof]
fn a_purchase_is_never_stuck() {
    let failed = purchase_step(PurchaseState::Sending, PurchaseEvent::Answered { added: false });
    assert!(failed.effect == PurchaseEffect::None);
    let answered = purchase_step(PurchaseState::Sending, PurchaseEvent::Answered { added: kani::any() }).next;
    assert!(purchase_step(answered, PurchaseEvent::Offered).effect == PurchaseEffect::Send);
}
