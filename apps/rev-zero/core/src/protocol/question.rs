//! A question that a session asks: who has it, who may answer it, and when it is settled.
//!
//! The one that asks says what kind of question it is, and nothing else decides who may answer. So no
//! agent can take a decision that is the person's, and no question stays with an agent that has
//! nothing to say to it: it goes on to the person.

/// How often agents may pass one question among themselves before the person gets it.
const PASSES: u8 = 2;

/// What an answer to the question decides.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuestionKind {
    /// What the person wants: how it looks, what it is for, which of two good ways they like.
    Preference,
    /// Whether something may be done that costs, that cannot be taken back or that is theirs.
    Permission,
    /// A size or a fact that somebody else at work here may know.
    Fact,
    /// How to do the work, where the result is the same for the person.
    Approach,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuestionHolder {
    Person,
    /// An agent, by its number. `0` is the project's own conversation.
    Agent { id: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuestionPhase {
    Open,
    /// The person answered it.
    ByPerson,
    /// An agent told the one that asked what the person had said.
    ForPerson { id: u32 },
    /// An agent answered it from what it knew.
    ByAgent { id: u32 },
    /// The one that asked went on without an answer.
    Withdrawn,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct QuestionState {
    pub asker: u32,
    pub kind: QuestionKind,
    pub phase: QuestionPhase,
    /// Who has it, or had it last.
    pub holder: QuestionHolder,
    /// The person gave it to an agent to decide.
    pub handed: bool,
    /// How often agents may still pass it on among themselves.
    pub passes: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuestionEvent {
    /// Whoever has it gives it to somebody else. The person may also take it from an agent.
    Passed { by: QuestionHolder, to: QuestionHolder },
    /// An agent has nothing left to do, or was stopped.
    Rested { id: u32 },
    /// The person chose an answer or wrote one, or chose another one later.
    PersonAnswered,
    /// `quotes` says that the answer stands on words the person wrote to that agent since it was asked.
    AgentAnswered { id: u32, quotes: bool },
    /// The one that asked ended its work, asked something else or was closed.
    Dropped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum QuestionEffect {
    None,
    /// Not allowed, and nothing has changed.
    Refuse,
    /// Put it before the one who has it now.
    Show,
    /// Give the answer to the one that asked.
    Deliver,
    /// Tell the one that asked that the person decided otherwise.
    Correct,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct QuestionStep {
    pub next: QuestionState,
    pub effect: QuestionEffect,
}

/// Whether only the person can decide it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_for_person(kind: QuestionKind) -> bool {
    matches!(kind, QuestionKind::Preference | QuestionKind::Permission)
}

/// A new question. `starter` is the agent that started the one that asks and is told of it, if there is one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn question_asked(asker: u32, kind: QuestionKind, starter: Option<u32>) -> QuestionState {
    let holder = match starter {
        Some(id) if !is_for_person(kind) && id != asker => QuestionHolder::Agent { id },
        _ => QuestionHolder::Person,
    };
    QuestionState { asker, kind, phase: QuestionPhase::Open, holder, handed: false, passes: PASSES }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn question_step(state: QuestionState, event: QuestionEvent) -> QuestionStep {
    use QuestionHolder::{Agent, Person};
    let is_open = state.phase == QuestionPhase::Open;
    let settled = |phase| QuestionState { phase, ..state };
    let (next, effect) = match event {
        QuestionEvent::Passed { by, to } => match to {
            _ if !is_open || by == to => (state, QuestionEffect::Refuse),
            Agent { id } if id == state.asker => (state, QuestionEffect::Refuse),
            Agent { .. } if by == Person => {
                (QuestionState { holder: to, handed: true, passes: PASSES, ..state }, QuestionEffect::Show)
            }
            _ if by != state.holder => (state, QuestionEffect::Refuse),
            Agent { .. } if state.passes == 0 => (state, QuestionEffect::Refuse),
            Agent { .. } => (QuestionState { holder: to, passes: state.passes - 1, ..state }, QuestionEffect::Show),
            Person => (QuestionState { holder: Person, ..state }, QuestionEffect::Show),
        },
        QuestionEvent::Rested { id } if is_open && state.holder == Agent { id } => {
            (QuestionState { holder: Person, ..state }, QuestionEffect::Show)
        }
        QuestionEvent::PersonAnswered if is_open => (settled(QuestionPhase::ByPerson), QuestionEffect::Deliver),
        QuestionEvent::PersonAnswered if state.phase != QuestionPhase::Withdrawn => {
            (settled(QuestionPhase::ByPerson), QuestionEffect::Correct)
        }
        QuestionEvent::AgentAnswered { id, quotes } => {
            if !is_open || id == state.asker {
                (state, QuestionEffect::Refuse)
            } else if quotes {
                (settled(QuestionPhase::ForPerson { id }), QuestionEffect::Deliver)
            } else if state.holder == (Agent { id }) {
                (settled(QuestionPhase::ByAgent { id }), QuestionEffect::Deliver)
            } else {
                (state, QuestionEffect::Refuse)
            }
        }
        QuestionEvent::Dropped if is_open => (settled(QuestionPhase::Withdrawn), QuestionEffect::None),
        _ => (state, QuestionEffect::None),
    };
    QuestionStep { next, effect }
}

/// What is wrong with a question as an agent puts it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskedFlaw {
    NoQuestion,
    Choices,
    Advice,
}

/// `given`: how many choices came with it. `read`: how many of them can be shown. `differ`: no two have one title.
/// `advised`: how many the agent advises.
pub fn asked_flaw(has_words: bool, given: usize, read: usize, differ: bool, advised: usize) -> Option<AskedFlaw> {
    match given {
        _ if !has_words => Some(AskedFlaw::NoQuestion),
        _ if read != given || !differ => Some(AskedFlaw::Choices),
        1 | 5.. => Some(AskedFlaw::Choices),
        _ if advised > 1 => Some(AskedFlaw::Advice),
        _ => None,
    }
}

/// The place that each choice comes to: the advised one first, and the others in their order.
pub fn choice_place(place: usize, advised: Option<usize>) -> usize {
    match advised {
        Some(advised) if place == advised => 0,
        Some(advised) if place < advised => place + 1,
        _ => place,
    }
}

/// The kind of a question as an agent puts it. `None`: it names no kind that there is. The person gets that one, who may
/// decide everything.
pub fn kind_meant(named: Option<QuestionKind>) -> QuestionKind {
    named.unwrap_or(QuestionKind::Preference)
}

/// The longest title of a choice, in characters.
const TITLE: usize = 60;

/// Whether a choice can be shown.
pub fn title_fits(characters: usize) -> bool {
    0 < characters && characters <= TITLE
}

/// Whether an agent may answer for the person with these words of theirs. `letters`: how many the quote has, with the
/// spaces between its words. One letter is no quote, because it stands in almost everything. `is_there`: whole words of
/// the person's are these.
pub fn is_quote(letters: usize, is_there: bool) -> bool {
    letters > 1 && is_there
}
