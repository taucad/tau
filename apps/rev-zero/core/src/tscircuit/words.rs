//! tscircuit's words, from the tree that a script gave, into what it says.
//!
//! Every word and every property is one of three things: read, read without effect and told so, or refused by name and line. What
//! a word means follows tscircuit's own core at da6ca1e, and `core/examples/tscircuit.rs` holds the two against each other.
//!
//! Nothing here decides: what a word means is tscircuit's to say. Where Rev0 has a rule of its own, such as what a net is for, it is
//! in `protocol/circuit_script.rs`.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde_json::{Map, Value};

use super::land::{self, Land};
use super::said::{At, Board, Circuit, End, Kind, Net, Part, Pin, Place, Scope};
use super::select::{Tree, Wish};
use super::table::{has, is_word};
use super::units::{self, Dim};

/// Why a script is not read, and where.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Refusal {
    pub at: At,
    pub why: Why,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Why {
    /// No word of tscircuit.
    UnknownWord(String),
    /// A word of tscircuit that Rev0 has no meaning for yet.
    NotYet(String),
    UnknownProperty { word: String, property: String },
    /// A property that would change the circuit and is not read yet.
    NotYetProperty { word: String, property: String },
    Value { word: String, property: String, wanted: &'static str },
    /// A function or a class where a value belongs.
    NotData { word: String, property: String, found: String },
    Missing { word: String, property: &'static str },
    PinsUnknown { part: String, footprint: String },
    NoSuchPin { said: String },
    Selector { said: String },
    NameTwice { name: String },
    /// The pin that the script names by a number is another one in the library.
    OtherPin { part: String, number: u32, said: String, is: String },
    Loose { text: String },
    Root(usize),
    /// What a part cannot be without, or what it would be and cannot be worked out.
    Cannot(String),
}

impl fmt::Display for Why {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownWord(word) => write!(f, "<{word}> is no word of tscircuit"),
            Self::NotYet(word) => write!(f, "Rev0 cannot model <{word}> yet"),
            Self::UnknownProperty { word, property } => write!(f, "<{word}> has no property “{property}”"),
            Self::NotYetProperty { word, property } => write!(f, "Rev0 does not read “{property}” of <{word}> yet, and it would change the circuit"),
            Self::Value { word, property, wanted } => write!(f, "“{property}” of <{word}> has to be {wanted}"),
            Self::NotData { word, property, found } => write!(f, "“{property}” of <{word}> is {found} and no value"),
            Self::Missing { word, property } => write!(f, "<{word}> needs {property}"),
            Self::PinsUnknown { part, footprint } => write!(f, "The pins of {part} are not known. Give it pinLabels, since “{footprint}” is no footprint that Rev0 knows"),
            Self::NoSuchPin { said } => write!(f, "There is no pin “{said}”"),
            Self::Selector { said } => write!(f, "“{said}” is a way to select that Rev0 does not read. Write “.R1 > .pin1”, “R1.pin1” or “net.GND”"),
            Self::NameTwice { name } => write!(f, "Two parts are called {name}"),
            Self::OtherPin { part, number, said, is } => write!(f, "{part}: pin {number} is {is} in the library, and the script calls it {said}"),
            Self::Loose { text } => write!(f, "The text “{text}” stands between the words and means nothing there"),
            Self::Root(0) => f.write_str("The script gives no circuit. One <board> or <group> is wanted"),
            Self::Root(count) => write!(f, "The script gives {count} things. Put them into one <board> or <group>"),
            Self::Cannot(why) => f.write_str(why),
        }
    }
}

pub(super) type Made<T> = Result<T, Refusal>;

/// A part of the library, as far as a script needs to know it.
#[derive(Clone, Debug)]
pub(crate) struct Bought {
    /// Its file, as `electronics/sg90.usda`.
    pub file: String,
    pub model: String,
    pub pins: Vec<BoughtPin>,
    /// The minus of a source, as its place in `pins`.
    pub minus: Option<usize>,
}

#[derive(Clone, Debug)]
pub(crate) struct BoughtPin {
    /// Below the part's prim: `Pins/GP15`.
    pub path: String,
    pub name: String,
    pub number: Option<u32>,
    pub place: [f64; 3],
    pub is_ground: bool,
}

/// What is done with a word.
enum Use {
    /// It holds others, and is a circuit of its own or a part of one.
    Holds,
    Part(Kind),
    Trace,
    Net,
    Label,
    Footprint,
    /// The model file that a part looks like.
    Shape,
    /// It draws, and changes nothing here. What is in it counts.
    Unused,
    Text,
}

fn use_of(word: &str) -> Result<Use, Why> {
    if let Some(kind) = Kind::of(word) {
        return Ok(Use::Part(kind));
    }
    Ok(match word {
        "board" | "group" | "subcircuit" => Use::Holds,
        "trace" => Use::Trace,
        "net" => Use::Net,
        "netlabel" => Use::Label,
        "footprint" => Use::Footprint,
        "cadmodel" => Use::Shape,
        "#text" => Use::Text,
        // What is printed, and what only keeps a drawing clear.
        "silkscreentext" | "silkscreenpath" | "silkscreenline" | "silkscreenrect" | "silkscreencircle" | "silkscreengraphic"
        | "courtyardcircle" | "courtyardoutline" | "courtyardrect" | "fabricationnotetext" | "fabricationnotepath"
        | "fabricationnoterect" | "fabricationnotedimension" | "pcbnotetext" | "pcbnoteline" | "pcbnotepath" | "pcbnoterect"
        | "pcbnotedimension" | "coppertext" | "fiducial" => Use::Unused,
        // How the circuit is drawn. A sheet and a section hold parts.
        "schematictext" | "schematicline" | "schematicrect" | "schematicarc" | "schematiccircle" | "schematicpath" | "schematicbox"
        | "schematictable" | "schematicrow" | "schematiccell" | "schematicsection" | "schematicsheet" | "schematicgraphic" => Use::Unused,
        // Shapes that join nothing.
        "cadassembly" | "hole" | "cutout" | "keepout" | "solderpaste" | "tracehint" | "pcbsoldermaskopening" => Use::Unused,
        other if is_word(other) => return Err(Why::NotYet(other.to_owned())),
        other => return Err(Why::UnknownWord(other.to_owned())),
    })
}

