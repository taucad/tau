//! What the person can do when something went wrong or work stands still, and where it is offered (D545).

/// What is in the way.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TroubleCause {
    /// It only has to be read, such as that a message was not taken.
    Told,
    SignedOut,
    NoCredit,
    /// Nothing went wrong. The work stands still until the person lets it go on.
    Paused,
    /// The model or the way to it failed.
    NoAnswer,
    /// The model of the thing does not build.
    NotBuilt,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Trouble {
    pub cause: TroubleCause,
    /// A request was not finished, and can go on.
    pub waits: bool,
    /// Agents of the project stand still with it.
    pub is_shared: bool,
    /// The person has signed in or added credit since.
    pub is_cleared: bool,
    /// Credit is paid for, and Tau is adding it.
    pub is_coming: bool,
    /// Another model can take over.
    pub has_other: bool,
}

/// One button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RemedyStep {
    SignIn,
    AddCredit,
    /// Ask Tau now whether the credit is there.
    CheckCredit,
    OtherModel,
    /// Have the assistant put the model right.
    Mend,
    Resume,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Remedy {
    /// The filled button.
    pub first: Option<RemedyStep>,
    /// The one beside it.
    pub second: Option<RemedyStep>,
    /// Whether the person can put it away for good. Never while agents stand still: nothing else would say so.
    pub is_dismissible: bool,
}

/// Resuming is offered beside every other step, because only the person knows whether they have cleared the way
/// elsewhere, such as by adding credit on the web.
#[cfg_attr(not(kani), uniffi::export)]
pub fn remedy(trouble: Trouble) -> Remedy {
    let resume = if trouble.waits { Some(RemedyStep::Resume) } else { None };
    let way = match trouble.cause {
        TroubleCause::SignedOut if !trouble.is_cleared => Some(RemedyStep::SignIn),
        TroubleCause::NoCredit if trouble.is_cleared => None,
        // Nobody is asked to pay again for what is on its way.
        TroubleCause::NoCredit if trouble.is_coming => Some(RemedyStep::CheckCredit),
        TroubleCause::NoCredit => Some(RemedyStep::AddCredit),
        TroubleCause::NoAnswer if trouble.waits && trouble.has_other => Some(RemedyStep::OtherModel),
        TroubleCause::NotBuilt => Some(RemedyStep::Mend),
        _ => None,
    };
    let (first, second) = if way.is_some() { (way, resume) } else { (resume, None) };
    Remedy { first, second, is_dismissible: !(trouble.waits && trouble.is_shared) }
}

/// Where the words and the buttons stand.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TroublePlace {
    /// All of it stands over the bar.
    Here,
    /// The bar has a short line, and a tap on it opens the conversation.
    Conversation,
}

/// `is_open` is whether the conversation is in front of the person, and `has_one` whether there is one yet.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trouble_place(is_open: bool, has_one: bool) -> TroublePlace {
    if is_open || !has_one {
        TroublePlace::Here
    } else {
        TroublePlace::Conversation
    }
}
