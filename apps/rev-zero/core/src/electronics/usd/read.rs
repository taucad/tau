//! Reads the circuits of a stage.
//!
//! What a prim says is collected once, by its names. The reader takes each value out of there, so what is left at the end is what
//! has no effect, and that list cannot fall behind when the reader learns something new.
//!
//! Nothing here decides: `rules.rs` says what a circuit has to be, and this asks it and gives the refusal its prim.

use std::collections::{BTreeMap, HashMap};

use openusd::sdf::Path;
use openusd::usd::{Object as _, Prim, PrimPredicate, Stage};
use openusd::vt::Value;
use openusd_schemas::geom::{self, XformCache};

use super::rules::{self, Opens};
use super::prim_name;
use super::{From, Newer, Reading, Refused, Scripted, Seats, Turns, Why, Written};
use crate::electronics::circuit::{
    Actuator, By, Channel, ChannelKind, Circuit, Functions, Join, Kind, Net, Number, Part, Pin, Pull, Regulator, Role, Source, Way,
};
use crate::electronics::model::{Board, Model, SourceOfNumber};
use crate::electronics::names::{self, Form, Name, SCHEMAS};
use crate::electronics::program::{self, Program, Said};
use crate::matrix::Matrix;
use crate::usd;
use crate::world::{Told, Unread, names as physics};

type Read<T> = Result<T, Refused>;

/// What the file says under one name.
enum Word {
    Is(Value),
    To(Vec<Path>),
}

/// What one prim says of a circuit.
struct Spoken {
    path: Path,
    schemas: Vec<String>,
    words: BTreeMap<String, Word>,
    /// The `tau` of each value of a program.
    values: BTreeMap<String, HashMap<String, Value>>,
    /// Where each of its numbers is from, by its name.
    sources: BTreeMap<String, (String, bool)>,
    place: [f64; 3],
}

impl Spoken {
    fn is(&self, schema: &str) -> bool {
        self.schemas.iter().any(|name| name == schema)
    }

    fn refuse(&self, why: Why) -> Refused {
        Refused::new(&self.path, why)
    }

    fn value<T>(&mut self, name: &'static str, what: &'static str, take: impl Fn(&Value) -> Option<T>) -> Read<Option<T>> {
        match self.words.remove(name) {
            None => Ok(None),
            Some(Word::Is(value)) => take(&value).map(Some).ok_or_else(|| self.refuse(Why::NotA { name: name.to_owned(), what })),
            Some(Word::To(_)) => Err(self.refuse(Why::NotA { name: name.to_owned(), what })),
        }
    }

    fn number(&mut self, name: &'static str) -> Read<Option<f64>> {
        self.value(name, "a number", number)
    }

    fn whole(&mut self, name: &'static str) -> Read<Option<i32>> {
        self.value(name, "a whole number", |value| if let Value::Int(value) = value { Some(*value) } else { None })
    }

    fn flag(&mut self, name: &'static str, otherwise: bool) -> Read<bool> {
        Ok(self.value(name, "true or false", |value| if let Value::Bool(value) = value { Some(*value) } else { None })?.unwrap_or(otherwise))
    }

    fn text(&mut self, name: &'static str) -> Read<Option<String>> {
        self.value(name, "a text", text)
    }

    /// One of the words of a list.
    fn word<T: Copy, const N: usize>(&mut self, name: &'static str, list: &'static [(&'static str, T); N]) -> Read<Option<T>> {
        let Some(word) = self.text(name)? else { return Ok(None) };
        match list.iter().find(|(known, _)| *known == word) {
            Some((_, is)) => Ok(Some(*is)),
            None => Err(self.refuse(Why::NoWord { name, word, takes: takes(name) })),
        }
    }

    fn targets(&mut self, name: &'static str) -> Read<Vec<Path>> {
        match self.words.remove(name) {
            None => Ok(Vec::new()),
            Some(Word::To(targets)) => Ok(targets),
            Some(Word::Is(_)) => Err(self.refuse(Why::NotA { name: name.to_owned(), what: "a relationship" })),
        }
    }

    fn target(&mut self, name: &'static str) -> Read<Option<Path>> {
        let mut targets = self.targets(name)?;
        let first = targets.pop();
        if targets.is_empty() { Ok(first) } else { Err(self.refuse(Why::Several(name))) }
    }

    fn need<T>(&self, name: &'static str, value: Option<T>) -> Read<T> {
        value.ok_or_else(|| self.refuse(Why::Needs(name)))
    }

    /// Whether nobody measured any of these numbers.
    fn is_assumed(&self, of: &[&str]) -> bool {
        of.iter().any(|name| self.sources.get(*name).is_some_and(|(_, is_assumed)| *is_assumed))
    }

    /// A number with its range, from its ends where it has them.
    fn ranged(&mut self, names: [&'static str; 3], share: f64) -> Read<Option<Number>> {
        let Some(value) = self.number(names[0])? else { return Ok(None) };
        let ends = [self.end(names[1])?, self.end(names[2])?];
        let is_assumed = self.is_assumed(&names);
        match rules::ranged(value, ends, share, is_assumed) {
            Some(number) => Ok(Some(number)),
            None => Err(self.refuse(Why::NotA { name: names[0].to_owned(), what: "a number between its least and its most" })),
        }
    }

    fn end(&mut self, name: &'static str) -> Read<Option<f64>> {
        if name.is_empty() { Ok(None) } else { self.number(name) }
    }

    /// A number that has no range.
    fn plain(&mut self, name: &'static str) -> Read<Option<Number>> {
        self.ranged([name, "", ""], 0.0)
    }
}

fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Double(value) => Some(*value),
        Value::Float(value) => Some(f64::from(*value)),
        Value::Int(value) => Some(f64::from(*value)),
        _ => None,
    }
    .filter(|value| value.is_finite())
}

fn text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Token(text) => Some(text.as_str().to_owned()),
        _ => None,
    }
}

fn known(name: &str) -> Option<&'static Name> {
    SCHEMAS.iter().flat_map(|schema| schema.names).find(|known| known.text == name)
}

fn takes(name: &str) -> &'static [&'static str] {
    known(name).map_or(&[], |known| known.words)
}

/// What `customData` says under `tau`.
fn said(value: Option<Value>) -> HashMap<String, Value> {
    match value {
        Some(Value::Dictionary(said)) => said.iter().map(|(name, value)| (name.clone(), value.clone())).collect(),
        _ => HashMap::new(),
    }
}

