//! Words of the person on their way to an agent: passed on by another one, or written while it works.
//!
//! Nothing here decides: what may go on is in `protocol/roster.rs`, and how much of it in `protocol/forward.rs`.

use crate::protocol::{goes_on, is_persons_to_pass};
use std::collections::HashSet;

/// A message in the conversation that an agent passes on from.
#[derive(uniffi::Record, Clone, Debug)]
pub struct WrittenFact {
    /// Where its words stood first.
    pub entry: String,
    pub by_person: bool,
    pub by_agent: bool,
    pub is_question: bool,
    pub stays_here: bool,
}

/// The places of the messages that go on, oldest first. `has` are those that the other agent got already. `None` when the
/// person has written nothing there that may go on.
#[uniffi::export]
pub fn forwarded_places(written: Vec<WrittenFact>, has: Vec<String>, asked: i64) -> Option<Vec<u32>> {
    let has: HashSet<&str> = has.iter().map(String::as_str).collect();
    let theirs: Vec<usize> = (0..written.len())
        .filter(|place| written.get(*place).is_some_and(|one| is_persons_to_pass(one.by_person, one.by_agent, one.is_question, one.stays_here)))
        .collect();
    (!theirs.is_empty()).then(|| {
        let mut places: Vec<u32> = theirs
            .iter()
            .rev()
            .enumerate()
            .filter(|(from_end, place)| goes_on(*from_end, asked, has.contains(written[**place].entry.as_str())))
            .map(|(_, place)| *place as u32)
            .collect();
        places.reverse();
        places
    })
}

/// A message as the other agent reads it. `session` is the title of the conversation it was written in, or `None` for the
/// main one.
#[uniffi::export]
pub fn forwarded_words(text: String, session: Option<String>, lacks_pictures: bool) -> String {
    let place = session.map_or_else(|| "in the main conversation".into(), |title| format!("in “{title}”"));
    let missing = if lacks_pictures { "\n\n(From the app: They added pictures, which are no longer here.)" } else { "" };
    format!("The person wrote this {place}, and it is passed on to you word for word. It can hold more than your part.\n{text}{missing}")
}

/// What the person writes while an agent works, as it reads that in the middle of its work. `aside` is what it has to know of
/// the screen that it was written at.
#[uniffi::export]
pub fn meanwhile_words(text: String, aside: Option<String>) -> String {
    let aside = aside.map(|words| format!(" {words}")).unwrap_or_default();
    format!("The person writes while you work: {text}\n\n(From the app: take this in and go on. What was asked before still counts, unless this changes it.{aside})")
}

/// Something that was sent, back before what is written now.
#[uniffi::export]
pub fn taken_back(sent: String, written: String) -> String {
    match (sent.is_empty(), written.is_empty()) {
        (true, _) => written,
        (_, true) => sent,
        _ => format!("{sent}\n{written}"),
    }
}
