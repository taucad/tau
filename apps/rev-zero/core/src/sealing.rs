//! Puts a conversation right before it is sent, so that no supplier refuses it for what is in it.
//!
//! The app composes a request as if nothing had ever changed. Here it is put right, from what is in it alone: thoughts that
//! no longer fit are left out, each call gets one result, blank words go, and the person speaks first and last. The rules
//! are in `protocol/replay.rs`.
//!
//! Whatever wire an answer came by, it is kept as blocks of one form: `text`, `tool_use`, and what the model thought.
//! So a conversation can go on with another supplier's model.

use std::collections::HashMap;

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::protocol::*;
use crate::wire::{form, wire_of};

/// Under what an answer was made: by which model, and after what. It is kept with the answer.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Made {
    pub model: String,
    /// The digest of the instructions, the tools and all that was said before, without what the model thought.
    pub after: String,
}

/// A request that no supplier refuses for what is in its conversation, in the form that the model takes.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SealedRequest {
    pub wire: Wire,
    /// Where at Tau it goes.
    pub path: String,
    /// What this form needs beside the body.
    pub headers: HashMap<String, String>,
    pub body: String,
    /// What the answer to this request is made under.
    pub made: Made,
}

/// The only way from what the app composed to what leaves the device.
#[uniffi::export]
pub fn seal_request(composed: String) -> SealedRequest {
    let mut body: Value = serde_json::from_str(&composed).unwrap_or(Value::Null);
    let model = text(&body["model"]).to_owned();
    let wire = wire_of(model.clone()).unwrap_or(Wire::Messages);
    let mut sealing = Sealing::new(&model, [&body["system"], &body["tools"]]);
    if let Value::Array(messages) = taken(&mut body, "messages") {
        messages.into_iter().for_each(|message| sealing.add(message));
    }
    sealing.fill(Speaks::End);
    let made = Made { model: model.clone(), after: sealing.digest.iter().map(|byte| format!("{byte:02x}")).collect() };
    if !body.is_object() {
        body = json!({});
    }
    body["messages"] = sealing.messages(thought_kind(&model, wire));
    let (path, headers, body) = form(wire, &model, body);
    // Sorted, so that what was sent before is sent the same way again and the supplier's cache holds.
    SealedRequest { wire, path, headers, body: canonical(&body).to_string(), made }
}

fn thought_kind(model: &str, wire: Wire) -> ThoughtKind {
    match wire {
        Wire::Messages | Wire::Responses => ThoughtKind::Bound,
        Wire::Completions if model.starts_with("google-") => ThoughtKind::Marked,
        Wire::Completions => ThoughtKind::Plain,
    }
}

struct Entry {
    is_answer: bool,
    blocks: Vec<Value>,
    /// Whose thoughts are in it, and whether all before it is as it was then.
    is_own: bool,
    fits: bool,
}

/// A call of the last answer that has no result: the name it came with, and the one it is sent under.
struct Waiting {
    name: String,
    sent: String,
}

/// Goes through a conversation once, from the first message to the last.
struct Sealing<'a> {
    model: &'a str,
    entries: Vec<Entry>,
    digest: [u8; 32],
    spoke: Spoke,
    /// Every name a call was sent under.
    stands: HashMap<String, CallStands>,
    waiting: Vec<Waiting>,
    count: usize,
}

impl<'a> Sealing<'a> {
    fn new(model: &'a str, under: [&Value; 2]) -> Self {
        let under = under.map(|part| canonical(&without_marks(part)).to_string());
        let digest = Sha256::digest([Value::from(model).to_string(), under.join("\n")].join("\n")).into();
        Self { model, entries: vec![], digest, spoke: Spoke::Nobody, stands: HashMap::new(), waiting: vec![], count: 0 }
    }

    fn add(&mut self, mut message: Value) {
        let blocks = items(taken(&mut message, "content")).into_iter().flat_map(in_one_form).filter(|block| !is_blank(block)).collect();
        if message["role"] == "assistant" { self.add_answer(blocks, &message["made"]) } else { self.add_words(blocks) }
    }

    fn add_answer(&mut self, given: Vec<Value>, made: &Value) {
        self.fill(Speaks::Model);
        let is_own = made["model"] == self.model && made["after"].is_string();
        let fits = is_own && made["after"].as_str() == Some(&self.digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>());
        let mut blocks = Vec::with_capacity(given.len());
        for mut block in given {
            if kind(&block) == "tool_use" {
                self.count += 1;
                let name = text(&block["id"]).to_owned();
                let stands = self.stands.get(&name).copied().unwrap_or(CallStands::Unknown);
                let sent = if replay_keeps_name(is_own, stands, name.is_empty()) { name.clone() } else { self.free_name() };
                block["id"] = sent.clone().into();
                self.stands.insert(sent.clone(), CallStands::Waits);
                self.waiting.push(Waiting { name, sent });
            }
            blocks.push(block);
        }
        // Suppliers refuse an answer with nothing in it, and OpenAI refuses thoughts that nothing follows.
        match blocks.iter().rposition(|block| !is_thought(block)) {
            Some(last) => blocks.truncate(last + 1),
            None => blocks = vec![said("Done.")],
        }
        self.spoke = if self.waiting.is_empty() { Spoke::Model } else { Spoke::ModelWaits };
        self.append(Entry { is_answer: true, blocks, is_own, fits });
    }

