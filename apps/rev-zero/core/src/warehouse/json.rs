//! JSON of the parts warehouse for the assistant: what a part says of itself, one use of it, and the list of what to buy and
//! make. Also the text of a use in USD.
//!
//! Nothing here decides: which entry of a use is a choice, what is refused and that nothing is lost on the way is in
//! `protocol/part_json.rs`, what fits in `protocol/part_datasheet.rs`, and what the list counts in `protocol/part_bom.rs`.
//! JSON has the labels that people read, and USD the names of their variants (docs/decisions/warehouse.md, D719).

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;

use openusd::usd::{Object as _, Prim};
use openusd::vt;
use serde_json::{Map, Value, json};

use super::datasheet::{DATASHEET, Says, Sheet, Supply, Used, label_name, used};
use crate::listing::Needed;
use crate::protocol::units::TICKS;
use crate::protocol::{
    PartFault, PartGiven, PartSet, PartStands, PartSupply, PartValue, PartWritten, part_chosen, part_from_usd, part_made_ok, part_number,
    part_pin_read, part_place_ok, part_prim_name_ok, part_stands, part_supply, part_ticks, part_to_usd, part_whole,
};

/// One use of a part.
#[derive(Clone, Debug, PartialEq)]
pub struct Use {
    /// What the prim is called.
    pub name: String,
    /// `<library>/<part>`.
    pub part: String,
    pub set: Vec<(String, PartValue<String>)>,
    /// The formulas of the values that follow the project's.
    pub follows: Vec<(String, String)>,
    pub place: Place,
    /// How it is made, where that is not left to the part.
    pub made: Option<String>,
    /// `shop:sku` and what it is.
    pub lines: Vec<(String, String)>,
}

/// Where a use stands in the prim around it, in the unit of its file.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Place {
    pub stands: PartStands,
    /// The formulas that `moved` and `turned` follow.
    pub follows: [Option<String>; 2],
}

const MOVED: &str = "xformOp:translate";
const TURNED: &str = "xformOp:rotateXYZ";
/// The same about one axis alone, which is a turn about all three with nought for the others.
const TURNED_ONCE: [&str; 3] = ["xformOp:rotateX", "xformOp:rotateY", "xformOp:rotateZ"];
/// The names of the two in JSON.
const PLACE: [&str; 2] = ["translate", "rotate"];

impl Use {
    /// Reads `{ "name", "part", "set", "follows", "place", "made", "supply" }`. All but the first two can be left out.
    pub fn read(of: &Value) -> Result<Self, String> {
        let fields = of.as_object().ok_or("A use of a part is an object.")?;
        // The last is only told, and never taken.
        const FIELDS: [&str; 8] = ["name", "part", "set", "follows", "place", "made", "supply", "path"];
        if let Some(other) = fields.keys().find(|key| !FIELDS.contains(&key.as_str())) {
            return Err(format!("A use of a part has nothing called {other}. It has {}.", FIELDS.join(", ")));
        }
        let word = |field: &str| of[field].as_str().map(str::to_owned).ok_or_else(|| format!("{field} is not a text."));
        let part = word("part")?;
        if !part_place_ok(part.as_bytes()) {
            return Err(format!("“{part}” is no part. One is called like rev0/iso-4762."));
        }
        let set = object(of, "set")?.into_iter().map(|(name, value)| (name.clone(), given(value))).collect();
        let follows = object(of, "follows")?.into_iter().map(|(name, formula)| {
            Ok((name.clone(), formula.as_str().map(str::to_owned).ok_or_else(|| format!("The formula of {name} is not a text."))?))
        });
        let made = if of["made"].is_null() { None } else { Some(word("made")?) };
        if made.as_deref().is_some_and(|made| !part_made_ok(made)) {
            return Err(crate::ways::unknown_way(&made.unwrap_or_default()));
        }
        let mut lines = Vec::new();
        for (supplier, fields) in object(of, "supply")? {
            for (field, value) in fields.as_object().ok_or_else(|| format!("The supplier {supplier} is not an object."))? {
                let key = format!("{supplier}:{field}");
                let is_pack = matches!(part_supply(key.as_bytes()), Some((_, PartSupply::Pack)));
                let value = match value {
                    Value::String(value) if !is_pack => value.clone(),
                    value if is_pack && value.as_i64().is_some_and(|count| i32::try_from(count).is_ok()) => value.to_string(),
                    _ => return Err(format!("{key} is not {}.", if is_pack { "a whole number" } else { "a text" })),
                };
                lines.push((key, value));
            }
        }
        Ok(Self { name: word("name")?, part, set, follows: follows.collect::<Result<_, String>>()?, place: Place::read(of)?, made, lines })
    }

