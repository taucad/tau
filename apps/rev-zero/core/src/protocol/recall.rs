//! What an agent is told of its own earlier turns, beside the words.
//!
//! A thread that goes on after a day has only the conversation and the model as it is now. The app keeps which files it
//! changed and what it measured last. That is worth telling only if it cannot mislead: somebody else may have changed the
//! model since. So everything is kept with a stamp of the text it was about, and compared with the text there is now.

/// What became of something that an agent left in the model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Since {
    /// It is what the agent wrote.
    AsLeft,
    /// Somebody changed it, or nobody can say whether it is the same.
    Changed,
    Gone,
}

/// `left` is the stamp of what the agent left there, and nothing if that was not certain. `now` is the stamp of what is
/// there, and nothing if there is none.
#[cfg_attr(not(kani), uniffi::export)]
pub fn left_since(left: Option<u64>, now: Option<u64>) -> Since {
    match (left, now) {
        (_, None) => Since::Gone,
        (Some(left), Some(now)) if left == now => Since::AsLeft,
        _ => Since::Changed,
    }
}

/// Whether a measurement still describes the model. Measuring takes a while, so the model's stamp is taken `before` and
/// `after` it: when they differ, nobody knows which of the two was measured.
#[cfg_attr(not(kani), uniffi::export)]
pub fn still_measures(before: u64, after: u64, now: u64) -> bool {
    before == after && after == now
}
