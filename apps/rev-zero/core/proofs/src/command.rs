use crate::protocol::*;

const COMMANDS: [Command; 25] = [
    Command::Undo, Command::Redo, Command::Parameters, Command::Parts, Command::Conversation, Command::Room, Command::Projects,
    Command::Settings, Command::Examples, Command::Dark, Command::Light, Command::System, Command::LinesOn, Command::LinesOff,
    Command::GridOn, Command::GridOff, Command::Open, Command::Rename, Command::Height, Command::Size, Command::Count, Command::Material,
    Command::Value, Command::Part, Command::Whole,
];

fn any_command() -> Command {
    let at: usize = kani::any();
    kani::assume(at < COMMANDS.len());
    COMMANDS[at]
}

/// A command runs only when it is likelier than everything else together, and only on something that is there. Being
/// surer never turns a yes into a no.
#[kani::proof]
fn a_command_is_sure_and_possible() {
    let command = any_command();
    let (likelihood, name): (u32, u32) = (kani::any(), kani::any());
    let (has_model, can_undo, can_redo): (bool, bool, bool) = (kani::any(), kani::any(), kani::any());
    if may_run(command, likelihood, name, has_model, can_undo, can_redo) {
        assert!(likelihood > 500 && name > 500);
        assert!(has_model || !needs_model(command));
        assert!(command != Command::Undo || can_undo);
        assert!(command != Command::Redo || can_redo);
        let (more, better): (u32, u32) = (kani::any(), kani::any());
        kani::assume(more >= likelihood && better >= name);
        assert!(may_run(command, more, better, has_model, can_undo, can_redo));
    }
}

/// The only commands that change a model step through what was already there, so each can be reversed.
#[kani::proof]
fn a_command_makes_no_new_model() {
    let command = any_command();
    assert!(changes_model(command) == matches!(command, Command::Undo | Command::Redo));
    assert!(!changes_model(command) || (needs_model(command) && !needs_name(command)));
}

/// A measured answer is about the model on the screen, or it is not given.
#[kani::proof]
fn an_answer_is_about_the_model_on_the_screen() {
    let (measured, current): (u64, u64) = (kani::any(), kani::any());
    let (is_building, has_failed): (bool, bool) = (kani::any(), kani::any());
    assert!(answer_holds(measured, current, is_building, has_failed) == (measured == current && !is_building && !has_failed));
}
