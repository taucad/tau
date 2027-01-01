//! A study as JSON: what the assistant's tool takes, and what a script gives.
//!
//! ```json
//! {
//!   "study": 1, "name": "Holds a full shelf", "of": "bracket", "kind": "strength",
//!   "held": [{ "how": "fixed", "on": "wall" }],
//!   "loads": { "books": { "what": "push", "on": "shelf", "amount": [0, 0, -300] } },
//!   "expect": { "safety": { "above": 2 }, "bend": { "below": 0.5 } },
//!   "pictures": ["stress", "bend"]
//! }
//! ```
//!
//! What is left out has its usual value, and is left out again when it is written.

use serde_json::{Map, Value, json};

use super::{
    AT_REST, CAUSES, HOLDS, KINDS, MEASURES, MOST_NUMBERS, Row, SIDES, STATES, Study, StudyBound, StudyCause, StudyFault, StudyHeld, StudyHold, StudyKind,
    StudyLimit, StudyLoad, StudyMix, StudyOwn, StudyPlace, StudyPortion, StudyUnit, USUAL_ACCURACY, cause_row, checked, hold_row, kind_row, law_size,
};

/// Raise it when an older app would misread what is written.
const VERSION: u64 = 1;

/// The study that a text describes, or in sentences what is wrong with it.
#[uniffi::export]
pub fn study_from_json(text: String) -> Result<Study, StudyFault> {
    let value: Value = serde_json::from_str(&text).map_err(|error| StudyFault::one(format!("This is not JSON: {error}.")))?;
    let mut problems = Vec::new();
    let study = Reader { problems: &mut problems }.study(&value);
    match study {
        Some(study) if problems.is_empty() => checked(study),
        _ => Err(StudyFault::Problems { problems }),
    }
}

/// The study as JSON, on one line a field. Reading it gives the same study.
#[uniffi::export]
pub fn study_to_json(study: Study) -> Result<String, StudyFault> {
    let study = checked(study)?;
    let text = format!("{:#}\n", written(&study));
    super::layer::same(&study, study_from_json(text.clone()))?;
    Ok(text)
}

/// Collects what is wrong and goes on, so that one answer names all of it.
struct Reader<'a> {
    problems: &'a mut Vec<String>,
}

