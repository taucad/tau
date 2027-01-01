//! One line of JSON for each event, on standard output. Never a grant, a receipt or a key: nothing here is given one.

use crate::clock;
use serde_json::{Map, Value};

fn write(level: &str, message: &str, facts: &[(&str, Value)]) {
    let mut line = Map::new();
    line.insert("level".into(), level.into());
    line.insert("time".into(), clock::text(clock::now_ms()).into());
    line.insert("msg".into(), message.into());
    for (name, value) in facts {
        line.insert((*name).into(), value.clone());
    }
    println!("{}", Value::Object(line));
}

pub fn info(message: &str, facts: &[(&str, Value)]) {
    write("info", message, facts);
}

pub fn warn(message: &str, facts: &[(&str, Value)]) {
    write("warn", message, facts);
}

pub fn error(message: &str, facts: &[(&str, Value)]) {
    write("error", message, facts);
}
