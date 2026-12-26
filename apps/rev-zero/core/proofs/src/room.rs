use crate::protocol::*;

fn any_placement() -> RoomPlacement {
    let phase = match kani::any::<u8>() % 4 {
        0 => RoomPhase::Hanging,
        1 => RoomPhase::Floating,
        2 => RoomPhase::Standing,
        _ => RoomPhase::Held,
    };
    RoomPlacement { phase, seen: kani::any(), looks: kani::any() }
}

fn any_room_event() -> RoomEvent {
    match kani::any::<u8>() % 5 {
        0 => RoomEvent::Look { height: kani::any(), is_whole: kani::any() },
        1 => RoomEvent::SetDown { on_surface: kani::any() },
        2 => RoomEvent::Grasped,
        3 => RoomEvent::Released,
        _ => RoomEvent::PlaceAgain,
    }
}

/// A run of looks at a model at rest is always about a difference worth moving for, and never as long as it takes to
/// move, because then it has moved.
fn placement_holds(s: &RoomPlacement) -> bool {
    match s.phase {
        RoomPhase::Hanging | RoomPhase::Floating => s.looks < ROOM_LOOKS_PATCH,
        RoomPhase::Standing => {
            s.looks < ROOM_LOOKS_REST && (s.looks == 0 || (ROOM_REST..=ROOM_REACH).contains(&s.seen.unsigned_abs()))
        }
        RoomPhase::Held => s.looks < ROOM_LOOKS_HELD,
    }
}

#[kani::proof]
fn placement_invariant_is_inductive() {
    assert!(placement_holds(&room_initial()));
    let state = any_placement();
    kani::assume(placement_holds(&state));
    assert!(placement_holds(&room_step(state, any_room_event()).next));
}

/// Nothing but a run of agreeing looks at a whole plane moves a model at rest, and then by no more than its reach.
#[kani::proof]
fn a_model_at_rest_lies_still() {
    let state = any_placement();
    kani::assume(placement_holds(&state) && state.phase == RoomPhase::Standing);
    let event = any_room_event();
    match room_step(state, event).effect {
        RoomEffect::None => {}
        RoomEffect::Shift { by } => {
            assert!(event == RoomEvent::Look { height: Some(by), is_whole: true });
            assert!(state.looks + 1 == ROOM_LOOKS_REST && by.abs_diff(state.seen) <= 3);
            assert!((ROOM_REST..=ROOM_REACH).contains(&by.unsigned_abs()));
        }
        RoomEffect::Stand | RoomEffect::Float => unreachable!(),
    }
}

/// After it moved, the same surface does not move it again: what is left of the difference is nothing.
#[kani::proof]
fn a_settled_model_stays_settled() {
    let state = any_placement();
    let moved = room_step(state, RoomEvent::Look { height: kani::any(), is_whole: kani::any() });
    kani::assume(matches!(moved.effect, RoomEffect::Shift { .. } | RoomEffect::Stand));
    let left: i32 = kani::any();
    kani::assume(left.unsigned_abs() < ROOM_REST);
    let again = room_step(moved.next, RoomEvent::Look { height: Some(left), is_whole: kani::any() });
    assert!(again.effect == RoomEffect::None && again.next == moved.next);
}

/// Once down, only the person takes it up again.
#[kani::proof]
fn only_the_person_takes_the_model_up() {
    let state = any_placement();
    kani::assume(matches!(state.phase, RoomPhase::Standing | RoomPhase::Held));
    let event = any_room_event();
    let next = room_step(state, event).next;
    assert!(matches!(next.phase, RoomPhase::Standing | RoomPhase::Held) || event == RoomEvent::PlaceAgain);
}

/// A steady surface is always found, in under a second of looks.
#[kani::proof]
#[kani::unwind(10)]
fn a_steady_surface_is_found() {
    let mut state = any_placement();
    kani::assume(placement_holds(&state) && matches!(state.phase, RoomPhase::Hanging | RoomPhase::Floating));
    let (height, is_whole) = (kani::any(), kani::any());
    for _ in 0..ROOM_LOOKS_PATCH {
        if matches!(state.phase, RoomPhase::Hanging | RoomPhase::Floating) {
            state = room_step(state, RoomEvent::Look { height: Some(height), is_whole }).next;
        }
    }
    assert!(state.phase == RoomPhase::Standing);
}
