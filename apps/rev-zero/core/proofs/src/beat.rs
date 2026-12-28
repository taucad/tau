use crate::protocol::*;

fn any_beat() -> RoomBeat {
    RoomBeat { has_picture: kani::any(), first: kani::any(), ahead: kani::any(), waiting: kani::any() }
}

fn any_refresh() -> RoomRefresh {
    RoomRefresh { at: kani::any(), is_new: kani::any(), is_moving: kani::any(), is_carried: kani::any() }
}

/// Never more than two pictures wait, so the app never blocks on the screen, and no picture is guessed further ahead
/// than the camera's next one.
fn beat_holds(s: &RoomBeat) -> bool {
    s.waiting <= ROOM_WAITING && s.ahead <= ROOM_AHEAD && (s.has_picture || (s.ahead == 0 && s.waiting == 0))
}

#[kani::proof]
fn beat_invariant_is_inductive() {
    assert!(beat_holds(&room_beat_initial()));
    let state = any_beat();
    kani::assume(beat_holds(&state));
    assert!(beat_holds(&room_beat(state, any_refresh()).next));
    assert!(beat_holds(&room_beat_finished(state)));
}

/// What is counted as waiting is what was handed over, so the count never drifts and the room never stops for good.
#[kani::proof]
fn a_picture_waits_only_if_it_was_handed_over() {
    let state = any_beat();
    kani::assume(beat_holds(&state));
    let step = room_beat(state, any_refresh());
    if step.picture == RoomDrawing::Keep {
        assert!(step.next == state);
    } else {
        assert!(step.next.waiting == state.waiting + 1 && room_beat_finished(step.next).waiting == state.waiting);
    }
}

/// As soon as there is room for one, a new camera picture is drawn, with its own place of the phone and no guess.
#[kani::proof]
fn a_new_camera_picture_is_drawn_as_it_is() {
    let (state, refresh) = (any_beat(), any_refresh());
    kani::assume(beat_holds(&state) && refresh.is_new && state.waiting < ROOM_WAITING);
    let step = room_beat(state, refresh);
    assert!(step.picture == RoomDrawing::Draw { ahead: 0 } && step.next.first == refresh.at);
}

/// A model that moves is drawn at every refresh there is room for.
#[kani::proof]
fn a_moving_model_is_drawn_at_every_refresh() {
    let (state, refresh) = (any_beat(), any_refresh());
    kani::assume(beat_holds(&state) && state.has_picture && refresh.is_moving && state.waiting < ROOM_WAITING);
    assert!(matches!(room_beat(state, refresh).picture, RoomDrawing::Draw { .. }));
}

/// The expensive drawing happens for a new camera picture or a model that moves, and for nothing else.
#[kani::proof]
fn a_model_at_rest_is_drawn_once_for_each_camera_picture() {
    let (state, refresh) = (any_beat(), any_refresh());
    kani::assume(beat_holds(&state) && !refresh.is_new && !refresh.is_moving);
    assert!(!matches!(room_beat(state, refresh).picture, RoomDrawing::Draw { .. }));
}

/// A picture is turned only by the time that passed since it was first shown, and never when the model goes along with
/// the phone, because then the model would shake against the screen it hangs on.
#[kani::proof]
fn a_picture_is_turned_by_the_time_that_passed() {
    let (state, refresh) = (any_beat(), any_refresh());
    kani::assume(beat_holds(&state) && refresh.at >= state.first);
    let (RoomDrawing::Draw { ahead } | RoomDrawing::Turn { ahead }) = room_beat(state, refresh).picture else { return };
    assert!(u64::from(ahead) <= refresh.at - state.first || refresh.is_new);
    assert!(ahead == 0 || !(refresh.is_carried || refresh.is_new));
}

/// Between two camera pictures the room never steps back.
#[kani::proof]
fn a_picture_is_never_turned_back() {
    let (state, one, two) = (any_beat(), any_refresh(), any_refresh());
    kani::assume(beat_holds(&state) && !one.is_new && !two.is_new && !two.is_carried);
    kani::assume(state.first <= one.at && one.at <= two.at);
    let after = room_beat(state, one).next;
    if let RoomDrawing::Draw { ahead } | RoomDrawing::Turn { ahead } = room_beat(after, two).picture {
        // `state.ahead` may be any value the invariant allows, so only what `one` drew counts.
        assert!(after == state || ahead >= after.ahead);
    }
}
