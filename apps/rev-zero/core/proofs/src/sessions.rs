//! What the marks of sessions and the lines between them promise.

use crate::protocol::*;

fn mark() -> (SessionStands, bool, u32, u32, SessionMark) {
    let (stands, is_moving, open, doing): (SessionStands, bool, u32, u32) = kani::any();
    (stands, is_moving, open, doing, session_mark(stands, is_moving, open, doing))
}

/// The person is always told when a session waits for them, and never when it does not.
#[kani::proof]
fn waiting_is_never_hidden() {
    let (stands, _, _, _, mark) = mark();
    assert!((mark == SessionMark::Waiting) == (stands == SessionStands::Asks));
    assert!((mark == SessionMark::Failed) == (stands == SessionStands::Failed));
}

/// Nothing looks done while something is left, and nothing looks at work that stands still.
#[kani::proof]
fn a_mark_does_not_promise_too_much() {
    let (stands, is_moving, open, doing, mark) = mark();
    if mark == SessionMark::Done {
        assert!(stands == SessionStands::AtRest && open == 0 && doing == 0);
    }
    assert!((mark == SessionMark::Working) == (stands == SessionStands::AtWork && is_moving));
    assert!((mark == SessionMark::Resolved) == (stands == SessionStands::Resolved));
}

/// Another task that is open or under way never makes a session look more settled.
#[kani::proof]
fn more_to_do_never_looks_like_less() {
    let (stands, is_moving, open, doing, mark) = mark();
    let (more_open, more_doing): (u32, u32) = kani::any();
    kani::assume(more_open >= open && more_doing >= doing);
    assert!(session_mark(stands, is_moving, more_open, more_doing) >= mark);
}

/// A session is never listed as more settled than its own mark, and one that holds a question to the person is with those
/// that wait.
#[kani::proof]
fn a_question_inside_is_found() {
    let own: SessionMark = kani::any();
    let inside: Option<SessionMark> = kani::any();
    let group = session_group(own, inside);
    assert!(group >= own);
    assert!(inside != Some(SessionMark::Waiting) || group == SessionMark::Waiting);
    assert!(group == own || Some(group) == inside);
}

/// Each start has its name, and no message has a line of its own.
#[kani::proof]
fn a_start_is_named_and_messages_are_summed_up() {
    let (kind, is_sent, is_below): (PassedKind, bool, bool) = kani::any();
    let place = passed_place(kind, is_sent, is_below);
    assert!((place == PassedPlace::Started) == (kind == PassedKind::Task && is_sent));
    // An answer rests only on what came in from below.
    assert!(place != PassedPlace::Source || (is_below && !is_sent));
    assert!(kind != PassedKind::Lost || place == PassedPlace::Summed);
}

/// One session is always named, several never are, and more than one message is always counted.
#[kani::proof]
fn a_line_names_one_and_counts_several() {
    let (times, others): (u32, u32) = kani::any();
    kani::assume(others >= 1 && times >= others);
    let form = passed_form(times, others);
    assert!((form == PassedForm::Counts) == (others > 1));
    assert!((form == PassedForm::Name) == (times == 1));
}

/// Time alone never hides what waits for the person, what is at work, or what they have not seen.
#[kani::proof]
fn only_what_nobody_needs_resolves_by_itself() {
    let (stands, is_live, has_news, unused): (SessionStands, bool, bool, u64) = kani::any();
    if resolves_by_itself(stands, is_live, has_news, unused) {
        assert!(!matches!(stands, SessionStands::Asks | SessionStands::AtWork | SessionStands::Resolved));
        assert!(!is_live && !has_news && unused >= UNUSED_SECONDS);
        // Waiting longer changes nothing about that.
        let longer: u64 = kani::any();
        kani::assume(longer >= unused);
        assert!(resolves_by_itself(stands, is_live, has_news, longer));
    }
}

/// Where sessions share the work, no line of the app's own has words between the messages.
#[kani::proof]
fn a_led_conversation_has_signs_and_no_prose() {
    let line: TalkLine = kani::any();
    assert!(line_form(line, true) != LineForm::Words);
    // A session, and an assistant that works alone, still say what they did.
    assert!(line_form(line, false) == LineForm::Words);
}

/// What goes on, and that something passed, which may not have arrived, is seen in every conversation.
#[kani::proof]
fn work_and_messages_never_go_unseen() {
    let is_led: bool = kani::any();
    assert!(line_form(TalkLine::Now, is_led) != LineForm::Nothing);
    assert!(line_form(TalkLine::Messages, is_led) != LineForm::Nothing);
}

/// A session waits for the person exactly when it asked them, nobody else has the question and it is not done with. It
/// never looks at rest while it has work.
#[kani::proof]
fn a_session_waits_only_for_the_person() {
    let (is_thread, seat, has_other): (bool, SessionSeat, bool) = kani::any();
    let state = thread_state(is_thread, seat, has_other);
    let asked = match seat {
        SessionSeat::Unknown => false,
        SessionSeat::Taken { phase, outcome } => phase == Phase::Resting && outcome == Outcome::Asked,
        SessionSeat::Left { outcome, is_resolved } => is_thread && !is_resolved && outcome == Outcome::Asked,
    };
    assert!((state == ThreadState::WaitingOnYou) == (asked && !has_other));
    if let SessionSeat::Taken { phase, .. } = seat {
        assert!((state == ThreadState::Working) == (phase != Phase::Resting));
    }
}

