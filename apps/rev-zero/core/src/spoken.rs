//! The commands that end dictation, found at the end of what was said.
//!
//! They are the ones people know from elsewhere: “send it” from Siri, “press enter” from Wispr Flow and Windows, and
//! “stop dictation” and its like from Windows. A single “send” or “stop” is too common in a request to be one.

use crate::protocol::DictationClose;

const SEND: &[&str] = &["send it", "send message", "send the message", "send this message", "press enter"];
const STOP: &[&str] = &["stop dictation", "stop dictating", "stop listening", "stop voice typing"];
/// Before a command these make it a part of the sentence: “so that I can send it”, “don't send it”.
const LEADS: &[&str] = &[
    "a", "an", "and", "can", "cannot", "can't", "could", "did", "didn't", "do", "does", "doesn't", "don't", "he", "i", "i'll", "may",
    "might", "must", "never", "not", "or", "say", "says", "she", "should", "shouldn't", "the", "they", "to", "we", "we'll", "when",
    "will", "won't", "would", "you", "you'll",
];

/// What was said, without the command it ends with.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Dictated {
    pub words: String,
    pub command: Option<DictationClose>,
}

#[uniffi::export]
pub fn dictated(said: &str) -> Dictated {
    // Each word as it is compared, and where it starts.
    let spoken: Vec<(usize, String)> = said
        .split_whitespace()
        .map(|word| {
            let start = word.as_ptr() as usize - said.as_ptr() as usize;
            (start, word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase().replace('’', "'"))
        })
        .filter(|(_, word)| !word.is_empty())
        .collect();
    let found = |phrases: &[&str]| {
        phrases.iter().find_map(|phrase| {
            let count = phrase.split(' ').count();
            let at = spoken.len().checked_sub(count)?;
            let is_said = spoken[at..].iter().map(|(_, word)| word.as_str()).eq(phrase.split(' '));
            let leads_in = at > 0 && LEADS.contains(&spoken[at - 1].1.as_str()) && !ends_a_sentence(&said[..spoken[at].0]);
            (is_said && !leads_in).then(|| spoken[at].0)
        })
    };
    let (start, command) = match (found(SEND), found(STOP)) {
        (Some(start), _) => (start, Some(DictationClose::SaidSend)),
        (_, Some(start)) => (start, Some(DictationClose::Stopped)),
        _ => (said.len(), None),
    };
    let words = said[..start].trim();
    let words = if command.is_some() { words.trim_end_matches([',', ';', ':', '-', '–', '—', ' ']) } else { words };
    Dictated { words: words.to_owned(), command }
}

fn ends_a_sentence(text: &str) -> bool {
    text.trim_end().ends_with(['.', '!', '?', ',', ';', ':'])
}