fn source(said: &HashMap<String, Value>) -> Option<(String, bool)> {
    let (source, assumed) = (said.get(names::NUMBER_SOURCE), said.get(names::NUMBER_ASSUMED));
    if source.is_none() && assumed.is_none() {
        return None;
    }
    Some((source.and_then(text).unwrap_or_default(), matches!(assumed, Some(Value::Bool(true)))))
}

/// Everything that a stage says under `tau:elec:`, by the prims of each circuit. Prims of no circuit come last.
pub(super) fn read(stage: &Stage, seats: &Seats<'_>) -> Read<Reading> {
    let top = stage.prim("/").map_err(Refused::file)?;
    let every = PrimPredicate::DEFAULT.with_instance_proxies(true);
    let prims = top.filtered_descendants(every).map_err(Refused::file)?.collect::<Result<Vec<_>, _>>().map_err(Refused::file)?;
    let to_ours = to_millimetres(stage)?;
    let kilogram = top.metadata::<f64>("kilogramsPerUnit").map_err(Refused::file)?.filter(|unit| *unit > 0.0).unwrap_or(1.0);
    // A newton metre in the units of the file, kilograms by a length squared by a second squared.
    let newton_metre = kilogram * (to_ours.determinant().abs().cbrt() / 1000.0).powi(2);

    let mut reading = Reading::default();
    let mut found: Vec<Spoken> = Vec::new();
    let mut places = XformCache::default();
    let mut moving = BTreeMap::new();
    let mut circuits: Vec<Path> = Vec::new();
    for prim in &prims {
        let path = prim.path();
        if reading.newer.iter().any(|newer| Path::new(&newer.path).is_ok_and(|newer| path.has_prefix(&newer))) {
            continue;
        }
        let schemas: Vec<String> = prim.authored_api_schemas().map_err(Refused::file)?.iter().map(|name| name.as_str().to_owned()).collect();
        if schemas.iter().any(|name| name == names::CIRCUIT) {
            let stated = match prim.attribute(names::SCHEMA).get::<Value>().map_err(Refused::file)? {
                Some(Value::Int(version)) => Some(version),
                _ => None,
            };
            match rules::opens(stated, names::VERSION) {
                Opens::Refused => return Err(Refused::new(path, Why::NoVersion)),
                Opens::Newer => {
                    // One that stands in another is a part of it, and then the whole is not understood.
                    let whole = circuits.iter().position(|outer| path.has_prefix(outer)).map_or_else(|| path.clone(), |at| circuits.remove(at));
                    found.retain(|spoken| !spoken.path.has_prefix(&whole));
                    reading.newer.push(Newer { path: whole.to_string(), schema: stated.unwrap_or_default() });
                    continue;
                }
                Opens::Read if circuits.iter().any(|outer| path.has_prefix(outer)) => {}
                Opens::Read => circuits.push(path.clone()),
            }
        }
        if let Some(spoken) = speak(prim, schemas, &mut places, &to_ours, &mut moving)? {
            found.push(spoken);
        }
    }
    // A name that nobody knows is told before what it leaves missing.
    for spoken in &found {
        if let Some(schema) = spoken.schemas.iter().find(|name| name.starts_with(names::OUR_SCHEMAS) && !SCHEMAS.iter().any(|known| known.name == name.as_str())) {
            return Err(spoken.refuse(Why::UnknownSchema(schema.clone())));
        }
        if let Some(name) = spoken.words.keys().find(|name| name.starts_with(names::OURS) && known(name).is_none() && !name.starts_with(names::VALUE)) {
            return Err(spoken.refuse(Why::UnknownName(name.clone())));
        }
    }
    for path in circuits {
        let (inside, outside): (Vec<_>, Vec<_>) = found.into_iter().partition(|spoken| spoken.path.has_prefix(&path));
        found = outside;
        let mut circuit = Reader::new(stage, inside, newton_metre);
        reading.circuits.push(circuit.read(&path, seats)?);
        found.extend(circuit.spoken);
    }
    let mut unused: BTreeMap<String, Vec<String>> = BTreeMap::new();
    // The file of a part alone has no circuit, and then it is no news that nothing is made of what it says.
    for spoken in found.iter().filter(|_| !reading.circuits.is_empty()) {
        for name in spoken.words.keys() {
            unused.entry(name.clone()).or_default().push(spoken.path.to_string());
        }
    }
    for (all, what) in [(unused, Unread::NoEffect as fn(String) -> Unread), (moving, Unread::Moving)] {
        for (name, mut of) in all {
            of.sort();
            reading.told.push(Told { of: of[0].clone(), more: of.len() - 1, what: what(name) });
        }
    }
    Ok(reading)
}

/// The way from a stage to millimetres with Z up.
fn to_millimetres(stage: &Stage) -> Read<Matrix> {
    let millimetres = geom::stage_meters_per_unit(stage).map_err(Refused::file)? * 1000.0;
    if !(millimetres.is_finite() && millimetres > 0.0) {
        return Err(Refused::file("its unit of length is not a size"));
    }
    let up = match geom::stage_up_axis(stage).map_err(Refused::file)? {
        geom::UpAxis::Z => 0.0,
        _ => 90.0,
    };
    Ok(Matrix::rotate([up, 0.0, 0.0]).then_inside(&Matrix::scale([millimetres; 3])))
}

/// What a prim says. `None` when it says nothing of circuits.
fn speak(prim: &Prim, schemas: Vec<String>, places: &mut XformCache, to_ours: &Matrix, moving: &mut BTreeMap<String, Vec<String>>) -> Read<Option<Spoken>> {
    let path = prim.path().clone();
    let (attributes, relationships) = prim.authored_properties().map_err(Refused::file)?;
    let (mut words, mut values, mut sources) = (BTreeMap::new(), BTreeMap::new(), BTreeMap::new());
    let is_wire = schemas.iter().any(|name| name == names::WIRE);
    for attribute in attributes {
        let name = attribute.name().to_string();
        if !(name.starts_with(names::OURS) || (is_wire && name == names::MATERIAL)) {
            continue;
        }
        if attribute.num_time_samples().map_err(Refused::file)? > 1 {
            moving.entry(name.clone()).or_default().push(path.to_string());
        }
        let is_value = name.starts_with(names::VALUE);
        if is_value || known(&name).is_some_and(|known| known.form == Form::Number) {
            let own = said(attribute.custom_data_by_key(names::SAID).map_err(Refused::file)?);
            if is_value {
                values.insert(name.clone(), own);
            } else if let Some(source) = nearest(prim, source(&own))? {
                sources.insert(name.clone(), source);
            } else {
                sources.insert(name.clone(), (String::new(), false));
            }
        }
        match attribute.get::<Value>().map_err(Refused::file)? {
            Some(value) if !matches!(value, Value::None) => words.insert(name, Word::Is(value)),
            _ if known(&name).is_none() => words.insert(name, Word::Is(Value::None)),
            _ => {
                sources.remove(&name);
                None
            }
        };
    }
    for relationship in relationships {
        let name = relationship.name().to_string();
        if name.starts_with(names::OURS) {
            let targets = relationship.targets().map_err(Refused::file)?;
            if !targets.is_empty() || known(&name).is_none() {
                words.insert(name, Word::To(targets));
            }
        }
    }
    if words.is_empty() && !schemas.iter().any(|name| name.starts_with(names::OUR_SCHEMAS)) {
        return Ok(None);
    }
    let world = usd::matrix(places.local_to_world_transform(prim).map_err(Refused::file)?);
    Ok(Some(Spoken { path, schemas, words, values, sources, place: to_ours.then_inside(&world).apply([0.0; 3]) }))
}

