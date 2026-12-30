//! A whole conversation as it stands on the screen: lines that say the same kind of thing are one, and what was sent hangs on
//! its message.
//!
//! Nothing here decides: `protocol/rows.rs` says what hangs, and `protocol/sessions.rs` which lines are seen.

use crate::protocol::{LineForm, StartedFor, TalkLine, TalkPiece, TalkTurn, heard_by, line_form, sent_hangs, told_at};

/// One thing that could stand in a conversation.
#[derive(Clone, Copy, Debug, PartialEq, uniffi::Record)]
pub struct TalkFact {
    pub piece: TalkPiece,
    /// Which line of the app's own it is.
    pub line: Option<TalkLine>,
    /// Counts the messages. Things with the same number belong to one.
    pub message: u32,
    /// It belongs to the answer that is being given.
    pub is_live: bool,
    pub is_persons: bool,
    /// It is what passed between sessions, and all of it was sent.
    pub all_sent: bool,
    /// It is what passed between sessions.
    pub is_passed: bool,
}

/// One thing that stands there.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct TalkRow {
    /// The things it is made of, by their places. Only what passed between sessions can be more than one.
    pub parts: Vec<u32>,
    /// It hangs on the message of the row above it.
    pub hangs: bool,
}

/// `is_led` when it is the project's own conversation and sessions share its work.
#[uniffi::export]
pub fn talk_rows(parts: Vec<TalkFact>, is_led: bool) -> Vec<TalkRow> {
    let mut rows: Vec<TalkRow> = Vec::new();
    let first = |row: &TalkRow| parts[row.parts[0] as usize];
    for (place, part) in (0u32..).zip(&parts) {
        if part.line.is_some_and(|line| line_form(line, is_led) == LineForm::Nothing) {
            continue;
        }
        match rows.last_mut() {
            Some(last) if part.is_passed && first(last).is_passed => last.parts.push(place),
            _ => rows.push(TalkRow { parts: vec![place], hangs: false }),
        }
    }
    for place in 1..if is_led { rows.len() } else { 0 } {
        let (above, its) = (first(&rows[place - 1]), first(&rows[place]));
        let all_sent = rows[place].parts.iter().all(|part| parts[*part as usize].all_sent);
        rows[place].hangs = sent_hangs(all_sent, above.piece, above.message == its.message, its.is_live, above.is_persons);
    }
    rows
}

/// Which answer rests on what came in for each message (`heard_by`). `None` where that is still open.
#[uniffi::export]
pub fn heard_places(turns: Vec<TalkTurn>) -> Vec<Option<u32>> {
    (0..turns.len()).map(|place| heard_by(&turns, place).map(|at| at as u32)).collect()
}

/// The message that tells of each session that nobody wrote down (`told_at`).
#[uniffi::export]
pub fn unnamed_places(turns: Vec<TalkTurn>, sessions: Vec<StartedFor>) -> Vec<Option<u32>> {
    sessions.into_iter().map(|one| told_at(&turns, one).map(|at| at as u32)).collect()
}
