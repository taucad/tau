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
    // And what an agent hears of it says the same.
    assert!((ending_of(stopped) == Ending::Tools) == (stopped == Stopped::ToolUse));
    assert!((ending_of(stopped) == Ending::CutOff) == (ended == Ended::CutOff));
    assert!((ending_of(stopped) == Ending::Refused) == (stopped == Stopped::Refusal));
}

/// A piece goes on only with a call of its own index, the newest of them, and two calls with an id each are never put
/// together. A piece without an id always finds the call that it belongs to. For up to four calls; each more repeats the
/// step.
#[kani::proof]
#[kani::unwind(6)]
fn two_calls_are_never_one() {
    let calls: [(u64, Option<u8>); 4] = kani::any();
    let count: usize = kani::any_where(|count| *count <= 4);
    let calls = &calls[..count];
    let (index, id): (u64, Option<u8>) = kani::any();
    let place = piece_place(calls, index, id);
    let other: usize = kani::any_where(|other| *other < 4);
    if let Some(place) = place {
        assert!(place < count && calls[place].0 == index);
        assert!(id.is_none() || calls[place].1.is_none() || calls[place].1 == id);
        assert!(other >= count || other <= place || calls[other].0 != index);
    } else if other < count && calls[other].0 == index {
        assert!(id.is_some());
    }
}

/// A call is never left out, no more is what the model thought, and an empty text never goes back.
#[kani::proof]
fn a_call_always_goes_back() {
    let (kind, has_words): (BlockKind, bool) = kani::any();
    let is_kept = block_keeps(kind, has_words).is_some();
    assert!(is_kept == (kind != BlockKind::Unknown && (kind != BlockKind::Text || has_words)));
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

/// An answer that was once cut off or taken away never becomes a finished one, so its calls never run, whatever follows.
/// What a supplier said is never forgotten, and nothing ends before it says so.
#[kani::proof]
fn a_cut_answer_stays_cut() {
    let (before, told): (Option<Ended>, Option<Ended>) = kani::any();
    let then = ended_so_far(before, told);
    let is_cut = |ended| matches!(ended, Some(Ended::CutOff | Ended::Filtered));
    assert!(is_cut(then) == (is_cut(before) || is_cut(told)));
    assert!(then.is_some() == (before.is_some() || told.is_some()));
    if let Some(ended) = then {
        let calls = why_stopped(ended, true, false) == Stopped::ToolUse;
        assert!(calls == !(is_cut(before) || is_cut(told)));
    }
}

/// A call runs only with an input that is whole, or with none where none was written.
#[kani::proof]
fn half_an_input_never_runs() {
    let (has_words, is_whole): (bool, bool) = kani::any();
    let given = given_input(has_words, is_whole);
    assert!((given == GivenInput::Broken) == (has_words && !is_whole));
    assert!((given == GivenInput::AsWritten) == (has_words && is_whole));
}

/// The same for OpenAI: no call and no thought is left out, and an empty message never goes back.
#[kani::proof]
fn a_call_to_openai_always_goes_back() {
    let (kind, has_words): (ItemKind, bool) = kani::any();
    let is_kept = item_keeps(kind, has_words).is_some();
    assert!(is_kept == (kind != ItemKind::Unknown && (kind != ItemKind::Message || has_words)));
}

/// Missing credit is always named, and a reason that came is told in every other case.
#[kani::proof]
fn missing_credit_is_always_named() {
    let (status, has_reason): (u16, bool) = kani::any();
    let told = gateway_told(status, has_reason);
    assert!((told == GatewayTold::NoCredit) == (status == 402));
    assert!((told == GatewayTold::Reason) == (status != 402 && has_reason));
    assert!(told != GatewayTold::TooMany || status == 429);
}

/// Each supplier gets the limit under a name of its own form, and is never asked for marks in a form that has none.
#[kani::proof]
fn a_request_is_in_one_form() {
    let supplier: Supplier = kani::any();
    let (wire, limit) = (wire_for(supplier), limit_name(supplier));
    let fits = match wire {
        Wire::Messages => limit == LimitName::Plain,
        Wire::Responses => limit == LimitName::Output,
        Wire::Completions => limit != LimitName::Output,
    };
    assert!(fits);
    assert!(!is_asked_to_mark(supplier) || wire == Wire::Completions);
}

/// A thought goes back out of its place only to a supplier whose thoughts are tied to nothing, and that takes chat
/// completions. Whoever is asked to mark its thoughts gets the marks back.
#[kani::proof]
fn a_sealed_thought_is_never_taken_for_a_loose_one() {
    let supplier: Supplier = kani::any();
    let kind = keeps_thoughts(Some(supplier));
    assert!((kind == ThoughtKind::Bound) == (wire_for(supplier) != Wire::Completions));
    assert!((kind == ThoughtKind::Marked) == is_asked_to_mark(supplier));
    assert!(keeps_thoughts(None) == ThoughtKind::Bound);
}
