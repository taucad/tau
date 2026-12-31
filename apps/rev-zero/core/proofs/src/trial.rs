use crate::protocol::*;

fn any_trial() -> TrialState {
    let stage = match kani::any::<u8>() % 5 {
        0 => TrialStage::Off,
        1 => TrialStage::Preparing,
        2 => TrialStage::Running,
        3 => TrialStage::Resting,
        _ => TrialStage::Keeping,
    };
    TrialState { stage, run: kani::any(), drawing: kani::any(), newest: kani::any(), is_held: kani::any() }
}

fn any_event() -> TrialEvent {
    let run = kani::any();
    match kani::any::<u8>() % 13 {
        0 => TrialEvent::Try,
        1 => TrialEvent::Again,
        2 => TrialEvent::Stop,
        3 => TrialEvent::Keep,
        4 => TrialEvent::Drawn { drawing: kani::any() },
        5 => TrialEvent::Ready { run },
        6 => TrialEvent::Failed { run },
        7 => TrialEvent::Still { run },
        8 => TrialEvent::Took,
        9 => TrialEvent::LetGo,
        12 => TrialEvent::Slid,
        10 => TrialEvent::Kept { run },
        _ => TrialEvent::NotKept { run },
    }
}

/// A program that is told something else has something to do again. A trial that is not ready, or is being kept, stays as it is.
#[kani::proof]
fn a_slider_wakes_it() {
    let before = any_good_trial();
    let TrialStep { trial, effect } = trial_step(before, TrialEvent::Slid);
    if before.stage == TrialStage::Resting {
        assert!(trial.stage == TrialStage::Running && effect == TrialEffect::Work { run: before.run });
        assert!(TrialState { stage: before.stage, ..trial } == before);
    } else {
        assert!(trial == before && effect == TrialEffect::None);
    }
}

/// A trial is of the newest drawing, except while the scene is taking it over. Only what is running is held.
fn trial_holds(t: &TrialState) -> bool {
    (t.drawing == t.newest || t.stage == TrialStage::Keeping) && (!t.is_held || t.stage == TrialStage::Running)
}

fn any_good_trial() -> TrialState {
    let trial = any_trial();
    kani::assume(trial_holds(&trial));
    trial
}

#[kani::proof]
fn trial_invariant_is_inductive() {
    assert!(trial_holds(&trial_initial(kani::any())));
    assert!(trial_holds(&trial_step(any_good_trial(), any_event()).trial));
}

/// Places of one drawing are never put on the parts of another. They would send every part somewhere else.
#[kani::proof]
fn two_drawings_never_mix() {
    let after = trial_step(any_good_trial(), any_event()).trial;
    assert!(!trial_is_shown(after) || after.drawing == after.newest);
    let drawing = kani::any();
    kani::assume(drawing != after.drawing);
    assert!(!trial_is_shown(trial_step(after, TrialEvent::Drawn { drawing }).trial));
}

/// Stop always works, at once, and the scene is back.
#[kani::proof]
fn stop_puts_everything_back() {
    let trial = any_good_trial();
    let step = trial_step(trial, TrialEvent::Stop);
    assert!(step.trial.stage == TrialStage::Off && !trial_is_shown(step.trial));
    assert!(step.effect == if trial.stage == TrialStage::Off { TrialEffect::None } else { TrialEffect::End });
}

/// The scene is asked for a change only by the person's Keep, once, and never while they still hold something. Until it
/// has answered it is not asked again.
#[kani::proof]
fn only_keep_changes_the_scene() {
    let (trial, event) = (any_good_trial(), any_event());
    let step = trial_step(trial, event);
    if let TrialEffect::Keep { run } = step.effect {
        assert!(event == TrialEvent::Keep && trial_can_be_kept(trial) && run == trial.run);
        assert!(step.trial.stage == TrialStage::Keeping);
        assert!(!matches!(trial_step(step.trial, any_event()).effect, TrialEffect::Keep { .. }));
    }
    // It is on its way only when it was asked for.
    if step.trial.stage == TrialStage::Keeping && trial.stage != TrialStage::Keeping {
        assert!(matches!(step.effect, TrialEffect::Keep { .. }));
    }
}

