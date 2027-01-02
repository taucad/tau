//! Proofs of `../payer.rs`: LC-I22, LC-I23 and LC-I24.
//!
//! One step from any thread that is `valid`, with any event, so the promises hold over runs of any length. Nothing is
//! bounded: the state has no list in it.

use crate::payer::{Act, Answerer, At, Credit, Event, Guard, Payer, Place, TAKEN, Talk, Trouble, payer, place};
use core::sync::atomic::Ordering::Relaxed;

fn any_valid() -> Talk {
    let talk: Talk = kani::any();
    kani::assume(talk.valid());
    talk
}

#[kani::proof]
fn a_new_thread_is_valid() {
    assert!(Talk::new(kani::any()).valid());
}

fn stays_valid() {
    let (after, _) = any_valid().step(kani::any());
    kani::cover!(
        after.turn.is_some_and(|turn| turn.at == At::Line),
        "a request stands in the line"
    );
    assert!(after.valid());
}

/// The payer and the place of a turn are always those of the model it asks.
#[kani::proof]
fn a_step_keeps_a_thread_valid() {
    stays_valid();
}

fn payer_never_changes() {
    let before = any_valid();
    let event = kani::any();
    let (after, act) = before.step(event);
    if let (Some(old), Some(new)) = (before.turn, after.turn) {
        kani::cover!(old.asks != new.asks, "the model of a turn changes");
        assert!(new.payer == old.payer);
        assert!(place(new.asks.answerer) == place(old.asks.answerer));
    }
    if let (Some(turn), Act::Send(request)) = (before.turn, act) {
        kani::cover!(matches!(event, Event::Side(_)), "a side request goes out");
        assert!(request.payer == turn.payer);
        assert!(payer(request.model.answerer) == turn.payer);
    }
}

/// LC-I22. No step changes the payer of a turn, and each request of it, side requests too, is for a model with that payer.
#[kani::proof]
fn a_turn_has_one_payer() {
    payer_never_changes();
}

/// LC-I22. A turn begins with the payer of the model that the person chose, and no request goes out without a turn.
#[kani::proof]
fn a_turn_takes_its_payer_at_its_start() {
    let before = any_valid();
    let (after, act) = before.step(kani::any());
    if before.turn.is_none() {
        assert!(!matches!(act, Act::Send(_)));
        if let Some(turn) = after.turn {
            kani::cover!(turn.payer == Payer::Nobody, "a turn on the device begins");
            assert!(turn.asks == before.chosen && turn.payer == payer(before.chosen.answerer));
        }
    }
}

fn goes_where_it_is_paid() {
    let (after, act) = any_valid().step(kani::any());
    if let Act::Send(request) = act {
        kani::cover!(request.place == Place::Gateway, "a request goes to Tau");
        kani::cover!(
            matches!(request.place, Place::Computer(_)),
            "a request goes to a computer"
        );
        assert!((request.place == Place::Gateway) == (request.payer == Payer::TauCredit));
        assert!(request.place == place(request.model.answerer));
        match (request.place, request.payer) {
            (Place::Gateway, Payer::TauCredit) | (Place::Device, Payer::Nobody) => {}
            (Place::Vendor(asked), Payer::Person(pays, _)) => assert!(asked == pays),
            (Place::Computer(_), Payer::Person(_, _)) => {}
            _ => panic!("a place that this payer does not pay for"),
        }
    }
    let in_line = act == Act::StandInLine || after.turn.is_some_and(|turn| turn.at == At::Line);
    if in_line || act == Act::WaitForCredit {
        assert!(after.turn.is_some_and(|turn| turn.payer == Payer::TauCredit));
    }
}

/// LC-I23. Tau credit goes only to Tau's gateway, and nothing else goes there, stands in the line or waits for credit.
#[kani::proof]
fn a_request_goes_where_its_payer_pays() {
    goes_where_it_is_paid();
}

