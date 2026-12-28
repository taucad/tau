use crate::protocol::*;

fn any_sharpness() -> RoomSharpness {
    RoomSharpness { level: kani::any(), late: kani::any(), spare: kani::any() }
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
        assert!(time > refresh && state.late + 1 == SHARPNESS_LATE);
    }
}

/// A room that is late every time has fewer points after `SHARPNESS_LATE` pictures, until it is at the last level.
#[kani::proof]
fn late_pictures_always_lead_to_fewer_points() {
    let state = any_sharpness();
    let (time, refresh) = (kani::any(), kani::any());
    kani::assume(sharpness_holds(&state) && time > refresh);
    let next = room_sharpness(state, time, refresh);
    assert!(next.late == state.late + 1 || usize::from(next.level) == ROOM_SIDES.len() - 1 || next.level == state.level + 1);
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
    if next.level < state.level {
        assert!(time(next) <= u32::from(refresh));
    }
}
