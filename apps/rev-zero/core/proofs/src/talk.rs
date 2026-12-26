use crate::protocol::*;

fn any_talk() -> TalkState {
    let phase = match kani::any::<u8>() % 3 {
        0 => TalkPhase::Off,
        1 => TalkPhase::Opening,
        _ => TalkPhase::Live,
    };
    TalkState { phase, epoch: kani::any(), working: kani::any(), waiting: kani::any() }
}

fn any_talk_event() -> TalkEvent {
    match kani::any::<u8>() % 6 {
        0 => TalkEvent::Pressed,
        1 => TalkEvent::Opened { epoch: kani::any() },
        2 => TalkEvent::Lost { epoch: kani::any() },
        3 => TalkEvent::Left,
        4 => TalkEvent::Asked { epoch: kani::any() },
        _ => TalkEvent::WorkEnded,
    }
}

/// A request waits only for work that is still running.
fn talk_holds(s: &TalkState) -> bool {
    s.working || !s.waiting
}

#[kani::proof]
fn talk_starts_off_and_its_invariant_is_inductive() {
    assert!(talk_holds(&talk_initial()) && talk_initial().phase == TalkPhase::Off);
    let state = any_talk();
    kani::assume(talk_holds(&state));
    assert!(talk_holds(&talk_step(state, any_talk_event()).next));
}

/// The microphone goes on only when a conversation the person started becomes live, and every way
/// out of a conversation switches it off.
#[kani::proof]
fn microphone_is_on_only_in_a_live_conversation() {
    let state = any_talk();
    let event = any_talk_event();
    let step = talk_step(state, event);
    let became_live = state.phase != TalkPhase::Live && step.next.phase == TalkPhase::Live;
    assert!((step.effect == TalkEffect::Listen) == became_live);
    if became_live {
        assert!(state.phase == TalkPhase::Opening && event == TalkEvent::Opened { epoch: state.epoch });
    }
    let went_off = state.phase != TalkPhase::Off && step.next.phase == TalkPhase::Off;
    assert!((step.effect == TalkEffect::Close) == went_off);
}

/// Only the person starts a conversation, and pressing again or leaving always ends it.
#[kani::proof]
fn the_person_decides_when_to_talk() {
    let state = any_talk();
    let event = any_talk_event();
    let step = talk_step(state, event);
    if state.phase == TalkPhase::Off && step.next.phase != TalkPhase::Off {
        assert!(event == TalkEvent::Pressed);
    }
    if state.phase != TalkPhase::Off && matches!(event, TalkEvent::Pressed | TalkEvent::Left) {
        assert!(step.next.phase == TalkPhase::Off);
    }
}

/// A late answer from an earlier conversation changes nothing.
#[kani::proof]
fn an_earlier_conversation_cannot_disturb_this_one() {
    let state = any_talk();
    let epoch: u64 = kani::any();
    kani::assume(epoch != state.epoch);
    for event in [TalkEvent::Opened { epoch }, TalkEvent::Lost { epoch }, TalkEvent::Asked { epoch }] {
        let step = talk_step(state, event);
        assert!(step.next == state && step.effect == TalkEffect::None);
    }
}

/// The assistant gets one spoken request at a time, and a new one only once the last has ended.
#[kani::proof]
fn one_spoken_request_at_a_time() {
    let state = any_talk();
    kani::assume(talk_holds(&state));
    let event = any_talk_event();
    let step = talk_step(state, event);
    if step.effect == TalkEffect::Work {
        assert!(step.next.working && !step.next.waiting);
        assert!(!state.working || event == TalkEvent::WorkEnded);
    }
}

/// Whatever is asked in a live conversation is worked on, at once or right after what it corrects,
/// also when the person hangs up in between. Work that nothing replaced is reported.
#[kani::proof]
fn a_spoken_request_is_never_lost() {
    let state = any_talk();
    kani::assume(talk_holds(&state) && state.phase == TalkPhase::Live);
    let asked = talk_step(state, TalkEvent::Asked { epoch: state.epoch });
    assert!(asked.next.working && (asked.effect == TalkEffect::Work || asked.next.waiting));
    let after = if kani::any() { talk_step(asked.next, TalkEvent::Left).next } else { asked.next };
    let ended = talk_step(after, TalkEvent::WorkEnded);
    if after.waiting {
        assert!(ended.effect == TalkEffect::Work);
    } else {
        assert!(!ended.next.working && (ended.effect == TalkEffect::Report) == (after.phase == TalkPhase::Live));
    }
}

/// Words are passed over only on a decision that is nearly certain, never twice in a row, and a
/// decision that is less sure of it never passes over what a surer one heeds.
#[kani::proof]
fn the_person_is_heard_the_second_time_at_the_latest() {
    let (elsewhere, passed_over): (Option<u32>, bool) = (kani::any(), kani::any());
    if !heeds(elsewhere, passed_over) {
        assert!(!passed_over && elsewhere.is_some_and(|likelihood| likelihood >= 900));
        assert!(heeds(kani::any(), true));
    }
    let less: u32 = kani::any();
    if let Some(likelihood) = elsewhere {
        kani::assume(less <= likelihood);
        assert!(heeds(Some(less), passed_over) || !heeds(elsewhere, passed_over));
    }
}