/// Where a number is from: what it says itself, or else the nearest prim above it that says so, up to its circuit. So a part whose
/// numbers are all from one sheet says it once, and with it the parts inside it.
fn nearest(prim: &Prim, own: Option<(String, bool)>) -> Read<Option<(String, bool)>> {
    if own.is_some() {
        return Ok(own);
    }
    for prim in std::iter::once(prim.clone()).chain(prim.ancestors()) {
        if prim.path().is_abs_root() || prim.authored_api_schemas().map_err(Refused::file)?.iter().any(|name| name == names::CIRCUIT) {
            break;
        }
        if let Some(source) = source(&said(prim.custom_data_by_key(names::SAID).map_err(Refused::file)?)) {
            return Ok(Some(source));
        }
    }
    Ok(None)
}

struct Reader<'a> {
    stage: &'a Stage,
    /// The circuit's prims in the order of the file, with what is not yet taken.
    spoken: Vec<Spoken>,
    newton_metre: f64,
    at: HashMap<Path, usize>,
    /// Places in the lists of the circuit, by path.
    parts: HashMap<Path, u32>,
    pins: HashMap<Path, u32>,
    out: Circuit,
    pin_paths: Vec<String>,
    joints: Vec<Turns>,
    scripted: Vec<Scripted>,
}

/// What a pin says that waits for all pins to be known.
struct Waiting {
    at: usize,
    domain: Option<Path>,
    seat: Option<Path>,
    seat_name: Option<String>,
}

impl<'a> Reader<'a> {
    fn new(stage: &'a Stage, spoken: Vec<Spoken>, newton_metre: f64) -> Self {
        Self {
            stage,
            at: spoken.iter().enumerate().map(|(at, spoken)| (spoken.path.clone(), at)).collect(),
            spoken,
            newton_metre,
            parts: HashMap::new(),
            pins: HashMap::new(),
            out: Circuit { schema: names::VERSION as u32, parts: vec![], pins: vec![], joins: vec![], nets: vec![], channels: vec![], ground: None },
            pin_paths: Vec::new(),
            joints: Vec::new(),
            scripted: Vec::new(),
        }
    }

    /// The nearest prim above with this schema.
    fn above(&self, path: &Path, schema: &str) -> Option<usize> {
        path.ancestors().skip(1).find_map(|above| self.at.get(&above).copied().filter(|at| self.spoken[*at].is(schema)))
    }

    /// The pin that a relationship names, of any part of the circuit.
    fn pin(&self, at: usize, name: &'static str, target: &Path) -> Read<u32> {
        let not_there = || self.spoken[at].refuse(Why::NotThere { name, target: target.to_string(), what: "pin" });
        self.pins.get(target).copied().ok_or_else(not_there)
    }

    /// The pin that a script calls by this name, such as `R1.1`, `Power/U1.VIN` or the name of a pin of the part itself, below a
    /// prim. Nothing where no part stands below it: then the prim is a circuit that is built elsewhere. The error is that there are
    /// parts and none has one such pin.
    fn scripted_pin(&self, at: usize, name: &'static str, target: &Path, said: &str, pin_names: &[String]) -> Read<Option<u32>> {
        if !self.parts.keys().any(|part| part.has_prefix(target)) {
            return Ok(None);
        }
        let (part, pin) = said.rsplit_once('.').unwrap_or(("", said));
        let inside: String = part.split('/').filter(|name| !name.is_empty()).map(|name| format!("/{}", prim_name(name))).collect();
        let number = pin.strip_prefix("pin").unwrap_or(pin).parse::<u32>().ok();
        let found = Path::new(&format!("{target}{inside}")).ok().and_then(|path| self.parts.get(&path)).and_then(|part| {
            let of = &self.out.parts[*part as usize];
            let own = of.first_pin..of.first_pin + of.pins;
            let only = |is_it: &dyn Fn(usize) -> bool| {
                let mut all = own.clone().filter(|one| is_it(*one as usize));
                all.next().filter(|_| all.next().is_none())
            };
            let by_prim = || only(&|one| self.pin_paths[one].rsplit('/').next() == Some(pin));
            // A name that two pins have names neither.
            by_prim().or_else(|| only(&|one| number.is_some() && self.out.pins[one].number == number)).or_else(|| only(&|one| pin_names[one] == pin))
        });
        found.map(Some).ok_or_else(|| self.spoken[at].refuse(Why::NotThere { name, target: format!("{said} of {target}"), what: "pin" }))
    }

    /// The pin of the part itself.
    fn own_pin(&mut self, at: usize, part: u32, name: &'static str) -> Read<Option<u32>> {
        let Some(target) = self.spoken[at].target(name)? else { return Ok(None) };
        let pin = self.pin(at, name, &target)?;
        let own = &self.out.parts[part as usize];
        if (own.first_pin..own.first_pin + own.pins).contains(&pin) {
            return Ok(Some(pin));
        }
        Err(self.spoken[at].refuse(Why::OtherPart { name, target: target.to_string() }))
    }

    fn needed_pin(&mut self, at: usize, part: u32, name: &'static str) -> Read<u32> {
        let pin = self.own_pin(at, part, name)?;
        self.spoken[at].need(name, pin)
    }

