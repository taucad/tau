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

/// Whoever waits, waits for a request that is out and will end. So nobody waits for nothing.
fn somebody_is_out(line: CreditLine) -> bool {
    line.waiting == 0 || line.out > 0
}

/// Only what is out can be refused, judged or over, and only what waits can leave.
fn can_happen(line: CreditLine, event: LineEvent) -> bool {
    match event {
        LineEvent::Asks => true,
        LineEvent::Refused | LineEvent::Judged { .. } | LineEvent::Ended => line.out > 0,
        LineEvent::Left => line.waiting > 0,
    }
}

#[kani::proof]
fn nobody_waits_for_nothing() {
    assert!(somebody_is_out(CreditLine { out: 0, waiting: 0, tries: 0 }));
    let (line, event): (CreditLine, LineEvent) = kani::any();
    kani::assume(somebody_is_out(line) && can_happen(line, event));
    assert!(somebody_is_out(credit_line_step(line, event).next));
}

/// Work stops for want of credit only when no other request is out and Tau's own numbers say that there is too little. So
/// a refusal never ends a request that Tau has taken.
#[kani::proof]
fn a_refusal_ends_nothing_that_is_paid_for() {
    let (line, event): (CreditLine, LineEvent) = kani::any();
    kani::assume(can_happen(line, event));
    if credit_line_step(line, event).effect == LineEffect::Stop {
        assert!(line.out == 1 && event == LineEvent::Judged { returns: false });
    }
}

/// No request is lost or counted twice: each is out, waits, is over or was stopped.
#[kani::proof]
fn every_request_is_in_one_place() {
    let (line, event): (CreditLine, LineEvent) = kani::any();
    // More requests than fit into the numbers cannot be.
    kani::assume(can_happen(line, event) && line.out < u32::MAX / 2 && line.waiting < u32::MAX / 2);
    let LineStep { next, effect } = credit_line_step(line, event);
    let (before, after) = (line.out + line.waiting, next.out + next.waiting);
    match (event, effect) {
        (_, LineEffect::Stop) => assert!(after == 0),
        (LineEvent::Asks, _) => assert!(after == before + 1),
        (LineEvent::Ended | LineEvent::Left, _) => assert!(after == before - 1),
        (LineEvent::Refused | LineEvent::Judged { .. }, _) => assert!(after == before),
    }
    match effect {
        LineEffect::LetGo { count } => assert!(count > 0 && count <= line.waiting && next.waiting == line.waiting - count),
        LineEffect::Wait => assert!(next.waiting == line.waiting + 1),
        LineEffect::Go => assert!(next.waiting == line.waiting && next.out > 0),
        LineEffect::Judge | LineEffect::None | LineEffect::Stop => {}
    }
}

/// While credit is no trouble nothing is held up, and an end always moves the line.
#[kani::proof]
fn the_line_moves() {
    let line: CreditLine = kani::any();
    let asked = credit_line_step(line, LineEvent::Asks);
    assert!((asked.effect == LineEffect::Go) == (line.waiting == 0));
    kani::assume(line.out > 0);
    let ended = credit_line_step(line, LineEvent::Ended);
    assert!(matches!(ended.effect, LineEffect::LetGo { .. }) == (line.waiting > 0));
}

/// Whoever is sent again for credit that is set aside is counted, and a request that ends begins the count anew. So a
/// busy line never takes for too little what others only had before it.
#[kani::proof]
fn tries_are_counted_while_nothing_ends() {
    let (line, event): (CreditLine, LineEvent) = kani::any();
    kani::assume(can_happen(line, event) && line.tries < u32::MAX);
    let LineStep { next, effect } = credit_line_step(line, event);
    let is_again = matches!(event, LineEvent::Judged { .. }) && effect == LineEffect::Go;
    let begins = event == LineEvent::Ended || effect == LineEffect::Stop;
    assert!(next.tries == if begins { 0 } else { line.tries + u32::from(is_again) });
}

/// A request is sent again by itself only when all there is covers it, and not for ever. When it is not, and Tau has said
/// everything, there is too little, or a minute has passed.
#[kani::proof]
fn what_is_set_aside_is_waited_for() {
    let (needs, left, held, tries): (Option<i64>, Option<i64>, Option<i64>, u32) = kani::any();
    match (credit_returns(needs, left, held, tries), needs, left) {
        (Some(pause), Some(needs), Some(left)) => {
            assert!(left >= 0 && i128::from(left) + i128::from(held.unwrap_or(0).max(0)) >= i128::from(needs));
            assert!(tries < 6 && (1..=32).contains(&pause));
        }
        (Some(_), _, _) => assert!(false),
        (None, Some(needs), Some(left)) => {
            let covers = i128::from(left) + i128::from(held.unwrap_or(0).max(0)) >= i128::from(needs);
            assert!(tries >= 6 || left < 0 || !covers);
        }
        (None, _, _) => {}
    }
}
