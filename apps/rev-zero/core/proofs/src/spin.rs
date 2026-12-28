use crate::protocol::*;

fn any_spin() -> Spin {
    let stage = match kani::any::<u8>() % 3 {
        0 => SpinStage::Still,
        1 => SpinStage::Turning,
        _ => SpinStage::Returning,
    };
    Spin { stage, shown: kani::any(), wanted: kani::any(), is_ready: kani::any() }
}

fn any_event() -> SpinEvent {
    let tile = kani::any();
    match kani::any::<u8>() % 5 {
        0 => SpinEvent::Touched { tile },
        1 => SpinEvent::LetGo { tile },
        2 => SpinEvent::Ready { tile },
        3 => SpinEvent::Returned,
        _ => SpinEvent::Gone { tile },
    }
}

/// One finger's tile is either on the surface or on its way there, a model never waits for a surface that is free, and
/// a tile that turns is the only one asked for.
fn spin_holds(s: &Spin) -> bool {
    (!s.is_ready || (s.wanted.is_some() && s.stage == SpinStage::Returning))
        && (s.stage != SpinStage::Turning || s.wanted.is_none())
        && (s.stage == SpinStage::Still || s.wanted != Some(s.shown))
}

fn is_touched(s: &Spin, tile: u32) -> bool {
    s.wanted == Some(tile) || (s.stage == SpinStage::Turning && s.shown == tile)
}

#[kani::proof]
fn spin_invariant_is_inductive() {
    assert!(spin_holds(&spin_initial()));
    let state = any_spin();
    kani::assume(spin_holds(&state));
    assert!(spin_holds(&spin_step(state, any_event())));
}

/// Without a touch nothing begins to turn or to be read.
#[kani::proof]
fn only_a_touch_starts_a_turn() {
    let (state, event, tile) = (any_spin(), any_event(), kani::any());
    kani::assume(spin_holds(&state) && !is_touched(&state, tile) && event != SpinEvent::Touched { tile });
    assert!(!is_touched(&spin_step(state, event), tile));
}

/// A touch always counts, and holds until the finger goes, another tile is touched or the tile is gone.
#[kani::proof]
fn a_touch_holds() {
    let (state, event, tile) = (any_spin(), any_event(), kani::any());
    kani::assume(spin_holds(&state));
    let touched = spin_step(state, SpinEvent::Touched { tile });
    assert!(is_touched(&touched, tile));
    let ends = match event {
        SpinEvent::Touched { tile: other } => other != tile,
        SpinEvent::LetGo { tile: other } | SpinEvent::Gone { tile: other } => other == tile,
        SpinEvent::Ready { .. } | SpinEvent::Returned => false,
    };
    assert!(ends || is_touched(&spin_step(touched, event), tile));
}

/// The surface goes to another tile only when it is free: the picture on it has turned back, or is out of sight.
#[kani::proof]
fn a_turning_picture_is_never_cut_off() {
    let (state, event) = (any_spin(), any_event());
    kani::assume(spin_holds(&state) && state.stage != SpinStage::Still);
    let after = spin_step(state, event);
    if after.stage == SpinStage::Still || after.shown != state.shown {
        assert!(
            (event == SpinEvent::Returned && state.stage == SpinStage::Returning)
                || event == SpinEvent::Gone { tile: state.shown }
        );
    }
}

/// Once the finger has gone and the picture is back, nothing is drawn and nothing is read.
#[kani::proof]
fn it_comes_to_rest() {
    let (state, tile) = (any_spin(), kani::any());
    kani::assume(spin_holds(&state) && is_touched(&state, tile));
    let after = spin_step(spin_step(state, SpinEvent::LetGo { tile }), SpinEvent::Returned);
    assert!(after.stage == SpinStage::Still && after.wanted.is_none());
}

/// A model that is read turns at once where the surface is free, and otherwise as soon as it is.
#[kani::proof]
fn a_model_that_is_read_turns() {
    let (state, tile) = (any_spin(), kani::any());
    kani::assume(spin_holds(&state) && state.wanted == Some(tile));
    let ready = spin_step(state, SpinEvent::Ready { tile });
    let shown = if ready.stage == SpinStage::Turning { ready } else { spin_step(ready, SpinEvent::Returned) };
    assert!(shown.stage == SpinStage::Turning && shown.shown == tile);
}