    fn read(&mut self, path: &Path, seats: &Seats<'_>) -> Read<Written> {
        let with = |schema: &str| -> Vec<usize> { (0..self.spoken.len()).filter(|at| self.spoken[*at].is(schema)).collect() };
        let [parts, pins, nets, behaviours, channels] = [names::PART, names::PIN, names::NET, names::BEHAVIOUR, names::CHANNEL].map(with);

        // The version was read when the circuit was found.
        let (mut ground, mut inner) = (None, Vec::new());
        for spoken in self.spoken.iter_mut().filter(|spoken| spoken.is(names::CIRCUIT)) {
            spoken.words.remove(names::SCHEMA);
            if spoken.path == *path {
                ground = spoken.target(names::GROUND)?;
            } else {
                inner.push(spoken.path.to_string());
            }
        }

        // The pins of a part lie together, in the order of its file.
        let mut own_pins: Vec<Vec<usize>> = vec![Vec::new(); parts.len()];
        let place: HashMap<usize, usize> = parts.iter().enumerate().map(|(place, at)| (*at, place)).collect();
        for at in pins {
            let part = self.above(&self.spoken[at].path, names::PART).and_then(|part| place.get(&part));
            let part = part.ok_or_else(|| self.spoken[at].refuse(Why::Outside(names::PART)))?;
            own_pins[*part].push(at);
        }
        let mut pin_prims = Vec::new();
        for (part, own) in own_pins.iter().enumerate() {
            self.parts.insert(self.spoken[parts[part]].path.clone(), part as u32);
            for at in own {
                self.pins.insert(self.spoken[*at].path.clone(), pin_prims.len() as u32);
                self.pin_paths.push(self.spoken[*at].path.to_string());
                pin_prims.push(*at);
            }
        }

        let (mut part_models, mut boards) = (Vec::new(), Vec::new());
        let mut first = 0;
        for (part, at) in parts.iter().enumerate() {
            let count = own_pins[part].len() as u32;
            part_models.push(self.part(*at, part as u32, first, count)?);
            first += count;
            if self.spoken[*at].is(names::CONTROLLER) {
                let word = self.spoken[*at].text(names::BOARD)?;
                let kind = self.spoken[*at].need(names::BOARD, word)?;
                if rev_zero_link::board::kind_of(&kind).is_none() {
                    return Err(self.spoken[*at].refuse(Why::NoBoard(kind)));
                }
                boards.push(Board { part: part as u32, kind });
            }
        }

        let (mut waiting, mut pin_volts, mut pin_names) = (Vec::new(), Vec::new(), Vec::new());
        for (part, own) in own_pins.iter().enumerate() {
            for at in own {
                let name = self.spoken[*at].text(names::PIN_NAME)?;
                pin_names.push(name.unwrap_or_else(|| self.spoken[*at].path.name().unwrap_or_default().to_owned()));
                pin_volts.push(self.spoken[*at].number(names::VOLTAGE)?);
                waiting.push(self.read_pin(*at, part as u32)?);
            }
        }
        for (pin, Waiting { at, domain, .. }) in waiting.iter().enumerate() {
            let domain = domain.as_ref().map(|domain| self.pin(*at, names::DOMAIN, domain)).transpose()?;
            self.out.pins[pin].domain = domain;
            let rail = domain.and_then(|domain| pin_volts[domain as usize]);
            rules::look_at_pin(&self.out.pins[pin], rail).map_err(|fault| self.spoken[*at].refuse(Why::Fault(fault)))?;
        }
        for (part, at) in parts.iter().enumerate() {
            rules::look_at_part(&self.out.parts[part]).map_err(|fault| self.spoken[*at].refuse(Why::Fault(fault)))?;
        }

        let mut join_paths = Vec::new();
        for (pin, Waiting { at, seat, seat_name, .. }) in waiting.iter().enumerate() {
            let Some(seat) = seat else { continue };
            if let Some(name) = seat_name.as_ref().filter(|name| !name.is_empty() && !self.pins.contains_key(seat)) {
                let Some(hole) = self.scripted_pin(*at, names::SEAT_NAME, seat, name, &pin_names)? else {
                    self.scripted.push(Scripted { from: From::Seat(pin as u32), path: seat.to_string(), name: name.clone() });
                    continue;
                };
                self.out.joins.push(Join { a: pin as u32, b: hole, by: By::Seat });
                join_paths.push(self.pin_paths[pin].clone());
                continue;
            }
            let hole = self.pin(*at, names::SEAT, seat)?;
            self.out.joins.push(Join { a: pin as u32, b: hole, by: By::Seat });
            join_paths.push(self.pin_paths[pin].clone());
        }
        let pin_places: Vec<[f64; 3]> = pin_prims.iter().map(|at| self.spoken[*at].place).collect();
        if self.out.parts.iter().any(|part| part.seated_in.is_some()) {
            let is_seated = |pin: u32| self.out.pins.get(pin as usize).is_some_and(|own| self.out.parts[own.part as usize].seated_in.is_some());
            for [pin, hole] in seats(&self.out, &pin_places) {
                if is_seated(pin) && waiting[pin as usize].seat.is_none() && (hole as usize) < self.out.pins.len() {
                    self.out.joins.push(Join { a: pin, b: hole, by: By::Seat });
                    join_paths.push(String::new());
                }
            }
        }

        let (mut net_paths, mut net_names, mut net_classes) = (Vec::new(), Vec::new(), Vec::new());
        for at in nets {
            // A net below a part is what the part joins inside, unless a circuit inside the part means it.
            let part = self.above(&self.spoken[at].path, names::PART);
            let circuit = self.above(&self.spoken[at].path, names::CIRCUIT);
            let is_inside = part.is_some_and(|part| circuit.is_none_or(|circuit| self.spoken[part].path.has_prefix(&self.spoken[circuit].path)));
            let (pins, scripted) = self.net_pins(at, &pin_names)?;
            let role = self.spoken[at].word(names::NET_ROLE, &names::NET_ROLES)?;
            if let Some(part) = part.filter(|_| is_inside) {
                if let Some((path, _)) = scripted.first() {
                    return Err(self.spoken[at].refuse(Why::NotThere { name: names::NET_PINS, target: path.clone(), what: "pin" }));
                }
                // What a wire joins it joins through ohms, and that is a law.
                let is_wire = self.parts.get(&self.spoken[part].path).is_some_and(|part| self.out.parts[*part as usize].kind == Kind::Wire);
                for pair in pins.windows(2).filter(|_| !is_wire) {
                    self.out.joins.push(Join { a: pair[0], b: pair[1], by: By::Inside });
                    join_paths.push(self.spoken[at].path.to_string());
                }
                continue;
            }
            let role = role.unwrap_or_else(|| rules::role_of(pins.iter().map(|pin| self.out.pins[*pin as usize].role)));
            let net = self.out.nets.len() as u32;
            self.scripted.extend(scripted.into_iter().map(|(path, name)| Scripted { from: From::Net(net), path, name }));
            let spoken = &mut self.spoken[at];
            self.out.nets.push(Net { pins, role, volts: spoken.number(names::NET_VOLTAGE)? });
            net_classes.push(spoken.text(names::NET_CLASS)?);
            net_names.push(spoken.path.name().unwrap_or_default().to_owned());
            net_paths.push(spoken.path.to_string());
        }

        let programs = self.programs(&behaviours, &channels, &parts, &boards)?;
        if let Some(target) = ground {
            self.out.ground = Some(self.ground(path, &target, &net_paths, &boards)?);
        }
        self.pulses(&programs)?;

        let mut sources_of_numbers = Vec::new();
        for spoken in &self.spoken {
            for (name, (source, is_assumed)) in &spoken.sources {
                sources_of_numbers.push(SourceOfNumber { path: spoken.path.to_string(), name: name.clone(), source: source.clone(), is_assumed: *is_assumed });
            }
        }
        // By name, so that the order of the file is no difference.
        sources_of_numbers.sort_by(|one: &SourceOfNumber, other| (&one.path, &one.name).cmp(&(&other.path, &other.name)));
        let part_paths = parts.iter().map(|at| self.spoken[*at].path.to_string()).collect();
        let circuit = std::mem::replace(&mut self.out, Circuit { schema: 0, parts: vec![], pins: vec![], joins: vec![], nets: vec![], channels: vec![], ground: None });
        Ok(Written {
            path: path.to_string(),
            inner,
            channel_paths: channels.iter().map(|at| self.spoken[*at].path.to_string()).collect(),
            model: Model { circuit, part_paths, pin_names, net_names, sources_of_numbers, boards },
            pin_paths: std::mem::take(&mut self.pin_paths),
            net_paths,
            join_paths,
            pin_places,
            part_models,
            pin_volts,
            net_classes,
            joints: std::mem::take(&mut self.joints),
            programs,
            scripted: std::mem::take(&mut self.scripted),
        })
    }

