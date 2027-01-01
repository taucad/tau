//! Nobody who waits for work is left without a word, and nobody is told what is not so.

use crate::protocol::*;

fn any_phase() -> RunPhase {
    match kani::any::<u8>() {
        0 => RunPhase::Idle,
        1 => RunPhase::Running,
        _ => RunPhase::Paused,
    }
}

/// The starter hears of every question and of every fault that is left, and is never asked what the person is asked.
#[kani::proof]
fn a_report_hides_no_fault_and_no_question() {
    let (outcome, has_eased, asks): (Outcome, bool, Option<bool>) = kani::any();
    let adds = report_adds(outcome, has_eased, asks);
    assert!((adds == ReportAdds::Question) == (asks == Some(false)));
    assert!((adds == ReportAdds::PersonHasIt) == (asks == Some(true)));
    if asks.is_none() {
        assert!((adds == ReportAdds::Fault) == (outcome == Outcome::Flawed));
        assert!((adds == ReportAdds::Eased) == (outcome == Outcome::Done && has_eased));
    }
}

/// The person reads of everything that went wrong, each by its own name, and never of a fault after work that ended well.
#[kani::proof]
fn the_person_reads_how_work_ended() {
    let (outcome, other, has_eased): (Outcome, Outcome, bool) = kani::any();
    let went_wrong = |outcome| matches!(outcome, Outcome::Flawed | Outcome::GaveUp | Outcome::Failed | Outcome::Declined);
    let told = ending_told(outcome, has_eased);
    assert!((told == EndingTold::Eased) == (outcome == Outcome::Done && has_eased));
    assert!(went_wrong(outcome) != matches!(told, EndingTold::Nothing | EndingTold::Eased));
    if went_wrong(outcome) && outcome != other {
        assert!(told != ending_told(other, has_eased));
    }
    // What may go on keeps its questions.
    assert!(questions_lapse(outcome) != matches!(outcome, Outcome::Stopped | Outcome::Failed));
}

/// The app speaks only into silence, and always when an answered request would end in it.
#[kani::proof]
fn a_request_never_ends_in_silence() {
    let (is_answered, has_problem, has_question, is_silent): (bool, bool, bool, bool) = kani::any();
    let speaks = app_speaks(is_answered, has_problem, has_question, is_silent);
    assert!(!is_answered || speaks || has_problem || has_question || !is_silent);
    assert!(!speaks || is_silent && !has_problem && !has_question);
}

/// Nobody waits for agents that stand still. The person is told why, unless they are away or the one who waits says it, and
/// work is over only when nobody waits.
#[kani::proof]
fn nobody_waits_for_agents_that_stand_still() {
    let phase = any_phase();
    let (is_attended, is_main_at_work, is_main_free, is_away): (bool, bool, bool, bool) = kani::any();
    let rests = run_rests(phase, is_attended, is_main_at_work, is_main_free, is_away);
    assert!(phase == RunPhase::Running || rests.lets_go);
    // Threads that go on do not hold up the conversation, and a coordinator at work is waited for.
    assert!(phase != RunPhase::Running || rests.lets_go == (!is_main_at_work || is_main_free));
    assert!(!rests.is_over || phase != RunPhase::Running && !is_attended);
    assert!(!rests.tells_why || phase == RunPhase::Paused && rests.lets_go && !is_away);
    if phase == RunPhase::Paused && !is_away && !rests.tells_why {
        assert!(is_attended && is_main_at_work);
    }
}

/// A project's name is one line that is there, can be read in a list, and names nothing that is refused.
#[kani::proof]
fn a_project_gets_a_name_that_can_be_shown() {
    let (letters, has_line_end, is_refused): (usize, bool, bool) = kani::any();
    let is_name = is_project_name(letters, has_line_end, is_refused);
    assert!(is_name == (letters > 0 && letters <= LONGEST_NAME && !has_line_end && !is_refused));
}
