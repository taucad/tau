//! What is said when work is over, and by whom.
//!
//! An agent that ends reports to the one that started it, and the person reads how it ended. A model may end without a word,
//! and the agents may come to rest while nobody waits for them.

use super::{Outcome, RunPhase};

/// What the app writes under an agent's report, for the one that started it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportAdds {
    Nothing,
    /// What its check still finds.
    Fault,
    /// That a test asks less now.
    Eased,
    /// The person has the question before them.
    PersonHasIt,
    /// The question, which the starter may answer.
    Question,
}

/// `asks`: it ended with a question, and whether the person has it. `has_eased`: a test asks less than it did.
pub fn report_adds(outcome: Outcome, has_eased: bool, asks: Option<bool>) -> ReportAdds {
    match (asks, outcome) {
        (Some(true), _) => ReportAdds::PersonHasIt,
        (Some(false), _) => ReportAdds::Question,
        (None, Outcome::Flawed) => ReportAdds::Fault,
        (None, Outcome::Done) if has_eased => ReportAdds::Eased,
        _ => ReportAdds::Nothing,
    }
}

/// What the person reads under the work of an agent that ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum EndingTold {
    Nothing,
    /// That a test asks less now.
    Eased,
    /// What is still wrong with the model.
    Flaw,
    GaveUp,
    NoAnswer,
    Declined,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn ending_told(outcome: Outcome, has_eased: bool) -> EndingTold {
    match outcome {
        Outcome::Done if has_eased => EndingTold::Eased,
        // Their question stands there by itself, and who stopped it knows that.
        Outcome::Done | Outcome::Asked | Outcome::Stopped => EndingTold::Nothing,
        Outcome::Flawed => EndingTold::Flaw,
        Outcome::GaveUp => EndingTold::GaveUp,
        Outcome::Failed => EndingTold::NoAnswer,
        Outcome::Declined => EndingTold::Declined,
    }
}

/// Whether the questions that an agent put before have no more use. One that was stopped or got no answer may go on with
/// them. The question it ends with is not among them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn questions_lapse(outcome: Outcome) -> bool {
    !matches!(outcome, Outcome::Stopped | Outcome::Failed)
}

/// Whether the app speaks for a model that ended without a word. A problem or a question is an answer already.
#[cfg_attr(not(kani), uniffi::export)]
pub fn app_speaks(is_answered: bool, has_problem: bool, has_question: bool, is_silent: bool) -> bool {
    is_answered && is_silent && !has_problem && !has_question
}

/// What follows when nothing moves in the agents any more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RunRests {
    /// Work that nobody waited for is over.
    pub is_over: bool,
    /// Whoever waits for the coordinator gets its answer.
    pub lets_go: bool,
    /// The person is told why the agents stand still.
    pub tells_why: bool,
}

/// `is_attended`: the conversation waits for the coordinator. `is_main_at_work`: the coordinator has not ended its turn.
/// `is_main_free`: it waits only for threads. `is_away`: the app is not on the screen.
#[cfg_attr(not(kani), uniffi::export)]
pub fn run_rests(phase: RunPhase, is_attended: bool, is_main_at_work: bool, is_main_free: bool, is_away: bool) -> RunRests {
    RunRests {
        is_over: phase != RunPhase::Running && !is_attended,
        lets_go: phase != RunPhase::Running || !is_main_at_work || is_main_free,
        // Who waits is told by what they wait for.
        tells_why: phase == RunPhase::Paused && !is_away && (!is_attended || !is_main_at_work),
    }
}

/// The longest name that a model may give a project, in letters.
pub const LONGEST_NAME: usize = 48;

/// Whether what a model answered is taken as the name of a project. `is_refused`: Rev0 would not make what it names.
pub fn is_project_name(letters: usize, has_line_end: bool, is_refused: bool) -> bool {
    0 < letters && letters <= LONGEST_NAME && !has_line_end && !is_refused
}
