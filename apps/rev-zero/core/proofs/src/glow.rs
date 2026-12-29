use crate::protocol::*;

fn any_glow() -> RoomGlow {
    RoomGlow { shown: kani::any(), goal: kani::any() }
}

fn any_event() -> GlowEvent {
    if kani::any() { GlowEvent::Seen { level: kani::any() } } else { GlowEvent::Passed { milliseconds: kani::any() } }
}

fn glow_holds(s: &RoomGlow) -> bool {
    let range = GLOW_LEAST..=GLOW_MOST;
    range.contains(&s.shown) && range.contains(&s.goal)
}

/// However dark the picture of the room is, the model is never darker than the least. Only the person goes beyond.
#[kani::proof]
fn glow_invariant_is_inductive() {
    assert!(glow_holds(&room_glow_initial()));
    let state = any_glow();
    kani::assume(glow_holds(&state));
    let next = room_glow(state, any_event());
    assert!(glow_holds(&next));
    assert!(room_glow_shown(next, 0) == next.shown);
    let own = kani::any();
    let shown = room_glow_shown(next, own);
    assert!(shown >= GLOW_LEAST - GLOW_OWN && shown <= GLOW_MOST + GLOW_OWN);
}

/// A picture of the room never changes the light at once, and time never takes it past the goal or faster than its pace.
#[kani::proof]
fn glow_never_jumps() {
    let state = any_glow();
    kani::assume(glow_holds(&state));
    let event = any_event();
    let next = room_glow(state, event);
    match event {
        GlowEvent::Seen { .. } => assert!(next.shown == state.shown),
        GlowEvent::Passed { milliseconds } => {
            assert!(next.goal == state.goal);
            assert!(next.shown.abs_diff(state.shown) <= (milliseconds / GLOW_PACE).max(1));
            let (before, after) = (state.shown.abs_diff(state.goal), next.shown.abs_diff(state.goal));
            // It arrives, too: every step brings it nearer.
            assert!(after < before || before == 0 && after == 0);
            assert!((next.shown >= state.goal) == (state.shown >= state.goal) || after == 0);
        }
    }
}

/// Pictures that differ by less than a third of a power of two from the one that set the goal leave it alone.
#[kani::proof]
fn a_restless_picture_changes_nothing() {
    let state = any_glow();
    let (level, other): (i32, i32) = (kani::any(), kani::any());
    kani::assume(glow_holds(&state) && level.abs_diff(other) <= 333);
    let settled = RoomGlow { goal: wanted(level), ..state };
    assert!(room_glow(settled, GlowEvent::Seen { level: other }) == settled);
}

/// A brighter room never makes the model darker.
#[kani::proof]
fn more_light_is_never_less() {
    let (level, other): (i32, i32) = (kani::any(), kani::any());
    kani::assume(level <= other);
    assert!(wanted(level) <= wanted(other));
}
