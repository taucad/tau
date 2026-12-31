//! What a supplier's stream means, whichever form it comes in.

use crate::protocol::{Ending, ThoughtKind};

/// The forms a request can take. Tau has one for each kind of supplier.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Wire {
    /// Anthropic's Messages, which every request is composed for.
    Messages,
    /// OpenAI's Responses.
    Responses,
    /// Chat completions, which everyone else speaks.
    Completions,
}

/// Whether what arrived is a whole reply. `closed`: the supplier said that the reply is over. `reason`: it said why the
/// model stopped. Chat completions count their tokens after the reason, so they are read to the end and never say that it
/// is over.
pub fn reply_is_whole(wire: Wire, closed: bool, reason: bool) -> bool {
    match wire {
        Wire::Messages | Wire::Responses => closed,
        Wire::Completions => reason,
    }
}

/// How a supplier says that its model stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Ended {
    /// By itself. Some say so also when it calls a tool.
    Done,
    /// It ran out of room.
    CutOff,
    /// The supplier took the answer away.
    Filtered,
}

/// Why a reply stopped, for the app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stopped {
    EndTurn,
    ToolUse,
    MaxTokens,
    Refusal,
}

/// `calls`: the model called a tool. `declined`: it said in its own way that it would not answer.
pub fn why_stopped(ended: Ended, calls: bool, declined: bool) -> Stopped {
    match ended {
        Ended::CutOff => Stopped::MaxTokens,
        Ended::Filtered => Stopped::Refusal,
        Ended::Done if declined => Stopped::Refusal,
        Ended::Done if calls => Stopped::ToolUse,
        Ended::Done => Stopped::EndTurn,
    }
}

/// What an agent does with an answer that stopped so.
pub fn ending_of(stopped: Stopped) -> Ending {
    match stopped {
        Stopped::EndTurn => Ending::Done,
        Stopped::ToolUse => Ending::Tools,
        Stopped::MaxTokens => Ending::CutOff,
        Stopped::Refusal => Ending::Refused,
    }
}

/// Which call a piece goes on with, by its place among those that began. `None`: it begins one. Each call has the index that
/// the supplier gave it, and an id once that came. Some suppliers give two calls the same index, and only their ids tell
/// them apart.
pub fn piece_place<Id: PartialEq>(calls: &[(u64, Option<Id>)], index: u64, id: Option<Id>) -> Option<usize> {
    let place = calls.iter().rposition(|call| call.0 == index)?;
    let differs = id.is_some() && calls[place].1.is_some() && calls[place].1 != id;
    (!differs).then_some(place)
}

/// The kinds of block that an answer of Anthropic's is made of, as far as the app knows them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum BlockKind {
    Text,
    Call,
    Thought,
    SealedThought,
    Unknown,
}

/// The members of a finished block that go back with the conversation. `None`: the block does not. An empty text is refused
/// when it is sent back, and so is what the gateway does not know.
pub fn block_keeps(kind: BlockKind, has_words: bool) -> Option<&'static [&'static str]> {
    match kind {
        BlockKind::Text => has_words.then_some(&["type", "text"]),
        BlockKind::Call => Some(&["type", "id", "name", "input"]),
        BlockKind::Thought => Some(&["type", "thinking", "signature"]),
        BlockKind::SealedThought => Some(&["type", "data"]),
        BlockKind::Unknown => None,
    }
}

/// What a model is doing in a stream that mixes its thoughts with what it says.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Thinks {
    #[default]
    No,
    /// Each piece of the thought is marked, all but the one that ends it: Google.
    Marked,
    /// The thought stands between two tags in the text: the open models.
    Tagged,
}

/// Which part of a piece is for the person.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heard {
    All,
    Nothing,
    /// What follows the tag that ends the thought.
    AfterTag,
}

/// `marked`: the supplier marks this piece as thought. `opens`: the answer begins with this piece, and it with the tag that
/// opens a thought. `closes`: the tag that ends a thought is in what was thought so far, this piece included.
pub fn hears(thinks: Thinks, marked: bool, opens: bool, closes: bool) -> (Thinks, Heard) {
    let thinks = match thinks {
        Thinks::No if marked => Thinks::Marked,
        Thinks::No if opens => Thinks::Tagged,
        Thinks::No => return (Thinks::No, Heard::All),
        other => other,
    };
    match thinks {
        _ if closes => (Thinks::No, Heard::AfterTag),
        // Only what is marked is a thought of Gemini's, also when it never closed the last one.
        Thinks::Marked if !marked => (Thinks::No, Heard::All),
        _ => (thinks, Heard::Nothing),
    }
}