/// Properties that change what is joined or what a part is, and that are not read yet.
fn changes(word: &str, property: &str) -> bool {
    match property {
        "symbol" | "circuitJson" | "exposeNets" | "exposedNets" | "spiceModel" | "standard" | "routes" | "partsEngine" | "simulationModel"
        | "interconnectType" | "mountedBoard" | "internalCircuit" | "bypassFor" | "bypassTo" => true,
        // A part that is left off the board is no part of what is built.
        "doNotPlace" => true,
        "connections" => matches!(word, "board" | "group" | "subcircuit"),
        _ => false,
    }
}

/// A word of the tree with its properties.
#[derive(Clone, Copy)]
pub(super) struct Record<'a> {
    pub word: &'a str,
    pub at: At,
    props: Option<&'a Map<String, Value>>,
    children: &'a [Value],
}

fn whole(value: &Value) -> Option<u32> {
    let number = value.as_f64()?;
    (number.fract() == 0.0 && (1.0..=f64::from(land::MOST)).contains(&number)).then_some(number as u32)
}

pub(super) fn number_of(said: &str) -> Option<u32> {
    said.strip_prefix("pin").unwrap_or(said).parse().ok().filter(|number| (1..=land::MOST).contains(number))
}

impl<'a> Record<'a> {
    fn of(value: &'a Value) -> Self {
        let at = value.get("at").and_then(|at| Some((at.get(0)?.as_u64()? as usize, at.get(1)?.as_u64()? as usize)));
        Self {
            word: value.get("word").and_then(Value::as_str).unwrap_or_default(),
            at,
            props: value.get("props").and_then(Value::as_object),
            children: value.get("children").and_then(Value::as_array).map_or(&[], Vec::as_slice),
        }
    }

    fn fail<T>(&self, why: Why) -> Made<T> {
        Err(Refusal { at: self.at, why })
    }

    fn wants<T>(&self, property: &str, wanted: &'static str) -> Made<T> {
        self.fail(Why::Value { word: self.word.to_owned(), property: property.to_owned(), wanted })
    }

    fn props(&self) -> impl Iterator<Item = (&'a String, &'a Value)> {
        self.props.into_iter().flatten().filter(|(_, value)| !value.is_null())
    }

    fn get(&self, name: &str) -> Option<&'a Value> {
        self.props?.get(name).filter(|value| !value.is_null())
    }

    fn text(&self, name: &str) -> Made<Option<String>> {
        match self.get(name) {
            None => Ok(None),
            Some(Value::String(text)) => Ok(Some(text.clone())),
            Some(Value::Number(number)) => Ok(Some(number.to_string())),
            Some(_) => self.wants(name, "a text"),
        }
    }

    fn is(&self, name: &str) -> bool {
        self.get(name) == Some(&Value::Bool(true))
    }

    /// One text, or a list of them.
    fn texts(&self, name: &str, value: &Value) -> Made<Vec<String>> {
        let one = |value: &Value| match value {
            Value::String(text) => Ok(text.clone()),
            Value::Number(number) => Ok(number.to_string()),
            _ => self.wants(name, "a text or a list of texts"),
        };
        match value {
            Value::Array(all) => all.iter().map(one).collect(),
            value => Ok(vec![one(value)?]),
        }
    }

    fn number(&self, name: &str, dim: Dim) -> Made<Option<f64>> {
        let read = match self.get(name) {
            None => return Ok(None),
            Some(Value::Number(number)) => number.as_f64(),
            Some(Value::String(text)) => units::read(text, dim),
            Some(_) => None,
        };
        read.map_or_else(|| self.wants(name, "a number, with its unit or without"), |number| Ok(Some(number)))
    }

    /// Millimetres, where the property has such a number and not a sum that tscircuit works out.
    fn millimetres(&self, name: &str) -> Option<f64> {
        self.number(name, Dim::Millimetre).ok().flatten()
    }
}

/// Where the things of a group are counted from, and which way it is turned.
#[derive(Clone, Copy)]
struct Frame {
    from: [f64; 2],
    turn: f64,
}

impl Frame {
    /// The place of something in the frame, and the frame that it makes for what is in it.
    fn within(self, [x, y]: [f64; 2], turn: f64) -> Self {
        let (sin, cos) = match self.turn.rem_euclid(360.0) {
            0.0 => (0.0, 1.0),
            90.0 => (1.0, 0.0),
            180.0 => (0.0, -1.0),
            270.0 => (-1.0, 0.0),
            other => other.to_radians().sin_cos(),
        };
        Self { from: [self.from[0] + cos * x - sin * y, self.from[1] + sin * x + cos * y], turn: self.turn + turn }
    }
}

/// Where a word stands: in which thing of the tree, in which circuit, and from where its place counts.
#[derive(Clone, Copy)]
struct In {
    parent: Option<usize>,
    scope: usize,
    frame: Frame,
}

pub(super) struct Reader<'a> {
    pub circuit: Circuit,
    pub tree: Tree,
    pub wishes: Vec<(usize, At, Wish)>,
    unnamed: BTreeMap<(usize, String), u32>,
    library: &'a dyn Fn() -> &'a [Bought],
}

