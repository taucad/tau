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

fn any_point() -> AimPoint {
    AimPoint { x: kani::any(), y: kani::any(), z: kani::any() }
}

fn any_axis() -> AimAxis {
    [AimAxis::X, AimAxis::Y, AimAxis::Z][kani::any_where::<usize, _>(|place| *place < 3)]
}

fn any_sight() -> AimSight {
    let cut = kani::any::<bool>().then(|| AimCut { axis: any_axis(), side: kani::any(), at: kani::any() });
    AimSight { aim: any_aim(), target: any_point(), radius: kani::any(), cut }
}

fn any_wish() -> AimWish {
    let cut = match kani::any_where::<u8, _>(|kind| *kind < 3) {
        0 => AimCutting::Same,
        1 => AimCutting::Closed,
        _ => AimCutting::Across { axis: any_axis(), at: kani::any() },
    };
    AimWish {
        side: kani::any::<bool>().then(|| AimSide { aim: any_aim(), cut: kani::any::<bool>().then(any_axis) }),
        former: kani::any::<bool>().then(any_sight),
        goes_to_focus: kani::any(),
        right: kani::any(),
        up: kani::any(),
        closer: None,
        point: kani::any::<bool>().then(any_point),
        radius: kani::any(),
        cut,
    }
}

/// Whatever numbers a model gives, the camera ends at a place that there is, on a side that there is.
#[kani::proof]
fn a_picture_is_taken_from_a_place_that_there_is() {
    let AimAnswer::Seen { sight } = aim_sight(any_wish(), any_point(), kani::any(), any_aim()) else { return };
    assert!(0.01 <= sight.radius && sight.radius <= 1e7);
    assert!(sight.target.x.is_finite() && sight.target.y.is_finite() && sight.target.z.is_finite());
    assert!(0 <= sight.aim.yaw && sight.aim.yaw < TURN && -UPRIGHT <= sight.aim.pitch && sight.aim.pitch <= UPRIGHT);
}

/// The same of a picture that is taken from nearer, by any number at all.
#[kani::proof]
fn nearer_never_goes_too_near() {
    let mut wish = any_wish();
    (wish.radius, wish.point, wish.closer) = (None, None, Some(kani::any()));
    let AimAnswer::Seen { sight } = aim_sight(wish, any_point(), kani::any(), any_aim()) else { return };
    assert!(0.01 <= sight.radius && sight.radius <= 1e7);
}

/// A cut that is asked for takes away the half before the camera. One that is closed is gone, and another subject brings no
/// cut along from the one before.
#[kani::proof]
fn a_cut_is_the_one_that_was_asked_for() {
    let wish = any_wish();
    let AimAnswer::Seen { sight } = aim_sight(wish, any_point(), kani::any(), any_aim()) else { return };
    match wish.cut {
        AimCutting::Closed => assert!(sight.cut.is_none()),
        AimCutting::Across { axis, .. } => {
            let cut = sight.cut.unwrap();
            assert!(cut.axis == axis && aim_side(sight.aim, axis) == Some(cut.side));
        }
        AimCutting::Same if wish.side.is_none_or(|side| side.cut.is_none()) && (wish.goes_to_focus || wish.former.is_none()) => assert!(sight.cut.is_none()),
        AimCutting::Same => {}
    }
}

/// To ask for the same picture again gives the same one, so an agent can go on from what it saw.
#[kani::proof]
fn a_picture_can_be_taken_again() {
    let former = any_sight();
    let wish = AimWish {
        side: None, former: Some(former), goes_to_focus: false, right: 0, up: 0, closer: None, point: None, radius: None, cut: AimCutting::Same,
    };
    if let Some(cut) = former.cut { kani::assume(!cut.at.is_nan()) }
    match aim_sight(wish, any_point(), kani::any(), any_aim()) {
        AimAnswer::Seen { sight } => assert!(sight == former),
        answer => assert!(answer == AimAnswer::OutOfReach),
    }
}

/// Every side with a name is a place that there is, and one that cuts the model open sees its cut.
#[kani::proof]
fn a_side_with_a_name_sees_its_cut() {
    let named: NamedSide = match kani::any::<u8>() {
        0 => NamedSide::Corner,
        1 => NamedSide::Front,
        2 => NamedSide::Back,
        3 => NamedSide::Left,
        4 => NamedSide::Right,
        5 => NamedSide::Top,
        6 => NamedSide::Bottom,
        7 => NamedSide::InsideFromFront,
        8 => NamedSide::InsideFromRight,
        _ => NamedSide::InsideFromTop,
    };
    let side = side_of(named);
    assert!(aim_turned(side.aim, 0, 0) == side.aim);
    assert!(side.cut.is_none_or(|axis| aim_side(side.aim, axis).is_some()));
    kani::cover!(side.cut.is_some());
}
