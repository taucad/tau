//! Reads requests the way the app does, so that the decision model is trained and measured on the app's own words.
//!
//! One JSON object a line goes in, `{"source": "<OpenSCAD>", "context": "", "words": "thicker walls", "values": {}}`, and the
//! questions come out, or `null`. A line that also has `answers`, as `[target, likelihood, way, likelihood]` for each
//! clause, gets the new values instead.
//!
//! A line with a `place`, `{"is_open": true, "has_model": true, "parts": [], "projects": []}`, asks what the app should do.
//! With `answer`, `[option, likelihood]`, it gets the question that follows, or `null`; with `detail` as well, the errand.

use std::io::{BufRead, Write};

use rev_zero_core::{
    AdjustAnswer, ErrandPlace, ErrandQuestion, ParameterOverride, adjust_nothing, adjust_question, adjust_request, adjust_settle,
    adjust_way_question, errand_detail, errand_question, errand_settle, parameters,
};
use serde_json::{Value, json};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let line: Value = serde_json::from_str(&line?)?;
        let text = |name: &str| line[name].as_str().unwrap_or_default().to_owned();
        let controls = parameters(text("source"));
        if line["place"].is_object() {
            writeln!(out, "{}", errand(&line, text("words"), controls))?;
            out.flush()?;
            continue;
        }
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

fn errand(line: &Value, words: String, parameters: Vec<rev_zero_core::Parameter>) -> Value {
    let place = &line["place"];
    let names = |name: &str| place[name].as_array().into_iter().flatten().filter_map(|n| Some(n.as_str()?.to_owned())).collect();
    let is = |name: &str| place[name].as_bool().unwrap_or_default();
    let place = ErrandPlace { has_model: is("has_model"), is_open: is("is_open"), parts: names("parts"), projects: names("projects"), parameters };
    let number = |answer: &Value, at: usize| answer[at].as_u64().and_then(|n| u32::try_from(n).ok());
    let asked = |q: Option<ErrandQuestion>| q.map_or(Value::Null, |q| json!({ "question": q.question, "about": q.about, "options": q.options }));
    let Some(answer) = number(&line["answer"], 0) else { return asked(errand_question(words, place)) };
    if line["detail"].is_null() {
        return asked(errand_detail(words, place, answer));
    }
    let (likelihood, sure) = (number(&line["answer"], 1).unwrap_or_default(), number(&line["detail"], 1).unwrap_or_default());
    errand_settle(words, place, answer, likelihood, number(&line["detail"], 0), sure)
        .map_or(Value::Null, |e| json!({ "kind": format!("{:?}", e.kind), "item": e.item }))
}
