use crate::protocol::*;

fn any_run() -> FieldRun {
    let phase = match kani::any::<u8>() % 3 {
        0 => FieldPhase::Resting,
        1 => FieldPhase::Working { steps: kani::any() },
        _ => FieldPhase::Waiting,
    };
    FieldRun {
        phase,
        is_away: kani::any(),
        is_hot: kani::any(),
        has_other: kani::any(),
        is_stopped: kani::any(),
        done: kani::any(),
        least: kani::any(),
        idle: kani::any(),
        pace: kani::any(),
    }
}

fn any_field_event() -> FieldEvent {
    match kani::any::<u8>() % 6 {
        0 => FieldEvent::Asked,
        1 => FieldEvent::Done { missing: kani::any(), microseconds: kani::any(), goal: kani::any() },
        2 => FieldEvent::Failed,
        3 => FieldEvent::Stopped,
        4 => FieldEvent::Away { is_away: kani::any() },
        _ => FieldEvent::Hot { is_hot: kani::any() },
    }
}

fn holds(s: &FieldRun) -> bool {
    if s.done >= FIELD_STEPS {
        return false;
    }
    let steps = match s.phase {
        FieldPhase::Working { steps } => steps >= 1 && steps <= FIELD_BATCH_STEPS && s.done + steps <= FIELD_STEPS,
        FieldPhase::Waiting => (s.is_away || s.is_hot) && !s.has_other && !s.is_stopped,
        FieldPhase::Resting => !s.is_stopped,
    };
    s.idle < FIELD_PATIENCE && s.idle <= s.done && s.pace >= 1 && s.pace <= FIELD_BATCH_STEPS && steps
}

#[kani::proof]
fn field_run_invariant_is_inductive() {
    assert!(holds(&field_run_initial(kani::any(), kani::any(), kani::any())));
    let state = any_run();
    kani::assume(holds(&state));
    assert!(holds(&field_run(state, any_field_event()).next));
}

/// Nothing is handed to the graphics processor while the app is away, the phone too hot, the work unwanted, or another
/// batch still there. And whatever says `Run` is what the state says runs.
#[kani::proof]
fn a_batch_begins_only_when_it_may() {
    let state = any_run();
    kani::assume(holds(&state));
    let event = any_field_event();
    let step = field_run(state, event);
    if let FieldEffect::Run { steps } = step.effect {
        assert!(!step.next.is_away && !step.next.is_hot && !step.next.is_stopped);
        assert!(step.next.phase == FieldPhase::Working { steps });
        assert!(!matches!(state.phase, FieldPhase::Working { .. }) || matches!(event, FieldEvent::Done { .. }));
    }
}

/// While a batch runs it is remembered until it is done or given up, so its memory is never let go too early.
#[kani::proof]
fn a_running_batch_is_never_forgotten() {
    let state = any_run();
    kani::assume(holds(&state) && matches!(state.phase, FieldPhase::Working { .. }));
    let event = any_field_event();
    kani::assume(!matches!(event, FieldEvent::Done { .. } | FieldEvent::Failed));
    let step = field_run(state, event);
    assert!(step.next.phase == state.phase && step.effect == FieldEffect::None);
}

/// Once stopped, a run hands over nothing and begins nothing: the next word from the graphics processor ends it.
#[kani::proof]
fn a_stopped_run_ends_with_its_batch() {
    let state = any_run();
    kani::assume(holds(&state) && state.is_stopped);
    let event = if kani::any() {
        FieldEvent::Failed
    } else {
        FieldEvent::Done { missing: kani::any(), microseconds: kani::any(), goal: kani::any() }
    };
    let step = field_run(state, event);
    assert!(step.effect == FieldEffect::Drop && step.next.phase == FieldPhase::Resting);
}

/// It hands over a correction only when that reached the goal.
#[kani::proof]
fn only_what_reached_its_goal_is_handed_over() {
    let state = any_run();
    kani::assume(holds(&state));
    let event = any_field_event();
    if field_run(state, event).effect == FieldEffect::Finish {
        assert!(matches!(event, FieldEvent::Done { missing: Some(missing), goal, .. } if missing <= goal));
    }
}

/// Every batch either ends the run or brings it nearer to its last step, so no run goes on for ever.
#[kani::proof]
fn a_run_comes_to_an_end() {
    let state = any_run();
    kani::assume(holds(&state) && matches!(state.phase, FieldPhase::Working { .. }));
    let next = field_run(state, FieldEvent::Done { missing: kani::any(), microseconds: kani::any(), goal: kani::any() }).next;
    assert!(next.phase == FieldPhase::Resting || next.done > state.done);
}

/// A run that waits goes on as soon as the app is back and the phone cool, with what it had.
#[kani::proof]
fn a_waiting_run_goes_on() {
    let state = any_run();
    kani::assume(holds(&state) && state.phase == FieldPhase::Waiting);
    let event = if kani::any() { FieldEvent::Away { is_away: false } } else { FieldEvent::Hot { is_hot: false } };
    let step = field_run(state, event);
    assert!(step.next.done == state.done && step.next.least == state.least);
    if !step.next.is_away && !step.next.is_hot {
        assert!(matches!(step.effect, FieldEffect::Run { .. }));
    }
}

/// However short the batches are, it gives a solve time to get going, unless it may not go on and somebody else can.
#[kani::proof]
fn it_never_gives_up_early() {
    let state = any_run();
    kani::assume(holds(&state));
    let event = any_field_event();
    let numbers = matches!(event, FieldEvent::Done { missing: Some(_), .. });
    let FieldPhase::Working { steps } = state.phase else { return };
    if numbers && field_run(state, event).effect == FieldEffect::GiveUp {
        let may = !state.is_away && !state.is_hot;
        assert!(state.done + steps >= FIELD_PATIENCE || (state.has_other && !may));
    }
}

/// Where somebody else can go on, a run that wants to do steps hears at once that it may, or that it is given up.
#[kani::proof]
fn it_never_waits_where_another_can_go_on() {
    let state = any_run();
    kani::assume(holds(&state) && state.has_other);
    let event = any_field_event();
    let step = field_run(state, event);
    assert!(step.next.has_other && step.next.phase != FieldPhase::Waiting);
    let is_new = matches!(event, FieldEvent::Asked) && state.phase == FieldPhase::Resting;
    let is_done = matches!(event, FieldEvent::Done { .. } | FieldEvent::Failed) && matches!(state.phase, FieldPhase::Working { .. });
    if is_new || is_done {
        assert!(step.effect != FieldEffect::None);
    }
}

/// A larger grid is never less worth it, a solid never less than heat on the same grid, and nothing at all never is.
#[kani::proof]
fn what_is_worth_it_stays_so_when_it_grows() {
    let (nodes, more): (u64, u64) = (kani::any(), kani::any());
    kani::assume(more >= nodes);
    assert!(!field_is_worth(nodes, 1) || (field_is_worth(more, 1) && field_is_worth(nodes, 3)));
    assert!(!field_is_worth(nodes, 3) || field_is_worth(more, 3));
    assert!(!field_is_worth(0, 3));
}
