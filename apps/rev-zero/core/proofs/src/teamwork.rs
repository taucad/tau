use crate::protocol::*;

/// What a report of real work brings is never kept from the person, and nothing that they have seen is shown to them again.
#[kani::proof]
fn teamwork_shows_the_person_what_is_new() {
    let (is_attended, was_asked, was_quiet, now_quiet): (bool, bool, bool, bool) = kani::any();
    let (is_aside, has_news, is_news_aside): (bool, bool, bool) = kani::any();
    let waking = coordinator_wakes(is_attended, was_asked, was_quiet, now_quiet, is_aside, has_news, is_news_aside);
    if !is_attended && !was_asked && !now_quiet && !is_news_aside && (was_quiet || is_aside && has_news) {
        assert!(waking == Waking::ToPerson);
    }
    assert!(waking != Waking::ToPerson || !is_news_aside);
    // Somebody who waits for it already is not told twice, and a turn that goes on begins nothing.
    if is_attended || was_asked || now_quiet {
        assert!(waking == Waking::Nothing);
    }
}

/// Nobody is asked for words while there is more to read, nor for what no one waits for.
#[kani::proof]
fn teamwork_asks_for_words_only_when_they_are_missed() {
    let (closing, is_last): (Untold, bool) = kani::any();
    let closing = closing_of(closing, is_last);
    let (has_arrived, is_main, is_attended, is_aside): (bool, bool, bool, bool) = kani::any();
    if is_asked_for_words(closing, has_arrived, is_main, is_attended, is_aside) {
        assert!(closing == Closing::Asks && !has_arrived);
        assert!(!is_main || is_attended && !is_aside);
    } else if closing == Closing::Asks && !has_arrived {
        assert!(is_main && (!is_attended || is_aside));
    }
}

fn closing_of(state: Untold, is_last: bool) -> Closing {
    crate::protocol::closing(state, is_last)
}

/// An open question ends the turn, unless there is something to read or to put right. What came is never passed over.
#[kani::proof]
fn teamwork_ends_with_a_question() {
    let (has_question, has_arrived, has_fault): (bool, bool, bool) = kani::any();
    let before = before_asking(has_question, has_arrived, has_fault);
    assert!(before != BeforeAsking::End || has_question && !has_arrived && !has_fault);
    assert!((before == BeforeAsking::Withdraw) == (has_question && has_arrived));
}

/// Nobody at work loses the seat, and neither does one that waits for the person's answer.
#[kani::proof]
fn teamwork_takes_no_seat_from_work() {
    let (is_thread, has_others): (bool, bool) = kani::any();
    let phase = match kani::any::<u8>() {
        0 => Phase::Free,
        1 => Phase::Calling,
        2 => Phase::Tools,
        3 => Phase::Waiting,
        4 => Phase::Backoff,
        5 => Phase::Checking,
        _ => Phase::Resting,
    };
    let outcome: Outcome = kani::any();
    if may_make_room(is_thread, phase, outcome, has_others) {
        assert!(is_quiet(phase) && outcome != Outcome::Asked && !has_others && is_thread);
    }
    let tries: u8 = kani::any();
    assert!(seconds_until_retry(tries) >= 3 && seconds_until_retry(tries) <= seconds_until_retry(tries.saturating_add(1)));
}
