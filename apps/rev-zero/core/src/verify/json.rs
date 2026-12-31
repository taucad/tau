//! The checks as JSON, for the report of a study and for programs that know nothing of USD.
//!
//! ```json
//! {
//!   "checks": 1, "parts": ["/Bracket"],
//!   "tests": {
//!     "holds": {
//!       "name": "Holds a full shelf", "of": ["/Bracket"], "study": "studies/holds.usda",
//!       "state": "passed", "read": "5f1c…", "words": "The most stress is 12 MPa, of 40 MPa allowed.",
//!       "numbers": [{ "name": "stress", "value": 12, "unit": "MPa", "most": 12.4, "below": 40 }],
//!       "when": 1798606260, "took": 5200, "assumed": ["The load is spread evenly."]
//!     }
//!   }
//! }
//! ```
//!
//! Nothing here decides: the words, the names and what counts as a report are in `protocol/checks_file.rs`, with their proofs.

use serde_json::{Map, Value, json};

use super::file::{checked, from_hex, hex, same};
use super::{ChecksFault, ChecksFile, SaidResult, TestAsks, TestLimit, TestNumber, TestSaid, WrittenTest};
use crate::protocol::{LimitSide, said_from_words, said_words};

/// Raise it when an older app would misread what is written.
const VERSION: u64 = 1;

/// The checks as JSON. Reading it gives the same checks.
#[uniffi::export]
pub fn checks_to_json(file: ChecksFile) -> Result<String, ChecksFault> {
    let file = checked(file)?;
    let tests: Map<String, Value> = file.tests.iter().map(|test| (test.id.clone(), written(test))).collect();
    let text = format!("{:#}\n", json!({ "checks": VERSION, "parts": file.parts, "tests": tests }));
    same(&file, checks_from_json(text.clone()))?;
    Ok(text)
}

/// The checks that a text describes. What this app does not know is an error and is not passed over.
#[uniffi::export]
pub fn checks_from_json(text: String) -> Result<ChecksFile, ChecksFault> {
    let value: Value = serde_json::from_str(&text).map_err(|error| ChecksFault::one(format!("This is not JSON: {error}.")))?;
    let top = Fields::of(&value, "The file", &["checks", "parts", "tests"])?;
    if top.whole("checks")? != Some(VERSION) {
        return Err(ChecksFault::one(format!("These checks are of another version, and this app reads version {VERSION}.")));
    }
    let parts = top.texts("parts")?;
    let tests = match top.get("tests") {
        None => Vec::new(),
        Some(Value::Object(tests)) => tests.iter().map(|(id, test)| read(id, test)).collect::<Result<_, _>>()?,
        Some(_) => return Err(top.wrong("tests", "an object with an id for each")),
    };
    checked(ChecksFile { parts, tests })
}

/// An object without what there is nothing to say of.
fn object<const N: usize>(fields: [(&str, Option<Value>); N]) -> Value {
    Value::Object(fields.into_iter().filter_map(|(name, value)| Some((name.to_owned(), value?))).collect())
}

fn written(test: &WrittenTest) -> Value {
    // Every field is named, here and below, so that a new one cannot be forgotten.
    let WrittenTest { id: _, title, of, asks, said } = test;
    let (study, claim) = match asks {
        TestAsks::Study { file } => (Some(json!(file)), None),
        TestAsks::Claim { file } => (None, Some(json!(file))),
        TestAsks::Rule => (None, None),
    };
    let (state, was) = said.as_ref().map(|said| said_words(said.state)).unzip();
    let result = said.as_ref().and_then(|said| {
        let TestSaid { state: _, result } = said;
        result.as_ref()
    });
    let came = |value: fn(&SaidResult) -> Value| result.map(value);
    object([
        ("name", Some(json!(title))),
        ("of", (!of.is_empty()).then(|| json!(of))),
        ("study", study),
        ("claim", claim),
        ("state", state.map(|state| json!(state))),
        ("was", was.flatten().map(|was| json!(was))),
        ("read", came(|it| json!(hex(&it.read)))),
        ("words", came(|it| json!(it.words))),
        ("numbers", came(|it| it.numbers.iter().map(number).collect())),
        ("when", came(|it| json!(it.when))),
        ("took", came(|it| json!(it.took_milliseconds))),
        ("found", came(|it| json!(it.found)).filter(is_said)),
        ("assumed", came(|it| json!(it.assumed)).filter(is_said)),
    ])
}

fn is_said(list: &Value) -> bool {
    list.as_array().is_some_and(|list| !list.is_empty())
}

fn number(number: &TestNumber) -> Value {
    let TestNumber { name, value, unit, least, most, limit } = number;
    let on = |side: LimitSide| limit.as_ref().filter(|limit| limit.side == side).map(|limit| json!(limit.value));
    object([
        ("name", Some(json!(name))),
        ("value", Some(json!(value))),
        ("unit", Some(json!(unit))),
        ("least", least.map(|value| json!(value))),
        ("most", most.map(|value| json!(value))),
        ("above", on(LimitSide::Above)),
        ("below", on(LimitSide::Below)),
    ])
}

