use crate::protocol::*;

fn any_state() -> Placing {
    match kani::any::<u8>() % 4 {
        0 => Placing::Idle,
        1 => Placing::Naming,
        2 => Placing::Making,
        _ => Placing::Early,
    }
}

fn any_event() -> PlacingEvent {
    match kani::any::<u8>() % 6 {
        0 => PlacingEvent::Began { has_project: kani::any() },
        1 => PlacingEvent::Named { found: kani::any(), has_project: kani::any() },
        2 => PlacingEvent::Made { succeeded: kani::any() },
        3 => PlacingEvent::NewWanted { is_empty: kani::any() },
        4 => PlacingEvent::OtherWanted { is_empty: kani::any() },
        _ => PlacingEvent::Ended,
    }
}

/// The app makes a project only for a name it asked for, and never beside one that is open.
#[kani::proof]
fn a_project_is_made_only_for_a_name_and_where_there_is_none() {
    let (state, event) = (any_state(), any_event());
    let step = placing_step(state, event);
    if step.effect == PlacingEffect::Make {
        assert!(state == Placing::Naming && event == PlacingEvent::Named { found: true, has_project: false });
    }
    assert_eq!(step.effect == PlacingEffect::Make, step.next == Placing::Making && state != Placing::Making);
    assert!(step.effect != PlacingEffect::Ask || event == PlacingEvent::Began { has_project: false });
}

/// Once the assistant has a project of its own choice, or the request is over, a name that comes late makes nothing.
#[kani::proof]
fn a_late_name_makes_nothing() {
    let (state, event) = (any_state(), any_event());
    let step = placing_step(state, event);
    let is_settled = matches!(step.effect, PlacingEffect::Take | PlacingEffect::Own | PlacingEffect::Replace)
        || event == PlacingEvent::Ended && state != Placing::Making;
    if is_settled {
        assert_eq!(step.next, Placing::Idle);
        let late = placing_step(step.next, PlacingEvent::Named { found: kani::any(), has_project: kani::any() });
        assert!(late.next == Placing::Idle && late.effect == PlacingEffect::None);
    }
}

/// Two projects are never made at the same time: while the app makes one, the assistant waits, and only the end of the
/// making ends that. Then it gets an answer at once.
#[kani::proof]
fn the_assistant_waits_only_while_a_project_is_made() {
    let (state, event) = (any_state(), any_event());
    let step = placing_step(state, event);
    let is_wanted = matches!(event, PlacingEvent::NewWanted { .. } | PlacingEvent::OtherWanted { .. });
    assert_eq!(step.effect == PlacingEffect::Wait, is_wanted && state == Placing::Making);
    if state == Placing::Making && step.next != Placing::Making {
        assert!(matches!(event, PlacingEvent::Made { .. }));
    }
    let made = placing_step(Placing::Making, PlacingEvent::Made { succeeded: kani::any() });
    assert!(placing_step(made.next, PlacingEvent::NewWanted { is_empty: kani::any() }).effect != PlacingEffect::Wait);
}

/// Only the project that the app made is handed over or thrown away, once, and only while it has no model.
#[kani::proof]
fn a_project_with_a_model_is_never_thrown_away() {
    let (state, event) = (any_state(), any_event());
    let step = placing_step(state, event);
    if step.effect == PlacingEffect::Replace {
        assert!(state == Placing::Early && event == PlacingEvent::OtherWanted { is_empty: true });
    }
    if step.effect == PlacingEffect::Take {
        assert!(state == Placing::Early && event == PlacingEvent::NewWanted { is_empty: true });
    }
    // The second new project of one request is another one.
    if state == Placing::Early && event == (PlacingEvent::NewWanted { is_empty: true }) {
        assert_eq!(step.effect, PlacingEffect::Take);
        assert_eq!(placing_step(step.next, PlacingEvent::NewWanted { is_empty: kani::any() }).effect, PlacingEffect::Own);
    }
}
