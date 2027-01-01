//! Puts a streamed reply back together, whichever form it comes in. The app hands over the lines as they arrive.
//!
//! Nothing here decides: `protocol/wire.rs` says what the stream means, which call a piece belongs to, what is a thought
//! and what goes back. This reads each supplier's names for it and joins the text.

use std::sync::{Mutex, PoisonError};

use serde_json::{Map, Value, json};

use crate::protocol::*;
use crate::sealing::{call, kind, said, taken, text};
use crate::refusals::refusal_named;

/// One finished reply.
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct WholeReply {
    /// What goes back to the model: a list of blocks in the one form that `sealing.rs` takes.
    pub content: String,
    pub text: String,
    pub calls: Vec<CalledTool>,
    pub stop_reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct CalledTool {
    pub id: String,
    pub name: String,
    /// `None` when the reply ended before the input was complete.
    pub input: Option<String>,
}

#[derive(uniffi::Error, thiserror::Error, Clone, Debug, PartialEq, Eq)]
pub enum ReplyFault {
    /// The supplier broke it off, or Tau did. `name`: what Tau's name for it means, where the line had one, so that a
    /// refusal that never passes is not sent again because it came inside a stream. `back_in`: in how many seconds Tau
    /// says the model answers again.
    #[error("{}", reason.as_deref().unwrap_or("The assistant stopped part way. Try again."))]
    Stopped { reason: Option<String>, name: RefusalName, back_in: Option<u64> },
    #[error("The connection dropped before the assistant finished. Try again.")]
    Unfinished,
}

/// What one line brought.
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct Arrived {
    /// New words to show.
    pub text: Option<String>,
    /// Nothing more is coming.
    pub is_over: bool,
}

/// What went wrong when Tau does not answer with a stream, from the answer it gave instead.
#[uniffi::export]
pub fn gateway_reason(answer: String) -> Option<String> {
    let answer: Value = serde_json::from_str(&answer).ok()?;
    answer["error"]["message"].as_str().or(answer["message"].as_str()).map(str::to_owned)
}

/// What Tau calls the refusal, where it says so, in either of the two shapes that it writes: the answer in place of a
/// stream, `{"error": {"type": NAME, …}}`, and the line that ends a stream that had begun, `{"type": "error", "code":
/// NAME, "error": {"type": "tau_gateway", "code": NAME, …}}`.
#[uniffi::export]
pub fn gateway_refusal(answer: String) -> RefusalName {
    serde_json::from_str::<Value>(&answer).map(|answer| refusal_of(&answer)).unwrap_or(RefusalName::Other)
}

fn refusal_of(answer: &Value) -> RefusalName {
    let named = |name: &Value| refusal_named(name.as_str());
    refusal_read(named(&answer["error"]["code"]), named(&answer["code"]), named(&answer["error"]["type"]))
}

/// In how many seconds Tau says the model answers again, where it says so (`error.details.retryAfterSeconds`, the same in
/// both shapes).
#[uniffi::export]
pub fn gateway_back_in(answer: String) -> Option<u64> {
    back_in(&serde_json::from_str(&answer).ok()?)
}

fn back_in(answer: &Value) -> Option<u64> {
    answer["error"]["details"]["retryAfterSeconds"].as_u64().filter(|seconds| *seconds > 0)
}

/// What the card says when a model is out. `model`: what the person calls it. `back`: the day and time it should answer
/// again, in their words, where Tau said so.
#[uniffi::export]
pub fn out_words(model: String, back: Option<String>) -> String {
    let until = back.map(|back| format!(" It should be back {back}.")).unwrap_or_default();
    format!("{model} is not available right now. This is on Tau's side, and your credit is not touched.{until} Choose another model to go on, or resume later.")
}

/// The same in words for the person.
#[uniffi::export]
pub fn gateway_words(status: u16, reason: Option<String>) -> String {
    match gateway_told(status, reason.is_some()) {
        GatewayTold::NoCredit => "Not enough Tau credit.".into(),
        GatewayTold::Reason => reason.unwrap_or_default(),
        GatewayTold::TooMany => "Too many requests just now. Wait a moment and try again.".into(),
        GatewayTold::Number => format!("Tau answered with an error ({status}). Try again."),
    }
}

/// Why a reply broke off, in words for the person.
#[uniffi::export]
pub fn fault_words(fault: ReplyFault) -> String {
    fault.to_string()
}

/// Reads one reply. The order of the lines is its only input.
#[derive(uniffi::Object)]
pub struct ReplyReader(Mutex<Reading>);

#[uniffi::export]
impl ReplyReader {
    #[uniffi::constructor]
    pub fn new(wire: Wire) -> Self {
        Self(Mutex::new(Reading { wire, ..Reading::default() }))
    }

    pub fn take(&self, line: String) -> Result<Arrived, ReplyFault> {
        let Some(data) = line.strip_prefix("data:").map(str::trim) else { return Ok(Arrived::default()) };
        // How chat completions end.
        if data == "[DONE]" {
            return Ok(Arrived { text: None, is_over: true });
        }
        let event: Value = serde_json::from_str(data).map_err(|_| ReplyFault::Stopped { reason: None, name: RefusalName::Other, back_in: None })?;
        let mut reading = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let text = match reading.wire {
            Wire::Messages => reading.messages(event),
            Wire::Responses => reading.responses(event),
            Wire::Completions => reading.completions(event),
        }?;
        Ok(Arrived { text: text.filter(|text| !text.is_empty()), is_over: reading.is_closed })
    }

    /// The reply, once nothing more is coming.
    pub fn end(&self) -> Result<WholeReply, ReplyFault> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).end()
    }
}