    pub fn json(&self) -> Value {
        let mut of = json!({ "name": self.name, "part": self.part, "set": set(&self.set) });
        if !self.follows.is_empty() {
            of["follows"] = self.follows.iter().map(|(name, formula)| (name.clone(), json!(formula))).collect::<Map<_, _>>().into();
        }
        of["place"] = self.place.json();
        if let Some(made) = &self.made {
            of["made"] = json!(made);
        }
        if !self.lines.is_empty() {
            of["supply"] = suppliers(&self.lines);
        }
        of
    }

    /// What a prim of a composed stage says, from what was read and checked of it. The answer has every reason why it cannot be
    /// said.
    pub fn of_prim(prim: &Prim, used: &Used) -> Result<Self, String> {
        let name = prim.path().name().unwrap_or_default().to_owned();
        // The labels in force are all that is asked of the part here.
        let sets: Vec<_> = used.chosen.iter().map(|(name, label)| PartSet { name: name.clone(), labels: vec![label.clone()], own: 0 }).collect();
        let Supply { picks, values, follows, made, lines } = &used.supply;
        let chosen = picks.iter().map(|(set, label)| PartWritten::Selection { set: set.clone(), variant: label_name(label) });
        let values = values.iter().map(|(name, value)| PartWritten::Value {
            name: name.clone(),
            value: Some(value.clone()).filter(|value| *value != PartValue::Nothing),
            follows: follows.iter().find(|(one, _)| one == name).map(|(_, formula)| formula.clone()),
        });
        let written: Vec<_> = chosen.chain(values).collect();
        let mut told = Vec::with_capacity(written.len());
        part_from_usd(&sets, &written, &mut |one| told.push(one));
        let (mut set, mut follows) = (Vec::new(), Vec::new());
        for one in part_whole(told).map_err(|faults| faults_text(&name, &faults))? {
            match one {
                PartGiven::Set(name, value) => set.push((name, value)),
                PartGiven::Follows(name, formula) => follows.push((name, formula)),
            }
        }
        if let Some((line, _)) = lines.iter().find(|(line, _)| part_supply(line.as_bytes()).is_none()) {
            return Err(format!("{name} has tau:supply:{line}, which is no line of a supplier."));
        }
        let (part, made, lines) = (used.part.clone(), made.clone(), lines.clone());
        Ok(Self { place: Place::of_prim(prim)?, name, part, set, follows, made, lines })
    }

