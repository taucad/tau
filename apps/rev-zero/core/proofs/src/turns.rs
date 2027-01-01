use crate::any_below;
use crate::protocol::*;

fn any_verdict() -> Verdict {
    match kani::any::<u8>() % 4 {
        0 => Verdict::Unchecked,
        1 => Verdict::Sound,
        2 => Verdict::Doubtful,
        _ => Verdict::Broken,
    }
}

fn any_turn() -> TurnState {
    TurnState {
        failures: kani::any(),
        repairs: kani::any(),
        verdict: any_verdict(),
        told: kani::any(),
    }
}

/// Every way the loop can move on: an answer from the model, or the end of a check.
fn any_turn_move(state: TurnState) -> TurnStep {
    if kani::any() {
        turn_step(state, kani::any(), kani::any())
    } else {
        turn_checked(state, any_verdict(), kani::any())
    }
}

/// Work goes on for as long as the model asks for tools, and ends only by a stop or by failures one after another.
#[kani::proof]
fn only_failures_in_a_row_or_a_stop_end_work() {
    let (state, stopped) = (any_turn(), kani::any());
    let step = turn_step(state, true, stopped);
    assert!((step.decision == TurnDecision::RunTools) == (!stopped && state.failures < MAXIMUM_FAILURES_IN_A_ROW));
}

/// Findings go back a limited number of times.
#[kani::proof]
fn repairs_are_bounded() {
    let state = any_turn();
    let step = any_turn_move(state);
    assert!(step.next.repairs >= state.repairs);
    if step.decision == TurnDecision::Repair {
        assert!(step.next.repairs > state.repairs && step.next.repairs <= MAXIMUM_REPAIRS);
        assert!(step.next.told);
    }
}

/// A check is always followed by something else, so checking cannot loop.
#[kani::proof]
fn a_check_never_asks_for_another() {
    let step = turn_checked(any_turn(), any_verdict(), kani::any());
    assert!(step.decision != TurnDecision::Check && step.next.verdict != Verdict::Unchecked);
}

/// The turn never ends quietly on a model that was not measured, that is broken, or that
/// differs from what was meant without the assistant having been told.
#[kani::proof]
fn a_quiet_finish_is_a_checked_model() {
    let step = any_turn_move(any_turn());
    if step.decision == TurnDecision::Finish {
        assert!(step.next.verdict == Verdict::Sound || (step.next.verdict == Verdict::Doubtful && step.next.told));
    }
}

/// Any change to the model, by a tool that worked or one that failed, needs a new check.
#[kani::proof]
fn every_change_is_checked() {
    let changed = turn_tool_result(any_turn(), kani::any(), true);
    let step = turn_step(changed, false, false);
    assert!(step.decision == TurnDecision::Check);
}

/// Without a change, a tool result cannot hide what the last check found.
#[kani::proof]
fn looking_does_not_clear_a_finding() {
    let state = any_turn();
    let next = turn_tool_result(state, kani::any(), false);
    assert!(next.verdict == state.verdict && next.told == state.told);
}

/// The person's words give the turn room again, and hide neither a change nor a finding.
#[kani::proof]
fn words_do_not_clear_a_finding() {
    let state = any_turn();
    let next = turn_heard(state);
    assert!(next.verdict == state.verdict && next.told == state.told);
    assert!(turn_step(next, true, false).decision == TurnDecision::RunTools);
}

#[kani::proof]
fn stop_always_wins() {
    assert!(turn_step(any_turn(), kani::any(), true).decision == TurnDecision::Stopped);
    assert!(turn_checked(any_turn(), any_verdict(), true).decision == TurnDecision::Stopped);
}

#[kani::proof]
fn stale_edits_never_land() {
    let (base, current): (u64, u64) = (kani::any(), kani::any());
    kani::assume(current > base);
    assert!(!edit_is_current(base, current));
}

/// Stands for `part_may_write` in proofs about what else a name must be: it says anything, so what they show holds whatever it says.
pub fn any_may_write(_: &[u8], _: impl Fn(usize) -> bool) -> bool {
    kani::any()
}

/// A name the assistant may write stays inside the project's folder and never names a file the
/// app keeps there. Longer names add only more of the same letters.
#[kani::proof]
#[kani::stub(crate::protocol::part_may_write, any_may_write)]
#[kani::unwind(13)]
fn written_files_stay_in_the_project() {
    let bytes: [u8; 12] = kani::any();
    let length = any_below(13);
    let path = &bytes[..length];
    kani::assume(names_model_file(path));
    assert!(path[0] != b'/');
    let mut dots = 0;
    for i in 0..length {
        dots += usize::from(path[i] == b'.');
        assert!(path[i] != b'\\' && path[i] != 0);
        // No folder is empty, and none is `.` or `..`, which would lead out.
        assert!(path[i] != b'/' || i + 1 < length && path[i + 1] != b'/' && path[i + 1] != b'.');
    }
    assert!(dots == 1);
    let model = path.ends_with(b".scad") || path.ends_with(b".field") || path.ends_with(b".ts") || path.ends_with(b".tsx");
    assert!(model || path.ends_with(b".usda"));
}

/// The rule about copied parts is asked, whatever else is right about the name. `part_guard` proves what it says of every path.
#[kani::proof]
#[kani::unwind(26)]
fn copies_of_parts_are_not_written() {
    assert!(!names_model_file(b"parts/rev0/x/part.usda"));
    assert!(!names_model_file(b"PARTS/rev0/x/model.ts"));
    assert!(names_model_file(b"parts/own/x/part.usda"));
    assert!(names_model_file(b"partsbin/x.scad"));
}
