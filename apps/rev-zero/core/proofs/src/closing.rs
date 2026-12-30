//! No turn leaves the person without a word.

use crate::protocol::*;

/// What truly happened, kept apart from what the rule keeps.
#[derive(Clone, Copy, kani::Arbitrary)]
struct Seen {
    /// The person asked, or something was done, after the last words that tell.
    silent: bool,
    /// Something came in after them.
    unread: bool,
}

/// The rule knows exactly what happened. It holds at the start and after each step, so it holds in turns of any length.
fn agrees(state: Untold, seen: Seen) -> bool {
    state.owes == seen.silent && state.news == seen.unread
}

fn step(state: Untold, seen: Seen) -> (Untold, Seen) {
    match kani::any::<u8>() % 6 {
        0 => (untold_request(), Seen { silent: true, unread: false }),
        1 => (untold_wake(), Seen { silent: false, unread: true }),
        2 => (untold_news(state), Seen { unread: true, ..seen }),
        3 => (untold_asked(state), seen),
        // Whoever only waits has told what there was, or the app did, before the work stood still.
        4 => {
            let is_at_work = kani::any();
            (untold_resumed(state, is_at_work), if is_at_work { seen } else { Seen { silent: false, unread: false } })
        }
        _ => {
            let (has_words, does): (bool, TurnDoes) = kani::any();
            let seen = if tells(has_words, does) { Seen { silent: false, unread: false } } else { Seen { silent: seen.silent || does == TurnDoes::Acts, ..seen } };
            (untold_answer(state, has_words, does), seen)
        }
    }
}

#[kani::proof]
fn nothing_untold_is_forgotten() {
    let (state, seen): (Untold, Seen) = kani::any();
    kani::assume(agrees(state, seen));
    let (state, seen) = step(state, seen);
    assert!(agrees(state, seen));
}

/// A turn ends without a word only when nothing was asked or done since the last ones, and more is still to come.
#[kani::proof]
fn no_turn_ends_blank() {
    let (state, seen, is_last): (Untold, Seen, bool) = kani::any();
    kani::assume(agrees(state, seen));
    if closing(state, is_last) == Closing::Ends {
        assert!(!seen.silent && (!seen.unread || !is_last));
    }
}

/// A request that gets no words at all, however many tools ran for it, never ends quietly.
#[kani::proof]
#[kani::unwind(5)]
fn a_silent_model_is_noticed() {
    let mut state = untold_request();
    for _ in 0..4 {
        state = if kani::any() { untold_answer(state, false, kani::any()) } else { untold_news(state) };
    }
    assert!(closing(state, kani::any()) == Closing::Asks);
    assert!(closing(untold_answer(untold_asked(state), false, kani::any()), kani::any()) == Closing::AppSays);
}

/// The model is asked once. If it stays silent the app speaks, and words end the matter.
#[kani::proof]
fn the_model_is_asked_once() {
    let (state, is_last, does): (Untold, bool, TurnDoes) = kani::any();
    let asked = untold_asked(state);
    assert!(closing(untold_answer(asked, false, does), is_last) != Closing::Asks);
    assert!(closing(untold_answer(asked, true, TurnDoes::Rests), is_last) == Closing::Ends);
}

/// Reports that come while others are at work can be taken in without a word.
#[kani::proof]
fn a_report_in_between_may_stay_quiet() {
    assert!(closing(untold_answer(untold_wake(), false, TurnDoes::Rests), false) == Closing::Ends);
    assert!(closing(untold_answer(untold_wake(), false, TurnDoes::Rests), true) == Closing::Asks);
}

/// To let work go on is no question. Nobody is told "I did nothing" for it, and a turn that was under way still ends with
/// words.
#[kani::proof]
fn going_on_asks_nothing() {
    let (state, is_last): (Untold, bool) = kani::any();
    assert!(closing(untold_resumed(state, false), is_last) == Closing::Ends);
    assert!(untold_resumed(state, true) == state);
}
