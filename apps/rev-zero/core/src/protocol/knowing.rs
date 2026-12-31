//! What an agent knows of the model it works on. A change that it prepared from an older model than the one there is is
//! refused, so this says when it counts as having seen the newest one. Revisions count up with every change of anybody.

use super::Verdict;

/// The revision that an agent has seen, after a change of its own landed. `shown` is the one it prepared the change from,
/// `landed` the one the change made, and `None` where that is gone. `has_others`: somebody changed something in between.
///
/// It goes on to its own change only when it had seen everything before it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn seen_after_landing(seen: u64, shown: Option<u64>, landed: Option<u64>, has_others: bool) -> u64 {
    match landed {
        Some(landed) if !has_others && shown == Some(seen) => landed,
        _ => seen,
    }
}

/// The same after a report of the model as it is `now`. One that `is_whole` has every text. Any other has the values and not
/// the texts, so it counts only when the texts are those that the agent knows.
#[cfg_attr(not(kani), uniffi::export)]
pub fn seen_after_report(seen: u64, now: u64, is_whole: bool, knows_texts: bool) -> u64 {
    if is_whole || knows_texts { now } else { seen }
}

/// How much of what an agent said about the measures of a model still holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ExpectationHolds {
    No,
    /// The number of bodies. It outlives a slider, but not a change by another agent.
    Bodies,
    All,
}

/// `said_at` is the revision that it was said about.
#[cfg_attr(not(kani), uniffi::export)]
pub fn expectation_holds(said_at: Option<u64>, now: u64, is_alone: bool) -> ExpectationHolds {
    if said_at == Some(now) {
        ExpectationHolds::All
    } else if is_alone {
        ExpectationHolds::Bodies
    } else {
        ExpectationHolds::No
    }
}

/// From here a model is too slow to build to be tried at other sizes, in milliseconds.
const SLOW_BUILD: f64 = 1_200.0;
/// So many findings are enough to act on. The rest usually share the cause.
const ENOUGH: u32 = 3;

/// Whether a model builds too slowly to be tried at other sizes.
#[cfg_attr(not(kani), uniffi::export)]
pub fn builds_slowly(build: f64) -> bool {
    build >= SLOW_BUILD
}

/// Whether the sliders of a model are tried before a turn ends. `is_new`: they were not tried with this text.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tries_sliders(verdict: Verdict, is_new: bool, build: f64) -> bool {
    verdict != Verdict::Broken && is_new && !builds_slowly(build)
}

/// Whether one more slider is tried after so many findings.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tries_another(findings: u32) -> bool {
    findings < ENOUGH
}

/// What the person reads of a look at the model that the app took by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum CheckTold {
    /// It found nothing and took no time, so it is not worth a line.
    Nothing,
    /// Tests are open, and nothing is wrong with the shape itself.
    TestsOpen,
    /// The same, and one asks less than before.
    TestsEased,
    Sound,
    Fault,
    Doubt,
    Unchecked,
}

/// `was_quick`: it took under half a second. `has_findings` is about the shape, `has_open` and `has_eased` about the tests.
#[cfg_attr(not(kani), uniffi::export)]
pub fn check_told(verdict: Verdict, was_quick: bool, has_findings: bool, has_open: bool, has_eased: bool) -> CheckTold {
    if verdict == Verdict::Sound && was_quick {
        return CheckTold::Nothing;
    }
    match verdict {
        _ if !has_findings && has_open => CheckTold::TestsOpen,
        _ if !has_findings && has_eased => CheckTold::TestsEased,
        Verdict::Sound => CheckTold::Sound,
        Verdict::Broken => CheckTold::Fault,
        Verdict::Doubtful => CheckTold::Doubt,
        Verdict::Unchecked => CheckTold::Unchecked,
    }
}
