//! What the lines between sessions promise. How a session stands is proved in `status.rs`.

use crate::protocol::*;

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

/// Where sessions share the work, no line of the app's own has words between the messages, but for what became of the work.
#[kani::proof]
fn a_led_conversation_has_signs_and_no_prose() {
    let line: TalkLine = kani::any();
    assert!((line_form(line, true) == LineForm::Words) == (line == TalkLine::State));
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