    /// Reads one part into the circuit, and gives what a shop calls it.
    fn part(&mut self, at: usize, own: u32, first_pin: u32, pins: u32) -> Read<String> {
        let spoken = &mut self.spoken[at];
        let kind = spoken.word(names::KIND, &names::KINDS)?;
        let kind = spoken.need(names::KIND, kind)?;
        let model = spoken.text(names::MODEL)?.unwrap_or_default();
        // A number that its kind has no use for is left where it is, and told.
        let (is_diode, is_coil) = (matches!(kind, Kind::Diode | Kind::Led), kind == Kind::Inductor);
        let value = match kind {
            Kind::Resistor | Kind::Fuse | Kind::Potentiometer => names::RESISTANCE,
            Kind::Capacitor => names::CAPACITANCE,
            Kind::Inductor => names::INDUCTANCE,
            _ => "",
        };
        let share = if value.is_empty() { None } else { spoken.number(names::TOLERANCE)? }.unwrap_or(0.0);
        if !(0.0..1.0).contains(&share) {
            return Err(spoken.refuse(Why::NotA { name: names::TOLERANCE.to_owned(), what: "a share from 0 to below 1" }));
        }
        let number = if value.is_empty() { None } else { spoken.ranged([value, "", ""], share)? };
        let forward = if is_diode {
            let current = spoken.number(names::FORWARD_CURRENT)?;
            let is_assumed = spoken.is_assumed(&[names::FORWARD_VOLTAGE, names::FORWARD_CURRENT]);
            // Forward and up to that current, its volts are anywhere from nought.
            spoken.number(names::FORWARD_VOLTAGE)?.zip(current).map(|(volts, amperes)| (Number { least: 0.0, value: volts, most: volts, is_assumed }, amperes))
        } else {
            None
        };
        let [idle, most] = [spoken.number(names::CURRENT_IDLE)?, spoken.number(names::CURRENT_MOST)?];
        let draw = match (idle, most) {
            (None, None) => None,
            (idle, Some(most)) => Some([idle.unwrap_or(0.0), most]),
            (Some(_), None) => return Err(spoken.refuse(Why::Needs(names::CURRENT_MOST))),
        };
        let wire = if kind == Kind::Wire && spoken.is(names::WIRE) {
            if let Some(metal) = spoken.text(names::MATERIAL)?.filter(|metal| metal != names::COPPER) {
                return Err(spoken.refuse(Why::Metal { metal }));
            }
            spoken.number(names::WIRE_AREA)?.zip(spoken.number(names::WIRE_LENGTH)?)
        } else {
            None
        };
        let part = Part {
            kind,
            inside: None,
            first_pin,
            pins,
            resistance: number.filter(|_| value == names::RESISTANCE),
            capacitance: number.filter(|_| value == names::CAPACITANCE),
            inductance: number.filter(|_| value == names::INDUCTANCE),
            series_resistance: if is_coil || kind == Kind::Capacitor { spoken.plain(names::SERIES_RESISTANCE)? } else { None },
            is_polarised: spoken.flag(names::POLARISED, false)?,
            forward,
            softness: if is_diode { spoken.number(names::SOFTNESS)? } else { None }.unwrap_or(1.0),
            is_closed: matches!(kind, Kind::Switch | Kind::Button) && spoken.flag(names::CLOSED, false)?,
            position: if kind == Kind::Potentiometer { spoken.number(names::POSITION)? } else { None }.unwrap_or(0.5),
            contact_resistance: spoken.plain(names::CONTACT_RESISTANCE)?,
            supply: None,
            back: None,
            draw,
            pins_current_most: spoken.number(names::PINS_CURRENT_MOST)?,
            thermal_resistance: spoken.number(names::THERMAL_RESISTANCE)?,
            seated_in: None,
            wire,
            source: None,
            regulator: None,
            actuator: None,
            rating: [
                spoken.number(names::RATED_VOLTAGE_LEAST)?,
                spoken.number(names::RATED_VOLTAGE_MOST)?,
                spoken.number(names::RATED_CURRENT_MOST)?,
                spoken.number(names::RATED_POWER_MOST)?,
                spoken.number(names::RATED_TEMPERATURE_LEAST)?,
                spoken.number(names::RATED_TEMPERATURE_MOST)?,
            ],
        };
        self.out.parts.push(part);

        let inside = self.above(&self.spoken[at].path, names::PART).and_then(|above| self.parts.get(&self.spoken[above].path).copied());
        let seated_in = match self.spoken[at].target(names::SEATED_IN)? {
            Some(target) => Some(*self.parts.get(&target).ok_or_else(|| {
                self.spoken[at].refuse(Why::NotThere { name: names::SEATED_IN, target: target.to_string(), what: "part" })
            })?),
            None => None,
        };
        let supply = self.own_pin(at, own, names::SUPPLY)?;
        let back = self.own_pin(at, own, names::RETURN)?;
        let source = match kind {
            Kind::Source | Kind::Battery if self.spoken[at].is(names::SOURCE) => Some(self.source(at, own)?),
            _ => None,
        };
        let regulator = if kind == Kind::Regulator && self.spoken[at].is(names::REGULATOR) { Some(self.regulator(at, own)?) } else { None };
        let actuator = match kind {
            Kind::Servo | Kind::Motor if self.spoken[at].is(names::ACTUATOR) => Some(self.actuator(at, own)?),
            _ => None,
        };
        let part = &mut self.out.parts[own as usize];
        *part = Part { inside, seated_in, supply, back, source, regulator, actuator, ..*part };
        Ok(model)
    }

