//! What reaches whom: words of the person on their way to a model, and sessions that read or ask one another.

/// Whether what the person wrote meanwhile may go to the model that is at work. Not when they have picked another one since,
/// which can be one on this device so that nothing leaves it, and not a picture to a model that sees none.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_join(is_on_device: bool, is_same_choice: bool, can_see: bool, has_pictures: bool) -> bool {
    !is_on_device && is_same_choice && (can_see || !has_pictures)
}

/// Whether an agent whose model failed gets another one in the middle of its turn. The one that the person chose is kept,
/// and nobody goes on with an answer that another model began.
#[cfg_attr(not(kani), uniffi::export)]
pub fn gets_another_model(has_failed: bool, is_chosen: bool, has_answered: bool) -> bool {
    has_failed && !is_chosen && !has_answered
}

/// Whether an agent may read what was said in the session of another. The coordinator reads all of them, and everybody else
/// those they may write to and those that stand anywhere below them. `is_itself`: it has its own words already.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_read_session(is_itself: bool, is_main: bool, may_write: bool, is_below: bool) -> bool {
    !is_itself && (is_main || may_write || is_below)
}

/// Whether an agent can pass a question on to this session: a thread or the coordinator, and never the one that asks.
#[cfg_attr(not(kani), uniffi::export)]
pub fn agent_may_pass_to(is_asking: bool, is_thread: bool, is_main: bool) -> bool {
    !is_asking && (is_thread || is_main)
}
