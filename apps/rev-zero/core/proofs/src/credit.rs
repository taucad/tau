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

fn any_news() -> CreditNews {
    CreditNews { needs: kani::any(), left: kani::any(), was_added: kani::any(), is_paid: kani::any(), is_asked: kani::any() }
}

/// "You can go on" is said only when Tau's number covers what was refused, or, where the refusal gave none, when there is
/// something and a purchase was added.
#[kani::proof]
fn enough_is_never_said_too_early() {
    let news = any_news();
    if top_up(news) == TopUp::Enough {
        match (news.left, news.needs) {
            (Some(left), Some(needs)) => assert!(left > 0 && left >= needs),
            (Some(left), None) => assert!(left > 0 && news.was_added),
            (None, _) => assert!(false),
        }
    }
}

/// Enough credit is seen wherever it came from, whatever else is under way.
#[kani::proof]
fn enough_is_always_seen() {
    let news = any_news();
    if let (Some(left), Some(needs)) = (news.left, news.needs) {
        if left > 0 && left >= needs {
            assert!(top_up(news) == TopUp::Enough);
        }
    }
}

/// Money that was taken is always spoken of, until there is enough, and never when none was taken.
#[kani::proof]
fn a_payment_is_never_passed_over() {
    let news = any_news();
    let state = top_up(news);
    assert!(!news.is_paid || state == TopUp::Coming || state == TopUp::Enough);
    assert!(!news.was_added || state != TopUp::Missing && state != TopUp::Asked);
    assert!(state != TopUp::Coming || news.is_paid || news.was_added);
    assert!(state != TopUp::Short || news.was_added);
}

/// Tau is asked at most every two seconds, less and less often, at least once a minute, and not for ever.
#[kani::proof]
fn looking_for_credit_slows_down_and_ends() {
    let (looks, is_coming): (u32, bool) = (kani::any(), kani::any());
    let next = next_credit_look(looks, is_coming);
    assert!(next.is_some() == (looks < 40));
    if let Some(pause) = next {
        assert!((2..=60).contains(&pause));
        if let Some(later) = next_credit_look(looks + 1, is_coming) {
            assert!(later >= pause);
        }
    }
}