/// A call of chat completions, which comes in pieces.
#[derive(Default)]
struct Pieces {
    index: u64,
    id: String,
    name: String,
    arguments: String,
    /// Gemini refuses the next step of a turn without it.
    signature: Option<String>,
}

struct Reading {
    wire: Wire,
    is_closed: bool,
    content: Vec<Value>,
    text: String,
    calls: Vec<CalledTool>,
    stop_reason: Option<String>,
    /// Anthropic: the block that is arriving, and the text of its input.
    block: Map<String, Value>,
    input: String,
    /// OpenAI: whether the model said that it would not answer.
    declined: bool,
    /// Chat completions.
    ended: Option<Ended>,
    pieces: Vec<Pieces>,
    /// What an open model thought. It works on from there in the next step.
    reasoning: String,
    thinks: Thinks,
    /// The thought that is arriving in the text.
    thought: String,
}

impl Default for Reading {
    fn default() -> Self {
        Self {
            wire: Wire::Messages,
            is_closed: false,
            content: vec![],
            text: String::new(),
            calls: vec![],
            stop_reason: None,
            block: Map::new(),
            input: String::new(),
            declined: false,
            ended: None,
            pieces: vec![],
            reasoning: String::new(),
            thinks: Thinks::No,
            thought: String::new(),
        }
    }
}

type Words = Result<Option<String>, ReplyFault>;

/// `line`: the whole line of the stream, which is where Tau writes its name. `error`: the part with the sentence.
fn stopped(line: &Value, error: &Value) -> ReplyFault {
    ReplyFault::Stopped { reason: error["message"].as_str().map(str::to_owned), name: refusal_of(line), back_in: back_in(line) }
}

/// The input of a call, where it can run.
fn input(written: &str) -> Option<String> {
    match given_input(!written.is_empty(), serde_json::from_str::<Value>(written).is_ok()) {
        GivenInput::Empty => Some("{}".into()),
        GivenInput::AsWritten => Some(written.to_owned()),
        GivenInput::Broken => None,
    }
}

/// How an answer ended, from the reason that came with it. One that nobody knows is an end like any other.
#[uniffi::export]
pub fn answer_ending(reason: Option<String>) -> Ending {
    let known = [Stopped::ToolUse, Stopped::MaxTokens, Stopped::Refusal];
    ending_of(known.into_iter().find(|stopped| reason.as_deref() == Some(&self::reason(*stopped))).unwrap_or(Stopped::EndTurn))
}

/// What an answer does with its calls. `None` is a tool that nobody knows.
#[uniffi::export]
pub fn answer_does(calls: Vec<Option<ToolKind>>) -> TurnDoes {
    calls_do(&calls)
}

fn reason(stopped: Stopped) -> String {
    match stopped {
        Stopped::EndTurn => "end_turn",
        Stopped::ToolUse => "tool_use",
        Stopped::MaxTokens => "max_tokens",
        Stopped::Refusal => "refusal",
    }
    .into()
}

