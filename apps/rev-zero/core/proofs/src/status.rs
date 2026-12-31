//! How a thread or a session stands: every combination of what can be so has exactly one status, each status has a way
//! out, and nothing that an older app showed or saved is left without a place.

use crate::protocol::*;

fn open(status: Status) -> Stands {
    Stands::Open { status }
}

fn any_still() -> Standstill {
    standstill(kani::any())
}

fn failed(outcome: Outcome) -> bool {
    matches!(outcome, Outcome::Failed | Outcome::GaveUp | Outcome::Declined)
}

/// The table is total and says one thing: whatever is so, the session has exactly one way to stand, and it is the one
/// that the table in the code's own words gives. Nothing is chosen: the same facts give the same status.
#[kani::proof]
fn every_session_has_exactly_one_status() {
    let (is_thread, place, asks, still): (bool, Place, Asks, Standstill) = kani::any();
    let stands = session_stands(is_thread, place, asks, still);
    let rests = !is_at_work(place);
    let (outcome, is_resolved, is_aside) = match place {
        Place::Starting => (Outcome::Done, false, false),
        Place::Seated { outcome, .. } => (outcome, false, false),
        Place::Aside { outcome, is_resolved } => (outcome, is_resolved, true),
    };
    let resolved = is_aside && (is_resolved || (!is_thread && !failed(outcome)));
    let needs = !resolved && (asks == Asks::Person || (rests && is_thread && outcome == Outcome::Asked && asks == Asks::Nobody));
    let works = !resolved && !needs && if rests { asks == Asks::Agent } else { matches!(still, Standstill::Moving | Standstill::Passing) };
    let fails = !resolved && !needs && !works && if rests { failed(outcome) } else { still == Standstill::Lasting };
    assert!((stands == Stands::Resolved) == resolved);
    assert!((stands == open(Status::NeedsYou)) == needs);
    assert!((stands == open(Status::Working)) == works);
    assert!((stands == open(Status::Failed)) == fails);
    assert!((stands == open(Status::Idle)) == !(resolved || needs || works || fails));
    // The status of a resolved one, where a status is asked for, is idle.
    assert!(stands != Stands::Resolved || status_of(stands) == Status::Idle);
}

/// Resolved and running never hold together. A session that has a seat, or is being started, is never resolved, whatever
/// else is so: the switch can only be written down on one that was set aside. And nothing is shown at work that stands
/// still.
#[kani::proof]
fn nothing_resolved_runs_and_nothing_at_work_stands_still() {
    let (is_thread, place, asks, still): (bool, Place, Asks, Standstill) = kani::any();
    let stands = session_stands(is_thread, place, asks, still);
    if stands == Stands::Resolved {
        assert!(!is_at_work(place) && matches!(place, Place::Aside { .. }));
    }
    if matches!(place, Place::Seated { .. } | Place::Starting) {
        assert!(stands != Stands::Resolved);
    }
    if stands == open(Status::Working) && is_at_work(place) {
        assert!(matches!(still, Standstill::Moving | Standstill::Passing));
    }
}

/// The person is always told when a session needs them, and never when it does not: a question that they have counts
/// before everything else that is so of an open session.
#[kani::proof]
fn what_needs_the_person_is_never_hidden() {
    let (is_thread, place, still): (bool, Place, Standstill) = kani::any();
    let stands = session_stands(is_thread, place, Asks::Person, still);
    assert!(stands == open(Status::NeedsYou) || stands == Stands::Resolved);
    // Work that failed is seen, also a worker's, until somebody resolves it.
    let outcome: Outcome = kani::any();
    kani::assume(failed(outcome));
    assert!(session_stands(is_thread, Place::Aside { outcome, is_resolved: false }, Asks::Nobody, still) == open(Status::Failed));
}

/// No status is one that nobody can leave. Whatever is so, three things can happen to a session, and after each it
/// stands as said here, so from every status there is a way to another one:
///
/// - The person resolves it: resolved, from anywhere.
/// - It is written to, or started again, and the project moves: working. That is the way out of needs you, failed, idle
///   and, for a thread, resolved (`the_persons_words` and `reopening_a_thread` in `agents.rs` prove that the tree takes
///   those words whatever the thread was doing).
/// - Its turn ends well: idle. That is the way out of working.
#[kani::proof]
fn every_status_can_be_left() {
    let (is_thread, place, asks, still): (bool, Place, Asks, Standstill) = kani::any();
    let stands = session_stands(is_thread, place, asks, still);
    let resolved = session_stands(is_thread, resolved_place(place), kani::any(), kani::any());
    let woken = session_stands(is_thread, Place::Seated { phase: Phase::Calling, outcome: kani::any() }, Asks::Nobody, Standstill::Moving);
    let rested = session_stands(is_thread, Place::Seated { phase: Phase::Resting, outcome: Outcome::Done }, Asks::Nobody, kani::any());
    assert!(resolved == Stands::Resolved);
    assert!(woken == open(Status::Working));
    assert!(rested == open(Status::Idle));
    assert!(stands != woken || stands != rested);
    // A resolved thread that is opened again is open, before anything runs in it.
    if is_thread && stands == Stands::Resolved {
        assert!(session_stands(true, reopened_place(place), asks, still) != Stands::Resolved);
    }
    // What the project waited for is done: nothing at work shows failed or idle for that any more.
    if is_at_work(place) && asks != Asks::Person {
        assert!(session_stands(is_thread, place, asks, Standstill::Moving) == open(Status::Working));
    }
}

