//! What a call of a tool counts as when a turn ends, and which tools a small model on the device is given.

use super::{RequestEnd, ToolKind, TurnDoes};

/// What a tool does beside the words of the answer.
pub fn tool_does(tool: ToolKind) -> TurnDoes {
    match tool {
        ToolKind::Wait | ToolKind::SetTasks | ToolKind::AskPerson => TurnDoes::Rests,
        ToolKind::ReadModel
        | ToolKind::MeasureModel
        | ToolKind::CheckClaims
        | ToolKind::LookAtModel
        | ToolKind::TryModel
        | ToolKind::AskModel
        | ToolKind::CheckModel
        | ToolKind::RunChecks
        | ToolKind::LookUpLibrary
        | ToolKind::FindPart
        | ToolKind::LookUpPart
        | ToolKind::ListAgents
        | ToolKind::ReadAgent
        | ToolKind::ReadMemory => TurnDoes::Looks,
        ToolKind::CreateProject
        | ToolKind::OpenProject
        | ToolKind::RenameProject
        | ToolKind::PinProject
        | ToolKind::WriteModel
        | ToolKind::WriteExactModel
        | ToolKind::WriteFeatures
        | ToolKind::WriteAssembly
        | ToolKind::EditModel
        | ToolKind::SetParameters
        | ToolKind::ConnectPins
        | ToolKind::PlaceBeside
        | ToolKind::ChangeThing
        | ToolKind::AssignParts
        | ToolKind::History
        | ToolKind::Undo
        | ToolKind::Show
        | ToolKind::SetAppearance
        | ToolKind::SetChoices
        | ToolKind::SetInstructions
        | ToolKind::WriteReport
        | ToolKind::ShareReport
        | ToolKind::Bench
        | ToolKind::StartAgent
        | ToolKind::MessageAgent
        | ToolKind::StopAgent
        | ToolKind::ResolveThread
        | ToolKind::SwitchModel
        | ToolKind::RenameAgent
        | ToolKind::ChooseVariant
        | ToolKind::AnswerQuestion
        | ToolKind::PassQuestion
        | ToolKind::WriteMemory => TurnDoes::Acts,
    }
}

/// What an answer does with all its calls. A tool that is not known did nothing, but the model may think that it did.
pub fn calls_do(tools: &[Option<ToolKind>]) -> TurnDoes {
    let mut strongest = TurnDoes::Rests;
    for tool in tools {
        let does = tool.map_or(TurnDoes::Looks, tool_does);
        if does > strongest {
            strongest = does;
        }
    }
    strongest
}

/// Whether a model on the device that is easily confused is given a tool that its profile names. `has_project`: one is open.
/// `is_writable`: it is empty, or written as a list of features. `has_values`: it has parameters, and is no such list.
#[cfg_attr(not(kani), uniffi::export)]
pub fn fits_small_model(tool: ToolKind, has_project: bool, is_writable: bool, has_values: bool) -> bool {
    match tool {
        ToolKind::SetParameters => has_project && has_values,
        // `WriteFeatures` makes a project by itself.
        ToolKind::WriteFeatures => !has_project || is_writable,
        ToolKind::WriteModel => has_project && is_writable,
        _ => true,
    }
}

/// How a request ended. `is_held`: the person paused it, or it was kept from starting. `is_cancelled`: its work was broken
/// off, and `was_cut_short` says that the system did that and not the person.
#[cfg_attr(not(kani), uniffi::export)]
pub fn request_ended(is_leaving: bool, is_held: bool, is_answered: bool, is_cancelled: bool, was_cut_short: bool) -> RequestEnd {
    if is_leaving {
        RequestEnd::Left
    } else if is_held {
        RequestEnd::Failed
    } else if is_answered {
        RequestEnd::Answered
    } else if is_cancelled && !was_cut_short {
        RequestEnd::Stopped
    } else {
        RequestEnd::Failed
    }
}
