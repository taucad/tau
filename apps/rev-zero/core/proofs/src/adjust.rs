use crate::protocol::*;

/// A value set without the assistant is always inside its range, always goes the way that was asked,
/// and is exactly the one the person said, if they said one.
#[kani::proof]
fn a_quick_value_fits_and_goes_the_right_way() {
    let (now, wanted): (i64, i64) = (kani::any(), kani::any());
    let course = match kani::any::<u8>() % 3 {
        0 => Course::Up,
        1 => Course::Down,
        _ => Course::To,
    };
    let span = Span { least: kani::any(), most: kani::any(), step: kani::any() };
    let exact: bool = kani::any();
    if let Some(value) = fit(now, wanted, course, exact, span) {
        assert!(span.least <= value && value <= span.most);
        assert!(value != now);
        assert!(course != Course::Up || value > now);
        assert!(course != Course::Down || value < now);
        assert!(!exact || value == wanted);
        assert!(exact || course != Course::To);
    }
}

/// An unsure reading is never acted on, and being surer never turns a yes into a no.
#[kani::proof]
fn only_a_sure_reading_is_acted_on() {
    let (target, way): (u32, u32) = (kani::any(), kani::any());
    if is_sure(target, way) {
        assert!(target > 500 && way > 500);
        let (more, better): (u32, u32) = (kani::any(), kani::any());
        kani::assume(more >= target && better >= way);
        assert!(is_sure(more, better));
    }
}

fn any_quick_event() -> QuickEvent {
    match kani::any::<u8>() % 3 {
        0 => QuickEvent::Read { understood: kani::any(), base: kani::any(), current: kani::any() },
        1 => QuickEvent::Changed { revision: kani::any() },
        _ => QuickEvent::Built { succeeded: kani::any(), current: kani::any() },
    }
}

fn any_quick_phase() -> QuickPhase {
    match kani::any::<u8>() % 4 {
        0 => QuickPhase::Reading,
        1 => QuickPhase::Building { revision: kani::any() },
        2 => QuickPhase::Answered,
        _ => QuickPhase::Handed,
    }
}

/// Values change only when every word was understood and the person changed nothing meanwhile. They are
/// taken back only when they are still the newest change, so nobody else's change is undone.
#[kani::proof]
fn a_quick_change_is_current_and_takes_back_only_itself() {
    let (phase, event) = (any_quick_phase(), any_quick_event());
    match quick_step(phase, event).effect {
        QuickEffect::Change => {
            assert!(phase == QuickPhase::Reading);
            assert!(matches!(event, QuickEvent::Read { understood: true, base, current } if base == current));
        }
        QuickEffect::TakeBackAndHand => {
            let QuickEvent::Built { succeeded, current } = event else { panic!() };
            assert!(!succeeded && phase == QuickPhase::Building { revision: current });
        }
        _ => {}
    }
}

/// A request ends once, with an answer or with the assistant, and never with both or neither.
#[kani::proof]
fn a_quick_request_ends_exactly_once() {
    let (phase, event) = (any_quick_phase(), any_quick_event());
    let step = quick_step(phase, event);
    let is_over = |phase| matches!(phase, QuickPhase::Answered | QuickPhase::Handed);
    let ends = matches!(step.effect, QuickEffect::Answer | QuickEffect::Hand | QuickEffect::TakeBackAndHand);
    assert!(ends == (!is_over(phase) && is_over(step.next)));
    assert!(!is_over(phase) || step == QuickStep { next: phase, effect: QuickEffect::None });
    // What each phase waits for moves it on.
    match (phase, event) {
        (QuickPhase::Reading, QuickEvent::Read { .. }) => assert!(ends || step.effect == QuickEffect::Change),
        (QuickPhase::Building { .. }, QuickEvent::Built { .. }) => assert!(ends),
        _ => {}
    }
}