/// What the script says. `library` is asked only for a part that has the number of a maker.
pub(super) fn read<'a>(tree: &Value, library: &'a dyn Fn() -> &'a [Bought]) -> Made<Circuit> {
    let all = tree.as_array().map_or(&[] as &[Value], Vec::as_slice);
    let [root] = all else { return Err(Refusal { at: None, why: Why::Root(all.len()) }) };
    let mut reader = Reader { circuit: Circuit::default(), tree: Tree::default(), wishes: Vec::new(), unnamed: BTreeMap::new(), library };
    reader.circuit.scopes.push(Scope::default());
    let record = Record::of(root);
    let middle = Frame { from: [0.0; 2], turn: 0.0 };
    match use_of(record.word) {
        Ok(Use::Holds) => reader.word(&record, In { parent: None, scope: 0, frame: middle })?,
        Ok(Use::Part(_)) => {
            // tscircuit puts a part that stands alone into a group of its own.
            let top = reader.tree.add("group", Vec::new(), None, 0);
            reader.tree.nodes[top].is_circuit = true;
            reader.word(&record, In { parent: Some(top), scope: 0, frame: middle })?;
        }
        Ok(_) => return record.fail(Why::Root(0)),
        Err(why) => return record.fail(why),
    }
    reader.join()?;
    Ok(reader.circuit)
}

impl<'a> Reader<'a> {
    fn unused(&mut self, word: &str, property: &str) {
        self.circuit.unused.entry(word.to_owned()).or_default().insert(property.to_owned());
    }

    /// Goes over the properties that are not among the `used`: each is noted as read without effect, or refused.
    fn others(&mut self, record: &Record<'_>, used: &[&str]) -> Made<()> {
        for (key, value) in record.props() {
            let (word, property) = (record.word.to_owned(), key.clone());
            if !has(&word, key) {
                return record.fail(Why::UnknownProperty { word, property });
            }
            if let Some(found) = value.get("$not").and_then(Value::as_str) {
                return record.fail(Why::NotData { word, property, found: found.to_owned() });
            }
            if used.contains(&key.as_str()) {
                continue;
            }
            if changes(&word, key) && *value != Value::Bool(false) {
                return record.fail(Why::NotYetProperty { word, property });
            }
            self.unused(&word, key);
        }
        Ok(())
    }

    fn word(&mut self, record: &Record<'_>, here: In) -> Made<()> {
        let what = match use_of(record.word) {
            Ok(what) => what,
            Err(why) => return record.fail(why),
        };
        match what {
            Use::Holds => self.holds(record, here)?,
            Use::Part(kind) => self.part(record, kind, here)?,
            Use::Trace => {
                self.others(record, &["from", "to", "path"])?;
                let ends = match (record.get("from"), record.get("to"), record.get("path")) {
                    (Some(from), Some(to), _) => [record.texts("from", from)?, record.texts("to", to)?].concat(),
                    (_, _, Some(path)) => record.texts("path", path)?,
                    _ => return record.fail(Why::Missing { word: "trace".to_owned(), property: "from and to, or path" }),
                };
                self.wish(record, here.scope, None, ends)?;
            }
            Use::Net => {
                self.others(record, &["name", "connectsTo", "isGroundNet", "isPowerNet"])?;
                let Some(name) = record.text("name")? else { return record.fail(Why::Missing { word: "net".to_owned(), property: "a name" }) };
                let net = self.net(&name, here.scope);
                let role = match (record.is("isGroundNet"), record.is("isPowerNet")) {
                    (true, true) => return record.fail(Why::Cannot(format!("The net {name} cannot be both ground and power"))),
                    (true, false) => Some("ground"),
                    (false, true) => Some("power"),
                    (false, false) => None,
                };
                self.circuit.nets[net].role = role.or(self.circuit.nets[net].role);
                if let Some(to) = record.get("connectsTo") {
                    for one in record.texts("connectsTo", to)? {
                        self.wish(record, here.scope, Some(End::Net(net)), vec![one])?;
                    }
                }
            }
            Use::Label => {
                self.others(record, &["net", "connection", "connectsTo"])?;
                let Some(name) = record.text("net")? else { return record.fail(Why::Missing { word: "netlabel".to_owned(), property: "a net" }) };
                let net = self.net(&name, here.scope);
                if let Some(to) = record.get("connectsTo").or_else(|| record.get("connection")) {
                    for one in record.texts("connectsTo", to)? {
                        self.wish(record, here.scope, Some(End::Net(net)), vec![one])?;
                    }
                }
            }
            Use::Unused => {
                self.circuit.unused.entry(record.word.to_owned()).or_default();
                // A text in it is drawn with it.
                for child in record.children.iter().map(Record::of).filter(|child| child.word != "#text") {
                    self.word(&child, here)?;
                }
            }
            Use::Text => {
                let text = record.text("text")?.unwrap_or_default();
                if !text.trim().is_empty() {
                    return record.fail(Why::Loose { text: text.trim().to_owned() });
                }
            }
            Use::Footprint | Use::Shape => return record.fail(Why::Cannot(format!("<{}> belongs into a part", record.word))),
        }
        Ok(())
    }

    fn holds(&mut self, record: &Record<'_>, here: In) -> Made<()> {
        let is_board = record.word == "board";
        if is_board && here.parent.is_some() {
            return record.fail(Why::NotYet("board> inside another <board".to_owned()));
        }
        let edge: &[&str] = if is_board { &["width", "height", "outline", "thickness"] } else { &[] };
        self.others(record, &[&["name", "subcircuit", "pcbX", "pcbY", "pcbRotation"], edge].concat())?;
        // A group round everything is a circuit too.
        let is_circuit = is_board || record.word == "subcircuit" || record.is("subcircuit") || here.parent.is_none();
        let name = record.text("name")?;
        let scope = if is_circuit && here.parent.is_some() {
            let name = name.clone().unwrap_or_else(|| self.next(here.scope, "subcircuit"));
            self.circuit.scopes.push(Scope { parent: Some(here.scope), name });
            self.circuit.scopes.len() - 1
        } else {
            here.scope
        };
        if is_board {
            self.circuit.board = Some(board(record)?);
        }
        // A board is where it is, and what is in it counts from its middle.
        let frame = if is_board {
            here.frame
        } else {
            let place = [record.millimetres("pcbX").unwrap_or(0.0), record.millimetres("pcbY").unwrap_or(0.0)];
            here.frame.within(place, turn(record)?)
        };
        let node = self.tree.add(record.word, name.into_iter().collect(), here.parent, scope);
        self.tree.nodes[node].is_circuit = is_circuit;
        for child in record.children {
            self.word(&Record::of(child), In { parent: Some(node), scope, frame })?;
        }
        Ok(())
    }

