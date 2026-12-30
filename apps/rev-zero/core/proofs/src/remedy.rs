use crate::protocol::*;

fn any_trouble() -> Trouble {
    let cause = match kani::any::<u8>() {
        0 => TroubleCause::Told,
        1 => TroubleCause::SignedOut,
        2 => TroubleCause::NoCredit,
        3 => TroubleCause::Paused,
        4 => TroubleCause::NoAnswer,
        _ => TroubleCause::NotBuilt,
    };
    Trouble { cause, waits: kani::any(), is_shared: kani::any(), is_cleared: kani::any(), is_coming: kani::any(), has_other: kani::any() }
}

fn offers(remedy: Remedy, step: RemedyStep) -> bool {
    remedy.first == Some(step) || remedy.second == Some(step)
}

/// Whatever is in the way, work that stands still has a button that lets it go on, and nothing else has one.
#[kani::proof]
fn what_stands_still_can_be_resumed() {
    let trouble = any_trouble();
    assert!(offers(remedy(trouble), RemedyStep::Resume) == trouble.waits);
}

/// What is in the way comes first until the person has cleared it, and is not asked for again after that.
#[kani::proof]
fn the_cause_comes_first() {
    let trouble = any_trouble();
    let offer = remedy(trouble);
    let way = match trouble.cause {
        TroubleCause::SignedOut => RemedyStep::SignIn,
        TroubleCause::NoCredit if trouble.is_coming => RemedyStep::CheckCredit,
        TroubleCause::NoCredit => RemedyStep::AddCredit,
        _ => return,
    };
    assert!(offers(offer, way) != trouble.is_cleared);
    assert!(trouble.is_cleared || offer.first == Some(way));
}

/// Nobody is asked to pay while a payment is on its way, or once there is enough.
#[kani::proof]
fn nobody_pays_twice() {
    let trouble = any_trouble();
    if offers(remedy(trouble), RemedyStep::AddCredit) {
        assert!(trouble.cause == TroubleCause::NoCredit && !trouble.is_coming && !trouble.is_cleared);
    }
}

/// A second button never stands alone or says the same as the first.
#[kani::proof]
fn there_is_one_main_button() {
    let offer = remedy(any_trouble());
    assert!(offer.second.is_none() || offer.first.is_some() && offer.first != offer.second);
}

/// Another model is offered only when there is one and something for it to do.
#[kani::proof]
fn another_model_has_something_to_do() {
    let trouble = any_trouble();
    assert!(!offers(remedy(trouble), RemedyStep::OtherModel) || trouble.has_other && trouble.waits);
}

/// What cannot be put away has a button, and agents that stand still are never put away.
#[kani::proof]
fn nobody_is_stuck_with_it() {
    let trouble = any_trouble();
    let offer = remedy(trouble);
    assert!(offer.is_dismissible || offers(offer, RemedyStep::Resume));
    assert!(!(trouble.waits && trouble.is_shared) || !offer.is_dismissible);
}

/// The buttons are in sight, or one tap away in a conversation that exists.
#[kani::proof]
fn the_buttons_are_one_tap_away() {
    let (is_open, has_one): (bool, bool) = (kani::any(), kani::any());
    if trouble_place(is_open, has_one) == TroublePlace::Conversation {
        assert!(has_one && !is_open);
        assert!(trouble_place(true, has_one) == TroublePlace::Here);
    }
}
