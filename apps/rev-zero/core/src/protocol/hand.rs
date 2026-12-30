//! A finger and physics together: the solver pulls exactly while a finger has a part, and never otherwise.
//!
//! `touch_step` says what a finger does, and `trial_step` what physics does. Each is right by itself, and between them
//! something could still go wrong: physics can end, start over or be kept while a finger is down, with the other hand
//! or by itself. So the app sends every event of either kind through `hand_step`, which keeps the two in step.

use super::touch::{TouchAct, TouchEvent, TouchFeel, TouchStage, TouchState, touch_step};
use super::trial::{TrialEffect, TrialEvent, TrialStage, TrialState, TrialStep, trial_is_shown, trial_step};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Hand {
    pub touch: TouchState,
    pub trial: TrialState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum HandEvent {
    Touch { event: TouchEvent },
    /// Anything of physics but `Took` and `LetGo`, which only a finger's own steps bring about.
    Trial { event: TrialEvent },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct HandStep {
    pub hand: Hand,
    pub act: TouchAct,
    pub feel: TouchFeel,
    pub effect: TrialEffect,
}

/// Whether a finger can pull at the parts as physics has them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trial_pulls(trial: TrialState) -> bool {
    trial_is_shown(trial) && matches!(trial.stage, TrialStage::Running | TrialStage::Resting)
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn hand_step(hand: Hand, event: HandEvent) -> HandStep {
    match event {
        HandEvent::Touch { event } => {
            // Whether physics is on is not the finger's to say. A landing that has it wrong can move nothing.
            let event = match event {
                TouchEvent::Landed { part, can_move, physics } => {
                    let pulls = trial_pulls(hand.trial);
                    let is_free = if pulls { physics } else { !physics && hand.trial.stage == TrialStage::Off };
                    TouchEvent::Landed { part, can_move: can_move && is_free, physics: pulls }
                }
                other => other,
            };
            let step = touch_step(hand.touch, event);
            let told = match step.act {
                TouchAct::Take if step.touch.physics => Some(TrialEvent::Took),
                TouchAct::Release { .. } if hand.touch.physics => Some(TrialEvent::LetGo),
                _ => None,
            };
            let trial = told.map_or(TrialStep { trial: hand.trial, effect: TrialEffect::None }, |told| trial_step(hand.trial, told));
            HandStep { hand: Hand { touch: step.touch, trial: trial.trial }, act: step.act, feel: step.feel, effect: trial.effect }
        }
        HandEvent::Trial { event: TrialEvent::Took | TrialEvent::LetGo } => {
            HandStep { hand, act: TouchAct::None, feel: TouchFeel::None, effect: TrialEffect::None }
        }
        HandEvent::Trial { event } => {
            let after = trial_step(hand.trial, event);
            let is_on = matches!(hand.touch.stage, TouchStage::Down | TouchStage::Held);
            // A finger that pulls needs the same run to go on. A finger on a joint needs physics to stay off.
            let still = if hand.touch.physics {
                trial_pulls(after.trial) && after.trial.run == hand.trial.run
            } else {
                after.trial.stage == TrialStage::Off
            };
            if !is_on || still {
                return HandStep { hand: Hand { touch: hand.touch, trial: after.trial }, act: TouchAct::None, feel: TouchFeel::None, effect: after.effect };
            }
            let lost = touch_step(hand.touch, TouchEvent::Lost);
            // Whatever physics went on to, nothing is held in it any more.
            let trial = TrialState { is_held: false, ..after.trial };
            HandStep { hand: Hand { touch: lost.touch, trial }, act: lost.act, feel: lost.feel, effect: after.effect }
        }
    }
}