    fn next(&mut self, scope: usize, word: &str) -> String {
        let count = self.unnamed.entry((scope, word.to_owned())).or_insert(0);
        *count += 1;
        format!("unnamed_{word}{count}")
    }

    fn net(&mut self, name: &str, scope: usize) -> usize {
        if let Some(at) = self.circuit.nets.iter().position(|net| net.scope == scope && net.name == name) {
            return at;
        }
        self.circuit.nets.push(Net { scope, name: name.to_owned(), role: None });
        let at = self.circuit.nets.len() - 1;
        let holder = self.tree.nodes.iter().position(|node| node.is_circuit && node.scope == scope);
        let node = self.tree.add("net", vec![name.to_owned()], holder, scope);
        self.tree.nodes[node].end = Some(End::Net(at));
        at
    }

    /// Notes what a word joins. Which pins are meant is asked when all parts are known.
    fn wish(&mut self, record: &Record<'_>, scope: usize, from: Option<End>, ends: Vec<String>) -> Made<()> {
        for end in &ends {
            if let Some(name) = end.strip_prefix("net.") {
                let is_good = name.starts_with(|c: char| !c.is_ascii_digit()) && name.chars().all(|c| c.is_alphanumeric() || c == '_');
                if !is_good {
                    return record.fail(Why::Selector { said: end.clone() });
                }
                self.net(name, scope);
            }
        }
        self.wishes.push((scope, record.at, Wish { from, ends }));
        Ok(())
    }

    fn part(&mut self, record: &Record<'_>, kind: Kind, here: In) -> Made<()> {
        let (numbers, needed) = numbers(kind);
        let words = words(kind);
        let mut used: Vec<&str> = numbers.iter().map(|(name, _)| *name).chain(words.iter().copied()).collect();
        used.extend([
            "name", "connections", "footprint", "pinLabels", "manufacturerPartNumber", "mpn", "internallyConnectedPins", "noConnect", "pinAttributes", "pcbX", "pcbY",
            "pcbRotation", "layer", "externallyConnectedPins", "schPinArrangement", "schPortArrangement", "pullupFor", "pullupTo", "pulldownFor", "pulldownTo",
            "decouplingFor", "decouplingTo", "pinCount", "pinVariant", "bridged", "bridgedPins", "tolerance",
        ]);
        self.others(record, &used)?;

        let name = match record.text("name")? {
            Some(name) => name,
            None => self.next(here.scope, record.word),
        };
        if self.circuit.parts.iter().any(|part| part.scope == here.scope && part.name == name) {
            return record.fail(Why::NameTwice { name });
        }
        let tolerance = match record.get("tolerance") {
            None => None,
            Some(value) => {
                let share = value.as_f64().filter(|share| (0.0..1.0).contains(share)).or_else(|| units::share(value.as_str()?));
                match share {
                    Some(share) => Some(share),
                    None => return record.wants("tolerance", "a share below all of it, such as “5%”"),
                }
            }
        };
        let mut made = Part {
            at: record.at,
            scope: here.scope,
            name: name.clone(),
            kind,
            model: record.text("manufacturerPartNumber")?.or(record.text("mpn")?).unwrap_or_default(),
            library: None,
            words: BTreeMap::new(),
            numbers: BTreeMap::new(),
            tolerance,
            pins: Vec::new(),
            inside: Vec::new(),
            place: self.place(record, here.frame)?,
            land: None,
            shape: None,
        };
        for (key, dim) in numbers {
            if let Some(number) = record.number(key, *dim)? {
                made.numbers.insert(key, number);
            } else if needed == Some(*key) {
                return record.fail(Why::Missing { word: record.word.to_owned(), property: key });
            }
        }
        for key in words {
            match record.get(key) {
                None | Some(Value::Bool(false)) => {}
                Some(Value::Bool(true)) => {
                    made.words.insert(key, "yes".to_owned());
                }
                Some(_) => {
                    made.words.insert(key, record.text(key)?.unwrap_or_default());
                }
            }
        }
        if kind == Kind::Switch {
            made.words.insert("type", switch(record)?);
        }

        self.pins(record, &mut made)?;
        self.bought(record, &mut made)?;
        for (name, role) in roles(record)? {
            match made.pins.iter().position(|pin| pin.is_called(&name)) {
                Some(pin) => made.pins[pin].role = Some(role),
                None => return record.fail(Why::NoSuchPin { said: format!("{}.{name}", made.name) }),
            }
        }
        for said in record.get("pinAttributes").and_then(Value::as_object).into_iter().flat_map(|all| all.values().filter_map(Value::as_object)) {
            for name in said.keys().filter(|name| !ROLES.contains(&name.as_str())) {
                self.unused(record.word, &format!("pinAttributes.{name}"));
            }
        }
        self.joined_inside(record, &mut made)?;

        let at = self.circuit.parts.len();
        let node = self.tree.add(record.word, vec![name.clone()], here.parent, here.scope);
        for (pin, of) in made.pins.iter().enumerate() {
            let mut names = of.names.clone();
            if let Some(number) = of.number {
                names.extend([format!("pin{number}"), number.to_string()]);
            }
            let port = self.tree.add("port", names, Some(node), here.scope);
            self.tree.nodes[port].end = Some(End::Pin(at, pin));
        }
        self.joined_by(record, &made, at, here.scope)?;
        self.circuit.parts.push(made);
        for child in record.children {
            self.in_part(&Record::of(child), record, at, In { parent: Some(node), ..here })?;
        }
        Ok(())
    }

