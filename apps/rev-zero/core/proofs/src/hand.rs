//! A finger and physics together: the solver pulls exactly while a finger has a part.

use crate::protocol::*;

fn any_touch() -> TouchState {
    let stage = match kani::any::<u8>() % 5 {
        0 => TouchStage::Rest,
        1 => TouchStage::Over,
        2 => TouchStage::Down,
        3 => TouchStage::Held,
        _ => TouchStage::View,
    };
    TouchState { stage, part: kani::any(), can_move: kani::any(), physics: kani::any(), touch: kani::any(), is_at_end: kani::any(), has_moved: kani::any() }
}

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

fn any_touch_event() -> TouchEvent {
    match kani::any::<u8>() % 10 {
        0 => TouchEvent::Hovered { part: kani::any(), can_move: kani::any() },
        1 => TouchEvent::Left,
        2 => TouchEvent::Landed { part: kani::any(), can_move: kani::any(), physics: kani::any() },
        3 => TouchEvent::Joined,
        4 => TouchEvent::Rested { touch: kani::any() },
        5 => TouchEvent::Moved { far: kani::any() },
        6 => TouchEvent::Followed { is_at_end: kani::any(), has_moved: kani::any() },
        7 => TouchEvent::Lifted,
        8 => TouchEvent::Lost,
        _ => TouchEvent::Cleared,
    }
}

fn any_trial_event() -> TrialEvent {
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

fn any_event() -> HandEvent {
    if kani::any() { HandEvent::Touch { event: any_touch_event() } } else { HandEvent::Trial { event: any_trial_event() } }
}

/// The solver pulls exactly while a finger has a part with physics on. A finger that pulls, or is about to, has physics
/// that can be pulled at. A finger on a joint has physics off. And each rule keeps its own order.
fn hand_holds(hand: &Hand) -> bool {
    let (touch, trial) = (&hand.touch, &hand.trial);
    let is_on = matches!(touch.stage, TouchStage::Down | TouchStage::Held);
    let has = touch.stage == TouchStage::Held;
    trial.is_held == (has && touch.physics)
        && (!(is_on && touch.physics) || trial_pulls(*trial))
        && (!(is_on && !touch.physics && touch.can_move) || trial.stage == TrialStage::Off)
        && (!has || touch.can_move)
        && (trial.drawing == trial.newest || trial.stage == TrialStage::Keeping)
        && (!trial.is_held || trial.stage == TrialStage::Running)
}

fn any_good_hand() -> Hand {
    let hand = Hand { touch: any_touch(), trial: any_trial() };
    kani::assume(hand_holds(&hand));
    hand
}

#[kani::proof]
fn hand_invariant_is_inductive() {
    assert!(hand_holds(&Hand { touch: touch_initial(), trial: trial_initial(kani::any()) }));
    assert!(hand_holds(&hand_step(any_good_hand(), any_event()).hand));
}

/// Whenever a finger takes a part with physics on, the solver is told in the same step and works from then on, also
/// when everything had come to rest. Whenever the finger lets go, or its hold is taken away, the solver is told too.
#[kani::proof]
fn the_solver_pulls_while_a_finger_holds() {
    let before = any_good_hand();
    let step = hand_step(before, any_event());
    if step.act == TouchAct::Take && step.hand.touch.physics {
        assert!(step.hand.trial.is_held && step.hand.trial.stage == TrialStage::Running);
        assert!(before.trial.stage != TrialStage::Resting || step.effect == TrialEffect::Work { run: before.trial.run });
    }
    if matches!(step.act, TouchAct::Release { .. }) {
        assert!(!step.hand.trial.is_held);
    }
    // Nothing but a finger's own steps makes the solver pull or stop pulling.
    if step.hand.trial.is_held != before.trial.is_held {
        assert!(step.act == TouchAct::Take || matches!(step.act, TouchAct::Release { .. }));
    }
}

/// When physics ends, starts over or is kept under a finger, the finger loses its hold in that very step and is told,
/// so no mark stays on a part that nothing pulls. Turning physics on takes a joint out of a hand and puts it back.
#[kani::proof]
fn a_hold_ends_with_what_it_held_in() {
    let before = any_good_hand();
    kani::assume(before.touch.stage == TouchStage::Held);
    let event = any_trial_event();
    let step = hand_step(before, HandEvent::Trial { event });
    let goes_on = if before.touch.physics { trial_pulls(step.hand.trial) && step.hand.trial.run == before.trial.run } else { step.hand.trial.stage == TrialStage::Off };
    if goes_on {
        assert!(step.hand.touch == before.touch && step.act == TouchAct::None);
    } else {
        assert!(step.hand.touch.stage == TouchStage::View);
        assert!(step.act == TouchAct::Release { put_back: !before.touch.physics });
        assert!(touch_marks(step.hand.touch).mark == TouchMark::None);
    }
}

/// A finger cannot say that physics is on when it is not, or the other way round. A landing that has it wrong takes
/// nothing, so a joint is never moved by hand under the solver, and the solver never pulls at a model that is at rest.
#[kani::proof]
fn a_landing_cannot_be_wrong_about_physics() {
    let before = any_good_hand();
    kani::assume(matches!(before.touch.stage, TouchStage::Rest | TouchStage::Over));
    let (part, can_move, physics) = (kani::any(), kani::any(), kani::any());
    let step = hand_step(before, HandEvent::Touch { event: TouchEvent::Landed { part, can_move, physics } });
    assert!(step.hand.touch.physics == trial_pulls(before.trial));
    if step.hand.touch.can_move {
        assert!(can_move && physics == trial_pulls(before.trial));
        assert!(physics || before.trial.stage == TrialStage::Off);
    }
}

/// What can be kept is never in a hand, and Keep under a resting finger takes the part from it first.
#[kani::proof]
fn nothing_in_a_hand_is_kept() {
    let before = any_good_hand();
    let step = hand_step(before, HandEvent::Trial { event: TrialEvent::Keep });
    if step.hand.trial.stage == TrialStage::Keeping {
        assert!(!(step.hand.touch.physics && matches!(step.hand.touch.stage, TouchStage::Down | TouchStage::Held)));
    }
    assert!(!(before.touch.stage == TouchStage::Held && before.touch.physics) || step.hand == before);
}