/// An error is gone once work goes on. A session that is at work while the project moves is working, however its work
/// ended before: the failure that was shown belongs to a turn that is over.
#[kani::proof]
fn an_error_is_gone_once_work_goes_on() {
    let (is_thread, phase, outcome, still): (bool, Phase, Outcome, Standstill) = kani::any();
    kani::assume(phase != Phase::Resting && phase != Phase::Free);
    let place = Place::Seated { phase, outcome };
    let stands = session_stands(is_thread, place, Asks::Nobody, still);
    assert!(still == Standstill::Lasting || stands != open(Status::Failed));
    assert!(still != Standstill::Moving || stands == open(Status::Working));
    // And the line says what goes on, not how the turn before ended.
    let says = status_says(is_thread, place, Asks::Nobody, Standstill::Moving, kani::any(), kani::any());
    assert!(matches!(says, StatusSays::Progress | StatusSays::WaitsForOthers | StatusSays::TriesAgain));
}

/// What the person interrupted is idle, says "Interrupted", and no task of it has a sign of its own for that: the one
/// that was being done keeps its place.
#[kani::proof]
fn what_was_interrupted_is_idle_and_keeps_its_place() {
    let (has_answer, is_held): (bool, bool) = kani::any();
    let place = Place::Seated { phase: Phase::Resting, outcome: Outcome::Stopped };
    let still: Standstill = kani::any();
    let stands = session_stands(true, place, Asks::Nobody, still);
    assert!(stands == open(Status::Idle));
    assert!(status_says(true, place, Asks::Nobody, still, is_held, has_answer) == StatusSays::Interrupted);
    assert!(task_sign(TaskState::Doing, stands) == TaskSign::Place);
    assert!(task_sign(TaskState::Open, stands) == TaskSign::Open && task_sign(TaskState::Done, stands) == TaskSign::Done);
}

/// Tasks never decide a status, and the sign of a task follows it: a task turns only in a session that is working, and
/// the tasks of a resolved session count no longer.
#[kani::proof]
fn tasks_follow_the_status() {
    let (task, stands, open_tasks, doing): (TaskState, Stands, u32, u32) = kani::any();
    let sign = task_sign(task, stands);
    assert!((sign == TaskSign::Turning) == (task == TaskState::Doing && stands == open(Status::Working)));
    assert!((sign == TaskSign::Done) == (task == TaskState::Done));
    assert!((sign == TaskSign::Dropped) == (task != TaskState::Done && stands == Stands::Resolved));
    let left = tasks_left(stands, open_tasks, doing);
    assert!(stands != Stands::Resolved || left == 0);
    assert!(stands == Stands::Resolved || left >= open_tasks.max(doing));
}

/// The dot, the count and the notice. Only an idle session with something unseen has the dot. Only one that needs the
/// person or failed is counted or told of outside the app. An idle or a resolved one never is.
#[kani::proof]
fn only_what_needs_the_person_draws_the_eye() {
    let (stands, has_news): (Stands, bool) = kani::any();
    assert!(shows_dot(stands, has_news) == (has_news && stands == open(Status::Idle)));
    let pressing = matches!(stands, Stands::Open { status: Status::NeedsYou | Status::Failed });
    assert!(is_counted(stands) == pressing);
    assert!(status_notice(stands).is_some() == pressing);
    assert!(status_notice(stands) != Some(Notice::Done));
    // Opening the thread takes the dot away.
    assert!(!shows_dot(stands, news_after(NewsEvent::Opened, kani::any())));
}

/// The line agrees with the status beside it, wherever the session is and however its work ended.
#[kani::proof]
fn a_line_says_what_the_status_says() {
    let (is_thread, place, asks, still, is_held, has_answer): (bool, Place, Asks, Standstill, bool, bool) = kani::any();
    let stands = session_stands(is_thread, place, asks, still);
    let says = status_says(is_thread, place, asks, still, is_held, has_answer);
    let is_well = matches!(says, StatusSays::Done | StatusSays::FirstLine);
    let moves = matches!(says, StatusSays::Progress | StatusSays::WaitsForOthers | StatusSays::TriesAgain | StatusSays::WaitsForWay);
    match stands {
        Stands::Open { status: Status::NeedsYou } => {
            assert!(matches!(says, StatusSays::Question | StatusSays::LastWords | StatusSays::NeedsYou));
        }
        Stands::Open { status: Status::Failed } => {
            assert!(matches!(says, StatusSays::Remedy | StatusSays::GaveUp | StatusSays::NoAnswer | StatusSays::Declined));
        }
        Stands::Open { status: Status::Working } => assert!(moves || says == StatusSays::AskedOther),
        Stands::Open { status: Status::Idle } => assert!(!moves && !matches!(says, StatusSays::Remedy | StatusSays::Question)),
        Stands::Resolved => assert!(!moves && says != StatusSays::Question && says != StatusSays::AskedOther),
    }
    // Nothing says that it went well when it did not, or that it is at work when it is not.
    assert!(!is_well || !is_at_work(place));
    assert!(!matches!(place, Place::Aside { outcome: Outcome::Flawed, .. }) || !is_well);
    assert!(!matches!(says, StatusSays::FirstLine | StatusSays::LastWords) || has_answer);
    assert!(says != StatusSays::ProjectPaused || (is_held && is_at_work(place) && stands == open(Status::Idle)));
}

