use crate::protocol::*;

/// The two lists of tools say the same: what needs leave to change something acts, and what may only read or look does so.
#[kani::proof]
fn tooling_agrees_with_what_a_tool_needs() {
    let tool: ToolKind = kani::any();
    let (needs, does) = (tool_needs(tool), tool_does(tool));
    if needs == MAY_CHANGE || needs == MAY_CHOOSE || needs == MAY_STEER {
        assert!(does == TurnDoes::Acts);
    }
    if needs == MAY_READ || needs == MAY_LOOK {
        assert!(does == TurnDoes::Looks);
    }
    assert!(does != TurnDoes::Rests || matches!(tool, ToolKind::Wait | ToolKind::SetTasks | ToolKind::AskPerson));
}

/// One call that acts is never hidden by those beside it, and an answer without calls rests. For four calls; each more
/// repeats the step.
#[kani::proof]
#[kani::unwind(6)]
fn tooling_hides_no_change() {
    let tools: [Option<ToolKind>; 4] = kani::any();
    let does = calls_do(&tools);
    let at: usize = kani::any_where(|at| *at < 4);
    if let Some(tool) = tools[at] {
        assert!(tool_does(tool) <= does);
    } else {
        assert!(does >= TurnDoes::Looks);
    }
    assert!(does != TurnDoes::Acts || tools.iter().any(|tool| tool.is_some_and(|tool| tool_does(tool) == TurnDoes::Acts)));
    assert!(calls_do(&[]) == TurnDoes::Rests);
}

/// A small model can always begin a model, and never writes over one that it cannot read as a whole.
#[kani::proof]
fn tooling_keeps_a_model_from_a_small_one() {
    let (has_project, is_writable, has_values): (bool, bool, bool) = kani::any();
    let given = |tool| fits_small_model(tool, has_project, is_writable, has_values);
    if has_project && !is_writable {
        assert!(!given(ToolKind::WriteFeatures) && !given(ToolKind::WriteModel));
    } else {
        assert!(given(ToolKind::WriteFeatures));
    }
    assert!(has_project || !given(ToolKind::SetParameters));
}

/// Only what the person broke off counts as stopped by them, and nothing that is held or left counts as answered.
#[kani::proof]
fn tooling_blames_the_person_for_no_other_end() {
    let (is_leaving, is_held, is_answered): (bool, bool, bool) = kani::any();
    let (is_cancelled, was_cut_short): (bool, bool) = kani::any();
    let end = request_ended(is_leaving, is_held, is_answered, is_cancelled, was_cut_short);
    assert!(end != RequestEnd::Stopped || is_cancelled && !was_cut_short && !is_answered && !is_held);
    assert!(end != RequestEnd::Answered || is_answered && !is_held && !is_leaving);
    assert!((end == RequestEnd::Left) == is_leaving);
}