/// The mark and the words of a session never say different things, and work that went wrong is seen, also a worker's.
#[kani::proof]
fn how_it_stands_is_what_is_said_of_it() {
    let (is_thread, seat, has_other): (bool, SessionSeat, bool) = kani::any();
    let state = thread_state(is_thread, seat, has_other);
    let stands = session_stands(is_thread, seat, has_other);
    assert!((stands == SessionStands::Asks) == (state == ThreadState::WaitingOnYou));
    assert!((stands == SessionStands::AtWork) == (state == ThreadState::Working));
    assert!((stands == SessionStands::Resolved) == (state == ThreadState::Resolved && is_thread));
    if let SessionSeat::Left { outcome: Outcome::Failed, is_resolved: false } = seat {
        assert!(stands == SessionStands::Failed);
    }
}

/// Of several, none is more unresolved than the one that is found.
#[kani::proof]
#[kani::unwind(4)]
fn nothing_unresolved_is_passed_over() {
    let marks: [SessionMark; 3] = kani::any();
    let most = most_unresolved(&marks).unwrap();
    assert!(marks.contains(&most) && marks.iter().all(|&mark| mark <= most));
}

/// Over an answer stands each session once, every one that something came in from does, and none that it started. For up to
/// four that it tells of; each more repeats the same step.
#[kani::proof]
#[kani::unwind(6)]
fn an_answer_stands_on_each_session_once() {
    let told: [Told; 4] = kani::any();
    let count: usize = kani::any_where(|count| *count <= 4);
    let told = &told[..count];
    let (one, other): (usize, usize) = kani::any();
    kani::assume(one < other && other < count);
    assert!(told[one].number != told[other].number || !stands_over(told, one) || !stands_over(told, other));
    assert!(!told[one].was_started || !stands_over(told, one));
    // Its first place is the one that stands, when anything came in, or when it is named and has not been written to.
    let mut first = other;
    for place in (0..other).rev() {
        if told[place].number == told[other].number {
            first = place;
        }
    }
    // The app looks up by the number whether it was started.
    kani::assume(told[first].was_started == told[other].was_started);
    if !told[other].was_started && (told[one].came_in || told[other].came_in || !told[other].was_sent) {
        assert!(stands_over(told, first));
    }
    kani::cover!(!stands_over(told, one) && !told[one].was_started);
}

/// “Both” and “All of them” are never said while one is still at work.
#[kani::proof]
fn all_have_finished_only_when_all_have() {
    let (started, finished): (usize, usize) = kani::any();
    kani::assume(finished >= 1 && finished <= started);
    let form = finished_form(started, finished);
    assert!((form == FinishedForm::Names) == (finished < started));
    assert!((form == FinishedForm::It) == (started == 1));
    assert!(form != FinishedForm::Both || started == 2);
}

/// A number that a session has now always means that session, also when another one had it before. For up to four
/// sessions; each more repeats the same step.
#[kani::proof]
#[kani::unwind(6)]
fn a_number_means_the_session_that_has_it() {
    let (now, had): ([u32; 4], [bool; 4]) = kani::any();
    let count: usize = kani::any_where(|count| *count <= 4);
    let number: u32 = kani::any();
    let meant = session_meant(number, count, |place| now[place], |place| had[place]);
    let (mut has, mut before) = (false, false);
    for place in 0..count {
        has |= now[place] == number;
        before |= had[place];
    }
    assert!(meant.is_some() == (number != 0 && (has || before)));
    if let Some(place) = meant {
        assert!(place < count && if has { now[place] == number } else { had[place] });
    }
}

/// Every start and every report is told, each in one sentence. A session that was started is never told of as one that was
/// written to, and nothing that came in is told as if it had gone out.
#[kani::proof]
fn what_was_done_is_told_once() {
    let (kind, sent, main, started): (PassedKind, bool, bool, bool) = kani::any();
    let told = work_told(kind, sent, main, started);
    assert!((told == WorkTold::Started) == (sent && kind == PassedKind::Task));
    let reported = matches!(told, WorkTold::Finished | WorkTold::Reported);
    assert!(reported == (!sent && kind == PassedKind::Report));
    assert!(told != WorkTold::Finished || started);
    assert!(told != WorkTold::Reported || !started);
    assert!(told != WorkTold::Wrote || (sent && !started && !main));
}

/// "Lid" is not found in "Lids" or in "Eyelid".
#[kani::proof]
fn a_title_is_not_part_of_a_word() {
    let (before, after): (Option<bool>, Option<bool>) = kani::any();
    assert!(stands_alone(before, after) == !(before.unwrap_or(false) || after.unwrap_or(false)));
}

/// The word follows the person's choice, and with Auto it never goes back once there is a thread.
#[kani::proof]
fn a_project_uses_one_word() {
    let (chosen, has_threads): (Option<bool>, bool) = kani::any();
    let says = says_threads(chosen, has_threads);
    assert!(chosen.is_none_or(|chosen| says == chosen));
    assert!(chosen.is_some() || says == has_threads);
}

/// A project where nobody works never looks busy. One that is not open and has somebody at work always does, unless the
/// assistant has not said yet what it does.
#[kani::proof]
fn a_project_at_work_shows_it() {
    let (at_work, answering, open, loading, told): (bool, bool, bool, bool, bool) = kani::any();
    let doing = doing(at_work, answering, open, loading, told);
    assert!(at_work || doing == Doing::Nothing);
    assert!(!at_work || open || doing != Doing::Nothing || (answering && !loading && !told));
    assert!((doing == Doing::OthersWork) == (at_work && !answering && !open));
    assert!(doing != Doing::AsTold || told);
}
