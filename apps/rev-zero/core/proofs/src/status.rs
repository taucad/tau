//! How a thread or a session stands: every combination of what can be so has exactly one status, a question to the
//! person is behind nothing, nothing is shown at work that cannot move, and the line under a status agrees with it.
//! `agents.rs` holds the same rules against the tree, step by step (`a_row_says_what_the_tree_does` and the proofs
//! after it).

use crate::protocol::*;

fn open(status: Status) -> ThreadStands {
    ThreadStands::Open { status }
}

fn failed(outcome: Outcome) -> bool {
    matches!(outcome, Outcome::Failed | Outcome::GaveUp | Outcome::Declined)
}

fn moves(still: Standstill) -> bool {
    matches!(still, Standstill::Moving | Standstill::Passing)
}

/// The table is total and says one thing: whatever is so, the session has exactly one way to stand, and it is the one
/// that the table in the code's own words gives. Nothing is chosen: the same facts give the same status.
#[kani::proof]
fn every_session_has_exactly_one_status() {
    let (is_thread, place, asks, still): (bool, Place, Asks, Standstill) = kani::any();
    let stands = session_stands(is_thread, place, asks, still);
    let rests = !is_at_work(place);
    let (outcome, is_resolved, is_aside) = match place {
        Place::Queued => (Outcome::Done, false, false),
        Place::Seated { outcome, .. } => (outcome, false, false),
        Place::Aside { outcome, is_resolved } => (outcome, is_resolved, true),
    };
    let needs = asks == Asks::Person || (rests && is_thread && outcome == Outcome::Asked && asks == Asks::Nobody && !(is_aside && is_resolved));
    let resolved = !needs && is_aside && (is_resolved || (!is_thread && matches!(outcome, Outcome::Done | Outcome::Flawed)));
    let waits = rests && outcome == Outcome::Asked && asks == (Asks::Agent { works: true });
    let works = !resolved && !needs && moves(still) && (!rests || waits);
    let fails = !resolved && !needs && if rests { failed(outcome) } else { still == Standstill::Lasting };
    assert!((stands == ThreadStands::Resolved) == resolved);
    assert!((stands == open(Status::NeedsYou)) == needs);
    assert!((stands == open(Status::Working)) == works);
    assert!((stands == open(Status::Failed)) == fails);
    assert!((stands == open(Status::Idle)) == !(resolved || needs || works || fails));
    // The status of a resolved one, where a status is asked for, is idle.
    assert!(stands != ThreadStands::Resolved || status_of(stands) == Status::Idle);
}

/// Resolved and running never hold together. A session that has a seat, or whose words wait for one, is never resolved,
/// whatever else is so: the switch can only be written down on one that was set aside. A worker that was cut off, or
/// that failed, is never filed with those that finished.
#[kani::proof]
fn nothing_resolved_runs() {
    let (is_thread, place, asks, still): (bool, Place, Asks, Standstill) = kani::any();
    let stands = session_stands(is_thread, place, asks, still);
    if stands == ThreadStands::Resolved {
        assert!(!is_at_work(place) && matches!(place, Place::Aside { .. }) && asks != Asks::Person);
    }
    if matches!(place, Place::Seated { .. } | Place::Queued) {
        assert!(stands != ThreadStands::Resolved);
    }
    let outcome: Outcome = kani::any();
    let cut = session_stands(false, Place::Aside { outcome, is_resolved: false }, asks, still);
    if !matches!(outcome, Outcome::Done | Outcome::Flawed) {
        assert!(cut != ThreadStands::Resolved);
    }
    if outcome == Outcome::Stopped && asks != Asks::Person {
        assert!(cut == open(Status::Idle));
        assert!(status_says(false, Place::Aside { outcome, is_resolved: false }, asks, still, kani::any(), kani::any()) == StatusSays::Interrupted);
    }
}

/// Nothing says "working" that cannot move. Whenever a session is shown at work, the project moves or goes on by itself,
/// and either the session's own agent is at work, or its words wait for a seat, or the agent that has its question is
/// at work. Signed out, paused or closed, nothing turns.
#[kani::proof]
fn nothing_is_shown_at_work_that_cannot_move() {
    let (is_thread, place, asks, still): (bool, Place, Asks, Standstill) = kani::any();
    let stands = session_stands(is_thread, place, asks, still);
    if stands == open(Status::Working) {
        assert!(moves(still));
        assert!(is_at_work(place) || asks == (Asks::Agent { works: true }));
    }
    // What the person has to mend is never shown as work that goes on by itself, and neither is what waits for them
    // to say "go on".
    let phase: Phase = kani::any();
    kani::assume(phase != Phase::Resting && phase != Phase::Free);
    let at_work = Place::Seated { phase, outcome: kani::any() };
    if asks != Asks::Person {
        let stands = session_stands(is_thread, at_work, asks, still);
        assert!((stands == open(Status::Failed)) == (still == Standstill::Lasting));
        assert!((stands == open(Status::Idle)) == matches!(still, Standstill::Held | Standstill::Left));
    }
    // How its work ended counts before who has its question: one that failed or was interrupted shows that.
    let outcome: Outcome = kani::any();
    let rests = Place::Seated { phase: Phase::Resting, outcome };
    let holder: bool = kani::any();
    let stands = session_stands(is_thread, rests, Asks::Agent { works: holder }, still);
    assert!(!failed(outcome) || stands == open(Status::Failed));
    assert!(outcome != Outcome::Stopped || stands == open(Status::Idle));
}

