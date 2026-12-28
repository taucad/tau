use crate::protocol::*;

fn any_model_memory() -> ModelMemory {
    let holder = match kani::any::<u8>() % 3 {
        0 => Holder::Nobody,
        1 => Holder::Decider,
        _ => Holder::Language,
    };
    ModelMemory { holder, loaded: kani::any(), answering: kani::any(), warned: kani::any() }
}

fn any_memory_event() -> MemoryEvent {
    match kani::any::<u8>() % 9 {
        0 => MemoryEvent::DecisionAsked,
        1 => MemoryEvent::LanguageAsked,
        2 => MemoryEvent::Measured { fits: kani::any() },
        3 => MemoryEvent::LoadFailed,
        4 => MemoryEvent::AnswerEnded,
        5 => MemoryEvent::Warning,
        6 => MemoryEvent::Background,
        7 => MemoryEvent::Rested,
        _ => MemoryEvent::Deleted,
    }
}

/// Only a language model loads or answers, a warning belongs to an answer, and the memory is not
/// held for a model that is neither there nor awaited.
fn memory_holds(s: &ModelMemory) -> bool {
    let language = s.holder == Holder::Language;
    (!s.loaded || language) && (!s.answering || language) && (!s.warned || s.answering) && (!language || s.loaded || s.answering)
}

fn any_memory_step() -> (ModelMemory, MemoryEvent, MemoryStep) {
    let (state, event) = (any_model_memory(), any_memory_event());
    kani::assume(memory_holds(&state));
    (state, event, model_memory_step(state, event))
}

#[kani::proof]
fn memory_starts_empty() {
    assert!(memory_holds(&model_memory_initial()));
}

#[kani::proof]
fn memory_invariant_is_inductive() {
    let (_, _, step) = any_memory_step();
    assert!(memory_holds(&step.state));
}

#[kani::proof]
fn no_decision_beside_a_language_model() {
    let (state, event, step) = any_memory_step();
    if step.effect == MemoryEffect::Decide {
        assert!(state.holder != Holder::Language && step.state.holder == Holder::Decider);
    }
    if event == MemoryEvent::DecisionAsked && state.holder == Holder::Language {
        assert!(step.state == state && step.effect == MemoryEffect::Refuse);
    }
}

/// The decider is gone before anything is measured, and nothing loads that was not measured.
#[kani::proof]
fn a_model_loads_only_when_it_fits() {
    let (state, event, step) = any_memory_step();
    let loads = step.effect == MemoryEffect::Load;
    if loads {
        assert!(event == MemoryEvent::Measured { fits: true } && !state.loaded);
    }
    assert!(loads == (step.state.loaded && !state.loaded));
    if state.holder != Holder::Language && step.state.holder == Holder::Language {
        assert!(step.effect == MemoryEffect::Free);
    }
}

#[kani::proof]
fn the_background_holds_nothing() {
    let (state, _, _) = any_memory_step();
    let step = model_memory_step(state, MemoryEvent::Background);
    assert!(step.state == model_memory_initial());
    // What was held is given back, not forgotten.
    let held = state.holder != Holder::Nobody;
    assert!(held == matches!(step.effect, MemoryEffect::Unload | MemoryEffect::Stop));
}

/// The first warning is remembered until the answer ends, whatever happens in between, and the
/// second one stops it.
#[kani::proof]
fn a_second_warning_stops_the_answer() {
    let (state, _, step) = any_memory_step();
    if state.answering {
        let first = model_memory_step(state, MemoryEvent::Warning);
        if state.warned {
            assert!(first.state == model_memory_initial() && first.effect == MemoryEffect::Stop);
            assert!(step.state.warned || !step.state.answering);
        } else {
            assert!(first.state.answering && first.state.warned && first.effect == MemoryEffect::Free);
        }
    }
}

#[kani::proof]
fn fits_never_overflows() {
    let (available, need): (u64, u64) = (kani::any(), kani::any());
    let beside = |extra: u64| u128::from(available) >= u128::from(need) + u128::from(extra);
    assert!(model_fits(available, need) == beside(MODEL_HEADROOM));
    assert!(model_could_fit(available, need) == beside(APP_FLOOR));
    assert!(!model_fits(available, need) || available > need);
}