    fn add_words(&mut self, blocks: Vec<Value>) {
        let (mut results, mut words) = (vec![], vec![]);
        for mut block in blocks {
            if kind(&block) != "tool_result" {
                words.push(block);
                continue;
            }
            let Some(place) = self.waiting.iter().position(|call| call.name == text(&block["tool_use_id"])) else { continue };
            if !replay_keeps_result(self.stands.get(&self.waiting[place].sent).copied().unwrap_or(CallStands::Unknown)) {
                continue;
            }
            let sent = self.waiting.remove(place).sent;
            let mut content = items(taken(&mut block, "content"));
            content.retain(|block| !is_blank(block));
            block["content"] = if content.is_empty() { json!([said("(Nothing.)")]) } else { content.into() };
            block["tool_use_id"] = sent.clone().into();
            self.stands.insert(sent, CallStands::Answered);
            results.push(block);
        }
        if replay_fill(self.spoke, Speaks::Person) == Fill::Results {
            results.extend(self.missing());
        }
        // Results come first; Anthropic wants that.
        results.extend(words);
        if !results.is_empty() {
            self.append_words(results);
        }
    }

    fn fill(&mut self, next: Speaks) {
        match replay_fill(self.spoke, next) {
            Fill::Nothing => {}
            Fill::Results => {
                let missing = self.missing();
                self.append_words(missing);
            }
            Fill::Words => self.append_words(vec![said("(From the app:) Go on.")]),
        }
    }

    fn missing(&mut self) -> Vec<Value> {
        let waiting = std::mem::take(&mut self.waiting);
        waiting
            .into_iter()
            .map(|call| {
                let result = json!({
                    "type": "tool_result", "tool_use_id": call.sent, "content": [said("It did not run.")], "is_error": true,
                });
                self.stands.insert(call.sent, CallStands::Answered);
                result
            })
            .collect()
    }

    fn free_name(&self) -> String {
        let mut name = format!("call_{}", self.count);
        while self.stands.contains_key(&name) {
            name.push('_');
        }
        name
    }

    fn append_words(&mut self, blocks: Vec<Value>) {
        self.spoke = Spoke::Person;
        self.append(Entry { is_answer: false, blocks, is_own: false, fits: false });
    }

    fn append(&mut self, entry: Entry) {
        let blocks: Vec<Value> = entry.blocks.iter().filter(|block| !is_thought(block)).map(without_marks).collect();
        let words = canonical(&json!([if entry.is_answer { "assistant" } else { "user" }, blocks])).to_string();
        self.digest = Sha256::new().chain_update(self.digest).chain_update(words).finalize().into();
        self.entries.push(entry);
    }

    /// The conversation with the thoughts that may go back.
    fn messages(self, thoughts: ThoughtKind) -> Value {
        // Google's turn goes on after the last words that are not a tool's. Pictures in results go to it as such words.
        let turn = self.entries.iter().rposition(|entry| {
            !entry.is_answer && entry.blocks.iter().any(|block| kind(block) != "tool_result" || holds_picture(block))
        });
        let messages = self.entries.into_iter().enumerate().map(|(place, entry)| {
            if !entry.is_answer {
                return json!({ "role": "user", "content": entry.blocks });
            }
            let first = entry.blocks.iter().position(|block| kind(block) == "tool_use");
            let replayed = |whole, needed| replay_thought(thoughts, entry.is_own, entry.fits, whole, needed);
            let mut blocks = Vec::with_capacity(entry.blocks.len());
            for (index, mut block) in entry.blocks.into_iter().enumerate() {
                if is_thought(&block) {
                    if replayed(is_whole_thought(&block), false) != Replayed::Sent {
                        continue;
                    }
                } else if kind(&block) == "tool_use" {
                    // The mark is Google's, and no other supplier takes it.
                    let is_whole = !text(&block["signature"]).is_empty();
                    let is_needed = turn.is_none_or(|turn| place > turn) && Some(index) == first;
                    match if thoughts == ThoughtKind::Marked { replayed(is_whole, is_needed) } else { Replayed::LeftOut } {
                        Replayed::Sent => {}
                        Replayed::LeftOut => remove(&mut block, "signature"),
                        // What Google documents for a call whose mark was lost.
                        Replayed::StandIn => block["signature"] = "skip_thought_signature_validator".into(),
                    }
                }
                blocks.push(block);
            }
            json!({ "role": "assistant", "content": blocks })
        });
        messages.collect()
    }
}

