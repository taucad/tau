//! What the page "Checks", the signs in the parts list and the entry in the menu say of a checklist, and what a person can do
//! with one test there.
//!
//! The list is worked out again after each change of the model, which takes a moment. Until it is there the old one speaks of
//! another model, so nothing of it is said and nothing of it can be done (`is_current`).

use super::{PartStanding, TestCost, TestCount, TestState, count_part, is_due, standing};

/// The sign of a test, of a part or of the whole.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum CheckSign {
    Passes,
    /// All that ran passes, and something was set aside or is beyond the app.
    SoFar,
    Fails,
    Unclear,
    Outdated,
    NotRun,
    Beyond,
    SetAside,
    /// Of a part or the whole: nothing fails, and something is open.
    Open,
    /// The list is of the model before the last change.
    Unknown,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn test_sign(state: TestState, is_current: bool) -> CheckSign {
    if !is_current {
        return CheckSign::Unknown;
    }
    match state {
        TestState::Passed => CheckSign::Passes,
        TestState::Failed => CheckSign::Fails,
        TestState::Unclear => CheckSign::Unclear,
        TestState::Outdated { .. } => CheckSign::Outdated,
        TestState::NotRun => CheckSign::NotRun,
        TestState::Beyond => CheckSign::Beyond,
        TestState::SetAside => CheckSign::SetAside,
    }
}

/// The sign of a study without a limit, which has an answer and nothing to pass. `None` once it is answered: then its numbers
/// speak, and no sign of a test may stand beside them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn question_sign(state: TestState, is_current: bool) -> Option<CheckSign> {
    match test_sign(state, is_current) {
        CheckSign::Passes | CheckSign::Fails | CheckSign::Unclear => None,
        sign => Some(sign),
    }
}

/// Several parts together, such as the copies of one. `states` has each test once, also when parts share it, and `bare` is how
/// many of the parts have none.
#[cfg_attr(not(kani), uniffi::export)]
pub fn count_shared(states: &[TestState], bare: u32) -> TestCount {
    TestCount { bare, ..count_part(states) }
}

/// `count` is of one part, of its copies together, or of everything.
#[cfg_attr(not(kani), uniffi::export)]
pub fn part_sign(count: TestCount, is_current: bool) -> CheckSign {
    if !is_current {
        return CheckSign::Unknown;
    }
    match standing(count) {
        PartStanding::Complete => CheckSign::Passes,
        PartStanding::PassedSoFar => CheckSign::SoFar,
        PartStanding::Failing => CheckSign::Fails,
        PartStanding::Open => CheckSign::Open,
    }
}

/// The count in words: "All 12 checks pass", "10 of 12 checks pass".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ChecksSaid {
    /// The list of this model is on its way.
    Looking,
    /// Nothing is tested. What was set aside is not counted.
    Nothing,
    All { all: u32 },
    Some { passed: u32, all: u32 },
}

/// "All" is said only of what is complete. A part without any test, or a test that was set aside, takes the word away.
#[cfg_attr(not(kani), uniffi::export)]
pub fn checks_said(count: TestCount, is_current: bool) -> ChecksSaid {
    if !is_current {
        return ChecksSaid::Looking;
    }
    // Every field is named, so that a new one cannot be forgotten here.
    let TestCount { passed, failed, unclear, outdated, not_run, beyond, set_aside: _, bare: _ } = count;
    let open = failed.saturating_add(unclear).saturating_add(outdated).saturating_add(not_run).saturating_add(beyond);
    let all = passed.saturating_add(open);
    if all == 0 {
        ChecksSaid::Nothing
    } else if standing(count) == PartStanding::Complete {
        ChecksSaid::All { all }
    } else {
        ChecksSaid::Some { passed, all }
    }
}

/// How a run is offered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RunOffer {
    First,
    /// There is a result of an earlier version.
    Again,
}

/// What can be done with one test, in its long-hold menu and on its page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TestDoings {
    /// Put the result on the model.
    pub show: bool,
    /// Make a report of the result, which can be sent or get a link.
    pub share: bool,
    pub run: Option<RunOffer>,
    pub stop: bool,
    pub set_aside: bool,
    pub take_in: bool,
}

/// `has_field` says that the colours of the result are still kept, or can be made again from what is kept.
#[cfg_attr(not(kani), uniffi::export)]
pub fn test_doings(state: TestState, has_field: bool, is_running: bool, is_current: bool) -> TestDoings {
    // An old result has places on another shape, and a report would name the wrong version.
    let stands = is_current && matches!(state, TestState::Passed | TestState::Failed | TestState::Unclear);
    let runs = is_current && !is_running && is_due(state, TestCost::Heavy, true);
    TestDoings {
        show: stands && has_field,
        share: stands,
        run: match state {
            _ if !runs => None,
            TestState::Outdated { .. } => Some(RunOffer::Again),
            _ => Some(RunOffer::First),
        },
        stop: is_running,
        set_aside: is_current && state != TestState::SetAside,
        take_in: is_current && state == TestState::SetAside,
    }
}

/// The same for a study without a limit. Nothing waits for it, so it is not set aside. One that was set aside while it had a
/// limit can be taken in again.
#[cfg_attr(not(kani), uniffi::export)]
pub fn question_doings(state: TestState, has_field: bool, is_running: bool, is_current: bool) -> TestDoings {
    TestDoings { set_aside: false, ..test_doings(state, has_field, is_running, is_current) }
}

/// Whether a test is still shown when the person asks for those that need them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn needs_a_look(state: TestState) -> bool {
    !matches!(state, TestState::Passed | TestState::SetAside)
}
