use crate::protocol::*;

fn any_sharpness() -> RoomSharpness {
    RoomSharpness {
        level: kani::any(),
        late: kani::any(),
        spare: kani::any(),
        best: kani::any(),
        before: kani::any(),
        is_pointless: kani::any(),
    }
}

fn sharpness_holds(s: &RoomSharpness) -> bool {
    usize::from(s.level) < ROOM_SIDES.len() && s.late < SHARPNESS_LATE && s.spare < SHARPNESS_SPARE
}

#[kani::proof]
fn sharpness_invariant_is_inductive() {
    assert!(sharpness_holds(&room_sharpness_initial()));
    let state = any_sharpness();
    kani::assume(sharpness_holds(&state));
    let next = room_sharpness(state, kani::any(), kani::any());
    assert!(sharpness_holds(&next));
    // One level at a time, and never less than the last side in the list.
    assert!(next.level.abs_diff(state.level) <= 1 && room_side(next) >= 60 && room_side(next) <= 100);
}

/// Points are given up only for a picture that was late, after others that were.
#[kani::proof]
fn pictures_in_time_never_lose_points() {
    let state = any_sharpness();
    let (time, refresh) = (kani::any(), kani::any());
    kani::assume(sharpness_holds(&state));
    let next = room_sharpness(state, time, refresh);
    if next.level > state.level {
        assert!(is_late(time, refresh) && state.late + 1 == SHARPNESS_LATE);
    }
}

/// Late pictures are never just put up with: they are counted until there is a decision, which is fewer points while
/// there are any to give up and it helps.
#[kani::proof]
fn late_pictures_always_lead_to_a_decision() {
    let state = any_sharpness();
    let (time, refresh) = (kani::any(), kani::any());
    kani::assume(sharpness_holds(&state) && is_late(time, refresh) && !state.is_pointless);
    let next = room_sharpness(state, time, refresh);
    let is_last = usize::from(state.level) == ROOM_SIDES.len() - 1;
    assert!(next.late == state.late + 1 || next.level == state.level + 1 || next.is_pointless || is_last);
}

/// Points that bought no time come back, and the room stays as it is from then on.
#[kani::proof]
fn points_are_not_given_up_for_nothing() {
    let state = any_sharpness();
    let (time, refresh) = (kani::any(), kani::any());
    kani::assume(sharpness_holds(&state));
    let next = room_sharpness(state, time, refresh);
    // As slow as at the level before, and late long enough to say so.
    let is_decided = state.late + 1 == SHARPNESS_LATE && is_late(time, refresh);
    if !state.is_pointless && state.level > 0 && is_decided && state.best.min(time) >= state.before && state.before > 0 {
        assert!(next.level == state.level - 1 && next.is_pointless);
    }
    if state.is_pointless {
        assert!(next == state);
    }
}

/// It settles. A picture takes some time whatever its size and some for each point. When the room gets its points back
/// because of such a time, the next picture is in time as well, so it does not go to and fro.
#[kani::proof]
fn points_that_come_back_can_stay() {
    let state = any_sharpness();
    let (fixed, each, refresh): (u16, u8, u16) = (kani::any(), kani::any(), kani::any());
    kani::assume(sharpness_holds(&state));
    let time = |s: RoomSharpness| u32::from(fixed) + u32::from(each) * room_side(s) * room_side(s) / 100;
    let next = room_sharpness(state, time(state), u32::from(refresh));
    if next.level < state.level && !next.is_pointless {
        assert!(!is_late(time(next), u32::from(refresh)));
    }
}