/// What a standstill of the project means is settled by the gravest reason that holds, and every set of reasons has one
/// meaning: also reasons that a newer app wrote and this one does not know.
#[kani::proof]
fn a_standstill_means_one_thing() {
    let why: u16 = kani::any();
    let still = standstill(why);
    let holds = |pause| why & pause_bit(pause) != 0;
    let lasting = holds(Pause::SignedOut) || holds(Pause::NoCredit) || holds(Pause::ModelPaused) || holds(Pause::NoAnswer);
    let stopped = holds(Pause::Held) || holds(Pause::Closed) || holds(Pause::Suspended);
    assert!((still == Standstill::Moving) == (why == 0));
    assert!((still == Standstill::Lasting) == lasting);
    assert!((still == Standstill::Stopped) == (stopped && !lasting));
    // What the person has to mend is never shown as work that goes on by itself.
    let place = Place::Seated { phase: Phase::Calling, outcome: kani::any() };
    assert!(!lasting || session_stands(kani::any(), place, Asks::Nobody, still) == open(Status::Failed));
}

/// Under which heading a session is found: never one less pressing than its own, a question inside is found, and nothing
/// inside opens a resolved one.
#[kani::proof]
fn a_question_inside_is_found() {
    let (own, inside): (Stands, Stands) = kani::any();
    let group = status_group(own, inside);
    assert!(group >= own);
    assert!(own == Stands::Resolved || inside != open(Status::NeedsYou) || group == open(Status::NeedsYou));
    assert!(group == own || group == inside);
    assert!(own != Stands::Resolved || group == Stands::Resolved);
    // What went wrong inside is for the one that started it.
    assert!(group != open(Status::Failed) || own == open(Status::Failed));
}

/// Time alone never hides what needs the person, what is at work, or what they have not seen.
#[kani::proof]
fn only_what_nobody_needs_resolves_by_itself() {
    let (stands, is_live, has_news, unused): (Stands, bool, bool, u64) = kani::any();
    if resolves_by_itself(stands, is_live, has_news, unused) {
        assert!(matches!(stands, Stands::Open { status: Status::Idle | Status::Failed }));
        assert!(!is_live && !has_news && unused >= UNUSED_SECONDS);
        // Waiting longer changes nothing about that.
        let longer: u64 = kani::any();
        kani::assume(longer >= unused);
        assert!(resolves_by_itself(stands, is_live, has_news, longer));
    }
}

/// Every mark that an older app showed has one place among the new ways to stand, and none of the old words is left:
/// what was paused, stopped, done or not finished is idle, working or failed by what is so now.
#[kani::proof]
fn every_old_mark_has_a_new_place() {
    let (mark, was_at_work, still): (OldMark, bool, Standstill) = kani::any();
    let stands = old_mark_stands(mark, was_at_work, still);
    assert!((stands == Stands::Resolved) == (mark == OldMark::Resolved));
    assert!((stands == open(Status::NeedsYou)) == (mark == OldMark::Waiting));
    assert!(mark != OldMark::Failed || stands == open(Status::Failed));
    assert!(!matches!(mark, OldMark::Done | OldMark::Open) || stands == open(Status::Idle));
    if mark == OldMark::Paused && was_at_work {
        // The same as the new table gives a session at work in such a project.
        let place = Place::Seated { phase: Phase::Calling, outcome: kani::any() };
        assert!(stands == session_stands(kani::any(), place, Asks::Nobody, still));
    }
}

/// Whatever an older app saved of a session, the newer one has a place for it, and that place has a status. A record
/// with a seat is never resolved, also when the file says both. One without a seat and with nothing kept, which the app
/// was ended over, is idle and says that it was interrupted.
#[kani::proof]
fn every_saved_session_has_a_place() {
    let (old, is_thread, asks, still): (OldRecord, bool, Asks, Standstill) = kani::any();
    match carried_place(old) {
        None => assert!(old.is_seated),
        Some(place) => {
            assert!(!old.is_seated && !is_at_work(place));
            let stands = session_stands(is_thread, place, asks, still);
            assert!(!old.is_resolved || stands == Stands::Resolved);
            if old.aside.is_none() && !old.is_resolved && is_thread && asks == Asks::Nobody {
                assert!(stands == open(Status::Idle));
                assert!(status_says(true, place, asks, still, kani::any(), kani::any()) == StatusSays::Interrupted);
            }
        }
    }
}
