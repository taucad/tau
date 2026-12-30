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

/// A question that the person gives away reaches somebody who can answer it, and never comes back to the one that asked: the
/// step that passes it on is always taken.
#[kani::proof]
fn a_question_is_given_only_to_who_can_answer() {
    let (is_thread, is_halted): (bool, bool) = kani::any();
    let (asker, to, state): (u32, u32, ThreadState) = kani::any();
    if may_decide(is_thread, asker == to, state, is_halted) {
        assert!(is_thread && !is_halted && state != ThreadState::Resolved);
        let asked = question_asked(asker, QuestionKind::Preference, None);
        let step = question_step(asked, QuestionEvent::Passed { by: QuestionHolder::Person, to: QuestionHolder::Agent { id: to } });
        assert!(step.effect == QuestionEffect::Show && step.next.holder == QuestionHolder::Agent { id: to });
    }
}

/// What a session wants of the person is never hidden behind a count, and nothing is counted where there is nothing.
#[kani::proof]
fn a_count_never_hides_a_question() {
    let (tasks, state): (u32, ThreadState) = kani::any();
    let tells = tells_tasks(tasks, state);
    assert!(!tells || tasks > 0);
    assert!(state != ThreadState::WaitingOnYou || !tells);
}

/// Whatever number an agent asks for, it reads something where there is something, never more than twenty, and exactly what
/// it asked for in between.
#[kani::proof]
fn an_agent_reads_back_what_it_asked_for() {
    let (asked, there): (Option<i64>, usize) = kani::any();
    let read = read_back(asked, there);
    assert!(read <= there && read <= 20);
    assert!((read == 0) == (there == 0));
    if let Some(asked) = asked {
        let fits = (1..=20).contains(&asked) && asked as usize <= there;
        assert!(!fits || read == asked as usize);
    }
}

/// Words that stay on this device are read by no other agent.
#[kani::proof]
fn what_stays_here_is_not_read() {
    let stays_here: bool = kani::any();
    assert!(others_may_read(stays_here) != stays_here);
}

/// Exactly so many sessions are named as there is room for, and none that is older than one left out. For four sessions;
/// each more repeats the step.
#[kani::proof]
#[kani::unwind(6)]
fn the_latest_sessions_are_named() {
    let changed: [u64; 4] = kani::any();
    let most: usize = kani::any();
    let named = [0, 1, 2, 3].map(|place| is_among_latest(&changed, place, most));
    let count = named.iter().filter(|named| **named).count();
    assert!(count == most.min(4));
    let (one, other): (usize, usize) = kani::any();
    kani::assume(one < 4 && other < 4);
    assert!(!named[one] || named[other] || changed[one] >= changed[other]);
}

/// What was heard never grows beyond its limit, and makes room only when it is full.
#[kani::proof]
fn what_was_heard_stays_small() {
    let there: usize = kani::any();
    kani::assume(there <= MOST_HEARD);
    let room = heard_room(there);
    assert!(there - room + 1 <= MOST_HEARD);
    assert!((room > 0) == (there == MOST_HEARD));
}

/// Work goes on in a session of the same title when there is one, and in none that was started before another such one. Four
/// sessions, each more repeats the step.
#[kani::proof]
#[kani::unwind(6)]
fn work_goes_on_in_the_newest_namesake() {
    let all: [bool; 4] = kani::any();
    let there: usize = kani::any();
    kani::assume(there <= all.len());
    let alike = &all[..there];
    let probe: usize = kani::any();
    kani::assume(probe < all.len());
    match last_alike(alike) {
        Some(place) => assert!(alike[place] && (probe <= place || probe >= there || !alike[probe])),
        None => assert!(probe >= there || !alike[probe]),
    }
}