/// How the reply stands once a piece says why the model stopped. A supplier may say it more than once. An answer that was
/// cut off or taken away stays that, also when "done" follows.
pub fn ended_so_far(before: Option<Ended>, told: Option<Ended>) -> Option<Ended> {
    match (before, told) {
        (Some(Ended::CutOff | Ended::Filtered), Some(Ended::Done)) | (_, None) => before,
        _ => told,
    }
}

/// What the written input of a call is worth.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GivenInput {
    /// Nothing was written, so nothing is asked for: the call runs with an empty input.
    Empty,
    AsWritten,
    /// It broke off. The call cannot run.
    Broken,
}

pub fn given_input(has_words: bool, is_whole: bool) -> GivenInput {
    match (has_words, is_whole) {
        (false, _) => GivenInput::Empty,
        (true, true) => GivenInput::AsWritten,
        (true, false) => GivenInput::Broken,
    }
}

/// The kinds of item that an answer of OpenAI's is made of, as far as the app knows them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum ItemKind {
    Reasoning,
    Call,
    Message,
    Unknown,
}

/// The members of a finished item that go back with the conversation, and `None` where the item does not.
pub fn item_keeps(kind: ItemKind, has_words: bool) -> Option<&'static [&'static str]> {
    match kind {
        ItemKind::Reasoning => Some(&["type", "id", "summary", "encrypted_content"]),
        ItemKind::Call => Some(&["call_id", "name", "arguments"]),
        ItemKind::Message => has_words.then_some(&["content"]),
        ItemKind::Unknown => None,
    }
}

/// What the person is told when Tau answers with an error.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GatewayTold {
    NoCredit,
    /// The reason that came with it.
    Reason,
    TooMany,
    /// Only its number is known.
    Number,
}

/// Missing credit is always told in the same words, because the person can do something about it.
pub fn gateway_told(status: u16, has_reason: bool) -> GatewayTold {
    match status {
        402 => GatewayTold::NoCredit,
        _ if has_reason => GatewayTold::Reason,
        429 => GatewayTold::TooMany,
        _ => GatewayTold::Number,
    }
}

/// The suppliers that Tau passes a request on to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Supplier {
    Anthropic,
    OpenAi,
    Xai,
    Google,
    Together,
    Moonshot,
    Cerebras,
    Morph,
}

/// The form that a supplier's models take a request in.
pub fn wire_for(supplier: Supplier) -> Wire {
    match supplier {
        Supplier::Anthropic => Wire::Messages,
        Supplier::OpenAi | Supplier::Xai => Wire::Responses,
        Supplier::Google | Supplier::Together | Supplier::Moonshot | Supplier::Cerebras | Supplier::Morph => Wire::Completions,
    }
}

/// The names that the limit of an answer goes by.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LimitName {
    /// `max_tokens`.
    Plain,
    /// `max_output_tokens`.
    Output,
    /// `max_completion_tokens`.
    Completion,
}

/// The one name that a supplier knows the limit by.
pub fn limit_name(supplier: Supplier) -> LimitName {
    match supplier {
        Supplier::Anthropic | Supplier::Together | Supplier::Moonshot => LimitName::Plain,
        Supplier::OpenAi | Supplier::Xai => LimitName::Output,
        Supplier::Google | Supplier::Cerebras | Supplier::Morph => LimitName::Completion,
    }
}

/// Whether a supplier has to be asked to send what its model thinks, and to mark it. Without the marks it would be shown as
/// a part of the answer.
pub fn is_asked_to_mark(supplier: Supplier) -> bool {
    supplier == Supplier::Google
}

/// How a supplier keeps what its model thought. One that is not known is treated as the strictest.
pub fn keeps_thoughts(supplier: Option<Supplier>) -> ThoughtKind {
    match supplier {
        Some(Supplier::Google) => ThoughtKind::Marked,
        Some(Supplier::Together | Supplier::Moonshot | Supplier::Cerebras | Supplier::Morph) => ThoughtKind::Plain,
        Some(Supplier::Anthropic | Supplier::OpenAi | Supplier::Xai) | None => ThoughtKind::Bound,
    }
}
