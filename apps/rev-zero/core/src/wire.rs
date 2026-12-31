//! The forms that suppliers take a request in. Every request is composed for Anthropic's, and only the envelope changes.
//!
//! Nothing here decides: `protocol/wire.rs` says which form a supplier takes and what it is asked for. This writes the
//! members that each form has.

use std::collections::HashMap;

use serde_json::{Value, json};

use crate::protocol::{Answerer, LimitName, Supplier, Wire, answerer, is_asked_to_mark, limit_name, wire_for};
use crate::sealing::{arguments, items, kind, said, taken, text};

/// The beta that `block_binding` needs.
const THINKING_CONTROLS: &str = "thinking-binding-controls-2026-08-01";

/// The form a model takes. `None`: the app cannot ask it.
#[uniffi::export]
pub fn wire_of(model: String) -> Option<Wire> {
    supplier(&model).map(wire_for)
}

/// Who answers for a model.
#[uniffi::export]
pub fn answerer_of(model: String) -> Answerer {
    answerer(model.as_bytes())
}

/// A model's id begins with its supplier.
pub(crate) fn supplier(model: &str) -> Option<Supplier> {
    Some(match model.split('-').next().unwrap_or_default() {
        "anthropic" => Supplier::Anthropic,
        "openai" => Supplier::OpenAi,
        "xai" => Supplier::Xai,
        "google" => Supplier::Google,
        "together" => Supplier::Together,
        "moonshot" => Supplier::Moonshot,
        "cerebras" => Supplier::Cerebras,
        "morph" => Supplier::Morph,
        _ => return None,
    })
}

/// A project's name in Tau's books, which hold nothing else about it.
#[uniffi::export]
pub fn project_label(id: String) -> String {
    format!("rz_{}", id.to_lowercase())
}

/// One of its agents there. Its title stays on the device.
#[uniffi::export]
pub fn agent_label(id: String, agent: u32) -> String {
    format!("{}_{agent}", project_label(id))
}

/// Where a request goes, what goes with it, and how it is written.
pub(crate) fn form(wire: Wire, model: &str, body: Value) -> (String, HashMap<String, String>, Value) {
    match wire {
        Wire::Messages => {
            let headers = [("anthropic-version", "2023-06-01"), ("anthropic-beta", THINKING_CONTROLS)];
            let headers = headers.map(|(name, value)| (name.to_owned(), value.to_owned())).into();
            ("v1/llm/anthropic/v1/messages".into(), headers, anthropic(body))
        }
        Wire::Responses => ("v1/llm/openai/v1/responses".into(), HashMap::new(), responses(body)),
        Wire::Completions => ("v1/llm/openai/v1/chat/completions".into(), HashMap::new(), completions(model, body)),
    }
}

fn instructions(body: &Value) -> String {
    let parts = body["system"].as_array().into_iter().flatten();
    parts.filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n\n")
}

fn effort(body: &Value) -> &str {
    body["output_config"]["effort"].as_str().unwrap_or("medium")
}

fn picture(block: &Value) -> Option<String> {
    let source = block.get("source").filter(|_| kind(block) == "image")?;
    Some(format!("data:{};base64,{}", text(&source["media_type"]), text(&source["data"])))
}

/// Anthropic ties each thinking block to the instructions, tools and messages it was written under, and by default refuses
/// a request in which any of them changed. Sealing has left such blocks out. Should Anthropic ever compare more than it
/// does now, it leaves out the block itself.
fn anthropic(mut body: Value) -> Value {
    if body["thinking"].is_object() {
        body["thinking"]["block_binding"] = json!({ "prefix_mismatch_behavior": "drop_block" });
    }
    // Only the fields the gateway accepts.
    for message in body["messages"].as_array_mut().into_iter().flatten() {
        for block in message["content"].as_array_mut().into_iter().flatten() {
            if kind(block) == "tool_use" && let Value::Object(call) = block {
                call.retain(|name, _| matches!(name.as_str(), "type" | "id" | "name" | "input" | "cache_control"));
            }
        }
    }
    body
}

/// OpenAI's Responses.
fn responses(mut body: Value) -> Value {
    let tools = items(taken(&mut body, "tools")).into_iter().map(|tool| {
        json!({ "type": "function", "name": tool["name"], "description": tool["description"], "parameters": tool["input_schema"] })
    });
    json!({
        "model": body["model"],
        "stream": true,
        "store": false,
        "max_output_tokens": body["max_tokens"],
        "reasoning": { "effort": effort(&body) },
        // Nothing is stored there, so its reasoning travels with the conversation.
        "include": ["reasoning.encrypted_content"],
        "prompt_cache_key": "rev0",
        "instructions": instructions(&body),
        "tools": tools.collect::<Value>(),
        "input": items(taken(&mut body, "messages")).into_iter().flat_map(response_items).collect::<Value>(),
    })
}

