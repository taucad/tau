//! A stream is never taken for more, or for something else, than the supplier sent.

use crate::protocol::*;

/// A reply that broke off is never taken for a whole one: some word of the supplier's that it ended is always there.
#[kani::proof]
fn a_broken_stream_is_never_a_whole_reply() {
    let (wire, closed, reason): (Wire, bool, bool) = kani::any();
    if reply_is_whole(wire, closed, reason) {
        assert!(closed || reason);
        assert!(wire == Wire::Completions || closed);
    }
}

/// An answer that was cut off or taken away is never passed on as a finished one, and its calls are never run. A call that
/// is whole is never left waiting.
#[kani::proof]
fn only_a_finished_answer_runs_its_calls() {
    let (ended, calls, declined): (Ended, bool, bool) = kani::any();
    let stopped = why_stopped(ended, calls, declined);
    assert!((stopped == Stopped::ToolUse) == (ended == Ended::Done && calls && !declined));
    assert!((stopped == Stopped::EndTurn) == (ended == Ended::Done && !calls && !declined));
    assert!(ended != Ended::CutOff || stopped == Stopped::MaxTokens);
    assert!(ended != Ended::Filtered || stopped == Stopped::Refusal);
}

/// Two calls with an id each are never put together, and a piece never goes on with a call that is not there.
#[kani::proof]
fn two_calls_are_never_one() {
    let (known, differs): (bool, bool) = kani::any();
    assert!(!(piece_goes_on(known, differs) && (differs || !known)));
    assert!(piece_goes_on(true, false));
}

/// What the supplier marks as thought is never shown, a tagged thought stays hidden until its end, and what follows the end
/// is shown. An answer without thoughts is shown whole. From any point of any stream.
#[kani::proof]
fn a_thought_is_never_shown() {
    let (thinks, marked, opens, closes): (Thinks, bool, bool, bool) = kani::any();
    let (then, heard) = hears(thinks, marked, opens, closes);
    if heard == Heard::All {
        assert!(!marked && !(thinks == Thinks::No && opens) && !(thinks == Thinks::Tagged && !closes));
    }
    if thinks == Thinks::Tagged && !closes {
        assert!(then == Thinks::Tagged && heard == Heard::Nothing);
    }
    // Hidden means that it still thinks, so nothing said later is lost.
    assert!((heard == Heard::Nothing) == (then != Thinks::No));
    if thinks == Thinks::No && !marked && !opens {
        assert!(heard == Heard::All);
    }
}