impl Reading {
    fn end(&mut self) -> Result<WholeReply, ReplyFault> {
        if !reply_is_whole(self.wire, self.is_closed, self.stop_reason.is_some() || self.ended.is_some()) {
            return Err(ReplyFault::Unfinished);
        }
        if let Some(ended) = self.ended {
            self.stop_reason = Some(reason(why_stopped(ended, !(self.calls.is_empty() && self.pieces.is_empty()), self.declined)));
        }
        if !self.reasoning.is_empty() {
            self.content.push(json!({ "type": "reasoning_content", "text": std::mem::take(&mut self.reasoning) }));
        }
        if self.wire == Wire::Completions && !self.text.is_empty() {
            self.content.push(said(&self.text));
        }
        for made in std::mem::take(&mut self.pieces) {
            self.content.push(call(&made.id, &made.name, &made.arguments, made.signature.as_deref()));
            self.calls.push(CalledTool { input: input(&made.arguments), id: made.id, name: made.name });
        }
        Ok(WholeReply {
            content: Value::from(std::mem::take(&mut self.content)).to_string(),
            text: std::mem::take(&mut self.text),
            calls: std::mem::take(&mut self.calls),
            stop_reason: self.stop_reason.clone(),
        })
    }

    // Anthropic's Messages.

    fn messages(&mut self, mut event: Value) -> Words {
        match kind(&event) {
            "content_block_start" => {
                self.block = if let Value::Object(block) = taken(&mut event, "content_block") { block } else { Map::new() };
                self.input.clear();
            }
            "content_block_delta" => {
                let delta = &event["delta"];
                match kind(delta) {
                    "text_delta" => {
                        let words = text(&delta["text"]);
                        self.grow("text", words);
                        self.text += words;
                        return Ok(Some(words.to_owned()));
                    }
                    "thinking_delta" => self.grow("thinking", text(&delta["thinking"])),
                    "signature_delta" => self.grow("signature", text(&delta["signature"])),
                    "input_json_delta" => self.input += text(&delta["partial_json"]),
                    _ => {}
                }
            }
            "content_block_stop" => self.finish_block(),
            "message_delta" => {
                if let Some(reason) = event["delta"]["stop_reason"].as_str() {
                    self.stop_reason = Some(reason.to_owned());
                }
            }
            "message_stop" => self.is_closed = true,
            "error" => return Err(stopped(&event, &event["error"])),
            _ => {}
        }
        Ok(None)
    }

    fn grow(&mut self, member: &str, words: &str) {
        match self.block.get_mut(member) {
            Some(Value::String(known)) => known.push_str(words),
            _ => _ = self.block.insert(member.to_owned(), words.into()),
        }
    }

    fn finish_block(&mut self) {
        let mut block = std::mem::take(&mut self.block);
        // Nothing goes back of what the gateway may add later.
        let block_kind = match block.get("type").map_or("", text) {
            "text" => BlockKind::Text,
            "tool_use" => BlockKind::Call,
            "thinking" => BlockKind::Thought,
            "redacted_thinking" => BlockKind::SealedThought,
            _ => BlockKind::Unknown,
        };
        let has_words = !block.get("text").map_or("", text).is_empty();
        let Some(kept) = block_keeps(block_kind, has_words) else { return };
        if block_kind == BlockKind::Call {
            let input = input(&self.input);
            let read = input.as_deref().and_then(|input| serde_json::from_str(input).ok());
            block.insert("input".into(), read.unwrap_or_else(|| json!({})));
            let member = |name| block.get(name).map_or("", text).to_owned();
            self.calls.push(CalledTool { id: member("id"), name: member("name"), input });
        }
        block.retain(|name, _| kept.contains(&name.as_str()));
        self.content.push(block.into());
    }

    // OpenAI's Responses.

    fn responses(&mut self, mut event: Value) -> Words {
        match kind(&event) {
            "response.output_text.delta" => {
                let words = text(&event["delta"]);
                self.text += words;
                return Ok(Some(words.to_owned()));
            }
            "response.output_item.done" => self.keep(taken(&mut event, "item")),
            "response.completed" => (self.is_closed, self.ended) = (true, Some(Ended::Done)),
            "response.incomplete" => {
                let is_filtered = event["response"]["incomplete_details"]["reason"] == "content_filter";
                (self.is_closed, self.ended) = (true, Some(if is_filtered { Ended::Filtered } else { Ended::CutOff }));
            }
            "response.failed" => return Err(stopped(&event, &event["response"]["error"])),
            "error" => return Err(stopped(&event, if event["error"]["message"].is_string() { &event["error"] } else { &event })),
            _ => {}
        }
        Ok(None)
    }

