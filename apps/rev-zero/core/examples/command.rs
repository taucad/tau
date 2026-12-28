//! Reads commands and questions the way the app does, for training and measuring the decision model.
//!
//! One JSON object a line goes in, `{"source": "<OpenSCAD>", "parts": [], "projects": [], "model": true, "context": "", "words": "how
//! tall is it"}`, and the questions come out, or `null`. A line that also has `answer`, as `[command, likelihood, detail, likelihood]`
//! with the places of the options, gets the command and its name instead.

use std::io::{BufRead, Write};

use rev_zero_core::{CommandPlace, command_detail, command_nothing, command_question, command_request, command_settle, parameters};
use serde_json::{Value, json};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let line: Value = serde_json::from_str(&line?)?;
        let text = |name: &str| line[name].as_str().unwrap_or_default().to_owned();
        let list = |name: &str| line[name].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_owned)).collect::<Vec<_>>();
        let has_model = line["model"].as_bool().unwrap_or_default();
        let place = CommandPlace {
            has_model,
            can_undo: has_model,
            can_redo: has_model,
            parts: list("parts"),
            projects: list("projects"),
            parameters: parameters(text("source")),
        };
        let request = command_request(text("words"), text("context"), place.clone());
        let answer = match (request, line["answer"].as_array()) {
            (None, _) => Value::Null,
            (Some(request), None) => json!({
                "question": command_question(),
                "nothing": command_nothing(),
                "text": request.text,
                "options": request.options.iter().map(|o| {
                    let detail = command_detail(o.command, place.clone());
                    json!({
                        "command": format!("{:?}", o.command), "meaning": o.meaning,
                        "asks": detail.as_ref().map(|d| &d.question), "among": detail.as_ref().map(|d| &d.options),
                    })
                }).collect::<Vec<_>>(),
            }),
            (Some(request), Some(answer)) => {
                let number = |at: usize| answer.get(at).and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok());
                number(0)
                    .and_then(|at| request.options.get(at as usize))
                    .and_then(|o| command_settle(text("words"), place.clone(), o.command, number(1).unwrap_or_default(), number(2), number(3).unwrap_or_default()))
                    .map_or(Value::Null, |c| {
                        let project = c.place.and_then(|at| place.projects.get(at as usize)).cloned();
                        json!([format!("{:?}", c.command), project.or(c.name)])
                    })
            }
        };
        writeln!(out, "{answer}")?;
    }
    Ok(())
}
