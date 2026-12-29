//! What a supplier's stream means, whichever form it comes in.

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

/// Whether a piece of a call goes on with the last call of the same place in the list. Some suppliers give two calls the
/// same place, and only their ids tell them apart. `differs`: both have an id, and not the same one.
pub fn piece_goes_on(known: bool, differs: bool) -> bool {
    known && !differs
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