    /// The ways of joining that a part itself has.
    fn joined_by(&mut self, record: &Record<'_>, made: &Part, at: usize, scope: usize) -> Made<()> {
        let find = |said: &str| match made.pins.iter().position(|pin| pin.is_called(said)) {
            Some(pin) => Ok(End::Pin(at, pin)),
            None => record.fail(Why::NoSuchPin { said: format!("{}.{said}", made.name) }),
        };
        match record.get("connections") {
            None => {}
            Some(Value::Object(all)) => {
                for (key, to) in all.iter().filter(|(_, to)| !to.is_null()) {
                    let pin = find(key)?;
                    for target in record.texts("connections", to)? {
                        self.wish(record, scope, Some(pin), vec![target])?;
                    }
                }
            }
            Some(_) => return record.wants("connections", "a map from pins to what each is joined with"),
        }
        for (first, second) in [("pullupFor", "pullupTo"), ("pulldownFor", "pulldownTo"), ("decouplingFor", "decouplingTo")] {
            match (record.text(first)?, record.text(second)?) {
                (Some(one), Some(other)) => {
                    self.wish(record, scope, Some(End::Pin(at, 0)), vec![one])?;
                    self.wish(record, scope, Some(End::Pin(at, 1)), vec![other])?;
                }
                (None, None) => {}
                (Some(_), None) => self.unused(record.word, first),
                (None, Some(_)) => self.unused(record.word, second),
            }
        }
        match record.get("externallyConnectedPins") {
            None => {}
            Some(Value::Array(sets)) => {
                for set in sets {
                    let ends = record.texts("externallyConnectedPins", set)?.iter().map(|said| find(said)).collect::<Made<_>>()?;
                    self.circuit.joins.push(ends);
                }
            }
            Some(_) => return record.wants("externallyConnectedPins", "a list of lists of pins"),
        }
        Ok(())
    }

    /// What the part joins inside itself.
    fn joined_inside(&mut self, record: &Record<'_>, made: &mut Part) -> Made<()> {
        let all: BTreeSet<usize> = (0..made.pins.len()).collect();
        for property in ["internallyConnectedPins", "bridgedPins"] {
            let sets = match record.get(property) {
                None => continue,
                Some(Value::Array(sets)) => sets,
                Some(_) => return record.wants(property, "a list of lists of pins"),
            };
            for set in sets {
                let mut inside = BTreeSet::new();
                for said in record.texts(property, set)? {
                    match made.pins.iter().position(|pin| pin.is_called(&said)) {
                        Some(pin) => inside.insert(pin),
                        None => return record.fail(Why::NoSuchPin { said: format!("{}.{said}", made.name) }),
                    };
                }
                made.inside.push(inside);
            }
        }
        if record.is("bridged") {
            made.inside.push(all);
        } else if let Some(Value::String(text)) = record.get("footprint")
            && let Some(digits) = text.split('_').find_map(|piece| piece.strip_prefix("bridged"))
        {
            let named = digits.chars().filter_map(|digit| digit.to_digit(10));
            made.inside.push(named.filter_map(|number| made.pins.iter().position(|pin| pin.number == Some(number))).collect());
        }
        Ok(())
    }

    fn in_part(&mut self, child: &Record<'_>, of: &Record<'_>, at: usize, here: In) -> Made<()> {
        match use_of(child.word) {
            // Its pads were read with the pins.
            Ok(Use::Footprint) => Ok(()),
            Ok(Use::Unused) => {
                self.circuit.unused.entry(child.word.to_owned()).or_default();
                Ok(())
            }
            Ok(Use::Shape) => {
                self.others(child, &["modelUrl"])?;
                let file = child.text("modelUrl")?.filter(|file| file.starts_with("./") || file.starts_with("../"));
                if file.is_none() {
                    self.unused(child.word, "modelUrl");
                }
                self.circuit.parts[at].shape = file;
                Ok(())
            }
            Ok(Use::Trace | Use::Net | Use::Label | Use::Text) => self.word(child, here),
            Ok(Use::Holds | Use::Part(_)) => child.fail(Why::NotYet(format!("{}> inside <{}", child.word, of.word))),
            Err(why) => child.fail(why),
        }
    }

    /// Where the part is. Nothing when the script does not say, or says it in a way that tscircuit works out.
    fn place(&mut self, record: &Record<'_>, frame: Frame) -> Made<Option<Place>> {
        let is_below = match record.text("layer")?.as_deref() {
            None | Some("top") => false,
            Some("bottom") => true,
            Some(_) => return record.wants("layer", "“top” or “bottom”"),
        };
        let turn = turn(record)?;
        let place = [record.millimetres("pcbX"), record.millimetres("pcbY")];
        for (name, place) in ["pcbX", "pcbY"].into_iter().zip(place) {
            if place.is_none() && record.get(name).is_some() {
                self.unused(record.word, name);
            }
        }
        // One of the two is enough, as in tscircuit, and the other is in the middle.
        let [x, y] = match place {
            [None, None] => return Ok(None),
            [x, y] => [x.unwrap_or(0.0), y.unwrap_or(0.0)],
        };
        let Frame { from: [x, y], turn } = frame.within([x, y], turn);
        Ok(Some(Place { x, y, turn, is_below }))
    }