impl Reader<'_> {
    fn wrong<T>(&mut self, problem: String) -> Option<T> {
        self.problems.push(problem);
        None
    }

    fn object<'v>(&mut self, value: &'v Value, place: &str, known: &[&str]) -> Option<&'v Map<String, Value>> {
        let Some(object) = value.as_object() else { return self.wrong(format!("{place} has to be an object.")) };
        for key in object.keys().filter(|key| !known.contains(&key.as_str())) {
            self.problems.push(format!("{place} has no “{key}”. It has: {}.", known.join(", ")));
        }
        Some(object)
    }

    fn text(&mut self, value: &Value, place: &str) -> Option<String> {
        match value.as_str() {
            Some(text) => Some(text.to_owned()),
            None => self.wrong(format!("{place} has to be text.")),
        }
    }

    fn number(&mut self, value: &Value, place: &str) -> Option<f64> {
        match value.as_f64() {
            // There is one zero, or two names for the same load.
            Some(number) => Some(number + 0.0),
            None => self.wrong(format!("{place} has to be a number.")),
        }
    }

    /// A field that has to be there.
    fn needed<'v>(&mut self, object: &'v Map<String, Value>, key: &str, place: &str) -> Option<&'v Value> {
        match object.get(key) {
            Some(value) => Some(value),
            None => self.wrong(format!("{place} needs “{key}”.")),
        }
    }

    fn list<'v>(&mut self, object: &'v Map<String, Value>, key: &str) -> &'v [Value] {
        match object.get(key) {
            None => &[],
            Some(Value::Array(items)) => items,
            Some(_) => {
                self.problems.push(format!("“{key}” has to be a list."));
                &[]
            }
        }
    }

    fn named<'v>(&mut self, object: &'v Map<String, Value>, key: &str) -> Vec<(&'v String, &'v Value)> {
        match object.get(key) {
            None => Vec::new(),
            Some(Value::Object(items)) => items.iter().collect(),
            Some(_) => {
                self.problems.push(format!("“{key}” has to be an object with a name for each."));
                Vec::new()
            }
        }
    }

    fn word<T: Copy>(&mut self, value: &Value, place: &str, words: impl Iterator<Item = (T, &'static str)> + Clone) -> Option<T> {
        let found = value.as_str().and_then(|text| words.clone().find(|(_, word)| *word == text));
        match found {
            Some((is, _)) => Some(is),
            None => {
                let all: Vec<&str> = words.map(|(_, word)| word).collect();
                self.wrong(format!("{place} has to be one of: {}.", all.join(", ")))
            }
        }
    }

    fn study(&mut self, value: &Value) -> Option<Study> {
        const FIELDS: &[&str] = &[
            "study", "name", "of", "kind", "material", "law", "held", "loads", "mixes", "own", "expect", "accuracy", "grid", "seconds",
            "pictures", "states",
        ];
        let object = self.object(value, "A study", FIELDS)?;
        if let Some(version) = object.get("study")
            && version.as_u64() != Some(VERSION)
        {
            return self.wrong(format!("This study is of version {version}, and this app reads version {VERSION}."));
        }
        let name = self.needed(object, "name", "A study").and_then(|value| self.text(value, "“name”"));
        let kinds = KINDS.iter().map(|row| (row.kind, row.word));
        let kind = self.needed(object, "kind", "A study").and_then(|value| self.word(value, "“kind”", kinds));
        let mut optional = |key: &str| object.get(key).and_then(|value| self.text(value, &format!("“{key}”")));
        let (of, material) = (optional("of"), optional("material"));
        let mut optional = |key: &str| object.get(key).and_then(|value| self.number(value, &format!("“{key}”")));
        let (accuracy, grid, seconds) = (optional("accuracy"), optional("grid"), optional("seconds"));

        let states = object.get("states").and_then(|value| self.word(value, "“states”", STATES.iter().copied()));
        let law = self.list(object, "law").iter();
        let law = law.filter_map(|row| self.amount(Some(row), "“law”")).flatten().collect();
        let held = self.list(object, "held").iter().enumerate();
        let held = held.filter_map(|(index, value)| self.held(value, &format!("held {}", index + 1))).collect();
        let loads = self.named(object, "loads").into_iter();
        let loads = loads.filter_map(|(name, value)| self.load(name, value)).collect();
        let mixes = self.named(object, "mixes").into_iter();
        let mixes = mixes.filter_map(|(name, value)| self.mix(name, value)).collect();
        let own = self.named(object, "own").into_iter();
        let own = own.filter_map(|(name, value)| self.own(name, value)).collect();
        let expect = self.named(object, "expect").into_iter();
        let expect = expect.flat_map(|(what, value)| self.limits(what, value)).collect();
        let pictures = self.list(object, "pictures").iter();
        let pictures = pictures.filter_map(|value| self.text(value, "Each of “pictures”")).collect();
        let accuracy = accuracy.unwrap_or(USUAL_ACCURACY);
        Some(Study { name: name?, of, kind: kind?, material, law, held, loads, mixes, own, expect, accuracy, grid, seconds, pictures, states })
    }

    fn held(&mut self, value: &Value, place: &str) -> Option<StudyHeld> {
        let object = self.object(value, place, &["how", "on", "amount"])?;
        let words = HOLDS.iter().map(|row| (row.is, row.word));
        let how = self.needed(object, "how", place).and_then(|value| self.word(value, &format!("{place}: “how”"), words));
        let on = self.place(object.get("on"), place);
        let amount = self.amount(object.get("amount"), place);
        Some(StudyHeld { how: how?, on: on?, amount: amount? })
    }

    fn load(&mut self, name: &str, value: &Value) -> Option<StudyLoad> {
        let place = format!("load “{name}”");
        let object = self.object(value, &place, &["what", "on", "amount"])?;
        let words = CAUSES.iter().map(|row| (row.is, row.word));
        let what = self.needed(object, "what", &place).and_then(|value| self.word(value, &format!("{place}: “what”"), words));
        let on = self.place(object.get("on"), &place);
        let amount = self.amount(object.get("amount"), &place);
        Some(StudyLoad { name: name.to_owned(), what: what?, on: on?, amount: amount? })
    }

    /// One number, or a list of them.
    fn amount(&mut self, value: Option<&Value>, place: &str) -> Option<Vec<f64>> {
        let place = format!("{place}: “amount”");
        match value {
            None => Some(Vec::new()),
            Some(Value::Array(items)) => items.iter().map(|item| self.number(item, &place)).collect(),
            Some(value) => self.number(value, &place).map(|number| vec![number]),
        }
    }

    fn place(&mut self, value: Option<&Value>, place: &str) -> Option<StudyPlace> {
        let on = format!("{place}: “on”");
        match value {
            None => Some(StudyPlace::All),
            Some(Value::String(name)) => Some(StudyPlace::Named { name: name.clone() }),
            Some(value) => {
                let object = self.object(value, &on, &["side", "near", "within"])?;
                if let Some(side) = object.get("side") {
                    if object.len() > 1 {
                        return self.wrong(format!("{on} is either a side or a point, not both."));
                    }
                    let side = self.word(side, &format!("{on}: “side”"), SIDES.iter().copied())?;
                    return Some(StudyPlace::Side { side });
                }
                let near = self.needed(object, "near", &on)?;
                let within = self.needed(object, "within", &on).and_then(|value| self.number(value, &on))?;
                match self.amount(Some(near), place)?.as_slice() {
                    &[x, y, z] => Some(StudyPlace::Near { x, y, z, within }),
                    _ => self.wrong(format!("{on}: “near” is a point with x, y and z.")),
                }
            }
        }
    }

    fn mix(&mut self, name: &str, value: &Value) -> Option<StudyMix> {
        let Some(object) = value.as_object() else {
            return self.wrong(format!("The mix “{name}” has to be an object: how many times each load."));
        };
        let place = format!("The mix “{name}”");
        let of = object.iter().map(|(load, times)| {
            let times = self.number(times, &place)?;
            Some(StudyPortion { load: load.clone(), times })
        });
        Some(StudyMix { name: name.to_owned(), of: of.collect::<Option<_>>()? })
    }

    fn own(&mut self, name: &str, value: &Value) -> Option<StudyOwn> {
        let place = format!("The measure “{name}”");
        let object = self.object(value, &place, &["unit", "from"])?;
        let unit = self.needed(object, "unit", &place);
        let unit = unit.and_then(|value| self.word(value, &format!("{place}: “unit”"), StudyUnit::signs()));
        let from = self.needed(object, "from", &place).and_then(|value| self.text(value, &format!("{place}: “from”")));
        Some(StudyOwn { name: name.to_owned(), unit: unit?, from: from? })
    }

    /// The limits of one word, or a list of them for several places of a circuit.
    fn limits(&mut self, what: &str, value: &Value) -> Vec<StudyLimit> {
        if let Value::Array(all) = value {
            return all.iter().flat_map(|one| self.limits_at(what, one)).collect();
        }
        self.limits_at(what, value)
    }

    fn limits_at(&mut self, what: &str, value: &Value) -> Vec<StudyLimit> {
        let place = format!("The limit of “{what}”");
        let Some(object) = self.object(value, &place, &["on", "above", "below"]) else { return Vec::new() };
        let on = object.get("on").and_then(|on| self.text(on, &format!("{place}: “on”")));
        if object.keys().all(|key| key == "on") {
            self.problems.push(format!("{place} needs “above” or “below”."));
        }
        let limits = object.iter().filter(|(key, _)| *key != "on").filter_map(|(bound, value)| {
            let bound = if bound == "above" { StudyBound::Above } else { StudyBound::Below };
            Some(StudyLimit { what: what.to_owned(), bound, value: self.number(value, &place)?, on: on.clone() })
        });
        limits.collect()
    }
}

