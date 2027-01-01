//! What stands in a conversation, and in which order: the parts of one message, what goes on now under the last one, and
//! which lines hang on the message above them.

use crate::protocol::TalkPiece;

/// Where something stands in its message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TalkPlace {
    /// A line of the app's own at the start or at the end.
    Note,
    Pictures,
    /// What was done for an answer, over it.
    WorkBefore,
    /// The sessions that an answer rests on or tells of, over it.
    Above,
    Words,
    /// Where the person wrote words that an agent passed on.
    Origin,
    /// The sessions that a message came from, under it.
    Below,
    /// The sessions that a message started, under it.
    Started,
    /// What was done for a message, under it.
    WorkAfter,
    /// What else passed between sessions.
    Messages,
    Tasks,
    /// What goes on.
    Now,
}

/// Who a message is from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TalkVoice {
    Person,
    /// The assistant, the session itself or the app.
    Answer,
    /// Another session. What it said is not said to the person.
    Session,
}

/// What there is to show of a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct MessageFacts {
    pub voice: TalkVoice,
    pub has_pictures: bool,
    /// It answers a question whose card shows the answer.
    pub is_on_card: bool,
    pub is_forwarded: bool,
    pub has_work: bool,
    pub has_tasks: bool,
    /// Sessions that it came from or rests on.
    pub has_sources: bool,
    pub has_started: bool,
    /// Something else that passed.
    pub has_others: bool,
    /// Its words still come on the screen.
    pub is_written: bool,
}

/// Every part of a message in its order. Nothing comes between its words and the sessions they went to.
pub fn message_order(voice: TalkVoice) -> [Option<TalkPlace>; 8] {
    use TalkPlace::*;
    match voice {
        TalkVoice::Person => [Some(Pictures), Some(Words), Some(Origin), Some(Below), Some(Started), Some(WorkAfter), Some(Tasks), Some(Messages)],
        TalkVoice::Answer => [Some(WorkBefore), Some(Tasks), Some(Above), Some(Words), Some(Messages), None, None, None],
        TalkVoice::Session => [Some(Messages), Some(WorkAfter), Some(Below), Some(Started), Some(Tasks), None, None, None],
    }
}

/// Whether a part of the message's order has anything to show.
pub fn message_shows(place: TalkPlace, facts: MessageFacts) -> bool {
    match place {
        TalkPlace::Pictures => facts.has_pictures,
        TalkPlace::Words => !(facts.voice == TalkVoice::Person && facts.is_on_card),
        TalkPlace::Origin => facts.is_forwarded,
        TalkPlace::Above => facts.has_sources || facts.has_started,
        TalkPlace::Below => facts.has_sources,
        TalkPlace::Started => facts.has_started,
        TalkPlace::WorkBefore | TalkPlace::WorkAfter => facts.has_work,
        TalkPlace::Tasks => facts.has_tasks,
        // The words of another session are such a line themselves.
        TalkPlace::Messages => (facts.has_others && !facts.is_written) || facts.voice == TalkVoice::Session,
        TalkPlace::Note | TalkPlace::Now => false,
    }
}

/// The parts of a message, from the top.
#[cfg_attr(not(kani), uniffi::export)]
pub fn message_places(facts: MessageFacts) -> Vec<TalkPlace> {
    message_order(facts.voice).into_iter().flatten().filter(|place| message_shows(*place, facts)).collect()
}

/// What there is to show of the answer that is being given.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct LiveFacts {
    /// Some of its words are there.
    pub has_words: bool,
    /// Its words come just now. Nothing stands under them then.
    pub is_written: bool,
    pub is_working: bool,
    /// The last thing in the conversation is the person's, so what has no words yet hangs on that.
    pub is_asked: bool,
    pub has_sources: bool,
    pub has_started: bool,
    pub has_others: bool,
    pub has_tasks: bool,
}

