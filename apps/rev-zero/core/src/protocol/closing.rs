//! Nobody is left without an answer.
//!
//! A model may end its turn without a word: it starts three sessions, rests, and the person looks at an empty
//! conversation. The rule is not left to the model. The app keeps count of what the person has not been told. When the turn
//! ends with something left to tell, the model is asked for it once, and after that the app says it by itself, from what
//! was done.

/// What the person has not been told yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Untold {
    /// They asked for something, or something was done, and no words came with it or after it.
    pub owes: bool,
    /// Something came in from other sessions since the last words. While they are at work it can wait, because more will
    /// come. The last of it has to be told.
    pub news: bool,
    /// The model was asked for words, and none have come since.
    pub asked: bool,
}

/// What an answer of a model does beside its words. The strongest counts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TurnDoes {
    /// It ends, rests, or keeps its list of tasks.
    Rests,
    /// It only reads or looks. Words with that say what comes, and not what was done.
    Looks,
    /// It changes something, or has others do so.
    Acts,
}

/// What happens when a turn is about to end.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Closing {
    /// Nothing is left to tell.
    Ends,
    /// The model is asked for the missing words.
    Asks,
    /// The app says what was done.
    AppSays,
}

/// The person asked for something.
#[cfg_attr(not(kani), uniffi::export)]
pub fn untold_request() -> Untold {
    Untold { owes: true, news: false, asked: false }
}

/// Another session woke this one, and nobody waits for an answer.
#[cfg_attr(not(kani), uniffi::export)]
pub fn untold_wake() -> Untold {
    Untold { owes: false, news: true, asked: false }
}

/// The person let work go on that stood still. That asks nothing new: `is_at_work` is whether this session itself was in the
/// middle of a turn, which then still owes what it owed. One that only waits for others, or rests, owes nothing for it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn untold_resumed(state: Untold, is_at_work: bool) -> Untold {
    if is_at_work { state } else { Untold { owes: false, news: false, asked: false } }
}

/// A report or a message of another session went in during the turn.
#[cfg_attr(not(kani), uniffi::export)]
pub fn untold_news(state: Untold) -> Untold {
    Untold { news: true, ..state }
}

/// The model answered.
#[cfg_attr(not(kani), uniffi::export)]
pub fn untold_answer(state: Untold, has_words: bool, does: TurnDoes) -> Untold {
    if tells(has_words, does) {
        Untold { owes: false, news: false, asked: false }
    } else {
        Untold { owes: state.owes || does == TurnDoes::Acts, ..state }
    }
}

/// Whether the words of an answer say what was done.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tells(has_words: bool, does: TurnDoes) -> bool {
    has_words && does != TurnDoes::Looks
}

/// The turn is about to end. `is_last` when no other session is at work that would bring more.
#[cfg_attr(not(kani), uniffi::export)]
pub fn closing(state: Untold, is_last: bool) -> Closing {
    if !(state.owes || state.news && is_last) {
        Closing::Ends
    } else if state.asked {
        Closing::AppSays
    } else {
        Closing::Asks
    }
}

/// The model is asked for the missing words.
#[cfg_attr(not(kani), uniffi::export)]
pub fn untold_asked(state: Untold) -> Untold {
    Untold { asked: true, ..state }
}
