//! Who takes a request: the assistant alone, or the project's agents.

/// Who takes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RequestTaker {
    Assistant,
    /// The assistant, and the agents stop: nothing may leave the device any more, so nobody goes on with what was begun
    /// elsewhere.
    AssistantAlone,
    Team,
}

/// Whether other agents may have a part of a request. None may where nothing leaves the device: a model on it stands in for
/// this request, or the person chose one for the project. `has_roles`: the content that the app has says what each agent does.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_share(stands_in: bool, is_private: bool, has_roles: bool) -> bool {
    !stands_in && !is_private && has_roles
}

/// `has_team`: the project that is open has agents. They take the request when the person chose a team of several, and when
/// they are at work already. The assistant alone can write to the threads there are, so they count at rest too.
#[cfg_attr(not(kani), uniffi::export)]
pub fn request_taker(may_share: bool, has_team: bool, is_solo: bool, is_idle: bool, has_threads: bool) -> RequestTaker {
    if !has_team {
        RequestTaker::Assistant
    } else if !may_share {
        RequestTaker::AssistantAlone
    } else if !is_solo || !is_idle || has_threads {
        RequestTaker::Team
    } else {
        RequestTaker::Assistant
    }
}
