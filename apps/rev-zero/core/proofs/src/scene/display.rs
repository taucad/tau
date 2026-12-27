//! One lane, from any state that its rules can leave behind. `specs/scene/SceneDisplay.tla` has the same rules for
//! several lanes, surfaces and jobs. Its properties are named in the comments.

use crate::protocol::scene::*;

type Drawing = Drawn<u8, u8>;
type OneLane = Lane<u8, u8>;

/// Earlier shapes in the picture. One more is left free in the list for the step.
const SEEN: usize = 2;

fn any_named() -> Named<u8, u8> {
    Named { shape: kani::any(), beside: kani::any() }
}

fn any_drawing(turn: u64) -> Drawing {
    let at = kani::any();
    kani::assume(at <= turn);
    Drawn { named: any_named(), turn: at }
}

fn any_lane() -> OneLane {
    let kind = match crate::any_below(3) {
        0 => Kind::Screen,
        1 => Kind::Camera,
        _ => Kind::Measure,
    };
    let turn = kani::any();
    kani::assume(turn < u64::MAX - 4);
    let want = match crate::any_below(6) {
        0 => Want::Unknown,
        1 => Want::Nothing,
        2 => Want::Shape(any_named()),
        3 => Want::Lost(any_named()),
        4 => Want::GaveUp(any_named()),
        _ => Want::Refused(any_named()),
    };
    let mut seen = List::new();
    for _ in 0..crate::any_below(SEEN + 1) {
        seen.push(any_drawing(turn));
    }
    let draws = if kani::any() { Some(any_drawing(turn)) } else { None };
    let asked = if kani::any() { Some(any_drawing(turn)) } else { None };
    let lane = Lane { kind, want, draws, seen, turn, asked };
    kani::assume(sound(&lane));
    lane
}

/// What holds of a lane after every step.
fn sound(lane: &OneLane) -> bool {
    let turns = lane.draws.iter().all(|drawn| drawn.turn <= lane.turn)
        && lane.seen.iter().all(|seen| seen.turn <= lane.turn)
        && lane.asked.iter().all(|asked| asked.turn <= lane.turn);
    // A shape is drawn or it is an earlier one, and an earlier one is listed once.
    let mut apart = true;
    for (place, seen) in lane.seen.iter().enumerate() {
        apart &= !lane.is_drawn(&seen.named.shape);
        apart &= lane.seen.iter().skip(place + 1).all(|other| other.named.shape != seen.named.shape);
    }
    // Only the screen and the room morph. A camera draws nothing for an item without a shape.
    let kind = lane.kind == Kind::Screen || (lane.seen.is_empty() && (lane.wanted().is_some() || lane.draws.is_none()));
    // What is drawn as wanted is drawn with what stands beside it now, and as the newest.
    let newest = match (lane.wanted(), &lane.draws) {
        (Some(named), Some(drawn)) if drawn.named.shape == named.shape => {
            drawn.named == *named && drawn.turn == lane.turn
        }
        _ => true,
    };
    // A shape that the item wants is not left among the earlier ones.
    let taken = lane.wanted().is_none_or(|named| lane.seen.iter().all(|seen| seen.named.shape != named.shape));
    turns && apart && kind && newest && taken
}

fn any_standing() -> Standing {
    match crate::any_below(3) {
        0 => Standing::Built,
        1 => Standing::Missing,
        _ => Standing::Lost,
    }
}

fn shows(lane: &OneLane, shape: u8) -> bool {
    lane.is_drawn(&shape) || lane.seen.iter().any(|seen| seen.named.shape == shape)
}

/// `FadesAreKept` and `KeepsLastGood`: whatever a screen shows it goes on showing, until it is told that it is gone.
fn keeps(before: &OneLane, after: &OneLane) {
    let shape = kani::any();
    if before.kind == Kind::Screen && shows(before, shape) {
        assert!(shows(after, shape));
    }
    if before.kind == Kind::Screen && before.draws.is_some() {
        assert!(after.draws.is_some());
    }
}

/// A new lane is sound, so with the harnesses below every lane is.
#[kani::proof]
#[kani::unwind(6)]
fn a_new_lane_is_sound() {
    for kind in [Kind::Screen, Kind::Camera, Kind::Measure] {
        assert!(sound(&OneLane::new(kind)));
    }
}

/// `ShowsWhatIsBuilt`: a lane takes a shape that is built in the step in which its item comes to want it. A shape that
/// cannot be made is not waited for.
#[kani::proof]
#[kani::unwind(6)]
fn a_look_brings_what_is_built() {
    let before = any_lane();
    let mut after = before.clone();
    let answer = if kani::any() { Some(any_named()) } else { None };
    let standing = any_standing();
    let building = if kani::any() { Some(kani::any()) } else { None };
    after.looked(answer, standing, building.as_ref());
    assert!(sound(&after));
    keeps(&before, &after);
    match answer {
        None => assert!(after.want == Want::Nothing && !after.needs_build()),
        Some(named) => {
            if standing == Standing::Built {
                assert!(after.want == Want::Shape(named));
                assert!(after.draws == Some(Drawn { named, turn: after.turn }));
            }
            if standing == Standing::Lost {
                assert!(!after.needs_build());
            }
            if standing == Standing::Missing {
                assert_eq!(after.needs_build(), !shows(&before, named.shape));
            }
            // The same shape again is no new turn: only what stands beside it is replaced.
            if before.wanted().is_some_and(|old| old.shape == named.shape) && before.is_drawn(&named.shape) {
                assert!(after.turn == before.turn && after.seen == before.seen);
            }
            if building == Some(named.shape) && standing != Standing::Lost {
                assert!(after.asked == Some(Drawn { named, turn: after.turn }));
            }
        }
    }
}

