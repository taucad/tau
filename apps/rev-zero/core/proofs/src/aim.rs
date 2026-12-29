use crate::protocol::*;

const TURN: i32 = 36_000;
const UPRIGHT: i32 = 9_000;

fn any_aim() -> Aim {
    let (yaw, pitch) = (kani::any(), kani::any());
    kani::assume(0 <= yaw && yaw < TURN && -UPRIGHT <= pitch && pitch <= UPRIGHT);
    Aim { yaw, pitch }
}

/// Whatever a model asks for, the camera ends on a side that there is, and up stays up.
#[kani::proof]
fn a_turn_ends_on_a_side_that_there_is() {
    let aim = aim_turned(Aim { yaw: kani::any(), pitch: kani::any() }, kani::any(), kani::any());
    assert!(0 <= aim.yaw && aim.yaw < TURN && -UPRIGHT <= aim.pitch && aim.pitch <= UPRIGHT);
}

/// To turn by nothing or by a whole turn changes nothing, and turning back undoes a turn to the side.
#[kani::proof]
fn a_turn_can_be_taken_back() {
    let (aim, right) = (any_aim(), kani::any::<i32>());
    kani::assume(right != i32::MIN);
    assert!(aim_turned(aim, 0, 0) == aim && aim_turned(aim, TURN, 0) == aim);
    assert!(aim_turned(aim_turned(aim, right, 0), -right, 0) == aim);
}

/// The part that is taken away is the one before the camera: from the other side it is the other part, and from the named
/// sides it is the one that lies there.
#[kani::proof]
fn a_cut_is_open_towards_the_camera() {
    let aim = any_aim();
    let behind = aim_turned(aim, TURN / 2, 0);
    for axis in [AimAxis::X, AimAxis::Y] {
        assert!(aim_side(behind, axis) == aim_side(aim, axis).map(|side| !side));
    }
    let below = Aim { pitch: -aim.pitch, ..aim };
    assert!(aim_side(below, AimAxis::Z) == aim_side(aim, AimAxis::Z).map(|side| !side));
    let level = |yaw| Aim { yaw, pitch: 0 };
    assert!(aim_side(level(0), AimAxis::Y) == Some(false) && aim_side(level(TURN / 4), AimAxis::X) == Some(true));
    assert!(aim_side(level(0), AimAxis::X).is_none() && aim_side(level(0), AimAxis::Z).is_none());
    assert!(aim_side(Aim { yaw: 0, pitch: UPRIGHT }, AimAxis::Z) == Some(true));
}

/// There is always an axis to cut the model across from where the camera is.
#[kani::proof]
fn some_cut_is_seen_from_everywhere() {
    let aim = any_aim();
    assert!([AimAxis::X, AimAxis::Y, AimAxis::Z].into_iter().any(|axis| aim_side(aim, axis).is_some()));
}
