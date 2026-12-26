//! Commands to the app and measured answers, without a language model.

/// What a few words can ask of the app without the assistant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Command {
    Undo,
    Redo,
    Parameters,
    Parts,
    Conversation,
    Room,
    Projects,
    Settings,
    Examples,
    Dark,
    Light,
    System,
    LinesOn,
    LinesOff,
    GridOn,
    GridOff,
    Open,
    Rename,
    Height,
    Size,
    Count,
    Material,
    Value,
    Part,
    Whole,
}

/// Whether it is nothing without a name: which project, which value, which part, or the new name.
pub fn needs_name(command: Command) -> bool {
    matches!(command, Command::Open | Command::Rename | Command::Value | Command::Part)
}

/// Whether it is about the open model.
pub fn needs_model(command: Command) -> bool {
    use Command::*;
    !matches!(command, Projects | Settings | Examples | Dark | Light | System | Open)
}

/// Whether it changes the model. Only a step through what was already there does.
#[cfg_attr(not(kani), uniffi::export)]
pub fn changes_model(command: Command) -> bool {
    matches!(command, Command::Undo | Command::Redo)
}

/// Whether a command may run without asking the assistant. Likelihoods are in thousandths: which command it is, and
/// which thing it names. Leaving the model for another one is surer than the rest, because it takes the most away.
pub fn may_run(command: Command, likelihood: u32, name: u32, has_model: bool, can_undo: bool, can_redo: bool) -> bool {
    let least = if matches!(command, Command::Open | Command::Projects | Command::Rename) { 900 } else { 800 };
    likelihood >= least
        && name >= 800
        && (has_model || !needs_model(command))
        && (can_undo || command != Command::Undo)
        && (can_redo || command != Command::Redo)
}

/// A measured answer is given only about the model on the screen: the one that was measured, and built.
#[cfg_attr(not(kani), uniffi::export)]
pub fn answer_holds(measured: u64, current: u64, is_building: bool, has_failed: bool) -> bool {
    measured == current && !is_building && !has_failed
}
