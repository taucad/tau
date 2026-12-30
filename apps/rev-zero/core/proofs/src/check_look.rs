use crate::protocol::*;

fn any_side() -> CutSide {
    match crate::any_below(3) {
        0 => CutSide::Front,
        1 => CutSide::Right,
        _ => CutSide::Top,
    }
}

fn any_look() -> CheckLook {
    let cut = kani::any::<bool>().then(|| CheckCut { side: any_side(), share: kani::any() });
    CheckLook { field: kani::any(), cut, needs_cut: kani::any(), is_enlarged: kani::any() }
}

fn any_event() -> CheckLookEvent {
    match crate::any_below(6) {
        0 => CheckLookEvent::Field { place: kani::any(), count: kani::any() },
        1 => CheckLookEvent::Painted { has_surface: kani::any() },
        2 => CheckLookEvent::Cut,
        3 => CheckLookEvent::Turn,
        4 => CheckLookEvent::Move { share: kani::any() },
        _ => CheckLookEvent::Enlarge,
    }
}

/// The cut is somewhere in the model, and what can only be seen in a cut is seen.
fn is_sound(look: CheckLook) -> bool {
    look.cut.is_none_or(|cut| cut.share >= 0.0 && cut.share <= 1.0) && (!look.needs_cut || look.cut.is_some())
}

#[kani::proof]
fn what_can_only_be_seen_in_a_cut_has_one() {
    assert!(is_sound(check_look_initial()));
    let look = any_look();
    kani::assume(is_sound(look));
    assert!(is_sound(check_look_step(look, any_event())));
}

/// A field that is not there is never picked, and only a pick changes which one it is.
#[kani::proof]
fn only_a_field_that_is_there_is_shown() {
    let (look, event) = (any_look(), any_event());
    let next = check_look_step(look, event);
    match event {
        CheckLookEvent::Field { place, count } if place < count => assert!(next.field == place),
        _ => assert!(next.field == look.field),
    }
}

/// Turning a cut comes round to where it began, by way of the other two sides.
#[kani::proof]
fn a_cut_turns_through_every_side() {
    let look = any_look();
    kani::assume(look.cut.is_some());
    let side = |look: CheckLook| look.cut.map(|cut| cut.side);
    let one = check_look_step(look, CheckLookEvent::Turn);
    let two = check_look_step(one, CheckLookEvent::Turn);
    let three = check_look_step(two, CheckLookEvent::Turn);
    assert!(side(one) != side(look) && side(two) != side(look) && side(two) != side(one));
    assert!(side(three) == side(look));
}

/// The face of a cut does not bend, so neither does the model around it.
#[kani::proof]
fn a_model_that_is_cut_open_is_not_bent() {
    let (look, bends, enlarged) = (any_look(), kani::any(), kani::any());
    let drawn = bending_drawn(look, bends, enlarged);
    assert!(drawn == 0 || (bends && look.cut.is_none()));
    assert!(!bends || look.cut.is_some() || drawn == if look.is_enlarged { enlarged } else { 1 });
}

/// The cut is between the two ends of the model, wherever the slider is.
#[kani::proof]
fn a_cut_is_within_the_model() {
    let (share, least, most): (f64, f64, f64) = (kani::any(), kani::any(), kani::any());
    kani::assume(share >= 0.0 && share <= 1.0 && least.abs() <= 1e9 && most.abs() <= 1e9 && least <= most);
    let at = cut_offset(share, least, most);
    assert!(at >= least && at <= most);
}

/// The error in all is never less than either half of it, and unknown when one half is.
#[kani::proof]
#[kani::solver(cadical)]
fn an_error_is_known_only_as_a_whole() {
    let (solver, grid): (Option<f64>, Option<f64>) = (kani::any(), kani::any());
    match off_in_all(solver, grid) {
        Some(off) => assert!(solver.is_some_and(|half| off >= half) && grid.is_some_and(|half| off >= half)),
        None => assert!(!solver.is_some_and(|half| half >= 0.0) || !grid.is_some_and(|half| half >= 0.0)),
    }
}

/// The last moment is as long as each of them. For up to 255 moments of up to 255
/// bytes each.
#[kani::proof]
#[kani::solver(cadical)]
fn the_last_moment_is_as_long_as_each() {
    let (each, moments): (u8, u8) = (kani::any(), kani::any());
    let (each, moments) = (u32::from(each), u32::from(moments));
    let last = last_moment(each * moments.max(1), moments);
    assert!(last == each);
}
