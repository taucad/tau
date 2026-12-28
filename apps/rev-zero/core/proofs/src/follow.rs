use crate::protocol::*;

fn any_end() -> RequestEnd {
    match kani::any::<u8>() % 4 {
        0 => RequestEnd::Answered,
        1 => RequestEnd::Stopped,
        2 => RequestEnd::Failed,
        _ => RequestEnd::Left,
    }
}

fn any_event() -> FollowEvent {
    match kani::any::<u8>() % 5 {
        0 => FollowEvent::Sent,
        1 => FollowEvent::Asking { can_join: kani::any() },
        2 => FollowEvent::TakenBack,
        3 => FollowEvent::Hurried { can_join: kani::any() },
        _ => FollowEvent::Ended { how: any_end() },
    }
}

/// Nobody waits for an assistant that is not at work. This holds at the start, and every step keeps it.
fn is_sound(state: FollowState) -> bool {
    state.is_working || state.waiting == 0
}

fn any_sound() -> FollowState {
    let state = FollowState { is_working: kani::any(), waiting: kani::any() };
    // Nobody types four thousand million messages.
    kani::assume(is_sound(state) && state.waiting < u32::MAX);
    state
}

#[kani::proof]
fn nobody_waits_for_nothing() {
    assert!(is_sound(FollowState { is_working: false, waiting: 0 }));
    assert!(is_sound(follow_step(any_sound(), any_event()).next));
}

/// Every message is in exactly one place: it still waits, or the effect says where it went.
#[kani::proof]
fn no_message_is_lost_or_used_twice() {
    let (state, event) = (any_sound(), any_event());
    let step = follow_step(state, event);
    let sent = u32::from(event == FollowEvent::Sent);
    let went = match step.effect {
        FollowEffect::Begin | FollowEffect::Next => 1,
        FollowEffect::Join | FollowEffect::GiveBack | FollowEffect::Keep => state.waiting,
        FollowEffect::Wait | FollowEffect::CutIn | FollowEffect::TakeOver => 0,
        FollowEffect::None => u32::from(event == FollowEvent::TakenBack && state.waiting > 0),
    };
    assert!(step.next.waiting + went == state.waiting + sent);
}

/// A message sent while the assistant works changes nothing about the work.
#[kani::proof]
fn a_message_never_interrupts() {
    let state = any_sound();
    kani::assume(state.is_working);
    let step = follow_step(state, FollowEvent::Sent);
    assert!(step.effect == FollowEffect::Wait && step.next.is_working);
}

/// Only the person's word breaks anything off, and only for a message that waits.
#[kani::proof]
fn only_the_person_cuts_in() {
    let (state, event) = (any_sound(), any_event());
    let step = follow_step(state, event);
    if matches!(step.effect, FollowEffect::CutIn | FollowEffect::TakeOver) {
        assert!(matches!(event, FollowEvent::Hurried { .. }) && state.waiting > 0 && step.next == state);
    }
}

/// Then nothing stands between the message and the assistant: it goes in with what is asked again, or is worked on next.
#[kani::proof]
fn a_hurried_message_goes_in_at_once() {
    let state = any_sound();
    kani::assume(state.waiting > 0);
    let can_join = kani::any();
    let hurried = follow_step(state, FollowEvent::Hurried { can_join });
    if can_join {
        assert!(hurried.effect == FollowEffect::CutIn);
        assert!(follow_step(hurried.next, FollowEvent::Asking { can_join }).effect == FollowEffect::Join);
    } else {
        assert!(hurried.effect == FollowEffect::TakeOver);
        assert!(follow_step(hurried.next, FollowEvent::Ended { how: RequestEnd::Stopped }).effect == FollowEffect::Next);
    }
}

/// It waits no longer than it has to: the next time the assistant is asked, all of them go in. After an answer or a stop
/// the first of them is worked on at once.
#[kani::proof]
fn a_message_goes_in_at_the_first_chance() {
    let state = any_sound();
    kani::assume(state.waiting > 0);
    let asked = follow_step(state, FollowEvent::Asking { can_join: true });
    assert!(asked.effect == FollowEffect::Join && asked.next.waiting == 0);
    let how = if kani::any() { RequestEnd::Answered } else { RequestEnd::Stopped };
    assert!(follow_step(state, FollowEvent::Ended { how }).effect == FollowEffect::Next);
}

/// What may not go to the model that is asked stays where it is.
#[kani::proof]
fn a_message_never_goes_where_it_may_not() {
    let state = any_sound();
    let step = follow_step(state, FollowEvent::Asking { can_join: false });
    assert!(step.next == state && step.effect == FollowEffect::None);
}