    /// The text of a prim for a file that lies in the project's own folder, or every reason why there is none, and then nothing is
    /// to be written. A value that only follows a formula has no number yet, and is checked when the formula is worked out.
    pub fn usda(&self, sheet: &Sheet) -> Result<String, String> {
        if !part_prim_name_ok(self.name.as_bytes()) {
            return Err(format!("“{}” is no name for a prim. One has letters, digits and _, and no digit first.", self.name));
        }
        if let Some((line, _)) = self.lines.iter().find(|(line, _)| part_supply(line.as_bytes()).is_none()) {
            return Err(format!("{line} is no line of a supplier. One has a name, sku, url or pack."));
        }
        let sets: Vec<_> = sheet.sets().into_iter().map(|(set, _)| set).collect();
        let mut told = Vec::new();
        part_to_usd(&sets, &self.set, &self.follows, &mut |one| told.push(one));
        let written = part_whole(told).map_err(|faults| faults_text(&self.name, &faults))?;
        let (picks, values): (Vec<_>, Vec<_>) = self.set.iter().cloned().partition(|(name, _)| sets.iter().any(|set| set.name == *name));
        let choice = part_chosen(sheet, &picks);
        let checked = used(self.name.clone(), self.part.clone(), sheet, Supply { picks, values, ..Supply::default() }, &HashMap::new(), Vec::new());
        if !checked.faults.is_empty() {
            return Err(format!("{}: {}", self.name, checked.faults.iter().map(|fault| fault.told.as_str()).collect::<Vec<_>>().join("; ")));
        }

        let (mut chosen, mut body) = (String::new(), String::new());
        for one in written {
            // Writing to a string cannot fail.
            match one {
                PartWritten::Selection { set, variant } => {
                    let _ = writeln!(chosen, "        string {set} = {}", quoted(&variant));
                }
                PartWritten::Value { name, value, follows } => {
                    let says = sheet.says(&choice);
                    let about = says.and_then(|says| says.declared.iter().position(|one| one.name == name).map(|at| &says.about[at]));
                    let kind = about.ok_or_else(|| format!("{}: unknown {name}", self.name))?.kind.as_str();
                    let value = value.as_ref().map_or(String::new(), |value| format!(" = {}", literal(value)));
                    let _ = writeln!(body, "    custom {kind} tau:part:params:{name}{value}{}", formula(follows.as_deref()));
                }
            }
        }
        if let Some(made) = &self.made {
            let _ = writeln!(body, "    custom token tau:part:made = {}", quoted(made));
        }
        for (line, value) in &self.lines {
            let is_pack = matches!(part_supply(line.as_bytes()), Some((_, PartSupply::Pack)));
            let _ = if is_pack {
                writeln!(body, "    custom int tau:supply:{line} = {value}")
            } else {
                writeln!(body, "    custom string tau:supply:{line} = {}", quoted(value))
            };
        }
        self.place.usda(&mut body);
        let chosen = if chosen.is_empty() { chosen } else { format!("    variants = {{\n{chosen}    }}\n") };
        Ok(format!("def Xform \"{}\" (\n    references = @./parts/{}/{DATASHEET}@\n{chosen})\n{{\n{body}}}\n", self.name, self.part))
    }
}

impl Place {
    fn read(of: &Value) -> Result<Self, String> {
        let place = object(of, "place")?;
        if let Some((other, _)) = place.iter().find(|(key, _)| !PLACE.contains(&key.as_str()) && *key != "follows") {
            return Err(format!("A place has nothing called {other}. It has translate, rotate and follows."));
        }
        let three = |field: &str| match place.iter().find(|(key, _)| *key == field).map(|(_, value)| *value) {
            None => Ok([0.0; 3]),
            Some(value) => {
                let numbers: Option<Vec<f64>> = value.as_array().and_then(|all| all.iter().map(Value::as_f64).collect());
                numbers.and_then(|all| <[f64; 3]>::try_from(all).ok()).ok_or_else(|| format!("{field} is not three numbers."))
            }
        };
        let stands = part_stands(three(PLACE[0])?, three(PLACE[1])?).ok_or("The place has a number that is too large.")?;
        let formulas = &of["place"]["follows"];
        let follows = PLACE.map(|field| formulas[field].as_str().map(str::to_owned));
        let count = formulas.as_object().map_or(0, Map::len);
        if !formulas.is_null() && (!formulas.is_object() || count != follows.iter().flatten().count()) {
            return Err("What a place follows is a formula for translate, for rotate or for both.".to_owned());
        }
        Ok(Self { stands, follows })
    }

    fn json(&self) -> Value {
        let mut of = Map::new();
        let formulas = PLACE.iter().zip(&self.follows).filter_map(|(field, formula)| Some(((*field).to_owned(), json!(formula.as_ref()?))));
        let formulas: Map<_, _> = formulas.collect();
        for (field, ticks) in PLACE.iter().zip([self.stands.moved, self.stands.turned]) {
            if ticks != [0; 3] || *field == PLACE[0] {
                of.insert((*field).to_owned(), ticks.map(numeral).to_vec().into());
            }
        }
        if !formulas.is_empty() {
            of.insert("follows".to_owned(), formulas.into());
        }
        of.into()
    }

