//! A question as an agent puts it, and what its answer has to show.
//!
//! Nothing here decides: `protocol/question.rs` says what can be put, to whom, and which quote counts. This reads the
//! input of the tool and compares words.

use std::collections::HashSet;

use serde_json::Value;

use crate::protocol::{AskedFlaw, QuestionKind, asked_flaw, choice_place, is_quote, kind_meant, title_fits};

/// A question that can be put to somebody.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct AskedFact {
    pub text: String,
    /// What the answer changes.
    pub why: Option<String>,
    pub kind: QuestionKind,
    /// None, or 2 to 4 that differ, with the advised one first.
    pub choices: Vec<AskedChoice>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct AskedChoice {
    pub title: String,
    pub detail: Option<String>,
    pub is_advised: bool,
}

/// What is wrong with a call of the tool, for the model.
#[derive(uniffi::Error, thiserror::Error, Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskingFlaw {
    #[error("There is no question.")]
    NoQuestion,
    #[error("Give 2 to 4 choices, each with a title of its own of at most 60 characters, or none.")]
    Choices,
    #[error("Advise one choice at most.")]
    Advice,
}

#[uniffi::export]
pub fn asking_flaw_words(flaw: AskingFlaw) -> String {
    flaw.to_string()
}

/// Reads the input of the tool, which is JSON.
#[uniffi::export]
pub fn read_asking(input: &str) -> Result<AskedFact, AskingFlaw> {
    let input: Value = serde_json::from_str(input).unwrap_or(Value::Null);
    let text = words(&input["question"]);
    let given = input["choices"].as_array().map_or(&[][..], Vec::as_slice);
    let read: Vec<AskedChoice> = given.iter().filter_map(choice).collect();
    let titles: HashSet<&str> = read.iter().map(|one| one.title.as_str()).collect();
    let advised = read.iter().filter(|one| one.is_advised).count();
    if let Some(flaw) = asked_flaw(text.is_some(), given.len(), read.len(), titles.len() == read.len(), advised) {
        return Err(match flaw {
            AskedFlaw::NoQuestion => AskingFlaw::NoQuestion,
            AskedFlaw::Choices => AskingFlaw::Choices,
            AskedFlaw::Advice => AskingFlaw::Advice,
        });
    }
    let first = read.iter().position(|one| one.is_advised);
    let mut placed: Vec<_> = read.into_iter().enumerate().map(|(place, one)| (choice_place(place, first), one)).collect();
    placed.sort_by_key(|(place, _)| *place);
    let choices = placed.into_iter().map(|(_, one)| one).collect();
    let kind = kind_meant(input["kind"].as_str().and_then(kind_named));
    Ok(AskedFact { text: text.unwrap_or_default(), why: words(&input["why"]), kind, choices })
}

fn choice(value: &Value) -> Option<AskedChoice> {
    let title = words(&value["title"]).filter(|title| title_fits(title.chars().count()))?;
    Some(AskedChoice { title, detail: words(&value["detail"]), is_advised: value["advised"] == true })
}

fn words(value: &Value) -> Option<String> {
    let words = value.as_str()?.trim();
    (!words.is_empty()).then(|| words.to_owned())
}

const KINDS: [QuestionKind; 4] = [QuestionKind::Preference, QuestionKind::Permission, QuestionKind::Fact, QuestionKind::Approach];

/// What the models call each kind, in the order they are told of them.
#[uniffi::export]
pub fn question_kinds() -> Vec<String> {
    KINDS.into_iter().map(|kind| name(kind).to_owned()).collect()
}

fn name(kind: QuestionKind) -> &'static str {
    match kind {
        QuestionKind::Preference => "preference",
        QuestionKind::Permission => "permission",
        QuestionKind::Fact => "fact",
        QuestionKind::Approach => "approach",
    }
}

fn kind_named(words: &str) -> Option<QuestionKind> {
    KINDS.into_iter().find(|&kind| name(kind) == words)
}

/// Whether a quote stands in what the person wrote, apart from its capitals and points. So an agent that answers for them
/// has to show where they said it.
#[uniffi::export]
pub fn holds_quote(words: &str, quote: &str) -> bool {
    let quote = plain(quote);
    // Without the two spaces around it.
    let letters = quote.trim().chars().filter(|&one| !is_accent(one)).count();
    is_quote(letters, plain(words).contains(&quote))
}

/// Its words in small letters, with one space around each.
fn plain(text: &str) -> String {
    let is_word = |one: char| one.is_alphanumeric() || is_accent(one);
    let text = text.to_lowercase();
    let mut plain = " ".to_owned();
    for word in text.split(|one| !is_word(one)).filter(|word| !word.is_empty()) {
        plain.push_str(word);
        plain.push(' ');
    }
    plain
}

/// An accent may be a character of its own.
pub(crate) fn is_accent(one: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&one)
}