/// Without a fraction where there is none, as JavaScript writes it.
fn number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 9_007_199_254_740_992.0 { (value as i64).into() } else { value.into() }
}

fn amount(values: &[f64]) -> Value {
    match values {
        [one] => number(*one),
        many => many.iter().copied().map(number).collect(),
    }
}

/// How many times, or how large, and where. What is usual is left out.
fn act(key: &str, word: &str, on: &StudyPlace, values: &[f64]) -> Value {
    let mut out = Map::new();
    out.insert(key.into(), word.into());
    match on {
        StudyPlace::All => None,
        StudyPlace::Named { name } => Some(name.as_str().into()),
        StudyPlace::Near { x, y, z, within } => Some(json!({ "near": amount(&[*x, *y, *z]), "within": number(*within) })),
        StudyPlace::Side { side } => SIDES.iter().find(|(is, _)| is == side).map(|(_, word)| json!({ "side": word })),
    }
    .map(|on| out.insert("on".into(), on));
    if !values.is_empty() {
        out.insert("amount".into(), amount(values));
    }
    Value::Object(out)
}

fn written(study: &Study) -> Value {
    // Every field is named, so that a new one cannot be forgotten here.
    let Study { name, of, kind, material, law, held, loads, mixes, own, expect, accuracy, grid, seconds, pictures, states } = study;
    let mut out = Map::new();
    out.insert("study".into(), VERSION.into());
    out.insert("name".into(), name.as_str().into());
    let mut put = |key: &str, value: Option<Value>| value.map(|value| out.insert(key.into(), value));
    put("of", of.as_deref().map(Value::from));
    put("kind", Some(kind_row(*kind).word.into()));
    put("material", material.as_deref().map(Value::from));
    let rows = law.chunks(law_size(*kind).max(1)).map(|row| row.iter().copied().map(number).collect::<Value>());
    put("law", (!law.is_empty()).then(|| rows.collect()));
    let all: Vec<Value> = held.iter().map(|it| act("how", hold_row(it.how).word, &it.on, &it.amount)).collect();
    put("held", (!all.is_empty()).then(|| all.into()));
    let all = loads.iter().map(|it| (it.name.clone(), act("what", cause_row(it.what).word, &it.on, &it.amount)));
    put("loads", (!loads.is_empty()).then(|| Value::Object(all.collect())));
    let all = mixes.iter().map(|mix| {
        let of = mix.of.iter().map(|portion| (portion.load.clone(), number(portion.times)));
        (mix.name.clone(), Value::Object(of.collect()))
    });
    put("mixes", (!mixes.is_empty()).then(|| Value::Object(all.collect())));
    let all = own.iter().map(|own| (own.name.clone(), json!({ "unit": own.unit.sign(), "from": own.from })));
    put("own", (!own.is_empty()).then(|| Value::Object(all.collect())));
    let mut limits: Map<String, Value> = Map::new();
    let mut places: Vec<(&str, Option<&str>, Map<String, Value>)> = Vec::new();
    for limit in expect {
        let bound = if limit.bound == StudyBound::Above { "above" } else { "below" };
        let place = (limit.what.as_str(), limit.on.as_deref());
        let at = places.iter().position(|(what, on, _)| (*what, *on) == place).unwrap_or_else(|| {
            let on = limit.on.iter().map(|on| ("on".to_owned(), on.as_str().into())).collect();
            places.push((place.0, place.1, on));
            places.len() - 1
        });
        places[at].2.insert(bound.into(), number(limit.value));
    }
    for (what, _, one) in places {
        match limits.get_mut(what) {
            None => {
                limits.insert(what.into(), Value::Object(one));
            }
            Some(Value::Array(all)) => all.push(Value::Object(one)),
            Some(first) => *first = Value::Array(vec![first.take(), Value::Object(one)]),
        }
    }
    put("expect", (!limits.is_empty()).then_some(Value::Object(limits)));
    put("accuracy", (*accuracy != USUAL_ACCURACY).then(|| number(*accuracy)));
    put("grid", grid.map(number));
    put("seconds", seconds.map(number));
    put("pictures", (!pictures.is_empty()).then(|| pictures.as_slice().into()));
    put("states", states.and_then(|states| STATES.iter().find(|(is, _)| *is == states)).map(|(_, word)| Value::from(*word)));
    Value::Object(out)
}