    /// `Err` for a prim that is placed in another way than turned and then moved: scaled, or by a matrix.
    fn of_prim(prim: &Prim) -> Result<Self, String> {
        let get = |name: &str| prim.attribute(name).get::<vt::Value>().map_err(|error| error.to_string());
        let ops: Vec<String> = match get("xformOpOrder")? {
            Some(vt::Value::TokenVec(ops)) => ops.iter().map(|op| op.as_str().to_owned()).collect(),
            _ => Vec::new(),
        };
        let otherwise = || format!("{} is placed by {}, and JSON has only a place that is turned about X, Y and Z and then moved.", prim.path(), ops.join(", "));
        let (mut numbers, mut follows) = ([[0.0; 3]; 2], [None, None]);
        let mut last = 0;
        for name in &ops {
            let axis = TURNED_ONCE.iter().position(|one| one == name);
            let at = usize::from(axis.is_some() || name == TURNED);
            // Each once, and the first in the list is the last that is done.
            if (at == 0 && name != MOVED) || last > at {
                return Err(otherwise());
            }
            last = at + 1;
            // Through text, so 0.1 in single precision stays 0.1.
            let wide = |number: f32| number.to_string().parse().unwrap_or(f64::from(number));
            numbers[at] = match (get(name)?, axis) {
                (Some(vt::Value::Vec3d(three)), None) => three.into(),
                (Some(vt::Value::Vec3f(three)), None) => <[f32; 3]>::from(three).map(wide),
                (Some(vt::Value::Double(one)), Some(axis)) => std::array::from_fn(|place| if place == axis { one } else { 0.0 }),
                (Some(vt::Value::Float(one)), Some(axis)) => std::array::from_fn(|place| if place == axis { wide(one) } else { 0.0 }),
                _ => return Err(format!("{name} of {} has no number that JSON has.", prim.path())),
            };
            follows[at] = match prim.attribute(name.as_str()).custom_data_by_key("tau:is").map_err(|error| error.to_string())? {
                Some(vt::Value::String(_)) if axis.is_some() => return Err(otherwise()),
                Some(vt::Value::String(formula)) => Some(formula),
                _ => None,
            };
        }
        let stands = part_stands(numbers[0], numbers[1]).ok_or_else(|| format!("The place of {} has a number that is too large.", prim.path()))?;
        Ok(Self { stands, follows })
    }

    fn usda(&self, body: &mut String) {
        let mut order = Vec::new();
        let all = [("double3", MOVED, self.stands.moved), ("double3", TURNED, self.stands.turned)];
        for ((kind, name, ticks), follows) in all.into_iter().zip(&self.follows) {
            if ticks != [0; 3] || follows.is_some() {
                let [x, y, z] = ticks.map(part_number);
                let _ = writeln!(body, "    {kind} {name} = ({x}, {y}, {z}){}", formula(follows.as_deref()));
                order.push(format!("\"{name}\""));
            }
        }
        if !order.is_empty() {
            let _ = writeln!(body, "    uniform token[] xformOpOrder = [{}]", order.join(", "));
        }
    }
}

/// Every pin that a project's `parts/lock.json` has, by the part. What is not of a pin's form is left out.
pub fn pins(lock: &[u8]) -> BTreeMap<String, String> {
    let Ok(lock) = serde_json::from_slice::<Value>(lock) else { return BTreeMap::new() };
    let lines = lock["parts"].as_object().into_iter().flatten();
    let pin = |line: &Value| line["pin"].as_str().filter(|pin| part_pin_read(pin.as_bytes()).is_some()).map(str::to_owned);
    lines.filter_map(|(part, line)| Some((part.clone(), pin(line)?))).collect()
}

/// How a part with pieces that move is fastened, with the names of its own.
fn fastening(part: &str, says: &Says) -> String {
    let called = part.rsplit('/').next().unwrap_or(part);
    // A seat says it best, and where a piece has none any place on it will do.
    let places = says.pieces.iter().filter_map(|piece| {
        let seat = piece.frames.iter().find(|frame| frame.kind == "seat");
        seat.or(piece.frames.first()).map(|frame| (frame.name.as_str(), seat.is_some()))
    });
    let (seats, others): (Vec<_>, Vec<_>) = places.partition(|(_, is_seat)| *is_seat);
    let names = |all: &[(&str, bool)]| all.iter().map(|(name, _)| *name).collect::<Vec<_>>().join(", ");
    let (all, more) = if seats.is_empty() { (names(&others), String::new()) } else { (names(&seats), names(&others)) };
    let more = if more.is_empty() { more } else { format!(" What goes on or in {more} is held to that in the same way.") };
    format!(
        "{called} has pieces that move against each other, and the joint between them is in the part. Place it beside what it joins and never inside it. \
         Hold each piece to its own side with a PhysicsFixedJoint: body0 is the thing or a frame on it, body1 is a place of the part ({all}).{more} \
         Give the part no xformOp of its own, and the first of them puts it there, seat on frame. Where both sides have a frame it folds to fit both. \
         Write no other joint for what the part already lets move."
    )
}