    fn source(&mut self, at: usize, own: u32) -> Read<Source> {
        let [plus, minus] = [self.needed_pin(at, own, names::SOURCE_PLUS)?, self.needed_pin(at, own, names::SOURCE_MINUS)?];
        let spoken = &mut self.spoken[at];
        let volts = spoken.ranged([names::SOURCE_VOLTAGE, names::SOURCE_VOLTAGE_LEAST, names::SOURCE_VOLTAGE_MOST], 0.0)?;
        Ok(Source {
            plus,
            minus,
            volts: spoken.need(names::SOURCE_VOLTAGE, volts)?,
            current_most: spoken.number(names::SOURCE_CURRENT_MOST)?,
            resistance: spoken.plain(names::SOURCE_RESISTANCE)?.unwrap_or(NOUGHT),
            is_present: spoken.flag(names::SOURCE_PRESENT, true)?,
        })
    }

    fn regulator(&mut self, at: usize, own: u32) -> Read<Regulator> {
        let input = self.needed_pin(at, own, names::REGULATOR_INPUT)?;
        let output = self.needed_pin(at, own, names::REGULATOR_OUTPUT)?;
        let back = self.needed_pin(at, own, names::REGULATOR_RETURN)?;
        let spoken = &mut self.spoken[at];
        let way = spoken.word(names::REGULATOR_WAY, &names::WAYS)?;
        let way = spoken.need(names::REGULATOR_WAY, way)?;
        let volts = spoken.ranged([names::REGULATOR_VOLTAGE, names::REGULATOR_VOLTAGE_LEAST, names::REGULATOR_VOLTAGE_MOST], 0.0)?;
        let input_least = spoken.number(names::INPUT_LEAST)?;
        Ok(Regulator {
            input,
            output,
            back,
            way,
            volts: spoken.need(names::REGULATOR_VOLTAGE, volts)?,
            input_least: spoken.need(names::INPUT_LEAST, input_least)?,
            input_most: spoken.number(names::INPUT_MOST)?,
            dropout: if way == Way::Linear { spoken.number(names::DROPOUT)? } else { None },
            efficiency_least: if way == Way::Switching { spoken.number(names::EFFICIENCY)? } else { None },
            own: spoken.plain(names::REGULATOR_OWN)?.unwrap_or(NOUGHT),
            current_most: spoken.number(names::REGULATOR_CURRENT_MOST)?,
        })
    }

