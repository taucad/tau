//! How a project lies on disk: which file is written when, and which one is believed when it is read.
//!
//! What every device and Tau share is in Tau's own files: the model, the values set over it, and `tau.json` with the name
//! and the file the model starts in. The conversation and this device's own record of the project have a file each. Before
//! that, all but the model was in the record, `project.json`.

/// How this version writes the record. The first form had no number.
pub const PROJECT_FORM: u32 = 2;

/// A part of a project that is written in one go.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ProjectPart {
    /// The model's files that changed.
    Model,
    /// The values set over the model's own. The file is named after the one the model starts in.
    Values,
    /// `tau.json`.
    Manifest,
    Conversation,
    /// `project.json`.
    Record,
    /// The files that are no longer used are removed.
    Leftovers,
}

/// What a save writes after a part, or first of all. The app may stop between any two.
///
/// A file is there before another names it, and goes after nothing names it any more. The record is written after
/// everything that used to be in it, so one of the first form is whole for as long as it is there.
#[cfg_attr(not(kani), uniffi::export)]
pub fn next_part(after: Option<ProjectPart>) -> Option<ProjectPart> {
    match after {
        None => Some(ProjectPart::Model),
        Some(ProjectPart::Model) => Some(ProjectPart::Values),
        Some(ProjectPart::Values) => Some(ProjectPart::Manifest),
        Some(ProjectPart::Manifest) => Some(ProjectPart::Conversation),
        Some(ProjectPart::Conversation) => Some(ProjectPart::Record),
        Some(ProjectPart::Record) => Some(ProjectPart::Leftovers),
        Some(ProjectPart::Leftovers) => None,
    }
}

/// Where a project is read from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ProjectReading {
    /// All of it from the record. Other files are from a save that did not end.
    Record,
    /// Each part from its own file.
    Parts,
    /// It was written by a newer version of the app, and is left as it is.
    Newer,
}

/// `form` is the number in the record, if it has one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn project_reading(form: Option<u32>) -> ProjectReading {
    match form {
        None => ProjectReading::Record,
        Some(form) if form <= PROJECT_FORM => ProjectReading::Parts,
        Some(_) => ProjectReading::Newer,
    }
}

/// The number for the record that is written.
#[cfg_attr(not(kani), uniffi::export)]
pub fn project_form() -> u32 {
    PROJECT_FORM
}
