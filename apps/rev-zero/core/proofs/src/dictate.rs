use crate::protocol::*;

fn any_close() -> DictationClose {
    match kani::any::<u8>() % 3 {
        0 => DictationClose::Pressed,
        1 => DictationClose::SaidSend,
        _ => DictationClose::Stopped,
    }
}

fn any_event() -> DictationEvent {
    match kani::any::<u8>() % 6 {
        0 => DictationEvent::Words,
        1 => DictationEvent::Quiet,
        2 => DictationEvent::Close { why: any_close() },
        3 => DictationEvent::Written { says_send: kani::any() },
        4 => DictationEvent::Broke,
        _ => DictationEvent::Cancelled,
    }
}

fn any_state() -> DictationState {
    let stage = match kani::any::<u8>() % 3 {
        0 => DictationStage::Listening,
        1 => DictationStage::Closing { why: any_close() },
        _ => DictationStage::Ended,
    };
    DictationState { stage, has_words: kani::any() }
}

/// Words go by themselves only when the person said or pressed so, the microphone is closed and all is written down.
#[kani::proof]
fn nothing_is_sent_before_it_is_all_written() {
    let (state, event) = (any_state(), any_event());
    if dictation_step(state, event).effect == DictationEffect::Send {
        assert!(state.has_words);
        match state.stage {
            DictationStage::Closing { why: DictationClose::Pressed } => assert!(matches!(event, DictationEvent::Written { .. })),
            DictationStage::Closing { why: DictationClose::SaidSend } => assert!(event == DictationEvent::Written { says_send: true }),
            _ => panic!("sent while listening, or after a stop"),
        }
    }
}

/// However long the person is quiet, it goes on listening.
#[kani::proof]
fn a_pause_never_ends_it() {
    let state = any_state();
    kani::assume(state.stage == DictationStage::Listening);
    let step = dictation_step(state, DictationEvent::Quiet);
    assert!(step.next == state && step.effect == DictationEffect::None);
}

/// Only a tap or a spoken command closes the microphone, and that never sends by itself.
#[kani::proof]
fn only_the_person_closes_the_microphone() {
    let (state, event) = (any_state(), any_event());
    let step = dictation_step(state, event);
    let closes = matches!(event, DictationEvent::Close { .. }) && state.stage == DictationStage::Listening;
    assert!((step.effect == DictationEffect::Close) == closes);
    if closes {
        assert!(matches!(step.next.stage, DictationStage::Closing { .. }));
    }
}

/// Only the person throws words away. Whatever else ends it, they are sent or shown.
#[kani::proof]
fn no_words_are_lost() {
    let (state, event) = (any_state(), any_event());
    let step = dictation_step(state, event);
    assert!(!state.has_words || step.next.has_words);
    if step.effect == DictationEffect::Drop {
        assert!(!state.has_words || event == DictationEvent::Cancelled);
    }
}

/// It ends once, with one outcome, and a cancelled one sends and keeps nothing.
#[kani::proof]
fn it_ends_once() {
    let (state, event) = (any_state(), any_event());
    let step = dictation_step(state, event);
    let is_outcome = !matches!(step.effect, DictationEffect::None | DictationEffect::Close);
    let ends = state.stage != DictationStage::Ended && step.next.stage == DictationStage::Ended;
    assert!(is_outcome == ends);
    if state.stage == DictationStage::Ended {
        assert!(step.next == state && step.effect == DictationEffect::None);
    }
    if event == DictationEvent::Cancelled {
        assert!(step.effect == DictationEffect::None || step.effect == DictationEffect::Drop);
    }
}