/// The whole datasheet of a part, with the ends and values that hold when these labels are chosen. `None` when they are not there.
pub fn datasheet(part: &str, sheet: &Sheet, picks: &[(String, PartValue<String>)]) -> Option<Value> {
    let choice = part_chosen(sheet, picks);
    let says = sheet.says(&choice)?;
    let sets = sheet.sets();
    let parameters = says.declared.iter().zip(&says.about).map(|(one, about)| {
        let inside = sets.iter().find(|(set, _)| set.name == one.name).and_then(|(_, inside)| inside.as_ref());
        let labels = sheet.in_force(&choice).find(|(set, _)| set.name == one.name).map(|(set, _)| set.labels.iter().map(value).collect::<Vec<_>>());
        there(json!({
            "name": one.name,
            "doc": about.doc,
            "type": about.kind,
            "unit": about.unit.as_ref().map(|(word, _)| word),
            "labels": labels,
            "inside": inside,
            "value": value(&one.own),
            // A choice is not free as a value, and is chosen all the same.
            "fixed": (!one.free && labels.is_none()).then_some(true),
            "least": one.least.map(numeral),
            "most": one.most.map(numeral),
            "step": one.step.map(numeral),
            "choices": one.among.as_ref().map(|all| all.iter().copied().map(numeral).collect::<Vec<_>>()),
        }))
    });
    let mates = says.mates.iter().map(|mate| there(json!({ "name": mate.name, "kind": mate.kind, "size": mate.size })));
    let moves = says.moves.iter().map(|one| there(json!({ "joint": one.name, "how": one.kind.word(), "between": one.between, "ends": one.ends })));
    let children = says.children.iter().map(|child| json!({ "name": child.name, "part": child.part, "set": set(&child.values) }));
    Some(there(json!({
        "part": part,
        "name": says.name,
        "summary": says.summary,
        "category": says.category,
        "made": says.made,
        "words": says.words,
        "usual": says.usual.then_some(true),
        "standard": says.standard,
        "designation": says.designation,
        "maker": says.maker,
        "mpn": says.mpn,
        "mass": says.mass,
        "materials": says.materials,
        "parameters": parameters.collect::<Vec<_>>(),
        "mates": mates.collect::<Vec<_>>(),
        "moves": (!says.moves.is_empty()).then(|| moves.collect::<Vec<_>>()),
        "fasten": (!says.moves.is_empty()).then(|| fastening(part, &says)),
        "parts": children.collect::<Vec<_>>(),
        "supply": (!says.lines.is_empty()).then(|| suppliers(&says.lines)),
        "licence": says.licence,
        "author": says.author,
    })))
}

/// What a part of the warehouse says on its line of what to buy and make. Nothing for a line of anything else.
pub(crate) fn line(needed: &Needed) -> Map<String, Value> {
    let (Some(package), Some((used, lines))) = (&needed.line.package, &needed.package) else { return Map::new() };
    let values: Vec<_> = used.resolved.iter().map(|held| (held.name.clone(), held.value.clone())).collect();
    let said = json!({
        "part": package.part,
        "pin": package.pin,
        "designation": package.designation,
        "set": set(&values),
        "standard": package.standard,
        "maker": package.maker,
        "mpn": package.mpn,
        "mass": used.mass,
        "supply": suppliers(lines),
        "licence": package.licence,
        "author": package.author,
    });
    if let Value::Object(said) = said { said } else { Map::new() }
}