    /// Only the fields the gateway accepts back.
    fn keep(&mut self, mut item: Value) {
        let item_kind = match kind(&item) {
            "reasoning" => ItemKind::Reasoning,
            "function_call" => ItemKind::Call,
            "message" => ItemKind::Message,
            _ => ItemKind::Unknown,
        };
        let parts = item["content"].as_array().map_or(&[][..], Vec::as_slice);
        self.declined |= item_kind == ItemKind::Message && parts.iter().any(|part| kind(part) == "refusal");
        let words: String = parts.iter().map(|part| part.get("text").map_or("", text)).collect();
        let Some(kept) = item_keeps(item_kind, !words.is_empty()) else { return };
        if let Value::Object(members) = &mut item {
            members.retain(|name, value| kept.contains(&name.as_str()) && !value.is_null());
        }
        match item_kind {
            ItemKind::Reasoning => self.content.push(item),
            ItemKind::Call => {
                let (id, name, arguments) = (text(&item["call_id"]), text(&item["name"]), text(&item["arguments"]));
                self.calls.push(CalledTool { id: id.to_owned(), name: name.to_owned(), input: input(arguments) });
                self.content.push(call(id, name, arguments, None));
            }
            ItemKind::Message => self.content.push(said(&words)),
            ItemKind::Unknown => {}
        }
    }

    // Chat completions.

    fn completions(&mut self, event: Value) -> Words {
        if !event["error"].is_null() {
            return Err(stopped(&event, &event["error"]));
        }
        let choice = &event["choices"][0];
        let told = choice["finish_reason"].as_str().map(|reason| match reason {
            "length" => Ended::CutOff,
            "content_filter" => Ended::Filtered,
            _ => Ended::Done,
        });
        self.ended = ended_so_far(self.ended, told);
        let delta = &choice["delta"];
        self.reasoning += delta["reasoning_content"].as_str().unwrap_or_else(|| text(&delta["reasoning"]));
        for piece in delta["tool_calls"].as_array().into_iter().flatten() {
            self.take_piece(piece);
        }
        let words = self.hear(text(&delta["content"]), delta["extra_content"]["google"]["thought"] == true);
        self.text += &words;
        Ok(Some(words))
    }

    /// The pieces of a call share its index, and only the first has to carry its id.
    fn take_piece(&mut self, piece: &Value) {
        let (index, id) = (piece["index"].as_u64().unwrap_or(0), text(&piece["id"]));
        let known = |id: &str| (!id.is_empty()).then(|| id.to_owned());
        let calls: Vec<_> = self.pieces.iter().map(|call| (call.index, known(&call.id))).collect();
        let place = piece_place(&calls, index, known(id)).unwrap_or_else(|| {
            self.pieces.push(Pieces { index, ..Pieces::default() });
            self.pieces.len() - 1
        });
        let call = &mut self.pieces[place];
        if call.id.is_empty() {
            call.id = id.to_owned();
        }
        if call.name.is_empty() {
            call.name = text(&piece["function"]["name"]).to_owned();
        }
        call.arguments += text(&piece["function"]["arguments"]);
        if let Some(signature) = piece["extra_content"]["google"]["thought_signature"].as_str() {
            call.signature = Some(signature.to_owned());
        }
    }

    /// What of `piece` is for the person, where a model's thoughts come in one text with what it says.
    fn hear(&mut self, piece: &str, marked: bool) -> String {
        const END: &str = "</think>";
        if self.thinks == Thinks::No {
            self.thought.clear();
        }
        self.thought += piece;
        let end = self.thought.find(END);
        let opens = self.text.is_empty() && piece.trim_start().starts_with("<think>");
        let (thinks, heard) = hears(self.thinks, marked, opens, end.is_some());
        self.thinks = thinks;
        match heard {
            Heard::All => piece.to_owned(),
            Heard::Nothing => String::new(),
            Heard::AfterTag => self.thought[end.unwrap_or(0) + END.len()..].trim_start().to_owned(),
        }
    }
}
