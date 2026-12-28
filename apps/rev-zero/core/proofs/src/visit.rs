use crate::protocol::*;

fn any_visit() -> Visit {
    let stage = match kani::any::<u8>() % 3 {
        0 => VisitStage::Rest,
        1 => VisitStage::Flying,
        _ => VisitStage::Opening,
    };
    Visit { stage, piece: kani::any(), next: kani::any() }
}

fn any_event() -> VisitEvent {
    match kani::any::<u8>() % 4 {
        0 => VisitEvent::Tapped { piece: kani::any() },
        1 => VisitEvent::ListReturned,
        2 => VisitEvent::Landed,
        _ => VisitEvent::Opened,
    }
}

/// Something waits only while another one is being opened, and never the same one.
fn holds(visit: Visit) -> bool {
    visit.next.is_none() || visit.stage == VisitStage::Opening && visit.next != Some(visit.piece)
}

#[kani::proof]
fn a_visit_starts_and_stays_sound() {
    assert!(holds(visit_initial()));
    let visit = any_visit();
    kani::assume(holds(visit));
    assert!(holds(visit_step(visit, any_event()).visit));
}

/// The last tap wins. What was tapped last is what the person gets, whatever else happens, unless they pull the list
/// open again before anything was left.
#[kani::proof]
fn the_last_tap_wins() {
    let (visit, event) = (any_visit(), any_event());
    kani::assume(holds(visit));
    let (before, step) = (visit_goal(visit), visit_step(visit, event));
    let after = visit_goal(step.visit);
    match event {
        VisitEvent::Tapped { piece } => assert!(after == Some(piece)),
        VisitEvent::ListReturned if visit.stage == VisitStage::Flying => assert!(after.is_none() && step.effect == VisitEffect::TurnBack),
        // It is over once the one that is open is the one that was wanted.
        VisitEvent::Opened if visit.stage == VisitStage::Opening => assert!(after == visit.next && (after.is_some() || before == Some(visit.piece))),
        _ => assert!(after == before),
    }
}

/// One project is opened at a time, only after its own picture has landed, and never one that somebody turned away from.
#[kani::proof]
fn one_at_a_time_is_opened() {
    let (visit, event) = (any_visit(), any_event());
    kani::assume(holds(visit));
    let step = visit_step(visit, event);
    if let VisitEffect::Open { piece } = step.effect {
        assert!(visit.stage == VisitStage::Flying && event == VisitEvent::Landed);
        assert!(visit_goal(visit) == Some(piece) && step.visit.stage == VisitStage::Opening);
    }
    if visit.stage == VisitStage::Opening && event != VisitEvent::Opened {
        assert!(step.visit.stage == VisitStage::Opening && step.visit.piece == visit.piece && step.effect == VisitEffect::None);
    }
    // A picture flies exactly when the rule says so.
    assert!((step.visit.stage == VisitStage::Flying && step.visit != visit) == matches!(step.effect, VisitEffect::Fly { .. }));
}

/// It never hangs: a landing and an opening bring it to rest, or on to what was tapped meanwhile.
#[kani::proof]
fn a_visit_ends() {
    let visit = any_visit();
    kani::assume(holds(visit));
    let landed = visit_step(visit, VisitEvent::Landed).visit;
    let opened = visit_step(landed, VisitEvent::Opened).visit;
    assert!(opened.stage == VisitStage::Rest || visit.next == Some(opened.piece));
}
