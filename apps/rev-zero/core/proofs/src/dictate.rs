use crate::protocol::*;

fn any_event() -> DictationEvent {
    match kani::any::<u8>() % 7 {
        0 => DictationEvent::Words,
        1 => DictationEvent::Paused,
        2 => DictationEvent::CaughtUp,
        3 => DictationEvent::Send,
        4 => DictationEvent::Written,
        5 => DictationEvent::Broke,
        _ => DictationEvent::Cancelled,
    }
}

fn any_state() -> DictationState {
    let stage = match kani::any::<u8>() % 4 {
        0 => DictationStage::Listening,
        1 => DictationStage::CatchingUp,
        2 => DictationStage::Closing,
        _ => DictationStage::Ended,
    };
    DictationState { stage, has_words: kani::any(), said_more: kani::any() }
}

/// Words go by themselves only when the microphone is closed and all that was heard is written down.
#[kani::proof]
fn nothing_is_sent_before_it_is_all_written() {
    let (state, event) = (any_state(), any_event());
    if dictation_step(state, event).effect == DictationEffect::Send {
        assert!(state.stage == DictationStage::Closing && event == DictationEvent::Written && state.has_words);
    }
}

/// Pressing send closes the microphone, and never sends by itself.
#[kani::proof]
fn send_waits_for_the_rest() {
    let state = any_state();
    let step = dictation_step(state, DictationEvent::Send);
    if matches!(state.stage, DictationStage::Listening | DictationStage::CatchingUp) {
        assert!(step.effect == DictationEffect::Close && step.next.stage == DictationStage::Closing);
    } else {
        assert!(step.effect == DictationEffect::None && step.next == state);
    }
}

/// A pause alone does not close the microphone, and neither does catching up when the person said more meanwhile.
#[kani::proof]
fn a_person_who_goes_on_is_not_cut_off() {
    let state = any_state();
    assert!(dictation_step(state, DictationEvent::Paused).effect != DictationEffect::Close);
    kani::assume(state.stage == DictationStage::CatchingUp);
    let more = dictation_step(state, DictationEvent::Words).next;
    let step = dictation_step(more, DictationEvent::CaughtUp);
    assert!(step.effect == DictationEffect::None && step.next.stage == DictationStage::Listening);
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

/// It ends once, with one outcome, and a cancelled one sends nothing.
#[kani::proof]
fn it_ends_once() {
    let (state, event) = (any_state(), any_event());
    let step = dictation_step(state, event);
    let is_outcome = matches!(step.effect, DictationEffect::Send | DictationEffect::Review | DictationEffect::Drop);
    let ends = state.stage != DictationStage::Ended && step.next.stage == DictationStage::Ended;
    assert!(is_outcome == ends);
    if state.stage == DictationStage::Ended {
        assert!(step.next == state && step.effect == DictationEffect::None);
    }
    if event == DictationEvent::Cancelled {
        assert!(step.effect == DictationEffect::None || step.effect == DictationEffect::Drop);
    }
}
