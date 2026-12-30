use crate::protocol::*;

fn any_kind() -> AttemptKind {
    match kani::any::<u8>() % 3 {
        0 => AttemptKind::Stand,
        1 => AttemptKind::Tilt,
        _ => AttemptKind::Pull,
    }
}

fn any_way() -> AttemptWay {
    match kani::any::<u8>() % 3 {
        0 => AttemptWay::None,
        1 => AttemptWay::Stirs,
        _ => AttemptWay::Goes,
    }
}

fn any_event() -> AttemptEvent {
    match kani::any::<u8>() % 3 {
        0 => AttemptEvent::Late,
        1 => AttemptEvent::Lost,
        _ => AttemptEvent::Frame { way: any_way(), is_still: kani::any() },
    }
}

fn any_attempt() -> AttemptState {
    let stage = match kani::any::<u8>() % 4 {
        0 => AttemptStage::Settling,
        1 => AttemptStage::Loading,
        2 => AttemptStage::Watching,
        _ => AttemptStage::Over,
    };
    let end = match kani::any::<u8>() % 5 {
        0 => None,
        1 => Some(AttemptEnd::Stays),
        2 => Some(AttemptEnd::Goes { at: kani::any() }),
        3 => Some(AttemptEnd::Falls),
        _ => Some(AttemptEnd::Unknown),
    };
    let stirs = kani::any::<bool>().then(kani::any);
    AttemptState { kind: any_kind(), stage, frames: kani::any(), load: kani::any(), stirs, gone: kani::any(), end }
}

/// The load that a number of frames makes.
fn load_after(kind: AttemptKind, frames: u32) -> u32 {
    if frames == 0 { 0 } else { frames * ATTEMPT_WHOLE / attempt_loads(kind) }
}

fn holds(a: &AttemptState) -> bool {
    let is_sound = a.load <= ATTEMPT_WHOLE && a.stirs.is_none_or(|at| at <= a.load);
    let is_asked = a.kind != AttemptKind::Stand;
    is_sound
        && match a.stage {
            AttemptStage::Settling => a.frames < ATTEMPT_SETTLES && a.load == 0 && a.stirs.is_none() && a.end.is_none(),
            AttemptStage::Loading => {
                is_asked && !a.gone && a.end.is_none() && a.frames < attempt_loads(a.kind) && a.load == load_after(a.kind, a.frames)
            }
            AttemptStage::Watching => is_asked && a.gone && a.end.is_none() && a.frames < ATTEMPT_WATCHES,
            AttemptStage::Over => match a.end {
                None => false,
                // Whoever says that it stays has seen all of it, and nothing go.
                Some(AttemptEnd::Stays) => !a.gone && (a.load == ATTEMPT_WHOLE) == is_asked,
                Some(AttemptEnd::Goes { at }) => a.gone && is_asked && at <= a.load,
                Some(AttemptEnd::Falls) => a.gone && a.load == 0,
                Some(AttemptEnd::Unknown) => true,
            },
        }
}

fn any_good_attempt() -> AttemptState {
    let attempt = any_attempt();
    kani::assume(holds(&attempt));
    attempt
}

#[kani::proof]
fn attempt_invariant_is_inductive() {
    assert!(holds(&attempt_begins(any_kind())));
    assert!(holds(&attempt_step(any_good_attempt(), any_event())));
}

/// How many frames are left at most.
fn left(a: &AttemptState) -> u32 {
    let load = attempt_loads(a.kind);
    match a.stage {
        AttemptStage::Settling => ATTEMPT_SETTLES - a.frames + load + ATTEMPT_WATCHES,
        AttemptStage::Loading => load - a.frames + ATTEMPT_WATCHES,
        AttemptStage::Watching => ATTEMPT_WATCHES - a.frames,
        AttemptStage::Over => 0,
    }
}

/// The assistant always gets an answer: each frame brings the end nearer.
#[kani::proof]
fn an_attempt_comes_to_an_end() {
    let before = any_good_attempt();
    let after = attempt_step(before, any_event());
    assert!(before.stage == AttemptStage::Over || left(&after) < left(&before));
}

/// "It stays" is never said because time ran out or the solver gave up, nor in the frame in which something went.
#[kani::proof]
fn stays_is_never_said_for_want_of_an_answer() {
    let before = any_good_attempt();
    kani::assume(before.end.is_none());
    let event = any_event();
    if attempt_step(before, event).end == Some(AttemptEnd::Stays) {
        assert!(matches!(event, AttemptEvent::Frame { way, .. } if way != AttemptWay::Goes));
    }
}

/// What was seen to go is told, also when time runs out while one looks where it ends.
#[kani::proof]
fn what_went_is_told() {
    let before = any_good_attempt();
    kani::assume(before.stage == AttemptStage::Watching);
    let after = attempt_step(before, any_event());
    assert!(matches!(after.end, None | Some(AttemptEnd::Goes { .. })));
}

/// The load only grows, in small steps, and never past what was asked. A jolt would throw off what a hand would not.
#[kani::proof]
fn the_load_grows_gently() {
    let before = any_good_attempt();
    let after = attempt_step(before, any_event());
    assert!(after.load >= before.load && after.load <= ATTEMPT_WHOLE);
    assert!(after.load - before.load <= ATTEMPT_WHOLE / 600 + 1);
    // It waits until all is settled, and stands still once something went.
    assert!(before.stage == AttemptStage::Loading || after.load == before.load);
}

/// An answer that was given is never taken back.
#[kani::proof]
fn an_answer_stands() {
    let before = any_good_attempt();
    kani::assume(before.stage == AttemptStage::Over);
    assert!(attempt_step(before, any_event()) == before);
}

/// Whatever numbers the solver gives, one that is none counts as gone, and going further never counts as less.
#[kani::proof]
fn a_way_is_judged_in_order() {
    let stage = any_good_attempt().stage;
    let rank = |way, turn| match attempt_way(stage, way, turn) {
        AttemptWay::None => 0,
        AttemptWay::Stirs => 1,
        AttemptWay::Goes => 2,
    };
    let (way, turn, further, more): (f64, f64, f64, f64) = (kani::any(), kani::any(), kani::any(), kani::any());
    if way.is_nan() || turn.is_nan() {
        assert!(rank(way, turn) == 2);
    }
    if further >= way && more >= turn {
        assert!(rank(further, more) >= rank(way, turn));
    }
}