// Blocks, which are what a message is made of.

pub(crate) fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

pub(crate) fn kind(block: &Value) -> &str {
    text(block.get("type").unwrap_or(&Value::Null))
}

pub(crate) fn items(value: Value) -> Vec<Value> {
    if let Value::Array(items) = value { items } else { vec![] }
}

/// A member that is not needed where it was, or nothing.
pub(crate) fn taken(value: &mut Value, member: &str) -> Value {
    value.get_mut(member).map(Value::take).unwrap_or_default()
}

pub(crate) fn said(words: &str) -> Value {
    json!({ "type": "text", "text": words })
}

fn remove(block: &mut Value, member: &str) {
    if let Value::Object(members) = block {
        members.shift_remove(member);
    }
}

/// A model's call in the form the app keeps. The arguments stay as they were written, so that the supplier's cache holds.
/// Suppliers refuse the ones that were cut off.
pub(crate) fn call(id: &str, name: &str, arguments: &str, signature: Option<&str>) -> Value {
    let input = serde_json::from_str::<Value>(arguments).ok();
    let mut call = json!({ "type": "tool_use", "id": id, "name": name });
    if input.is_some() {
        call["arguments"] = arguments.into();
    }
    call["input"] = input.unwrap_or_else(|| json!({}));
    if let Some(signature) = signature {
        call["signature"] = signature.into();
    }
    call
}

/// The arguments of a call as text, for the wires that want them so.
pub(crate) fn arguments(call: &Value) -> Value {
    match (call.get("arguments"), call.get("input")) {
        (Some(arguments), _) => arguments.clone(),
        (None, Some(input)) => canonical(input).to_string().into(),
        (None, None) => "{}".into(),
    }
}

fn is_thought(block: &Value) -> bool {
    matches!(kind(block), "thinking" | "redacted_thinking" | "reasoning" | "reasoning_content")
}

/// An answer that is cut off can end in a thought without its signature.
fn is_whole_thought(block: &Value) -> bool {
    let seal = match kind(block) {
        "thinking" => "signature",
        "redacted_thinking" => "data",
        "reasoning" => "encrypted_content",
        _ => "text",
    };
    block.get(seal).is_some_and(|seal| !text(seal).is_empty())
}

/// Suppliers refuse words that are only spaces.
fn is_blank(block: &Value) -> bool {
    kind(block) == "text" && block.get("text").is_none_or(|words| text(words).chars().all(char::is_whitespace))
}

fn holds_picture(block: &Value) -> bool {
    block.get("content").and_then(Value::as_array).is_some_and(|content| content.iter().any(|block| kind(block) == "image"))
}

/// Without what may change while the words stay: where the supplier's cache ends, and Google's mark on a call.
fn without_marks(value: &Value) -> Value {
    match value {
        Value::Array(items) => items.iter().map(without_marks).collect(),
        Value::Object(members) => {
            let is_call = kind(value) == "tool_use";
            let kept = members.iter().filter(|(name, _)| *name != "cache_control" && !(is_call && *name == "signature"));
            let kept = kept.map(|(name, value)| (name.clone(), if name == "content" { without_marks(value) } else { value.clone() }));
            Value::Object(kept.collect())
        }
        other => other.clone(),
    }
}

/// A block as every wire keeps it now. A project saved by an older version can hold a supplier's own form.
fn in_one_form(block: Value) -> Vec<Value> {
    if block.get("role").is_some_and(|role| role == "assistant") {
        let calls = block.get("tool_calls").and_then(Value::as_array).into_iter().flatten();
        let calls = calls.map(|made| call(text(&made["id"]), text(&made["function"]["name"]), text(&made["function"]["arguments"]), None));
        return std::iter::once(said(text(&block["content"]))).chain(calls).collect();
    }
    match kind(&block) {
        "message" => {
            let parts = block.get("content").and_then(Value::as_array).into_iter().flatten();
            vec![said(&parts.map(|part| text(&part["text"])).collect::<String>())]
        }
        "function_call" => vec![call(text(&block["call_id"]), text(&block["name"]), text(&block["arguments"]), None)],
        _ => vec![block],
    }
}

/// One way to write a value: names sorted, and a whole number without a fraction, which Tau's schema wants.
fn canonical(value: &Value) -> Value {
    match value {
        Value::Array(items) => items.iter().map(canonical).collect(),
        Value::Object(members) => {
            let mut sorted: Vec<_> = members.iter().map(|(name, value)| (name.clone(), canonical(value))).collect();
            sorted.sort_by(|one, other| one.0.cmp(&other.0));
            Value::Object(Map::from_iter(sorted))
        }
        Value::Number(number) => match number.as_f64() {
            Some(whole) if number.is_f64() && whole.fract() == 0.0 && whole.abs() < 9e18 => (whole as i64).into(),
            _ => value.clone(),
        },
        other => other.clone(),
    }
}