/// Every part of what goes on, in its order. `Below` and `Started` hang on what the person asked, all others belong to the
/// answer. Once it has words they stand as in a message that is over (`message_order`), so nothing moves when it is.
pub fn live_order(has_words: bool) -> [TalkPlace; 7] {
    use TalkPlace::*;
    if has_words { [Below, Started, Tasks, Above, Words, Messages, Now] } else { [Above, Words, Below, Started, Messages, Tasks, Now] }
}

/// Whether a part of it has anything to show.
pub fn live_shows(place: TalkPlace, facts: LiveFacts) -> bool {
    let LiveFacts { has_words, is_working, is_asked, has_sources, has_started, .. } = facts;
    // Sessions that were just started keep their place over the answer once it comes.
    let starts = is_working && has_started;
    match place {
        TalkPlace::Words => has_words,
        TalkPlace::Above if has_words => has_sources || has_started,
        TalkPlace::Above => starts || is_working && !is_asked && has_sources,
        TalkPlace::Below => !has_words && !starts && is_asked && has_sources,
        TalkPlace::Started => !has_words && !starts && is_asked && has_started,
        TalkPlace::Messages => facts.has_others && !(has_words && facts.is_written),
        TalkPlace::Tasks => facts.has_tasks,
        // While words come they are the sign that work goes on.
        TalkPlace::Now => is_working && !(has_words && facts.is_written),
        _ => false,
    }
}

/// What goes on now, from the top.
#[cfg_attr(not(kani), uniffi::export)]
pub fn live_places(facts: LiveFacts) -> Vec<TalkPlace> {
    live_order(facts.has_words).into_iter().filter(|place| live_shows(*place, facts)).collect()
}

/// Whether what was sent to sessions hangs on an arc under the thing above it. A line stays a line where something came in
/// (`all_sent` is false), and where its own message is not right above it. Before an answer has words, what was sent
/// belongs to what the person asked.
pub fn sent_hangs(all_sent: bool, above: TalkPiece, is_same_message: bool, is_live: bool, is_above_persons: bool) -> bool {
    all_sent && (is_same_message || is_live && is_above_persons) && !matches!(above, TalkPiece::Sessions | TalkPiece::Line)
}

/// Whether a message is left out because the next one says it too: a problem that came again at the next try.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_said_again(is_problem: bool, is_next_problem: bool, has_same_words: bool) -> bool {
    is_problem && is_next_problem && has_same_words
}

/// What a message is for one that tells of sessions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TalkTurn {
    /// Written by the person or by another session. What came in for it waits for an answer.
    Asks,
    Answers,
    /// The card of a question. It names its session itself, and is no answer that rests on others.
    Card,
}

/// Which answer rests on what came in at `place`: the next one. `None` while there is none, and when nothing waits for an
/// answer there.
pub fn heard_by(turns: &[TalkTurn], place: usize) -> Option<usize> {
    if *turns.get(place)? != TalkTurn::Asks {
        return None;
    }
    (place + 1..turns.len()).find(|&later| turns[later] == TalkTurn::Answers)
}

/// What a session was started for, in a conversation from before the app wrote down what passed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum StartedFor {
    /// Nobody wrote it down.
    Unknown,
    /// A message that is not here any more.
    Gone,
    /// The message at this place.
    Message { place: u32 },
}

/// The message that tells of such a session: the last one about the request it was started for, or else the first or the last
/// of the conversation that ends a request. `None` only where nothing was said.
pub fn told_at(turns: &[TalkTurn], started_for: StartedFor) -> Option<usize> {
    let mut request = None;
    for (place, turn) in turns.iter().enumerate() {
        if *turn == TalkTurn::Asks {
            request = Some(place);
        }
        let is_last = place + 1 == turns.len();
        if !is_last && turns[place + 1] != TalkTurn::Asks {
            continue;
        }
        let is_its = match started_for {
            StartedFor::Unknown => true,
            StartedFor::Gone => false,
            StartedFor::Message { place } => request == Some(place as usize),
        };
        if is_last || is_its {
            return Some(place);
        }
    }
    None
}
