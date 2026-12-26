//! Changing values without a language model.

/// Which way a value goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Course {
    Up,
    Down,
    To,
}

/// What a value may be. Whole ten-thousandths, so that nothing is lost to rounding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub least: i64,
    pub most: i64,
    /// Zero when any value will do.
    pub step: i64,
}

/// Whether a reading may be acted on without asking the assistant. In thousandths: which value is
/// meant, and which way it goes. A wrong change is seen at once and one tap takes it back, so it
/// need not be certain, but it has to be likelier than everything else together by far.
pub fn is_sure(target: u32, way: u32) -> bool {
    target >= 800 && way >= 700
}

/// The value to set, or `None` when the request does not fit.
///
/// A value the person said (`exact`) is used as it is or not at all. One they left open is moved to a
/// round step, by at least one, and stops at the end of the range.
pub fn fit(now: i64, wanted: i64, course: Course, exact: bool, span: Span) -> Option<i64> {
    let value = if exact {
        wanted
    } else {
        let step = span.step.max(1);
        // Counted from the end the value moves away from, so that an end is always a step.
        let moved = match course {
            Course::To => return None,
            Course::Up => now.checked_add(wanted.checked_sub(now)?.max(step))?,
            Course::Down => now.checked_sub(now.checked_sub(wanted)?.max(step))?,
        };
        let steps = moved.checked_sub(span.least)?.checked_add(step / 2)?.div_euclid(step);
        let round = span.least.checked_add(steps.checked_mul(step)?)?;
        // Rounding must not turn the change around.
        let round = if (course == Course::Up && round > now) || (course == Course::Down && round < now) { round } else { moved };
        round.max(span.least).min(span.most)
    };
    let goes = match course {
        Course::Up => value > now,
        Course::Down => value < now,
        Course::To => value != now,
    };
    (goes && span.least <= value && value <= span.most).then_some(value)
}

/// A request that is tried on the device before the assistant is asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuickPhase {
    /// The words are being read.
    Reading,
    /// The values are changed and the model is being built. `revision` is the change.
    Building { revision: u64 },
    /// The values stand, and the request is answered.
    Answered,
    /// The assistant has it.
    Handed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuickEvent {
    /// Whether every word was understood, the revision it was read against, and the one now.
    Read { understood: bool, base: u64, current: u64 },
    /// The values were set.
    Changed { revision: u64 },
    /// The model was built with them, or could not be.
    Built { succeeded: bool, current: u64 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuickEffect {
    None,
    /// Set the values, as one step that Undo takes back.
    Change,
    /// Say what changed.
    Answer,
    /// Ask the assistant.
    Hand,
    /// Take the values back, then ask the assistant.
    TakeBackAndHand,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct QuickStep {
    pub next: QuickPhase,
    pub effect: QuickEffect,
}

/// Values that break the model are taken back before the assistant sees it, unless the person has
/// changed something since: their change is never undone.
#[cfg_attr(not(kani), uniffi::export)]
pub fn quick_step(phase: QuickPhase, event: QuickEvent) -> QuickStep {
    use QuickEffect::*;
    let step = |next, effect| QuickStep { next, effect };
    match (phase, event) {
        (QuickPhase::Reading, QuickEvent::Read { understood: true, base, current }) if base == current => step(QuickPhase::Reading, Change),
        (QuickPhase::Reading, QuickEvent::Read { .. }) => step(QuickPhase::Handed, Hand),
        (QuickPhase::Reading, QuickEvent::Changed { revision }) => step(QuickPhase::Building { revision }, None),
        (QuickPhase::Building { .. }, QuickEvent::Built { succeeded: true, .. }) => step(QuickPhase::Answered, Answer),
        (QuickPhase::Building { revision }, QuickEvent::Built { current, .. }) if revision == current => step(QuickPhase::Handed, TakeBackAndHand),
        (QuickPhase::Building { .. }, QuickEvent::Built { .. }) => step(QuickPhase::Handed, Hand),
        _ => step(phase, None),
    }
}