/// The JSON schema of a study, for the assistant's tool. It names only the kinds that the app can work out, or all of
/// them with `all`.
#[uniffi::export]
pub fn study_schema(all: bool) -> String {
    let kinds: Vec<_> = KINDS.iter().filter(|row| all || row.is_ready).collect();
    let about = |rows: Vec<String>| rows.join("; ");
    let units = |units: &[&str]| match units {
        [] => "no amount".to_owned(),
        [first, rest @ ..] if rest.iter().all(|unit| unit == first) => format!("{} in {first}", units.len()),
        units => units.join(", then "),
    };
    fn used<T: PartialEq>(rows: &'static [Row<T>], is_used: impl Fn(&T) -> bool) -> Vec<&'static Row<T>> {
        rows.iter().filter(|row| is_used(&row.is)).collect()
    }
    let holds = used(HOLDS, |hold: &StudyHold| kinds.iter().any(|kind| kind.holds.contains(hold)));
    let causes = used(CAUSES, |cause: &StudyCause| kinds.iter().any(|kind| kind.causes.contains(cause)));
    let measures: Vec<_> = MEASURES.iter().filter(|row| kinds.iter().any(|kind| kind.measures.contains(&row.word))).collect();
    let words = |words: Vec<&str>, text: String| json!({ "type": "string", "enum": words, "description": text });
    let amount = json!({
        "anyOf": [{ "type": "number" }, { "type": "array", "items": { "type": "number" }, "minItems": 1, "maxItems": MOST_NUMBERS }],
    });
    let on = json!({
        "description": "Where. A name of a face or of the part that touches there, a side, or a point in mm. Left out: all of it.",
        "anyOf": [
            { "type": "string" },
            {
                "type": "object", "required": ["side"], "additionalProperties": false,
                "properties": { "side": { "type": "string", "enum": SIDES.iter().map(|(_, word)| *word).collect::<Vec<_>>() } },
            },
            {
                "type": "object", "required": ["near", "within"], "additionalProperties": false,
                "properties": {
                    "near": { "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 },
                    "within": { "type": "number", "exclusiveMinimum": 0 },
                },
            },
        ],
    });
    let how = words(
        holds.iter().map(|row| row.word).collect(),
        about(holds.iter().map(|row| format!("{}: {} ({})", row.word, row.about, units(row.units))).collect()),
    );
    let what = words(
        causes.iter().map(|row| row.word).collect(),
        about(causes.iter().map(|row| format!("{}: {} ({})", row.word, row.about, units(row.units))).collect()),
    );
    let limit = |row: &&super::Measure| {
        let about = format!("{}, in {}", row.about, row.unit.sign());
        let one = json!({ "type": "object", "additionalProperties": false, "properties": { "above": { "type": "number" }, "below": { "type": "number" }, "on": { "type": "string" } } });
        let has_places = AT_REST.contains(&row.word) && kinds.iter().any(|kind| kind.kind == StudyKind::Circuit);
        let is = if has_places {
            json!({ "description": about, "anyOf": [one, { "type": "array", "items": one }] })
        } else {
            let bounds = json!({ "above": { "type": "number" }, "below": { "type": "number" } });
            json!({ "type": "object", "additionalProperties": false, "description": about, "properties": bounds })
        };
        (row.word.to_owned(), is)
    };
    let schema = json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["name", "kind"],
        "properties": {
            "name": { "type": "string", "description": "The question in a few words, such as: Holds a full shelf" },
            "of": { "type": "string", "description": "The part. Left out: the whole model" },
            "kind": words(
                kinds.iter().map(|row| row.word).collect(),
                about(kinds.iter().map(|row| format!("{}: {}", row.word, row.about)).collect()),
            ),
            "material": { "type": "string", "description": "An id of the materials table. Left out: what the part is made of" },
            "law": {
                "type": "array", "items": { "type": "array", "items": { "type": "number" } },
                "description": "What the material does in place of the table: 3 rows of 3 numbers that turn a slope into what flows, or 6 of 6 that turn a strain (xx, yy, zz, yz, zx, xy) into MPa. Leave it out",
            },
            "held": {
                "type": "array",
                "items": {
                    "type": "object", "required": ["how"], "additionalProperties": false,
                    "properties": { "how": how, "on": on, "amount": amount },
                },
            },
            "loads": {
                "type": "object",
                "description": "Each load under a name of its own",
                "additionalProperties": {
                    "type": "object", "required": ["what", "amount"], "additionalProperties": false,
                    "properties": { "what": what, "on": on, "amount": amount },
                },
            },
            "mixes": {
                "type": "object",
                "description": "Loads that act together, each by how many times. Left out: all of them at once",
                "additionalProperties": { "type": "object", "additionalProperties": { "type": "number" } },
            },
            "expect": {
                "type": "object", "additionalProperties": false,
                "properties": measures.iter().map(limit).collect::<Map<_, _>>(),
            },
            "accuracy": { "type": "number", "description": "How far off it may be, as a share. Left out: 0.05" },
            "grid": { "type": "number", "description": "Side of a cube of the grid in mm. Leave it out" },
            "seconds": { "type": "number", "description": "How long to follow it. Left out: the state it comes to in the end" },
            "pictures": { "type": "array", "items": { "type": "string" }, "description": "What to photograph" },
            "states": words(
                STATES.iter().map(|(_, word)| *word).collect(),
                "Only for a circuit that an assembly wires together, with sources of its own: at rest, in every state that its parts can be in. Then “expect” is a limit of current, voltage, warmth, inrush or sags_to with “on”, a part or a pin such as /Bench/Servo, or a list of them; “held” and “loads” are left out, and “seconds” too but for sags_to. “single-faults” asks the same again with each wire or pin out and each two neighbouring holes joined, and says how many of them break a limit and which are the worst".into(),
            ),
        },
    });
    schema.to_string()
}