/// LC-I23, LC-D20. Whatever the credit says, a request that it does not pay for goes out.
#[kani::proof]
fn no_credit_holds_only_tau() {
    let before = any_valid();
    let credit: Credit = kani::any();
    let (_, act) = before.step(Event::Ask(credit));
    if let Some(turn) = before.turn
        && turn.payer != Payer::TauCredit
        && turn.at != At::Out
    {
        kani::cover!(credit == Credit::Gone, "no credit, and another payer");
        assert!(matches!(act, Act::Send(_)));
    }
}

fn never_falls_back() {
    let before = any_valid();
    let event: Event = kani::any();
    let (after, _) = before.step(event);
    if !matches!(event, Event::Choose(_)) {
        assert!(after.chosen == before.chosen);
    }
    if let Some(turn) = after.turn
        && turn.payer == Payer::TauCredit
    {
        kani::cover!(before.turn.is_none(), "a turn on Tau credit begins");
        match before.turn {
            Some(old) => assert!(old.payer == Payer::TauCredit),
            None => assert!(event == Event::Write && before.chosen.answerer == Answerer::Tau),
        }
    }
}

/// LC-I24. A turn is on Tau credit only if it began so, by the person's words under the person's own choice of a model
/// of Tau's. No other event touches the choice.
#[kani::proof]
fn nothing_falls_back_to_tau() {
    never_falls_back();
}

/// LC-I24. Each kind of trouble, one by one: what goes on keeps its payer, and a turn that ends leaves the choice alone.
#[kani::proof]
fn trouble_never_yields_tau_credit() {
    let before = any_valid();
    let trouble: Trouble = kani::any();
    let (after, act) = before.step(Event::Trouble(trouble));
    kani::cover!(
        trouble == Trouble::Limit && act == Act::EndedBy(Trouble::Limit),
        "a limit ends a turn"
    );
    kani::cover!(
        trouble == Trouble::Away && after.turn.is_some(),
        "a turn goes on while its computer is away"
    );
    assert!(after.chosen == before.chosen && !matches!(act, Act::Send(_)));
    if let Some(turn) = after.turn {
        assert!(
            before
                .turn
                .is_some_and(|old| old.payer == turn.payer && old.asks == turn.asks)
        );
    }
}

/// LC-D19, D805. A new choice with the same payer and place is asked by the next request. Any other waits for the next
/// turn, and then it counts.
#[kani::proof]
fn a_change_counts_when_it_may() {
    let before = any_valid();
    let chosen = before.chosen;
    let (after, _) = before.step(Event::Answer { more: true });
    if let (Some(old), Some(new)) = (before.turn, after.turn)
        && old.at == At::Out
    {
        let same =
            payer(old.asks.answerer) == payer(chosen.answerer) && place(old.asks.answerer) == place(chosen.answerer);
        kani::cover!(same && old.asks != chosen, "another model of the same payer");
        kani::cover!(!same, "another payer or place");
        assert!(new.asks == if same { chosen } else { old.asks });
    }
    let (ended, _) = after.step(Event::Stop);
    let (next, _) = ended.step(Event::Write);
    assert!(next.turn.is_some_and(|turn| turn.asks == chosen));
}

fn take(guard: Guard) {
    TAKEN.store(guard as u8, Relaxed);
}

/// Every change counts from the next request, as D805 alone says. The request then goes where the payer does not pay.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_change_from_next_request() {
    take(Guard::ChangeWaits);
    stays_valid();
}

/// The same, and the payer moves with it.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_change_moves_payer() {
    take(Guard::PayerStays);
    payer_never_changes();
}

/// A title is made by any model that asks, on the turn's name.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_side_request_elsewhere() {
    take(Guard::SideHasPayer);
    goes_where_it_is_paid();
}

/// The turn goes on with Tau when the plan's limit is reached.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_limit_goes_to_tau() {
    take(Guard::LimitEnds);
    never_falls_back();
}

/// The turn ends, but the thread now has a model of Tau's.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_limit_changes_the_choice() {
    take(Guard::ChoiceStays);
    never_falls_back();
}

/// Every turn stands in the credit line.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_every_turn_in_line() {
    take(Guard::LineIsTaus);
    goes_where_it_is_paid();
}
