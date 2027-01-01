//! The person is told outside the app only while they are away, and a question always reaches them.

use crate::protocol::*;

/// On the screen there is no notice. It holds at the start, and every step keeps it.
fn is_sound(state: NoticeState) -> bool {
    state.is_away || state.shown.is_none()
}

fn step() -> (NoticeState, NoticeEvent, NoticeStep) {
    let (state, event): (NoticeState, NoticeEvent) = (kani::any(), kani::any());
    kani::assume(is_sound(state));
    (state, event, notice_step(state, event))
}

#[kani::proof]
fn nothing_is_shown_to_somebody_who_is_here() {
    assert!(is_sound(notice_initial(kani::any())));
    let (state, _, step) = step();
    assert!(is_sound(step.next));
    assert!(!matches!(step.effect, NoticeEffect::Show { .. }) || state.is_away);
}

/// What the state says is shown is what the system was told to show, so none is left behind and none is taken back twice.
#[kani::proof]
fn the_state_is_what_the_person_sees() {
    let (state, _, step) = step();
    match step.effect {
        NoticeEffect::Nothing => assert!(step.next.shown == state.shown),
        NoticeEffect::Show { notice } => assert!(step.next.shown == Some(notice)),
        NoticeEffect::TakeBack => assert!(state.shown.is_some() && step.next.shown.is_none()),
    }
}

/// Every question that comes while the person is away is shown, and stays until they are back.
#[kani::proof]
fn a_question_is_never_covered() {
    let (state, event, step) = step();
    if state.is_away && matches!(event, NoticeEvent::News { notice: Notice::Asks, .. }) {
        assert!(step.effect == NoticeEffect::Show { notice: Notice::Asks });
    }
    if state.shown == Some(Notice::Asks) && event != NoticeEvent::Returned {
        assert!(step.next.shown == Some(Notice::Asks));
    }
}

/// Work that goes on is never called done, and its end is told once. What was said of one thread is taken back only
/// when that thread goes on: another thread's request does not make a failure unsaid within seconds.
#[kani::proof]
fn an_end_is_told_once_and_only_while_it_lasts() {
    let (state, event, step) = step();
    if let NoticeEvent::GoesOn { about } = event {
        assert!(step.next.shown != Some(Notice::Done), "nobody is called done while somebody works");
        assert!(step.next.shown != Some(Notice::Stopped) || step.next.about != about, "one that goes on is not said to stand still");
        if state.shown == Some(Notice::Stopped) && state.about != about {
            assert!(step.next == state && step.effect == NoticeEffect::Nothing, "another thread's work takes back nothing that was said of this one");
        }
    }
    if let NoticeEvent::News { notice, about } = event {
        if state.shown == Some(notice) && state.about == about && notice != Notice::Asks {
            assert!(step.effect == NoticeEffect::Nothing, "the same is said once of one thread");
        }
        // A second thread that fails is news of its own.
        if state.is_away && notice == Notice::Stopped && state.shown == Some(Notice::Stopped) && state.about != about {
            assert!(step.effect == NoticeEffect::Show { notice } && step.next.about == about);
        }
    }
}
