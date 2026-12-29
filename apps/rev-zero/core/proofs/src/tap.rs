use crate::protocol::*;

fn any_stage() -> TapStage {
    match kani::any::<u8>() % 4 {
        0 => TapStage::Rest,
        1 => TapStage::First,
        2 => TapStage::Selected,
        _ => TapStage::Second,
    }
}

fn any_event() -> TapEvent {
    if kani::any() { TapEvent::Landed { count: kani::any() } } else { TapEvent::Tapped }
}

/// A finger lands and leaves again.
fn tap(stage: TapStage, count: u32) -> TapStep {
    tap_step(tap_step(stage, TapEvent::Landed { count }).stage, TapEvent::Tapped)
}

/// A tap that follows no other selects as the finger leaves, whatever happened before.
#[kani::proof]
fn a_tap_selects_at_once() {
    assert!(tap(any_stage(), 1).effect == TapEffect::Select);
}

/// Two taps close together select and then show everything, and a third one selects again.
#[kani::proof]
fn a_second_tap_shows_everything() {
    let count = kani::any();
    kani::assume(count > 1);
    let first = tap(any_stage(), 1);
    let second = tap(first.stage, count);
    assert!(second.effect == TapEffect::ShowAll);
    assert!(tap(second.stage, kani::any()).effect == TapEffect::Select);
}

/// Every tap does something, and a finger that only lands does nothing.
#[kani::proof]
fn only_a_tap_does_something() {
    let event = any_event();
    assert!((tap_step(any_stage(), event).effect == TapEffect::Nothing) == (event != TapEvent::Tapped));
}

/// What is taken back is what the tap just before selected: no other touch came between, such as one that turned the model.
#[kani::proof]
fn only_the_last_selection_is_taken_back() {
    let (stage, before, last) = (any_stage(), any_event(), any_event());
    let middle = tap_step(stage, before);
    if tap_step(middle.stage, last).effect == TapEffect::ShowAll {
        assert!(stage == TapStage::Selected && matches!(before, TapEvent::Landed { count } if count > 1));
    }
    // A finger that landed after a tap and did not tap itself leaves nothing to take back.
    let dragged = tap_step(tap_step(stage, TapEvent::Landed { count: kani::any() }).stage, TapEvent::Landed { count: kani::any() });
    assert!(tap_step(dragged.stage, TapEvent::Tapped).effect == TapEffect::Select);
}