    /// A part with the number of a maker that the library has is that part, with all of its pins.
    fn bought(&mut self, record: &Record<'_>, made: &mut Part) -> Made<()> {
        if made.model.is_empty() || !matches!(made.kind, Kind::Chip | Kind::Connector) {
            return Ok(());
        }
        let library: &[Bought] = (self.library)();
        let Some(bought) = library.iter().find(|one| one.model == made.model) else { return Ok(()) };
        let mut pins: Vec<Pin> = Vec::new();
        for pin in &bought.pins {
            let own = pin.path.rsplit('/').next().unwrap_or_default().to_owned();
            let names = if own == pin.name { vec![own] } else { vec![own, pin.name.clone()] };
            pins.push(Pin { number: pin.number, names, is_named: true, place: Some([pin.place[0], pin.place[1]]), role: None, path: Some(pin.path.clone()) });
        }
        let has_numbers = pins.iter().any(|pin| pin.number.is_some());
        for said in &made.pins {
            let Some(number) = said.number else { continue };
            let named = |pins: &[Pin], name: &String| pins.iter().position(|pin| pin.names.contains(name));
            let place = if has_numbers { pins.iter().position(|pin| pin.number == Some(number)) } else { said.names.iter().find_map(|name| named(&pins, name)) };
            let Some(place) = place else {
                return record.fail(Why::NoSuchPin { said: format!("{}.pin{number}", made.name) });
            };
            for name in &said.names {
                match named(&pins, name) {
                    Some(other) if other != place => {
                        return record.fail(Why::OtherPin { part: made.name.clone(), number, said: name.clone(), is: pins[place].names[0].clone() });
                    }
                    Some(_) => {}
                    None => pins[place].names.push(name.clone()),
                }
            }
            if !has_numbers {
                pins[place].names.push(format!("pin{number}"));
            }
        }
        made.pins = pins;
        made.library = Some(bought.file.clone());
        Ok(())
    }

    /// The pins of a part: from its labels, its kind, its count and its footprint.
    fn pins(&mut self, record: &Record<'_>, made: &mut Part) -> Made<()> {
        let kind = made.kind;
        let mut pins: Vec<Pin> = Vec::new();
        let mut add = |number: u32, names: Vec<String>, is_named: bool| {
            let is_named = is_named && !names.is_empty();
            match pins.iter_mut().find(|pin| pin.number == Some(number)) {
                Some(pin) => pin.names.extend(names),
                None => pins.push(Pin { number: Some(number), names, is_named, ..Pin::default() }),
            }
        };
        let (mut is_labelled, mut labels) = (false, BTreeSet::new());
        let label = |value: &Value| {
            let names = record.texts("pinLabels", value)?;
            // As tscircuit takes them. Others cannot be selected.
            let is_good = |name: &String| !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
            if names.iter().all(is_good) { Ok(names) } else { record.wants("pinLabels", "names of letters, digits and “_”") }
        };
        match record.get("pinLabels") {
            None => {}
            Some(Value::Array(all)) => {
                is_labelled = true;
                for (number, value) in (1..=land::MOST).zip(all) {
                    let names = label(value)?;
                    labels.extend(names.iter().cloned());
                    add(number, names, true);
                }
            }
            Some(Value::Object(all)) => {
                for (key, value) in all {
                    is_labelled = true;
                    if value.is_null() {
                        continue;
                    }
                    let Some(number) = number_of(key) else { return record.wants("pinLabels", "a map from pin1, pin2 and so on") };
                    let names = label(value)?;
                    labels.extend(names.iter().cloned());
                    add(number, names, true);
                }
            }
            Some(_) => return record.wants("pinLabels", "a map or a list"),
        }
        let known = |pins: &[u32], number: u32| pins.contains(&number);
        let mut numbers: Vec<u32> = match record.get("pinLabels") {
            Some(Value::Array(all)) => (1..=all.len() as u32).collect(),
            Some(Value::Object(all)) => all.iter().filter(|(_, value)| !value.is_null()).filter_map(|(key, _)| number_of(key)).collect(),
            _ => Vec::new(),
        };
        for (number, names) in usual(kind, record)? {
            let names = if known(&numbers, number) { Vec::new() } else { names.iter().map(|name| (*name).to_owned()).collect() };
            labels.extend(names.iter().cloned());
            add(number, names, false);
            numbers.push(number);
        }
        if let Some(value) = record.get("pinCount") {
            let Some(count) = whole(value) else { return record.wants("pinCount", "a count of pins") };
            for number in 1..=count {
                add(number, Vec::new(), false);
                numbers.push(number);
            }
        }
        // A property for drawing that changes the pins: where a chip says how its pins are arranged, tscircuit gives it the pins that
        // are named there or in its labels, and drops the other pads of its footprint.
        let mut is_arranged = false;
        if let Some(Value::Object(sides)) = record.get("schPinArrangement").or_else(|| record.get("schPortArrangement")) {
            // It may give only how many pins a side has. Then they are the first so many, and those of the footprint too.
            let sizes: Vec<u32> = sides.iter().filter(|(key, _)| key.ends_with("Size") || key.ends_with("PinCount")).filter_map(|(_, size)| whole(size)).collect();
            is_arranged = sizes.is_empty();
            if !is_arranged && !is_labelled {
                for number in 1..=sizes.iter().sum::<u32>().min(land::MOST) {
                    add(number, Vec::new(), false);
                    numbers.push(number);
                }
            }
            for side in sides.values() {
                // A side is a list of pins, or has one.
                let list = side.as_array().or_else(|| side.get("pins")?.as_array());
                for pin in list.into_iter().flatten() {
                    let number = whole(pin).or_else(|| number_of(pin.as_str()?));
                    match number {
                        Some(number) => {
                            add(number, Vec::new(), false);
                            numbers.push(number);
                        }
                        None if pin.as_str().is_some_and(|name| labels.contains(name)) => {}
                        None => return record.wants("schPinArrangement", "numbers and labels of pins"),
                    }
                }
            }
        }
        self.footprint(record, made, &mut pins, is_arranged, is_labelled)?;
        if record.word == "solderjumper" && pins.is_empty() {
            pins.extend([1, 2].map(|number| Pin { number: Some(number), ..Pin::default() }));
        }
        pins.sort_by_key(|pin| pin.number);
        if let Some(land) = made.land {
            for pin in pins.iter_mut().filter(|pin| pin.place.is_none()) {
                pin.place = pin.number.filter(|number| *number <= land.pads).map(|number| land::place(land, number));
            }
        }
        made.pins = pins;
        Ok(())
    }

