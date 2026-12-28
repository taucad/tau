use crate::protocol::*;

fn any_spin() -> Spin {
    let stage = match kani::any::<u8>() % 3 {
        0 => SpinStage::Still,
        1 => SpinStage::Turning,
        _ => SpinStage::Returning,
    };
    Spin { stage, shown: kani::any(), wanted: kani::any(), is_ready: kani::any(), touched: kani::any(), pointed: kani::any() }
}

fn any_event() -> SpinEvent {
    let tile = kani::any();
    match kani::any::<u8>() % 7 {
        0 => SpinEvent::Touched { tile },
        1 => SpinEvent::PointedAt { tile },
        2 => SpinEvent::PointedAway { tile },
        3 => SpinEvent::LetGo { tile },
        4 => SpinEvent::Ready { tile },
        5 => SpinEvent::Returned,
        _ => SpinEvent::Gone { tile },
    }
}

/// The tile that turns, or whose model is being read so that it can.
fn active(s: &Spin) -> Option<u32> {
    if s.stage == SpinStage::Turning { Some(s.shown) } else { s.wanted }
}

/// What turns or is about to is what a pointer is on, and otherwise what was touched last. It is never more than one, and
/// a model never waits for a surface that is free.
fn spin_holds(s: &Spin) -> bool {
    active(s) == s.pointed.or(s.touched)
        && (!s.is_ready || (s.wanted.is_some() && s.stage == SpinStage::Returning))
        && (s.stage != SpinStage::Turning || s.wanted.is_none())
        && (s.stage == SpinStage::Still || s.wanted != Some(s.shown))
}

fn any_good_spin() -> Spin {
    let state = any_spin();
    kani::assume(spin_holds(&state));
    state
}

#[kani::proof]
fn spin_invariant_is_inductive() {
    assert!(spin_holds(&spin_initial()));
    assert!(spin_holds(&spin_step(any_good_spin(), any_event())));
}

/// A tile that nobody has touched or pointed at stays still.
#[kani::proof]
fn only_a_touch_starts_a_turn() {
    let (state, event, tile) = (any_good_spin(), any_event(), kani::any());
    kani::assume(state.touched != Some(tile) && state.pointed != Some(tile));
    kani::assume(event != SpinEvent::Touched { tile } && event != SpinEvent::PointedAt { tile });
    assert!(active(&spin_step(state, event)) != Some(tile));
}

/// A touch always counts, and lasts until another tile is touched or pointed at, or this one is let go or is gone.
#[kani::proof]
fn a_touch_lasts() {
    let (state, event, tile) = (any_good_spin(), any_event(), kani::any());
    let touched = spin_step(state, SpinEvent::Touched { tile });
    assert!(active(&touched) == Some(tile));
    let ends = match event {
        SpinEvent::Touched { tile: other } | SpinEvent::PointedAt { tile: other } => other != tile,
        SpinEvent::LetGo { tile: other } | SpinEvent::Gone { tile: other } => other == tile,
        SpinEvent::PointedAway { .. } | SpinEvent::Ready { .. } | SpinEvent::Returned => false,
    };
    assert!(ends || active(&spin_step(touched, event)) == Some(tile));
}

/// A pointer only borrows the surface: once it leaves, the tile that was touched turns again, and otherwise none does.
#[kani::proof]
fn a_pointer_gives_it_back() {
    let (state, tile) = (any_good_spin(), kani::any());
    let pointed = spin_step(state, SpinEvent::PointedAt { tile });
    assert!(active(&pointed) == Some(tile));
    assert!(active(&spin_step(pointed, SpinEvent::PointedAway { tile })) == state.touched);
}

/// The surface goes to another tile only when it is free: the picture on it has turned back, or is out of sight.
#[kani::proof]
fn a_turning_picture_is_never_cut_off() {
    let (state, event) = (any_good_spin(), any_event());
    kani::assume(state.stage != SpinStage::Still);
    let after = spin_step(state, event);
    if after.stage == SpinStage::Still || after.shown != state.shown {
        assert!(
            (event == SpinEvent::Returned && state.stage == SpinStage::Returning)
                || event == SpinEvent::Gone { tile: state.shown }
        );
    }
}

/// Once what was touched and pointed at is let go and the picture is back, nothing is drawn and nothing is read.
#[kani::proof]
fn it_comes_to_rest() {
    let state = any_good_spin();
    let let_go = |state: Spin, tile: Option<u32>| tile.map_or(state, |tile| spin_step(state, SpinEvent::LetGo { tile }));
    let after = spin_step(let_go(let_go(state, state.pointed), state.touched), SpinEvent::Returned);
    assert!(after.stage == SpinStage::Still && after.wanted.is_none());
}

/// A model that is read turns at once where the surface is free, and otherwise as soon as it is.
#[kani::proof]
fn a_model_that_is_read_turns() {
    let (state, tile) = (any_good_spin(), kani::any());
    kani::assume(state.wanted == Some(tile));
    let ready = spin_step(state, SpinEvent::Ready { tile });
    let shown = if ready.stage == SpinStage::Turning { ready } else { spin_step(ready, SpinEvent::Returned) };
    assert!(shown.stage == SpinStage::Turning && shown.shown == tile);
}