    fn actuator(&mut self, at: usize, own: u32) -> Read<Actuator> {
        let signal = self.needed_pin(at, own, names::ACTUATOR_SIGNAL)?;
        let supply = self.needed_pin(at, own, names::ACTUATOR_SUPPLY)?;
        let back = self.needed_pin(at, own, names::ACTUATOR_RETURN)?;
        self.spoken[at].word(names::DECODE, &names::DECODES)?;
        let mut need = |name: &'static str| -> Read<f64> {
            let number = self.spoken[at].number(name)?;
            self.spoken[at].need(name, number)
        };
        let pulse = [need(names::PULSE_LEAST)?, need(names::PULSE_MOST)?];
        let speed = need(names::SPEED)?;
        let mut plain = |name: &'static str| -> Read<Number> {
            let number = self.spoken[at].plain(name)?;
            self.spoken[at].need(name, number)
        };
        let [torque_stall, current_idle, current_stall] = [plain(names::TORQUE)?, plain(names::ACTUATOR_IDLE)?, plain(names::ACTUATOR_STALL)?];
        let joint = self.spoken[at].target(names::JOINT)?;
        let joint = self.spoken[at].need(names::JOINT, joint)?;
        let joint = self.joint(at, &joint)?;
        let turns = self.joints[joint as usize].clone();
        // The file's unit of force has 32 bits, so the two are never the same to the last of them.
        if (turns.most - torque_stall.value).abs() > 1e-3 * torque_stall.value {
            return Err(self.spoken[at].refuse(Why::Torque { torque: torque_stall.value, joint: turns.path, drive: turns.most }));
        }
        let spoken = &mut self.spoken[at];
        let period = [spoken.number(names::PERIOD_LEAST)?.unwrap_or(0.0), spoken.number(names::PERIOD_MOST)?.unwrap_or(f64::INFINITY)];
        let [least, most] = [spoken.number(names::ANGLE_LEAST)?.or(turns.limits[0]), spoken.number(names::ANGLE_MOST)?.or(turns.limits[1])];
        let angle = [spoken.need(names::ANGLE_LEAST, least)?.to_radians(), spoken.need(names::ANGLE_MOST, most)?.to_radians()];
        Ok(Actuator { joint, signal, supply, back, pulse, period, angle, speed_most: speed.to_radians(), torque_stall, current_idle, current_stall })
    }

    /// The place of a joint in the list of those that actuators turn.
    fn joint(&mut self, at: usize, path: &Path) -> Read<u32> {
        if let Some(known) = self.joints.iter().position(|joint| joint.path == path.as_str()) {
            return Ok(known as u32);
        }
        let prim = self.stage.prim(path.clone()).map_err(Refused::file)?;
        let is_turning = prim.is_valid().map_err(Refused::file)? && prim.type_name().map_err(Refused::file)?.is_some_and(|name| name == physics::TURNS);
        if !is_turning {
            return Err(self.spoken[at].refuse(Why::NotThere { name: names::JOINT, target: path.to_string(), what: "joint that turns" }));
        }
        let stated = |name: &str| -> Read<Option<f64>> { Ok(prim.attribute(name).get::<Value>().map_err(Refused::file)?.as_ref().and_then(number)) };
        let limits = [stated(physics::LOWER_LIMIT)?, stated(physics::UPPER_LIMIT)?];
        let most = stated(physics::ANGULAR.most)?.ok_or_else(|| Refused::new(path, Why::Needs(physics::ANGULAR.most)))? * self.newton_metre;
        self.joints.push(Turns { path: path.to_string(), limits, most });
        Ok(self.joints.len() as u32 - 1)
    }

    /// Reads one pin into the circuit. What it names of other pins waits.
    fn read_pin(&mut self, at: usize, part: u32) -> Read<Waiting> {
        let spoken = &mut self.spoken[at];
        let number = spoken.whole(names::NUMBER)?;
        let number = number.map(u32::try_from).transpose().map_err(|_| spoken.refuse(Why::NotA { name: names::NUMBER.to_owned(), what: "0 or more" }))?;
        let gpio = spoken.whole(names::GPIO)?;
        let gpio = gpio.map(u8::try_from).transpose().map_err(|_| spoken.refuse(Why::NotA { name: names::GPIO.to_owned(), what: "from 0 to 255" }))?;
        let mut functions = Functions(0);
        let words = spoken.value(names::FUNCTION, "a list of words", |value| match value {
            Value::TokenVec(words) => Some(words.iter().map(|word| word.as_str().to_owned()).collect::<Vec<_>>()),
            _ => None,
        })?;
        for word in words.unwrap_or_default() {
            match names::FUNCTIONS.iter().find(|(known, _)| *known == word) {
                Some((_, bit)) => functions.0 |= bit,
                None => return Err(spoken.refuse(Why::NoWord { name: names::FUNCTION, word, takes: takes(names::FUNCTION) })),
            }
        }
        let some = |number: Option<Number>| number.filter(|number| *number != Number { is_assumed: number.is_assumed, ..NOUGHT });
        let domain = spoken.target(names::DOMAIN)?;
        let pull = spoken.word(names::PULL, &names::PULLS)?.unwrap_or(Pull::None);
        if pull == Pull::Up && domain.is_none() {
            // It is pulled to a rail that nobody named, so no law comes of it.
            spoken.words.insert(names::PULL.to_owned(), Word::Is(Value::None));
        }
        self.out.pins.push(Pin {
            part,
            number,
            gpio,
            role: spoken.word(names::ROLE, &names::ROLES)?.unwrap_or(Role::Passive),
            functions,
            domain: None,
            is_logic_supply: spoken.flag(names::LOGIC_SUPPLY, false)?,
            survives: [spoken.number(names::VOLTAGE_LEAST)?, spoken.number(names::VOLTAGE_MOST)?],
            works: [spoken.number(names::WORKS_LEAST)?, spoken.number(names::WORKS_MOST)?],
            current_most: spoken.number(names::PIN_CURRENT_MOST)?,
            reads_high: spoken.number(names::READS_HIGH)?,
            reads_low: spoken.number(names::READS_LOW)?,
            gives_high: spoken.number(names::GIVES_HIGH)?,
            gives_low: spoken.number(names::GIVES_LOW)?,
            out_resistance: spoken.plain(names::OUT_RESISTANCE)?,
            leak: spoken.number(names::LEAK)?.filter(|leak| *leak != 0.0),
            capacitance: some(spoken.plain(names::PIN_CAPACITANCE)?),
            pull,
            pull_resistance: if pull == Pull::None { None } else { spoken.plain(names::PULL_RESISTANCE)? },
        });
        Ok(Waiting { at, domain, seat: spoken.target(names::SEAT)?, seat_name: spoken.text(names::SEAT_NAME)? })
    }

    /// The pins of a net, and those that only a script knows which is not run here: the prim and the name.
    fn net_pins(&mut self, at: usize, pin_names: &[String]) -> Read<(Vec<u32>, Vec<(String, String)>)> {
        let targets = self.spoken[at].targets(names::NET_PINS)?;
        if targets.is_empty() {
            return Err(self.spoken[at].refuse(Why::Needs(names::NET_PINS)));
        }
        let texts = self.spoken[at].value(names::NET_PINS_NAMES, "a list of texts", |value| match value {
            Value::StringVec(texts) => Some(texts.clone()),
            _ => None,
        })?;
        let texts = texts.unwrap_or_default();
        if !texts.is_empty() && texts.len() != targets.len() {
            return Err(self.spoken[at].refuse(Why::NotA { name: names::NET_PINS_NAMES.to_owned(), what: "one text for each target" }));
        }
        let (mut pins, mut scripted) = (Vec::new(), Vec::new());
        for (place, target) in targets.iter().enumerate() {
            match (texts.get(place).filter(|name| !name.is_empty()), self.pins.get(target)) {
                (_, Some(pin)) => pins.push(*pin),
                (Some(name), None) if self.stage.prim(target.clone()).map_err(Refused::file)?.is_valid().map_err(Refused::file)? => {
                    match self.scripted_pin(at, names::NET_PINS_NAMES, target, name, pin_names)? {
                        Some(pin) => pins.push(pin),
                        None => scripted.push((target.to_string(), name.clone())),
                    }
                }
                _ => {
                    self.pin(at, names::NET_PINS, target)?;
                }
            }
        }
        Ok((pins, scripted))
    }

    fn programs(&mut self, behaviours: &[usize], channels: &[usize], parts: &[usize], boards: &[Board]) -> Read<Vec<Program>> {
        let mut programs: Vec<Program> = Vec::new();
        for at in behaviours {
            let path = self.spoken[*at].path.clone();
            let part = self.above(&path, names::PART).and_then(|above| parts.iter().position(|part| *part == above));
            let board = part.and_then(|part| boards.iter().find(|board| board.part == part as u32));
            let Some(board) = board else { return Err(self.spoken[*at].refuse(Why::Outside(names::CONTROLLER))) };
            if programs.iter().any(|program| program.controller == board.part) {
                return Err(self.spoken[*at].refuse(Why::SecondProgram));
            }
            if let Some(version) = self.spoken[*at].whole(names::BEHAVIOUR_SCHEMA)?.filter(|version| *version != 1) {
                return Err(self.spoken[*at].refuse(Why::NewerProgram { version }));
            }
            let mut values = Vec::new();
            for (name, said) in std::mem::take(&mut self.spoken[*at].values) {
                values.push(value(&mut self.spoken[*at], &name, &said)?);
            }
            programs.push(Program { path: path.to_string(), controller: board.part, board: board.kind.clone(), values, follows: Vec::new() });
        }
        for at in channels {
            let of = self.above(&self.spoken[*at].path, names::BEHAVIOUR).map(|above| self.spoken[above].path.to_string());
            let program = of.and_then(|of| programs.iter().position(|program| program.path == of));
            let Some(program) = program else { return Err(self.spoken[*at].refuse(Why::Outside(names::BEHAVIOUR))) };
            let program = &mut programs[program];
            let kind = self.spoken[*at].word(names::CHANNEL_KIND, &names::CHANNEL_KINDS)?;
            let kind = self.spoken[*at].need(names::CHANNEL_KIND, kind)?;
            let target = self.spoken[*at].target(names::CHANNEL_PIN)?;
            let target = self.spoken[*at].need(names::CHANNEL_PIN, target)?;
            let pin = self.pin(*at, names::CHANNEL_PIN, &target)?;
            let period = if kind == ChannelKind::Pwm { self.spoken[*at].number(names::CHANNEL_PERIOD)? } else { None };
            rules::channel_of(&self.out.pins[pin as usize], program.controller, kind, period)
                .map_err(|why| self.spoken[*at].refuse(Why::Channel { why, pin: target.to_string() }))?;
            let name = if kind == ChannelKind::Pwm { names::CHANNEL_WIDTH } else { names::CHANNEL_LEVEL };
            let follows = self.spoken[*at].target(name)?;
            let follows = self.spoken[*at].need(name, follows)?;
            let is_it = |value: &Said| follows.as_str() == format!("{}.{}{}", program.path, names::VALUE, value.name);
            let Some(value) = program.values.iter().position(is_it) else {
                return Err(self.spoken[*at].refuse(Why::NotThere { name, target: follows.to_string(), what: "value" }));
            };
            program.follows.push(value as u32);
            let unarmed = self.spoken[*at].word(names::CHANNEL_UNARMED, &names::UNARMED)?;
            let unarmed = self.spoken[*at].need(names::CHANNEL_UNARMED, unarmed)?;
            self.out.channels.push(Channel { controller: program.controller, pin, kind, period, unarmed });
        }
        Ok(programs)
    }

    fn ground(&self, circuit: &Path, target: &Path, net_paths: &[String], boards: &[Board]) -> Read<u32> {
        let Some(net) = net_paths.iter().position(|path| path == target.as_str()) else {
            return Err(Refused::new(circuit, Why::NotThere { name: names::GROUND, target: target.to_string(), what: "net" }));
        };
        let is_minus = |pin: u32| self.out.parts.iter().any(|part| part.source.is_some_and(|source| source.minus == pin));
        let metal = rules::united(self.out.pins.len() as u32, &self.out.joins, std::iter::empty());
        let is_of_board = |pin: u32| boards.iter().filter_map(|board| self.out.parts[board.part as usize].back).any(|back| metal[back as usize] == metal[pin as usize]);
        rules::ground_of(&self.out.nets[net].pins, is_minus, is_of_board).ok_or_else(|| Refused::new(target, Why::NoMinus))
    }

    /// Whether every program fits its board, and no wave can say something to an actuator that it does not know.
    fn pulses(&self, programs: &[Program]) -> Read<()> {
        let wires = self.out.parts.iter().filter(|part| part.kind == Kind::Wire).map(|part| [part.first_pin, part.first_pin + 1]);
        let touch = rules::united(self.out.pins.len() as u32, &self.out.joins, wires);
        for program in programs {
            let table = program.table(&self.out).map_err(|unfit| Refused::new(&program.path, Why::Program(unfit)))?;
            let spans = program::reach(&table);
            let own = self.out.channels.iter().filter(|channel| channel.controller == program.controller);
            for (channel, sent) in own.zip(&table.channel).filter(|(channel, _)| channel.kind == ChannelKind::Pwm) {
                let width = spans[sent.value as usize];
                for (at, part) in self.out.parts.iter().enumerate() {
                    let Some(actuator) = part.actuator else { continue };
                    if touch[actuator.signal as usize] != touch[channel.pin as usize] {
                        continue;
                    }
                    let [first, last] = actuator.pulse.map(program::counted);
                    let takes = [first.unwrap_or(i64::MAX), last.unwrap_or(i64::MIN)];
                    if !rules::keeps(width, takes) {
                        let actuator = self.parts.iter().find(|(_, part)| **part as usize == at).map(|(path, _)| path.to_string()).unwrap_or_default();
                        return Err(Refused::new(&program.path, Why::Pulse { width, actuator, takes }));
                    }
                }
            }
        }
        Ok(())
    }
}