struct Fields<'a> {
    of: &'a Map<String, Value>,
    place: &'a str,
}

impl<'a> Fields<'a> {
    fn of(value: &'a Value, place: &'a str, known: &[&str]) -> Result<Self, ChecksFault> {
        let of = value.as_object().ok_or_else(|| ChecksFault::one(format!("{place} has to be an object.")))?;
        match of.keys().find(|key| !known.contains(&key.as_str())) {
            Some(key) => Err(ChecksFault::one(format!("{place} has no “{key}”. It has: {}.", known.join(", ")))),
            None => Ok(Self { of, place }),
        }
    }

    fn wrong(&self, key: &str, form: &str) -> ChecksFault {
        ChecksFault::one(format!("{}: “{key}” has to be {form}.", self.place))
    }

    fn get(&self, key: &str) -> Option<&'a Value> {
        self.of.get(key)
    }

    fn as_form<T>(&self, key: &str, form: &str, how: impl Fn(&'a Value) -> Option<T>) -> Result<Option<T>, ChecksFault> {
        self.get(key).map(|value| how(value).ok_or_else(|| self.wrong(key, form))).transpose()
    }

    fn text(&self, key: &str) -> Result<Option<String>, ChecksFault> {
        self.as_form(key, "text", |value| value.as_str().map(str::to_owned))
    }

    fn number(&self, key: &str) -> Result<Option<f64>, ChecksFault> {
        self.as_form(key, "a number", Value::as_f64)
    }

    fn whole(&self, key: &str) -> Result<Option<u64>, ChecksFault> {
        self.as_form(key, "a whole number", Value::as_u64)
    }

    fn list(&self, key: &str) -> Result<&'a [Value], ChecksFault> {
        Ok(self.as_form(key, "a list", |value| value.as_array().map(Vec::as_slice))?.unwrap_or_default())
    }

    fn texts(&self, key: &str) -> Result<Vec<String>, ChecksFault> {
        let texts = self.list(key)?.iter().map(|text| text.as_str().map(str::to_owned));
        texts.collect::<Option<_>>().ok_or_else(|| self.wrong(key, "a list of texts"))
    }

    fn needed<T>(&self, key: &str, value: Option<T>) -> Result<T, ChecksFault> {
        value.ok_or_else(|| ChecksFault::one(format!("{} needs “{key}”.", self.place)))
    }
}

fn read(id: &str, value: &Value) -> Result<WrittenTest, ChecksFault> {
    const KNOWN: &[&str] = &["name", "of", "study", "claim", "state", "was", "read", "words", "numbers", "when", "took", "found", "assumed"];
    let place = format!("The check “{id}”");
    let test = Fields::of(value, &place, KNOWN)?;
    let asks = match (test.text("study")?, test.text("claim")?) {
        (Some(file), None) => TestAsks::Study { file },
        (None, Some(file)) => TestAsks::Claim { file },
        (None, None) => TestAsks::Rule,
        _ => return Err(ChecksFault::one(format!("{place} is a study or a claim and not both."))),
    };
    let said = match test.text("state")? {
        None => None,
        Some(state) => {
            let found = said_from_words(&state, test.text("was")?.as_deref());
            Some(TestSaid { state: found.ok_or_else(|| test.wrong("state", "a word that this app knows"))?, result: result(&test)? })
        }
    };
    Ok(WrittenTest { id: id.to_owned(), title: test.needed("name", test.text("name")?)?, of: test.texts("of")?, asks, said })
}

fn result(test: &Fields<'_>) -> Result<Option<SaidResult>, ChecksFault> {
    let Some(read) = test.text("read")? else { return Ok(None) };
    let mut numbers = Vec::new();
    for value in test.list("numbers")? {
        let place = format!("{}, a number", test.place);
        let one = Fields::of(value, &place, &["name", "value", "unit", "least", "most", "above", "below"])?;
        let limit = match (one.number("above")?, one.number("below")?) {
            (Some(value), None) => Some(TestLimit { side: LimitSide::Above, value }),
            (None, Some(value)) => Some(TestLimit { side: LimitSide::Below, value }),
            (None, None) => None,
            _ => return Err(ChecksFault::one(format!("{place} has two limits. Write a number for each."))),
        };
        numbers.push(TestNumber {
            name: one.needed("name", one.text("name")?)?,
            value: one.needed("value", one.number("value")?)?,
            unit: one.needed("unit", one.text("unit")?)?,
            least: one.number("least")?,
            most: one.number("most")?,
            limit,
        });
    }
    let took = test.needed("took", test.whole("took")?)?;
    Ok(Some(SaidResult {
        read: from_hex(&read).ok_or_else(|| test.wrong("read", "pairs of the digits 0 to f"))?,
        words: test.needed("words", test.text("words")?)?,
        numbers,
        when: test.needed("when", test.whole("when")?)?,
        took_milliseconds: u32::try_from(took).map_err(|_| test.wrong("took", "fewer milliseconds"))?,
        found: test.texts("found")?,
        assumed: test.texts("assumed")?,
    }))
}