/// Every use of a part in a model as JSON, with what is wrong with it, or why JSON cannot say it.
pub(crate) fn uses(prims: &[(Prim, std::sync::Arc<Used>)]) -> Value {
    let one = |(prim, used): &(Prim, std::sync::Arc<Used>)| {
        let bare = |reason: String| json!({ "name": prim.path().name(), "part": used.part, "reason": reason });
        let mut of = Use::of_prim(prim, used).map_or_else(bare, |one| one.json());
        of["path"] = json!(used.name);
        if !used.faults.is_empty() {
            of["faults"] = used.faults.iter().map(|fault| json!(fault.told)).collect::<Vec<_>>().into();
        }
        of
    };
    prims.iter().map(one).collect::<Vec<_>>().into()
}

/// The labels and values of a use by their names.
fn set(values: &[(String, PartValue<String>)]) -> Value {
    values.iter().map(|(name, one)| (name.clone(), value(one))).collect::<Map<_, _>>().into()
}

/// The lines of suppliers, an object for each.
fn suppliers(lines: &[(String, String)]) -> Value {
    let mut all = Map::new();
    for (line, value) in lines {
        let Some((supplier, field)) = part_supply(line.as_bytes()) else { continue };
        let supplier = String::from_utf8_lossy(supplier).into_owned();
        let value = match (field, value.parse::<i32>()) {
            (PartSupply::Pack, Ok(count)) => json!(count),
            _ => json!(value),
        };
        if let Some(of) = all.entry(supplier).or_insert_with(|| json!({})).as_object_mut() {
            of.insert(field.word().to_owned(), value);
        }
    }
    all.into()
}

fn value(value: &PartValue<String>) -> Value {
    match value {
        PartValue::Number(ticks) => numeral(*ticks),
        PartValue::Flag(flag) => json!(flag),
        PartValue::Text(text) => json!(text),
        PartValue::Nothing => Value::Null,
    }
}

fn given(value: &Value) -> PartValue<String> {
    match value {
        Value::Number(number) => number.as_f64().and_then(part_ticks).map_or(PartValue::Nothing, PartValue::Number),
        Value::Bool(flag) => PartValue::Flag(*flag),
        Value::String(text) => PartValue::Text(text.clone()),
        _ => PartValue::Nothing,
    }
}

/// `16`, and not `16.0`.
fn numeral(ticks: i64) -> Value {
    if ticks % TICKS == 0 { json!(ticks / TICKS) } else { json!(part_number(ticks)) }
}

/// The fields of an object inside another. None when it is not there.
fn object<'a>(of: &'a Value, field: &str) -> Result<Vec<(&'a String, &'a Value)>, String> {
    match &of[field] {
        Value::Null => Ok(Vec::new()),
        Value::Object(fields) => Ok(fields.iter().collect()),
        _ => Err(format!("{field} is not an object.")),
    }
}

/// Without the fields that hold nothing.
fn there(mut of: Value) -> Value {
    if let Some(fields) = of.as_object_mut() {
        fields.retain(|_, value| !value.is_null());
    }
    of
}

fn faults_text(name: &str, faults: &[PartFault<String>]) -> String {
    let all: Vec<_> = faults.iter().map(|fault| format!("{} {}", fault.kind.word(), fault.name)).collect();
    format!("{name}: {}", all.join("; "))
}

/// A value as USD writes it.
fn literal(value: &PartValue<String>) -> String {
    match value {
        PartValue::Number(ticks) => part_number(*ticks).to_string(),
        PartValue::Flag(flag) => flag.to_string(),
        PartValue::Text(text) => quoted(text),
        PartValue::Nothing => "None".to_owned(),
    }
}

/// What stands beside a value that follows others.
fn formula(formula: Option<&str>) -> String {
    let said = |formula: &str| format!(" (\n        customData = {{ dictionary tau = {{ string is = {} }} }}\n    )", quoted(formula));
    formula.map_or(String::new(), said)
}

/// A text as USD writes it.
fn quoted(text: &str) -> String {
    let mut out = String::from("\"");
    for letter in text.chars() {
        match letter {
            '"' | '\\' => out.extend(['\\', letter]),
            '\n' => out.push_str("\\n"),
            letter if letter.is_control() => out.push(' '),
            letter => out.push(letter),
        }
    }
    out.push('"');
    out
}