const NOUGHT: Number = Number { least: 0.0, value: 0.0, most: 0.0, is_assumed: false };

/// One value of a program, with what `customData` says of it.
fn value(spoken: &mut Spoken, name: &str, said: &HashMap<String, Value>) -> Read<Said> {
    let refuse = |spoken: &Spoken, name: String, what| spoken.refuse(Why::NotA { name, what });
    let start = match spoken.words.remove(name) {
        Some(Word::Is(value)) => number(&value),
        _ => None,
    };
    let start = start.ok_or_else(|| refuse(spoken, name.to_owned(), "a number"))?;
    let number = |key: &str| match said.get(key) {
        None => Ok(None),
        Some(value) => number(value).map(Some).ok_or_else(|| refuse(spoken, format!("{key} of {name}"), "a number")),
    };
    let words = |key: &str| match said.get(key) {
        None => Ok(None),
        Some(value) => text(value).map(Some).ok_or_else(|| refuse(spoken, format!("{key} of {name}"), "a text")),
    };
    Ok(Said {
        name: name.strip_prefix(names::VALUE).unwrap_or(name).to_owned(),
        start,
        least: number(names::VALUE_LEAST)?,
        most: number(names::VALUE_MOST)?,
        per_second: number(names::VALUE_SPEED)?,
        is_live: match said.get(names::VALUE_LIVE) {
            None => false,
            Some(Value::Bool(is_live)) => *is_live,
            Some(_) => return Err(refuse(spoken, format!("{} of {name}", names::VALUE_LIVE), "true or false")),
        },
        is: words(names::VALUE_IS)?,
        unit: words(names::VALUE_UNIT)?,
    })
}
