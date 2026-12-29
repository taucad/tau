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
