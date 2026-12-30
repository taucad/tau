//! What the person is asked before anything goes to an outside AI, and what they are told of it, in the same words wherever
//! it is said. Apple asks for the names (App Review 5.1.2).
//!
//! Nothing here decides: `protocol/consent.rs` says when a request goes.

use std::collections::BTreeSet;

use crate::protocol::Supplier;
use crate::wire::supplier;

/// Who hears a spoken conversation.
const VOICE: &str = "OpenAI";

#[uniffi::export]
pub fn voice_recipient() -> String {
    VOICE.into()
}

/// The company that runs a model, as its id says. Tau's own list says it better, once it has arrived.
#[uniffi::export]
pub fn company_by_id(model: String) -> Option<String> {
    let name = match supplier(&model)? {
        Supplier::Anthropic => "Anthropic",
        Supplier::OpenAi => "OpenAI",
        Supplier::Google => "Google",
        Supplier::Together => "Together AI",
        Supplier::Xai => "xAI",
        Supplier::Moonshot | Supplier::Cerebras | Supplier::Morph => return None,
    };
    Some(name.into())
}

/// The companies that one question names: the one that is `wanted`, and every other that a request can go to now, so that a
/// yes is asked for once. `talks`: the person can also talk with the assistant.
#[uniffi::export]
pub fn companies_to_ask(wanted: String, listed: Vec<String>, talks: bool) -> Vec<String> {
    let voice = talks.then(voice_recipient);
    listed.into_iter().chain([wanted]).chain(voice).collect::<BTreeSet<_>>().into_iter().collect()
}

#[uniffi::export]
pub fn consent_question() -> String {
    "May Rev0 send your requests to an outside AI?".into()
}

/// Neither Tau's list nor the model's id says who runs it, so there is no name to ask with.
#[uniffi::export]
pub fn unnamed_words() -> String {
    "Rev0 does not know which company runs this model, so nothing was sent. Pick another model to go on.".into()
}

/// What goes out with a request, and to whom.
#[uniffi::export]
pub fn request_words(companies: Vec<String>) -> String {
    let names = match companies.split_last() {
        Some((last, [])) => last.clone(),
        Some((last, others)) => format!("{} or {last}", others.join(", ")),
        None => "none yet".into(),
    };
    format!(
        "Your words, your instructions, any pictures and files you add, your model and pictures of it go to Tau and to the company that runs the model you use: {names}."
    )
}

/// What goes out with a spoken conversation, and to whom.
#[uniffi::export]
pub fn voice_words() -> String {
    format!("When you talk with the assistant, your voice goes to Tau and to {VOICE}, until you end the conversation.")
}

/// What a yes to the question means.
#[uniffi::export]
pub fn consent_words(companies: Vec<String>, talks: bool) -> String {
    let mut parts = vec![request_words(companies)];
    parts.extend(talks.then(voice_words));
    parts.push("You can change this in Settings, under Privacy.".into());
    parts.join("\n\n")
}