/// A build remembers the lane exactly when its item wants the shape then.
#[kani::proof]
#[kani::unwind(6)]
fn a_build_remembers_who_wants_it() {
    let before = any_lane();
    let mut after = before.clone();
    let shape: u8 = kani::any();
    after.begins(&shape);
    assert!(sound(&after));
    let wants = before.wanted().is_some_and(|named| named.shape == shape);
    assert_eq!(after.asked.is_some(), wants);
    assert!(after.asked.iter().all(|asked| asked.named.shape == shape && asked.turn == before.turn));
    assert!(after.want == before.want && after.draws == before.draws && after.seen == before.seen);
}

/// `ShowsWhatIsHeld`, `EveryBuildShows`, `ForwardOnly`: when a build ends, a lane takes the shape its item wants if that
/// is built now. Otherwise a screen takes the shape of the build, if the item wanted it since it began and what is drawn
/// is older. No lane goes back to an older shape.
#[kani::proof]
#[kani::unwind(6)]
fn a_build_that_ends_shows() {
    let before = any_lane();
    let shape: u8 = kani::any();
    kani::assume(before.asked.iter().all(|asked| asked.named.shape == shape));
    let how = match crate::any_below(3) {
        0 => Ended::Made,
        1 => Ended::Failed,
        _ => Ended::Passing,
    };
    let standing = any_standing();
    let built: bool = kani::any();
    let about = match &before.want {
        Want::Shape(named) | Want::GaveUp(named) => Some(named.shape),
        _ => None,
    };
    kani::assume(about != Some(shape) || built == (standing == Standing::Built));
    let mut after = before.clone();
    after.build_ended(&shape, how, standing, built);

    assert!(sound(&after));
    keeps(&before, &after);
    assert!(after.asked.is_none());
    if standing == Standing::Built {
        assert!(!after.needs_build());
        if let Some(about) = about {
            assert!(after.is_drawn(&about));
        }
    }
    if standing == Standing::Lost || (how == Ended::Passing && about == Some(shape)) {
        assert!(!after.needs_build());
    }
    if let (Some(old), Some(new)) = (&before.draws, &after.draws) {
        assert!(old.turn <= new.turn);
    }
    if let (Some(asked), true, Kind::Screen) = (before.asked, built, before.kind) {
        assert!(after.draws.is_some_and(|drawn| drawn.turn >= asked.turn));
    }
    // A camera never draws what its item does not want.
    if before.kind != Kind::Screen && after.draws != before.draws {
        assert!(after.draws.is_none() || after.wanted().is_some_and(|named| after.is_drawn(&named.shape)));
    }
}

/// `NoFit`: nothing goes on drawing a shape that the graphics card has no room for, no item goes on wanting it, and the
/// lane goes back to the newest that can still be seen. A camera that only measures has nothing on the card.
#[kani::proof]
#[kani::unwind(6)]
fn a_shape_that_does_not_fit_is_given_back() {
    let before = any_lane();
    let mut after = before.clone();
    let shape: u8 = kani::any();
    after.refused(&shape);
    assert!(sound(&after));
    assert!(!after.holds(&shape));
    if before.kind == Kind::Measure {
        assert!(after == before);
        return;
    }
    assert!(!after.wanted().is_some_and(|named| named.shape == shape));
    let other: u8 = kani::any();
    if before.kind == Kind::Camera && after.wanted().is_none() {
        assert!(after.draws.is_none());
        return;
    }
    if other != shape {
        assert_eq!(shows(&after, other), shows(&before, other));
    }
    if before.is_drawn(&shape) {
        match &after.draws {
            None => assert!(before.seen.is_empty()),
            Some(now) => assert!(before.seen.iter().all(|seen| seen.turn <= now.turn)),
        }
    } else {
        assert!(after.draws == before.draws);
    }
}

/// A shape that has gone from the picture leaves the list, and nothing else changes.
#[kani::proof]
#[kani::unwind(6)]
fn what_has_gone_is_let_go() {
    let before = any_lane();
    let mut after = before.clone();
    let shape: u8 = kani::any();
    after.gone(&shape);
    assert!(sound(&after));
    assert!(after.draws == before.draws && after.want == before.want);
    let other: u8 = kani::any();
    assert_eq!(shows(&after, other), shows(&before, other) && (other != shape || before.is_drawn(&other)));
}

/// `PassedOverOnce`: the lane that is served needs a job, and none that needs one has waited longer. Somebody is served
/// whenever somebody needs it.
#[kani::proof]
#[kani::unwind(6)]
fn the_one_that_waited_longest_is_next() {
    let lanes: [(u8, u64); 4] = kani::any();
    let need = |lane: &(u8, u64)| match lane.0 % 3 {
        0 => Need::Nothing,
        1 => Need::Look,
        _ => Need::Build,
    };
    let next = next_in_turn(lanes.iter().map(|lane| (need(lane), lane.1)));
    assert_eq!(next.is_some(), lanes.iter().any(|lane| need(lane) != Need::Nothing));
    if let Some(next) = next {
        assert!(need(&lanes[next]) != Need::Nothing);
        assert!(lanes.iter().all(|lane| need(lane) == Need::Nothing || lanes[next].1 <= lane.1));
    }
}
