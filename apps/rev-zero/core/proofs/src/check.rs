use crate::protocol::*;

fn any_view() -> CheckView {
    let stage = match kani::any::<u8>() % 3 {
        0 => CheckStage::Off,
        1 => CheckStage::Working,
        _ => CheckStage::Shown,
    };
    CheckView { stage, run: kani::any(), drawing: kani::any(), newest: kani::any(), is_outdated: kani::any() }
}

fn any_event() -> CheckEvent {
    match kani::any::<u8>() % 5 {
        0 => CheckEvent::Ask,
        1 => CheckEvent::Done { run: kani::any() },
        2 => CheckEvent::Failed { run: kani::any() },
        3 => CheckEvent::Drawn { drawing: kani::any() },
        _ => CheckEvent::Close,
    }
}

/// What is worked out or shown is about the drawing on the screen, and then nothing is called outdated.
fn check_holds(v: &CheckView) -> bool {
    v.stage == CheckStage::Off || v.drawing == v.newest && !v.is_outdated
}

#[kani::proof]
fn a_result_is_never_shown_on_another_model() {
    assert!(check_holds(&check_initial(kani::any())));
    let view = any_view();
    kani::assume(check_holds(&view));
    let event = any_event();
    let next = check_step(view, event).view;
    assert!(check_holds(&next));
    // Another model takes the colours off in the same step.
    if let CheckEvent::Drawn { drawing } = event {
        assert!(next.newest == drawing);
        assert!(drawing == view.newest || next.stage == CheckStage::Off);
    }
}

/// Only the answer to the newest question is shown. One that was given up, or that comes twice, changes nothing.
#[kani::proof]
fn a_late_answer_changes_nothing() {
    let view = any_view();
    kani::assume(check_holds(&view));
    let run = kani::any();
    let event = if kani::any() { CheckEvent::Done { run } } else { CheckEvent::Failed { run } };
    let step = check_step(view, event);
    if view.stage != CheckStage::Working || run != view.run {
        assert!(step.view == view && step.effect == CheckEffect::None);
    }
    if step.view.stage == CheckStage::Shown && view.stage != CheckStage::Shown {
        assert!(event == CheckEvent::Done { run: view.run } && step.effect == CheckEffect::Show);
    }
}

/// Work begins only when somebody asks, and one at a time. It has a number of its own, and whatever leaves the screen or
/// is given up is ended.
#[kani::proof]
fn work_begins_only_when_asked() {
    let view = any_view();
    kani::assume(check_holds(&view));
    let event = any_event();
    let step = check_step(view, event);
    match step.effect {
        CheckEffect::Begin { run, drawing } => {
            assert!(event == CheckEvent::Ask && view.stage == CheckStage::Off);
            assert!(run != view.run && run == step.view.run && drawing == view.newest);
        }
        CheckEffect::End => assert!(view.stage != CheckStage::Off && step.view.stage == CheckStage::Off),
        CheckEffect::Show => assert!(view.stage == CheckStage::Working && step.view.stage == CheckStage::Shown),
        CheckEffect::None => assert!(step.view.stage == view.stage),
    }
    if view.stage != CheckStage::Off && step.view.stage == CheckStage::Off {
        assert!(step.effect == CheckEffect::End);
    }
}

/// "Check it" and the way out always work.
#[kani::proof]
fn asking_and_leaving_always_work() {
    let view = any_view();
    assert!(check_step(view, CheckEvent::Close).view.stage == CheckStage::Off);
    if view.stage == CheckStage::Off {
        assert!(check_step(view, CheckEvent::Ask).view.stage == CheckStage::Working);
    }
}
