//! What of a request fits a model that reads little at once.

/// How much of a request is sent, from the richest to nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Cut {
    Whole,
    /// Without earlier requests and what the person gave the project.
    NoHistory,
    /// Without them, and with the open model as its values only.
    ValuesOnly,
    /// Nothing is sent, and the person is told.
    TooLong,
}

/// Tokens in each part of a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ContextNeed {
    /// The instructions, the step schema and the examples.
    pub fixed: u32,
    pub request: u32,
    /// The last step and its result.
    pub last: u32,
    /// Earlier requests, and what the person gave the project.
    pub history: u32,
    /// The open model, whole.
    pub screen: u32,
    /// The open model as its values only.
    pub values: u32,
    /// Room for the answer.
    pub reply: u32,
}

/// The richest request that fits.
#[cfg_attr(not(kani), uniffi::export)]
pub fn context_plan(window: u32, need: ContextNeed) -> Cut {
    [Cut::Whole, Cut::NoHistory, Cut::ValuesOnly]
        .into_iter()
        .find(|cut| context_size(need, *cut) <= u64::from(window))
        .unwrap_or(Cut::TooLong)
}

/// One level down, for a runtime that says the plan was still too long.
#[cfg_attr(not(kani), uniffi::export)]
pub fn context_shorter(cut: Cut) -> Cut {
    match cut {
        Cut::Whole => Cut::NoHistory,
        Cut::NoHistory => Cut::ValuesOnly,
        Cut::ValuesOnly | Cut::TooLong => Cut::TooLong,
    }
}

/// Tokens a request takes at this level, with room for its answer.
#[cfg_attr(not(kani), uniffi::export)]
pub fn context_size(need: ContextNeed, cut: Cut) -> u64 {
    let (history, screen) = match cut {
        Cut::Whole => (need.history, need.screen),
        Cut::NoHistory => (0, need.screen),
        Cut::ValuesOnly => (0, need.values),
        Cut::TooLong => return 0,
    };
    let always = u64::from(need.fixed) + u64::from(need.request) + u64::from(need.last) + u64::from(need.reply);
    always + u64::from(history) + u64::from(screen)
}

/// What a request holds at a level, beside what it always has.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct CutParts {
    /// Earlier requests, and what the person gave the project.
    pub has_history: bool,
    /// The open model, whole and not as its values only.
    pub has_whole: bool,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn cut_parts(cut: Cut) -> CutParts {
    CutParts { has_history: cut == Cut::Whole, has_whole: matches!(cut, Cut::Whole | Cut::NoHistory) }
}

/// How many of the newest messages of a request go to the model. One step is two: the call and what came of it. The screen
/// shows what the ones before did.
#[cfg_attr(not(kani), uniffi::export)]
pub fn kept_steps(only_newest: bool, messages: u32) -> u32 {
    if only_newest { messages.min(2) } else { messages }
}

/// A guess on the safe side, for a runtime that cannot count.
#[cfg_attr(not(kani), uniffi::export)]
pub fn estimated_tokens(bytes: u32) -> u32 {
    bytes / 3 + 1
}
