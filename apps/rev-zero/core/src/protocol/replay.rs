//! What goes back to a model of a conversation it had part of.
//!
//! Suppliers refuse a conversation that is not as they left it, and each checks something else. Anthropic ties what a model
//! thought to every word before it. Google wants a mark on each call of the turn that goes on. All of them want a result for
//! each call. The app changes conversations on purpose: a request moves into a new project, an answer is cut off, the person
//! breaks in. So each one is put right just before it is sent, and these rules say how. They read only what is in the
//! conversation, never why it changed, so a new reason to change it needs no new rule.

/// How a supplier keeps what its model thought.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum ThoughtKind {
    /// Signed or sealed, and good only in the conversation it was made in: Anthropic. OpenAI and xAI also take it elsewhere,
    /// but do not say so, and are treated the same.
    Bound,
    /// A mark on a call, which has to be there while the turn goes on: Google.
    Marked,
    /// Words that are tied to nothing: the open models.
    Plain,
}

/// What becomes of a thought.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Replayed {
    Sent,
    LeftOut,
    /// The mark that Google takes for one that was lost.
    StandIn,
}

/// Whether a thought goes back. `same_model`: the model that is asked had it. `fits`: everything before it, with the
/// instructions and the tools, is as it was then. `whole`: it was not cut off. `needed`: it belongs to the first call of an
/// answer in the turn that goes on.
pub fn replay_thought(kind: ThoughtKind, same_model: bool, fits: bool, whole: bool, needed: bool) -> Replayed {
    let sent = whole && same_model && (fits || kind == ThoughtKind::Plain);
    match kind {
        _ if sent => Replayed::Sent,
        ThoughtKind::Marked if needed => Replayed::StandIn,
        _ => Replayed::LeftOut,
    }
}

/// Who spoke last in what is sent so far.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Spoke {
    Nobody,
    /// The person, or the app with the results of tools.
    Person,
    Model,
    /// The model, and calls of its last answer have no result yet.
    ModelWaits,
}

/// What comes next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Speaks {
    Person,
    Model,
    /// Nothing: the conversation is sent.
    End,
}

/// What the app puts in before it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fill {
    Nothing,
    /// A result that says the tool did not run, for each call that has none.
    Results,
    /// A few words in the person's place.
    Words,
}

pub fn replay_fill(last: Spoke, next: Speaks) -> Fill {
    match (last, next) {
        (Spoke::ModelWaits, _) => Fill::Results,
        (Spoke::Nobody, Speaks::Model | Speaks::End) | (Spoke::Model, Speaks::End) => Fill::Words,
        _ => Fill::Nothing,
    }
}

/// Where a call stands in what is sent so far.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum CallStands {
    Unknown,
    /// It is in the model's last answer, and has no result.
    Waits,
    Answered,
}

/// Whether a result goes back. One that nobody waits for is left out: suppliers refuse a second, a late and a stray one.
pub fn replay_keeps_result(call: CallStands) -> bool {
    call == CallStands::Waits
}

/// Whether a call keeps its name. It gets a new one when another call has it, when it has none, or when another model made
/// it, because each supplier names calls in a form that others refuse.
pub fn replay_keeps_name(same_model: bool, call: CallStands, is_empty: bool) -> bool {
    same_model && !is_empty && call == CallStands::Unknown
}

/// How many blocks of an answer go back: all up to the last that is not a thought. OpenAI refuses thoughts that nothing
/// follows. None at all: something has to be said in their place, because suppliers refuse an empty answer.
pub fn replay_ends(thoughts: impl DoubleEndedIterator<Item = bool> + ExactSizeIterator) -> usize {
    let count = thoughts.len();
    count - thoughts.rev().take_while(|is_thought| *is_thought).count()
}

/// Whether Google needs a mark on a call: on the first of each answer in the turn that goes on. `turn` is the place of the
/// person's last words, which that turn follows. `first` is the answer's first call.
pub fn replay_needs_mark(place: usize, turn: Option<usize>, block: usize, first: Option<usize>) -> bool {
    turn.is_none_or(|turn| place > turn) && first == Some(block)
}
