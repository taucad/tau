//! No session is out of sight, and no line about one says that it went well when it did not.

use crate::protocol::*;

/// Every session is listed in exactly one place: under the one that started it, or in the main conversation when that one is
/// gone.
#[kani::proof]
fn every_session_is_listed_once() {
    let (id, starter, here): (u32, u32, bool) = kani::any();
    let place = if here { starter } else { 0 };
    let of: u32 = kani::any();
    assert!(session_under(id, starter, here, of) == (id != 0 && of == place));
}

/// Nobody writes to itself, a worker writes only to those it started, and a thread that it started is always in reach.
#[kani::proof]
fn only_kin_is_written_to() {
    let (kinship, writer, thread, aside, again): (Kinship, bool, bool, bool, bool) = kani::any();
    let reached = session_in_reach(kinship, writer, thread, aside, again);
    assert!(kinship != Kinship::Itself || !reached);
    assert!(kinship != Kinship::Beside || !reached || (writer && thread));
    assert!(kinship != Kinship::Below || !thread || reached);
    // A worker that has finished is never written to by one that cannot start it again.
    assert!(!reached || thread || !aside || again);
}

/// What was said on this device stays there, and nothing that a model wrote goes on in the person's name.
#[kani::proof]
fn only_the_persons_own_words_go_on() {
    let (person, agent, question, stays): (bool, bool, bool, bool) = kani::any();
    let passed = is_persons_to_pass(person, agent, question, stays);
    assert!(!passed || !(stays || agent || question || !person));
    assert!(passed || stays || agent || question || !person);
    let asked: i64 = kani::any();
    let count = passed_on(asked);
    assert!(count >= 1 && count <= MOST_PASSED_ON);
    assert!(asked < 1 || asked > i64::from(MOST_PASSED_ON) || i64::from(count) == asked);
}

/// The line agrees with the mark beside it, wherever the session is and however its work ended.
#[kani::proof]
fn a_line_says_what_the_mark_says() {
    let (thread, seat, question, moving, answered): (bool, SessionSeat, Option<bool>, bool, bool) = kani::any();
    let other = question == Some(false);
    let says = session_says(thread, seat, question, moving, answered);
    let is_well = matches!(says, SessionSays::Done | SessionSays::FirstLine);
    let is_open = matches!(says, SessionSays::Question | SessionSays::AskedOther);
    let at_work = thread_state(thread, seat, other) == ThreadState::Working;
    match session_stands(thread, seat, other) {
        SessionStands::Failed => {
            assert!(is_open || matches!(says, SessionSays::GaveUp | SessionSays::NoAnswer | SessionSays::Declined));
        }
        SessionStands::Stopped => assert!(is_open || says == SessionSays::Stopped),
        // Who waits for the person says so, and never that it is done.
        SessionStands::Asks => {
            assert!(matches!(says, SessionSays::Question | SessionSays::LastWords | SessionSays::WaitsOnPerson));
        }
        SessionStands::AtWork => assert!(!is_well && !is_open),
        SessionStands::AtRest | SessionStands::Resolved => {}
    }
    assert!((says == SessionSays::Paused) == (at_work && !moving));
    // A fault that is left is never passed over.
    let flawed = matches!(seat, SessionSeat::Left { outcome: Outcome::Flawed, .. });
    assert!(!flawed || !is_well);
    // Words are shown only where there are some, and a question only where there is one.
    assert!(!matches!(says, SessionSays::FirstLine | SessionSays::LastWords) || answered);
    assert!(!is_open || question.is_some());
}