/// What an earlier run still has to say changes nothing.
#[kani::proof]
fn late_answers_are_ignored() {
    let (trial, run) = (any_good_trial(), kani::any());
    kani::assume(run != trial.run);
    let event = match kani::any::<u8>() % 5 {
        0 => TrialEvent::Ready { run },
        1 => TrialEvent::Failed { run },
        2 => TrialEvent::Still { run },
        3 => TrialEvent::Kept { run },
        _ => TrialEvent::NotKept { run },
    };
    assert!(trial_step(trial, event) == TrialStep { trial, effect: TrialEffect::None });
}

/// Each start has another number than the run before it, and reads the newest drawing.
#[kani::proof]
fn a_start_is_a_new_run() {
    let trial = any_good_trial();
    let step = trial_step(trial, any_event());
    if let TrialEffect::Prepare { run, drawing } = step.effect {
        assert!(run != trial.run && run == step.trial.run && drawing == step.trial.newest);
        assert!(step.trial.stage == TrialStage::Preparing);
    } else {
        assert!(step.trial.run == trial.run);
    }
}

/// The solver works exactly while the trial runs: whoever enters that stage tells it to, and whoever leaves it tells it
/// to wait, to start anew or to end.
#[kani::proof]
fn the_solver_works_only_while_it_runs() {
    let trial = any_good_trial();
    let step = trial_step(trial, any_event());
    let (was, is) = (trial.stage == TrialStage::Running, step.trial.stage == TrialStage::Running);
    assert!(matches!(step.effect, TrialEffect::Work { .. }) == (!was && is));
    assert!(!was || is || step.effect != TrialEffect::None);
}

/// A scene that changes under a trial starts it again, unless that change can be the trial's own.
#[kani::proof]
fn a_change_starts_it_again() {
    let (trial, drawing) = (any_good_trial(), kani::any());
    kani::assume(drawing != trial.newest);
    let after = trial_step(trial, TrialEvent::Drawn { drawing });
    match trial.stage {
        TrialStage::Off | TrialStage::Keeping => assert!(after.trial.stage == trial.stage && after.effect == TrialEffect::None),
        _ => assert!(matches!(after.effect, TrialEffect::Prepare { drawing: read, .. } if read == drawing)),
    }
}

/// Whatever the scene answers, Keep comes to an end: kept, or back where the person can stop, or on to the newer drawing.
#[kani::proof]
fn keeping_ends() {
    let trial = any_good_trial();
    kani::assume(trial.stage == TrialStage::Keeping);
    let (kept, refused) = (trial_step(trial, TrialEvent::Kept { run: trial.run }), trial_step(trial, TrialEvent::NotKept { run: trial.run }));
    assert!(kept.trial.stage == TrialStage::Off && kept.effect == TrialEffect::End);
    assert!(if trial.drawing == trial.newest { refused.trial.stage == TrialStage::Resting } else { refused.trial.stage == TrialStage::Preparing });
}

/// What rests goes on as soon as it is touched, and does not fall asleep in a hand.
#[kani::proof]
fn a_touch_wakes_it() {
    let trial = any_good_trial();
    kani::assume(matches!(trial.stage, TrialStage::Running | TrialStage::Resting));
    let held = trial_step(trial, TrialEvent::Took).trial;
    assert!(held.stage == TrialStage::Running && held.is_held);
    assert!(trial_step(held, TrialEvent::Still { run: held.run }).trial == held);
    let free = trial_step(held, TrialEvent::LetGo).trial;
    assert!(trial_step(free, TrialEvent::Still { run: free.run }).trial.stage == TrialStage::Resting);
}

