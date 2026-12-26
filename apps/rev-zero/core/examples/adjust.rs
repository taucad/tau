//! Reads requests the way the app does, so that the decision model is trained and measured on the app's own words.
//!
//! One JSON object a line goes in, `{"source": "<OpenSCAD>", "context": "", "words": "thicker walls", "values": {}}`, and the
//! questions come out, or `null`. A line that also has `answers`, as `[target, likelihood, way, likelihood]` for each
//! clause, gets the new values instead.

use std::io::{BufRead, Write};

use rev_zero_core::{AdjustAnswer, ParameterOverride, adjust_question, adjust_nothing, adjust_request, adjust_settle, adjust_way_question, parameters};
use serde_json::{Value, json};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let line: Value = serde_json::from_str(&line?)?;
        let text = |name: &str| line[name].as_str().unwrap_or_default().to_owned();
        let controls = parameters(text("source"));
        let request = adjust_request(text("words"), text("context"), controls.clone());
        let answer = match (request, line["answers"].as_array()) {
            (None, _) => Value::Null,
            (Some(request), None) => json!({
                "question": adjust_question(),
                "nothing": adjust_nothing(),
                "clauses": request.clauses.iter().map(|c| &c.text).collect::<Vec<_>>(),
                "targets": request.targets.iter().map(|t| json!({
                    "parameter": t.parameter, "title": t.title, "meaning": t.meaning, "ways": t.ways, "asks": adjust_way_question(t.clone()),
                })).collect::<Vec<_>>(),
            }),
            (Some(request), Some(answers)) => {
                let number = |answer: &Value, at: usize| answer[at].as_u64().and_then(|n| u32::try_from(n).ok()).unwrap_or_default();
                let answers = answers
                    .iter()
                    .map(|a| AdjustAnswer { target: number(a, 0), likelihood: number(a, 1), way: number(a, 2), way_likelihood: number(a, 3) })
                    .collect();
                let values = line["values"].as_object().into_iter().flatten();
                let values = values.map(|(name, v)| ParameterOverride { name: name.clone(), literal: v.as_str().unwrap_or_default().to_owned() });
                match adjust_settle(request, answers, controls, values.collect()) {
                    None => Value::Null,
                    Some(found) => found.iter().map(|a| (a.parameter.clone(), json!(a.literal))).collect::<serde_json::Map<_, _>>().into(),
                }
            }
        };
        writeln!(out, "{answer}")?;
        out.flush()?;
    }
    Ok(())
}