    fn footprint(&mut self, record: &Record<'_>, made: &mut Part, pins: &mut Vec<Pin>, is_arranged: bool, is_labelled: bool) -> Made<()> {
        let add = |pins: &mut Vec<Pin>, number: u32, names: Vec<String>, place: Option<[f64; 2]>| match pins.iter_mut().find(|pin| pin.number == Some(number)) {
            Some(pin) => {
                pin.names.extend(names);
                // A pin with two pads is one pin, and is where its first pad is.
                pin.place = pin.place.or(place);
            }
            None => pins.push(Pin { number: Some(number), names, place, ..Pin::default() }),
        };
        // A footprint that is drawn: each pad says which pin it is.
        let drawn = record.children.iter().filter(|child| Record::of(child).word == "footprint").chain(record.get("footprint").and_then(|it| it.get("$element")));
        for pad in drawn.flat_map(|it| Record::of(it).children) {
            let pad = Record::of(pad);
            let Some(hints) = pad.get("portHints") else { continue };
            let hints = pad.texts("portHints", hints)?;
            let place = pad.millimetres("pcbX").zip(pad.millimetres("pcbY")).map(|(x, y)| [x, y]);
            let named = pins.iter_mut().find(|pin| pin.names.iter().any(|name| hints.contains(name)));
            match (hints.iter().find_map(|hint| number_of(hint)), named) {
                (Some(number), _) => add(pins, number, hints.into_iter().filter(|hint| number_of(hint).is_none()).collect(), place),
                (None, Some(pin)) => pin.place = pin.place.or(place),
                (None, None) => return pad.wants("portHints", "a list with the number of a pin"),
            }
        }
        match record.get("footprint") {
            None => {}
            Some(Value::String(text)) => {
                made.land = land::of(text);
                // A header has the pins that it counts, whatever it stands on.
                if matches!(made.kind, Kind::Header | Kind::TestPoint) {
                    return Ok(());
                }
                match made.land {
                    Some(Land { pads, .. }) => {
                        for number in 1..=pads {
                            if (!is_arranged && !(made.kind == Kind::Jumper && is_labelled)) || pins.is_empty() {
                                add(pins, number, Vec::new(), None);
                            }
                        }
                    }
                    None if pins.is_empty() => return record.fail(Why::PinsUnknown { part: made.name.clone(), footprint: text.clone() }),
                    None => self.unused(record.word, &format!("footprint “{text}”, which Rev0 does not know")),
                }
            }
            Some(it) if it.get("$element").is_some() => {}
            Some(_) => return record.wants("footprint", "a text or a <footprint>"),
        }
        Ok(())
    }
}

fn turn(record: &Record<'_>) -> Made<f64> {
    match record.get("pcbRotation") {
        None => Ok(0.0),
        Some(value) => {
            let text = value.as_str().map(|text| text.trim().trim_end_matches("deg").trim());
            let turn = value.as_f64().or_else(|| text?.parse().ok()).filter(|turn| turn.is_finite());
            turn.map_or_else(|| record.wants("pcbRotation", "an angle in degrees"), Ok)
        }
    }
}

fn board(record: &Record<'_>) -> Made<Board> {
    let size = |name: &str| match record.number(name, Dim::Millimetre)? {
        Some(size) if size <= 0.0 => record.wants(name, "more than nothing"),
        size => Ok(size),
    };
    let thick = size("thickness")?.unwrap_or(1.4);
    let edge = match record.get("outline") {
        Some(Value::Array(points)) => {
            let number = |value: Option<&Value>| value.and_then(|it| it.as_f64().or_else(|| units::read(it.as_str()?, Dim::Millimetre)));
            let points: Option<Vec<[f64; 2]>> = points.iter().map(|point| Some([number(point.get("x"))?, number(point.get("y"))?])).collect();
            match points.filter(|points| points.len() >= 3) {
                Some(points) => Some(points),
                None => return record.wants("outline", "a list of at least three points {x, y}"),
            }
        }
        Some(_) => return record.wants("outline", "a list of points {x, y}"),
        None => size("width")?.zip(size("height")?).map(|(wide, high)| {
            let (x, y) = (wide / 2.0, high / 2.0);
            vec![[-x, -y], [x, -y], [x, y], [-x, y]]
        }),
    };
    Ok(Board { edge, thick })
}

/// The numbers that a kind of part has here, and the one that it cannot be without.
fn numbers(kind: Kind) -> (&'static [(&'static str, Dim)], Option<&'static str>) {
    match kind {
        Kind::Resistor => (&[("resistance", Dim::Ohm)], Some("resistance")),
        Kind::Capacitor => (&[("capacitance", Dim::Farad), ("maxVoltageRating", Dim::Volt)], Some("capacitance")),
        Kind::Inductor => (&[("inductance", Dim::Henry), ("maxCurrentRating", Dim::Ampere)], Some("inductance")),
        Kind::Potentiometer => (&[("maxResistance", Dim::Ohm)], Some("maxResistance")),
        Kind::Crystal => (&[("frequency", Dim::Hertz), ("loadCapacitance", Dim::Farad)], Some("frequency")),
        Kind::Fuse => (&[("currentRating", Dim::Ampere), ("voltageRating", Dim::Volt)], Some("currentRating")),
        Kind::Source => (&[("voltage", Dim::Volt), ("frequency", Dim::Hertz), ("peakToPeakVoltage", Dim::Volt)], None),
        Kind::Battery => (&[("voltage", Dim::Volt), ("capacity", Dim::Coulomb)], None),
        Kind::Diode | Kind::Led | Kind::Button | Kind::Switch | Kind::Transistor | Kind::Mosfet | Kind::Chip | Kind::Header | Kind::Jumper | Kind::Connector
        | Kind::TestPoint => (&[], None),
    }
}