fn pace_holds(p: &TrialPace) -> bool {
    p.ready <= TRIAL_LEAD && p.since < TRIAL_FRAME && p.late <= 2 * TRIAL_LATE && (!p.is_slowed || p.late > 0)
}

fn any_good_pace() -> TrialPace {
    let pace = TrialPace { ready: kani::any(), since: kani::any(), late: kani::any(), is_slowed: kani::any() };
    kani::assume(pace_holds(&pace));
    pace
}

/// Until somebody pulls, a trial that is on always says what it is, and it never says that nothing falls when something did.
#[kani::proof]
fn a_trial_says_what_it_is() {
    let (trial, has_moved, has_pulled) = (any_trial(), kani::any::<bool>(), kani::any::<bool>());
    let hint = trial_hint(trial.stage, has_moved, has_pulled);
    if trial_can_be_kept(trial) {
        assert!((hint == TrialHint::None) == has_pulled);
    }
    assert!(trial.stage != TrialStage::Off || hint == TrialHint::None);
    assert!(hint != TrialHint::NothingFalls || !has_moved && trial.stage == TrialStage::Resting);
}

/// No more than a few frames ever wait, however long a trial lasts.
#[kani::proof]
fn pace_invariant_is_inductive() {
    assert!(pace_holds(&trial_pace()));
    let pace = any_good_pace();
    assert!(pace_holds(&trial_tick(pace, kani::any()).pace));
    assert!(pace_holds(&trial_made(pace)));
    assert!(pace.ready + trial_wants(pace) == TRIAL_LEAD);
}

/// The model never moves faster than life, not even to catch up, and shows only frames that are made.
#[kani::proof]
fn it_never_hurries() {
    let (pace, by) = (any_good_pace(), kani::any::<u32>());
    let tick = trial_tick(pace, by);
    assert!(tick.frames <= pace.ready && tick.pace.ready == pace.ready - tick.frames);
    assert!(u64::from(tick.frames) * u64::from(TRIAL_FRAME) + u64::from(tick.pace.since) <= u64::from(pace.since) + u64::from(by));
}

/// While the frames are there in time, every moment is shown at its time and nobody reads that it is slow.
#[kani::proof]
fn in_time_it_is_as_fast_as_life() {
    let (pace, by) = (any_good_pace(), kani::any::<u32>());
    kani::assume(by <= TRIAL_FRAME && pace.ready >= 2);
    let tick = trial_tick(pace, by);
    assert!(tick.frames * TRIAL_FRAME + tick.pace.since == pace.since + by);
    assert!(tick.pace.late <= pace.late && (pace.is_slowed || pace.late >= TRIAL_LATE || !tick.pace.is_slowed));
}

/// What is broken stays broken, a force over what a joint bears breaks it, and one that bears anything never breaks.
#[kani::proof]
fn a_joint_breaks_once() {
    let (held, force, bears): (bool, f64, f64) = (kani::any(), kani::any(), kani::any());
    let holds = trial_joint_holds(held, force, bears);
    assert!(held || !holds);
    assert!(!(force > bears) || !holds);
    assert!(!held || holds || !trial_joint_holds(true, -force, bears));
    assert!(trial_joint_holds(true, force, f64::INFINITY));
}

/// A finger pulls a tendon never harder than it can be pulled, never the other way, and not at all before it has moved.
#[kani::proof]
fn a_finger_never_strains_a_tendon() {
    let (most, moved, reach): (f32, f32, f32) = (kani::any(), kani::any(), kani::any());
    kani::assume(most.is_finite() && moved.is_finite() && moved >= 0.0 && reach.is_finite() && reach > 0.0);
    let pull = trial_tendon_pull(most, moved, reach);
    assert!(pull.abs() <= most.abs() && (pull == 0.0 || (pull > 0.0) == (most > 0.0)));
    assert!(moved > 0.0 || pull == 0.0);
    assert!(moved < reach || pull == most);
}