/// The person is always told when a session needs them: a question that they have counts before everything else, also
/// before "resolved". Work that failed is seen, also a worker's, until somebody resolves it.
#[kani::proof]
fn what_needs_the_person_is_never_hidden() {
    let (is_thread, place, still): (bool, Place, Standstill) = kani::any();
    let stands = session_stands(is_thread, place, Asks::Person, still);
    assert!(stands == open(Status::NeedsYou));
    assert!(is_counted(is_thread, stands) && status_notice(is_thread, stands) == Some(Notice::Asks));
    assert!(status_says(is_thread, place, Asks::Person, still, kani::any(), kani::any()) == StatusSays::Question);
    let outcome: Outcome = kani::any();
    kani::assume(failed(outcome));
    assert!(session_stands(is_thread, Place::Aside { outcome, is_resolved: false }, Asks::Nobody, still) == open(Status::Failed));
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
/// that was being done keeps its place. Work that the app's closing cut off says that, and not that the person did it.
#[kani::proof]
fn what_was_interrupted_is_idle_and_says_by_whom() {
    let (has_answer, has_tasks_left): (bool, bool) = kani::any();
    let place = Place::Seated { phase: Phase::Resting, outcome: Outcome::Stopped };
    let still: Standstill = kani::any();
    let stands = session_stands(true, place, Asks::Nobody, still);
    assert!(stands == open(Status::Idle));
    assert!(status_says(true, place, Asks::Nobody, still, has_answer, has_tasks_left) == StatusSays::Interrupted);
    assert!(task_sign(TaskState::Doing, stands) == TaskSign::Place);
    assert!(task_sign(TaskState::Open, stands) == TaskSign::Open && task_sign(TaskState::Done, stands) == TaskSign::Done);
    // At work when the app was closed: idle, and the line says that it was the app.
    let phase: Phase = kani::any();
    kani::assume(phase != Phase::Resting && phase != Phase::Free);
    let cut = Place::Seated { phase, outcome: kani::any() };
    assert!(session_stands(true, cut, Asks::Nobody, Standstill::Left) == open(Status::Idle));
    assert!(status_says(true, cut, Asks::Nobody, Standstill::Left, has_answer, has_tasks_left) == StatusSays::AppClosed);
    assert!(status_says(true, cut, Asks::Nobody, Standstill::Held, has_answer, has_tasks_left) == StatusSays::OnHold);
}

/// Tasks never decide a status, and the sign of a task follows it: a task turns only in a session that is working, and
/// the tasks of a resolved session count no longer.
#[kani::proof]
fn tasks_follow_the_status() {
    let (task, stands, open_tasks, doing): (TaskState, ThreadStands, u32, u32) = kani::any();
    let sign = task_sign(task, stands);
    assert!((sign == TaskSign::Turning) == (task == TaskState::Doing && stands == open(Status::Working)));
    assert!((sign == TaskSign::Done) == (task == TaskState::Done));
    assert!((sign == TaskSign::Dropped) == (task != TaskState::Done && stands == ThreadStands::Resolved));
    let left = tasks_left(stands, open_tasks, doing);
    assert!(stands != ThreadStands::Resolved || left == 0);
    assert!(stands == ThreadStands::Resolved || left >= open_tasks.max(doing));
}

/// The dot, the count and the notice. The dot shows whenever there is news and the status does not ask for the person
/// already: on an idle session and on one that works on. Only one that needs the person or failed is counted or told of
/// outside the app. An idle or a resolved one never is.
#[kani::proof]
fn only_what_needs_the_person_draws_the_eye() {
    let (stands, has_news, is_thread): (ThreadStands, bool, bool) = kani::any();
    let quiet = matches!(stands, ThreadStands::Open { status: Status::Idle | Status::Working });
    assert!(shows_dot(stands, has_news) == (has_news && quiet));
    // A worker that failed is its starter's to deal with: the person cannot write to it.
    let pressing = stands == open(Status::NeedsYou) || (stands == open(Status::Failed) && is_thread);
    assert!(is_counted(is_thread, stands) == pressing);
    assert!(status_notice(is_thread, stands).is_some() == pressing);
    assert!(status_notice(is_thread, stands) != Some(Notice::Done));
    // Whatever keeps an agent from resolving a thread as unseen is in sight: the dot, or a status that asks for more.
    assert!(!has_news || stands == ThreadStands::Resolved || shows_dot(stands, has_news) || is_counted(true, stands));
    // Opening the thread takes the dot away.
    assert!(!shows_dot(stands, news_after(has_news, NewsEvent::Opened, kani::any())));
}

/// The line agrees with the status beside it, wherever the session is and however its work ended.
#[kani::proof]
fn a_line_says_what_the_status_says() {
    let (is_thread, place, asks, still, has_answer, has_tasks_left): (bool, Place, Asks, Standstill, bool, bool) = kani::any();
    let stands = session_stands(is_thread, place, asks, still);
    let says = status_says(is_thread, place, asks, still, has_answer, has_tasks_left);
    let is_well = matches!(says, StatusSays::Finished | StatusSays::FirstLine);
    let goes = matches!(says, StatusSays::Progress | StatusSays::WaitsForOthers | StatusSays::TriesAgain | StatusSays::WaitsForWay | StatusSays::WaitsForPlace);
    match stands {
        ThreadStands::Open { status: Status::NeedsYou } => {
            assert!(matches!(says, StatusSays::Question | StatusSays::LastWords | StatusSays::NeedsYou));
        }
        ThreadStands::Open { status: Status::Failed } => {
            assert!(matches!(says, StatusSays::Remedy | StatusSays::GaveUp | StatusSays::NoAnswer | StatusSays::Declined));
        }
        ThreadStands::Open { status: Status::Working } => assert!(goes || says == StatusSays::AskedOther),
        ThreadStands::Open { status: Status::Idle } => assert!(!goes && !matches!(says, StatusSays::Remedy | StatusSays::Question)),
        ThreadStands::Resolved => assert!(!goes && says != StatusSays::Question && says != StatusSays::AskedOther),
    }
    // Nothing says that it went well when it did not, or that it is at work when it is not.
    assert!(!is_well || !is_at_work(place));
    assert!(!matches!(place, Place::Aside { outcome: Outcome::Flawed, .. }) || !is_well);
    assert!(!matches!(says, StatusSays::FirstLine | StatusSays::LastWords) || has_answer);
    assert!(says != StatusSays::OnHold || (still == Standstill::Held && is_at_work(place) && stands == open(Status::Idle)));
    assert!(says != StatusSays::AppClosed || (still == Standstill::Left && is_at_work(place) && stands == open(Status::Idle)));
    // "Finished" is never said beside tasks that are left.
    assert!(says != StatusSays::Finished || !has_tasks_left || stands == ThreadStands::Resolved);
    assert!(says != StatusSays::TasksLeft || (has_tasks_left && !has_answer));
}

/// What a standstill of the project means is settled by the gravest reason that holds, and every set of reasons has one
/// meaning. A reason that a newer app wrote and this one does not know never looks like work: it reads as the app having
/// left, which has an offer to go on.
#[kani::proof]
fn a_standstill_means_one_thing() {
    let why: u16 = kani::any();
    let still = standstill(why);
    let holds = |pause| why & pause_bit(pause) != 0;
    let lasting = holds(Pause::SignedOut) || holds(Pause::NoCredit) || holds(Pause::ModelPaused);
    let passing = pause_bit(Pause::Offline) | pause_bit(Pause::Limited);
    assert!((still == Standstill::Moving) == (why == 0));
    assert!((still == Standstill::Lasting) == lasting);
    assert!((still == Standstill::Held) == (holds(Pause::Held) && !lasting));
    assert!((still == Standstill::Passing) == (why != 0 && why & !passing == 0));
    assert!((still == Standstill::Left) == (!lasting && !holds(Pause::Held) && why & !passing != 0));
    // Only what goes on by itself is shown as working.
    let phase: Phase = kani::any();
    kani::assume(phase != Phase::Resting && phase != Phase::Free);
    let place = Place::Seated { phase, outcome: kani::any() };
    let stands = session_stands(kani::any(), place, Asks::Nobody, still);
    assert!((stands == open(Status::Working)) == (why & !passing == 0));
}

/// Under which heading a session is found: never one less pressing than its own, a question inside is found, and nothing
/// inside opens a resolved one.
#[kani::proof]
fn a_question_inside_is_found() {
    let (own, inside): (ThreadStands, ThreadStands) = kani::any();
    let group = status_group(own, inside);
    assert!(group >= own);
    assert!(own == ThreadStands::Resolved || inside != open(Status::NeedsYou) || group == open(Status::NeedsYou));
    assert!(group == own || group == inside);
    assert!(own != ThreadStands::Resolved || group == ThreadStands::Resolved);
    // What went wrong inside is for the one that started it.
    assert!(group != open(Status::Failed) || own == open(Status::Failed));
}

/// Time alone never hides what needs the person, what is at work, or what they have not seen.
#[kani::proof]
fn only_what_nobody_needs_resolves_by_itself() {
    let (stands, is_live, has_news, unused): (ThreadStands, bool, bool, u64) = kani::any();
    if resolves_by_itself(stands, is_live, has_news, unused) {
        assert!(matches!(stands, ThreadStands::Open { status: Status::Idle | Status::Failed }));
        assert!(!is_live && !has_news && unused >= UNUSED_SECONDS);
        // Waiting longer changes nothing about that.
        let longer: u64 = kani::any();
        kani::assume(longer >= unused);
        assert!(resolves_by_itself(stands, is_live, has_news, longer));
    }
}
