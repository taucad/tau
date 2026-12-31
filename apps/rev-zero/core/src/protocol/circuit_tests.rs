//! What is decided when a circuit's tests stand in the checklist: how its rules of wiring stand as one row, and which verdict of
//! a run is kept beside its numbers.
//!
//! The rules here are proved in `proofs/src/circuit_tests.rs`.

use super::StudyMet;
use super::circuit::Stands;

/// How several rules stand as one row. Each has to pass, and one that nobody can say is no pass.
pub fn rules_met(rules: &[Stands]) -> StudyMet {
    let mut met = if rules.is_empty() { StudyMet::TooClose } else { StudyMet::Yes };
    let mut at = 0;
    while at < rules.len() {
        met = match (met, rules[at]) {
            (StudyMet::No, _) | (_, Stands::Failed) => StudyMet::No,
            (StudyMet::TooClose, _) | (_, Stands::NotKnown) => StudyMet::TooClose,
            (StudyMet::Yes, Stands::Passed) => StudyMet::Yes,
        };
        at += 1;
    }
    met
}

/// The verdict that is kept of a run, beside its numbers. The numbers are held against their limits whenever the list is made, so a
/// run says only what no number does: that nothing holds the pins it asks about, and then no limit is kept (`study_heard`).
pub fn kept_met(limits: &[(Stands, bool)]) -> StudyMet {
    let mut at = 0;
    while at < limits.len() {
        let (stands, has_numbers) = limits[at];
        if !has_numbers && matches!(stands, Stands::Failed) {
            return StudyMet::No;
        }
        at += 1;
    }
    StudyMet::TooClose
}