/// The words that are part of what a part is.
fn words(kind: Kind) -> &'static [&'static str] {
    match kind {
        Kind::Transistor => &["type"],
        Kind::Mosfet => &["channelType", "mosfetMode"],
        Kind::Diode => &["schottky", "zener", "avalanche", "photo", "tvs", "standard", "variant"],
        Kind::Led => &["color"],
        Kind::Capacitor => &["polarized"],
        Kind::Switch => &["type", "spst", "spdt", "dpst", "dpdt", "isNormallyClosed"],
        Kind::Source => &["waveShape"],
        Kind::Resistor | Kind::Inductor | Kind::Potentiometer | Kind::Crystal | Kind::Fuse | Kind::Battery | Kind::Button | Kind::Chip | Kind::Header | Kind::Jumper
        | Kind::Connector | Kind::TestPoint => &[],
    }
}

fn switch(record: &Record<'_>) -> Made<String> {
    for kind in ["dpdt", "spst", "spdt", "dpst"] {
        if record.is(kind) {
            return Ok(kind.to_owned());
        }
    }
    Ok(record.text("type")?.unwrap_or_else(|| "spst".to_owned()))
}

/// The pins that a kind of part has by itself, and what they are called.
fn usual(kind: Kind, record: &Record<'_>) -> Made<Vec<(u32, &'static [&'static str])>> {
    const NONE: &[&str] = &[];
    let two: [(u32, &'static [&'static str]); 2] = [(1, &["anode", "pos", "left"]), (2, &["cathode", "neg", "right"])];
    let bare = |count: u32| (1..=count).map(|number| (number, NONE)).collect::<Vec<_>>();
    let variant = record.text("pinVariant")?;
    Ok(match kind {
        Kind::Resistor | Kind::Inductor | Kind::Battery => two.to_vec(),
        Kind::Diode | Kind::Led | Kind::Capacitor => {
            let text = record.get("footprint").and_then(Value::as_str).unwrap_or_default();
            if land::plus_pin(kind == Kind::Capacitor, text) == 2 {
                vec![(2, &["anode", "pos", "right"]), (1, &["cathode", "neg", "left"])]
            } else {
                two.to_vec()
            }
        }
        Kind::Crystal if variant.as_deref() == Some("four_pin") => vec![(1, &["left1", "X1"]), (2, &["top1", "gnd1"]), (3, &["right1", "X2"]), (4, &["bottom1", "gnd2"])],
        Kind::Crystal => vec![(1, &["pos", "left", "X1"]), (2, &["neg", "right", "X2"])],
        Kind::Fuse => vec![(1, &["left"]), (2, &["right"])],
        Kind::Source => vec![(1, &["terminal1"]), (2, &["terminal2"])],
        Kind::Transistor => vec![(1, &["collector", "c"]), (2, &["base", "b"]), (3, &["emitter", "e"])],
        Kind::Mosfet => vec![(1, &["drain"]), (2, &["source"]), (3, &["gate"])],
        Kind::Potentiometer => bare(if variant.as_deref() == Some("three_pin") { 3 } else { 2 }),
        Kind::Switch => bare(match switch(record)?.as_str() {
            "spdt" => 3,
            "dpst" => 4,
            "dpdt" => 6,
            _ => 2,
        }),
        Kind::Button => bare(2),
        Kind::TestPoint => bare(1),
        Kind::Chip | Kind::Header | Kind::Jumper | Kind::Connector => Vec::new(),
    })
}

/// The attributes of a pin that [`roles`] reads.
const ROLES: [&str; 10] = [
    "doNotConnect", "requiresGround", "providesGround", "providesPower", "requiresPower", "isUsingOpenDrain", "isBidirectional", "isGpio", "isInput", "isOutput",
];

/// What a part says of its pins, in the words of circuits. Every other attribute of a pin is told as not used.
fn roles(record: &Record<'_>) -> Made<Vec<(String, &'static str)>> {
    let mut found = Vec::new();
    match record.get("pinAttributes") {
        None => {}
        Some(Value::Object(all)) => {
            for (pin, said) in all.iter().filter(|(_, said)| !said.is_null()) {
                let Some(said) = said.as_object() else { return record.wants("pinAttributes", "a map from pins to what each does") };
                let is = |name: &str| said.get(name) == Some(&Value::Bool(true));
                let role = if is("doNotConnect") {
                    "no_connect"
                } else if is("requiresGround") || is("providesGround") {
                    "ground"
                } else if is("providesPower") {
                    "power_out"
                } else if is("requiresPower") {
                    "power_in"
                } else if is("isUsingOpenDrain") {
                    "open_drain"
                } else if is("isBidirectional") || is("isGpio") {
                    "bidirectional"
                } else if is("isInput") {
                    "input"
                } else if is("isOutput") {
                    "output"
                } else {
                    continue;
                };
                found.push((pin.clone(), role));
            }
        }
        Some(_) => return record.wants("pinAttributes", "a map from pins to what each does"),
    }
    if let Some(value) = record.get("noConnect") {
        found.extend(record.texts("noConnect", value)?.into_iter().map(|pin| (pin, "no_connect")));
    }
    Ok(found)
}