fn response_items(mut message: Value) -> Vec<Value> {
    let is_answer = message["role"] == "assistant";
    let blocks = items(taken(&mut message, "content"));
    if is_answer {
        let items = blocks.into_iter().map(|block| match kind(&block) {
            "text" => json!({
                "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": block["text"], "annotations": [] }],
            }),
            "tool_use" => json!({ "type": "function_call", "call_id": block["id"], "name": block["name"], "arguments": arguments(&block) }),
            // What it thought is an item of this wire already, kept by `reply.rs`.
            _ => block,
        });
        return items.collect();
    }
    let part = |block: &Value| match picture(block) {
        Some(picture) => json!({ "type": "input_image", "image_url": picture }),
        None => json!({ "type": "input_text", "text": block.get("text").map_or("", text) }),
    };
    let (results, words): (Vec<Value>, Vec<Value>) = blocks.into_iter().partition(|block| kind(block) == "tool_result");
    let sent = results.iter().map(|block| {
        let output: Value = block["content"].as_array().into_iter().flatten().map(part).collect();
        json!({ "type": "function_call_output", "call_id": block["tool_use_id"], "output": output })
    });
    let mut sent: Vec<Value> = sent.collect();
    if !words.is_empty() {
        sent.push(json!({ "role": "user", "content": words.iter().map(part).collect::<Value>() }));
    }
    sent
}

/// Chat completions, for Gemini and for the open models that Together AI runs: Kimi, GLM, MiniMax and DeepSeek.
fn completions(model: &str, mut body: Value) -> Value {
    let mut messages = vec![json!({ "role": "system", "content": instructions(&body) })];
    messages.extend(items(taken(&mut body, "messages")).into_iter().flat_map(completion_messages));
    let mut request = json!({
        "model": model, "stream": true, "stream_options": { "include_usage": true }, "messages": messages,
    });
    let tools = items(taken(&mut body, "tools"));
    // Some suppliers refuse an empty list.
    if !tools.is_empty() {
        let tools = tools.into_iter().map(|tool| {
            json!({ "type": "function", "function": {
                "name": tool["name"], "description": tool["description"], "parameters": tool["input_schema"],
            } })
        });
        request["tools"] = tools.collect();
    }
    let supplier = supplier(model);
    let limit = match supplier.map(limit_name) {
        Some(LimitName::Plain) => "max_tokens",
        Some(LimitName::Output) => "max_output_tokens",
        Some(LimitName::Completion) | None => "max_completion_tokens",
    };
    request[limit] = taken(&mut body, "max_tokens");
    if supplier.is_some_and(is_asked_to_mark) {
        request["extra_body"] = json!({ "google": {
            "thinking_config": { "include_thoughts": true, "thinking_level": effort(&body).to_uppercase() },
            "thought_tag_marker": "think",
        } });
    }
    request
}

fn completion_messages(mut message: Value) -> Vec<Value> {
    let is_answer = message["role"] == "assistant";
    let blocks = items(taken(&mut message, "content"));
    if is_answer {
        return vec![completion_answer(&blocks)];
    }
    let part = |block: &Value| match picture(block) {
        Some(picture) => json!({ "type": "image_url", "image_url": { "url": picture } }),
        None => said(block.get("text").map_or("", text)),
    };
    // A result can only hold words here, so its pictures follow in a message of their own.
    let (results, words): (Vec<Value>, Vec<Value>) = blocks.into_iter().partition(|block| kind(block) == "tool_result");
    let mut words: Vec<Value> = words.iter().map(part).collect();
    let (mut sent, mut pictures) = (vec![], vec![]);
    for block in &results {
        let content = block["content"].as_array().map_or(&[][..], Vec::as_slice);
        let texts: Vec<&str> = content.iter().filter_map(|block| block.get("text")?.as_str()).collect();
        sent.push(json!({ "role": "tool", "tool_call_id": block["tool_use_id"], "content": texts.join("\n") }));
        pictures.extend(content.iter().filter(|block| kind(block) == "image").map(part));
    }
    if !pictures.is_empty() {
        pictures.insert(0, said("The pictures from these results, in order:"));
        pictures.extend(words);
        words = pictures;
    }
    if !words.is_empty() {
        sent.push(json!({ "role": "user", "content": words }));
    }
    sent
}

fn completion_answer(blocks: &[Value]) -> Value {
    let words = |of: &str| {
        let texts: Vec<&str> = blocks.iter().filter(|block| kind(block) == of).filter_map(|block| block.get("text")?.as_str()).collect();
        texts.join("\n\n")
    };
    let (said, thought) = (words("text"), words("reasoning_content"));
    let calls = blocks.iter().filter(|block| kind(block) == "tool_use").map(|block| {
        let mut call = json!({
            "id": block["id"], "type": "function", "function": { "name": block["name"], "arguments": arguments(block) },
        });
        if let Some(signature) = block.get("signature") {
            call["extra_content"] = json!({ "google": { "thought_signature": signature } });
        }
        call
    });
    let calls: Vec<Value> = calls.collect();
    let mut message = json!({ "role": "assistant", "content": if said.is_empty() { Value::Null } else { said.into() } });
    if !calls.is_empty() {
        message["tool_calls"] = calls.into();
    }
    if !thought.is_empty() {
        message["reasoning_content"] = thought.into();
    }
    message
}
