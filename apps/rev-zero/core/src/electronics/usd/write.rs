//! Writes a circuit as a USD layer that stands alone.
//!
//! Every prim keeps a standard type, so a program that knows nothing of circuits opens the file and shows where each pin is. The
//! layer is in millimetres with Z up. It has no shapes: those are in the files that the circuit was read from.
//!
//! Nothing here decides: what is written is read again, and it has to be the same circuit. What USD has no name for is refused.

use std::collections::HashMap;
use std::io::{self, Cursor};

use openusd::ar::{Asset, ResolvedPath, Resolver};
use openusd::gf::Vec3d;
use openusd::sdf::{ChildrenKey, Data, ListOp, Path, SpecType, Specifier, Variability};
use openusd::usd::Stage;
use openusd::usda;
use openusd::vt::{Dictionary, Value};

use super::{Cord, From, Refused, Seats, Why, Written, rules};
use crate::electronics::circuit::{By, ChannelKind, Functions, Kind, Number, Part, Pin, Pull, Way};
use crate::electronics::names::{self, Form, SCHEMAS};
use crate::electronics::program::Said;
use crate::study::layer::{Writer, token};
use crate::world::names as physics;

type Wrote<T> = Result<T, Refused>;

/// What a newton metre is where a length is in millimetres and a weight in kilograms.
const NEWTON_METRE: f64 = 0.001 * 0.001;

struct Layer<'a> {
    out: Writer,
    of: &'a Written,
    /// Where each number is from, by its prim and its name.
    sources: HashMap<(&'a str, &'a str), (&'a str, bool)>,
}

fn path(text: &str) -> Wrote<Path> {
    Path::new(text).map_err(|error| Refused::new(text, Why::File(error.to_string())))
}

fn string(text: &str) -> Value {
    Value::String(text.to_owned())
}

/// The word of a list.
fn word<T: PartialEq, const N: usize>(list: &[(&'static str, T); N], is: &T) -> Value {
    token(list.iter().find(|(_, known)| known == is).map_or("", |(word, _)| word))
}

fn dictionary(all: Vec<(&str, Value)>) -> Value {
    let inner: Dictionary = all.into_iter().map(|(name, value)| (name.to_owned(), value)).collect();
    let outer: Dictionary = [(names::SAID.to_owned(), Value::Dictionary(inner))].into_iter().collect();
    Value::Dictionary(outer)
}

impl Layer<'_> {
    /// A prim with its schemas. What it stands in is made on the way, as nothing but a place for it.
    fn prim(&mut self, at: &str, kind: &str, schemas: &[&str]) -> Wrote<Path> {
        let at = path(at)?;
        let mut above: Vec<Path> = at.ancestors().take_while(|path| !path.is_abs_root()).collect();
        above.reverse();
        for path in above {
            if self.out.data.spec(&path).is_none() {
                let (Some(parent), Some(name)) = (path.parent(), path.name()) else { continue };
                self.out.data.create_spec(path.clone(), SpecType::Prim).add("specifier", Value::Specifier(Specifier::Def));
                self.out.list(&parent, ChildrenKey::PrimChildren.as_ref(), name);
                if let Some(spec) = self.out.data.spec_mut(&path) {
                    spec.add("typeName", token("Scope"));
                }
            }
        }
        if let Some(spec) = self.out.data.spec_mut(&at) {
            spec.add("typeName", token(kind));
            if !schemas.is_empty() {
                let mut all: Vec<openusd::tf::Token> = match spec.get("apiSchemas") {
                    Some(Value::TokenListOp(known)) => known.prepended_items().to_vec(),
                    _ => Vec::new(),
                };
                all.extend(schemas.iter().map(|name| (*name).into()));
                spec.add("apiSchemas", Value::TokenListOp(ListOp::prepended(all)));
            }
        }
        Ok(at)
    }

    fn property(&mut self, prim: &Path, name: &str, kind: SpecType) -> Wrote<&mut openusd::sdf::SpecData> {
        let path = prim.append_property(name).map_err(Refused::file)?;
        self.out.list(prim, ChildrenKey::PropertyChildren.as_ref(), name);
        Ok(self.out.data.create_spec(path, kind))
    }

    /// An attribute of a schema that is not ours.
    fn plain(&mut self, prim: &Path, name: &str, kind: &str, is_fixed: bool, value: Value) -> Wrote<()> {
        let spec = self.property(prim, name, SpecType::Attribute)?;
        spec.add("typeName", token(kind));
        spec.add("variability", Value::Variability(if is_fixed { Variability::Uniform } else { Variability::Varying }));
        spec.add("default", value);
        Ok(())
    }

    /// One of ours, as its schema has it.
    fn put(&mut self, prim: &Path, name: &'static str, value: Value) -> Wrote<()> {
        let form = SCHEMAS.iter().flat_map(|schema| schema.names).find(|known| known.text == name).map(|known| known.form);
        let (kind, is_fixed) = match form {
            Some(Form::Number) => ("double", false),
            Some(Form::Whole) => ("int", true),
            Some(Form::Flag) => ("bool", false),
            Some(Form::Fixed) => ("bool", true),
            Some(Form::Text) => ("string", true),
            Some(Form::Texts) => ("string[]", true),
            Some(Form::Word) => ("token", true),
            Some(Form::Words) => ("token[]", true),
            Some(Form::One | Form::Many) | None => return Err(Refused::new(prim, Why::UnknownName(name.to_owned()))),
        };
        self.plain(prim, name, kind, is_fixed, value)
    }

    fn number(&mut self, prim: &Path, name: &'static str, value: f64) -> Wrote<()> {
        self.put(prim, name, Value::Double(value))?;
        let Some((source, is_assumed)) = self.sources.get(&(prim.as_str(), name)).copied() else { return Ok(()) };
        if source.is_empty() && !is_assumed {
            return Ok(());
        }
        let property = prim.append_property(name).map_err(Refused::file)?;
        if let Some(spec) = self.out.data.spec_mut(&property) {
            spec.add("customData", dictionary(vec![(names::NUMBER_SOURCE, string(source)), (names::NUMBER_ASSUMED, Value::Bool(is_assumed))]));
        }
        Ok(())
    }

    fn maybe(&mut self, prim: &Path, name: &'static str, value: Option<f64>) -> Wrote<()> {
        value.map_or(Ok(()), |value| self.number(prim, name, value))
    }

    /// A number that has no names for its ends.
    fn single(&mut self, prim: &Path, name: &'static str, value: Option<Number>) -> Wrote<()> {
        let Some(number) = value else { return Ok(()) };
        if number.least != number.value || number.most != number.value {
            return Err(Refused::new(prim, Why::Unsayable("the range of this number")));
        }
        self.number(prim, name, number.value)
    }

    fn ranged(&mut self, prim: &Path, [value, least, most]: [&'static str; 3], number: Number) -> Wrote<()> {
        self.number(prim, value, number.value)?;
        for (name, end) in [(least, number.least), (most, number.most)] {
            // One that was stated has a source beside it, also where it is the same.
            if end != number.value || self.sources.contains_key(&(prim.as_str(), name)) {
                self.number(prim, name, end)?;
            }
        }
        Ok(())
    }

    fn link(&mut self, prim: &Path, name: &str, targets: &[&str]) -> Wrote<()> {
        let targets = targets.iter().map(|target| path(target)).collect::<Wrote<Vec<_>>>()?;
        let spec = self.property(prim, name, SpecType::Relationship)?;
        spec.add("variability", Value::Variability(Variability::Uniform));
        spec.add("targetPaths", Value::PathListOp(ListOp::explicit(targets)));
        Ok(())
    }

    fn pin(&mut self, prim: &Path, name: &str, pin: Option<u32>) -> Wrote<()> {
        let of = self.of;
        let Some(pin) = pin else { return Ok(()) };
        let target = of.pin_paths.get(pin as usize).ok_or_else(|| Refused::new(prim, Why::NotTheSame))?;
        self.link(prim, name, &[target])
    }

    fn part(&mut self, at: usize) -> Wrote<()> {
        let of = self.of;
        // Every field is named, so that a new one cannot be forgotten here.
        let Part {
            kind, inside: _, first_pin, pins, resistance, capacitance, inductance, series_resistance, is_polarised, forward, softness, is_closed,
            position, contact_resistance, supply, back, draw, pins_current_most, thermal_resistance, seated_in, wire, source, regulator, actuator, rating,
        } = of.model.circuit.parts[at];
        let mut schemas = vec![names::PART];
        let board = of.model.boards.iter().find(|board| board.part as usize == at);
        for (is_there, schema) in [
            (wire.is_some(), names::WIRE),
            (source.is_some(), names::SOURCE),
            (regulator.is_some(), names::REGULATOR),
            (actuator.is_some(), names::ACTUATOR),
            (board.is_some(), names::CONTROLLER),
        ] {
            if is_there {
                schemas.push(schema);
            }
        }
        let prim = self.prim(&of.model.part_paths[at], "Xform", &schemas)?;
        self.put(&prim, names::KIND, word(&names::KINDS, &kind))?;
        if !of.part_models[at].is_empty() {
            self.put(&prim, names::MODEL, string(&of.part_models[at]))?;
        }
        for (name, number) in [(names::RESISTANCE, resistance), (names::CAPACITANCE, capacitance), (names::INDUCTANCE, inductance)] {
            let Some(number) = number else { continue };
            self.number(&prim, name, number.value)?;
            let share = share_of(&number).ok_or_else(|| Refused::new(&prim, Why::Unsayable("a range that is not as much more as less")))?;
            if share != 0.0 || self.sources.contains_key(&(prim.as_str(), names::TOLERANCE)) {
                self.number(&prim, names::TOLERANCE, share)?;
            }
        }
        self.single(&prim, names::SERIES_RESISTANCE, series_resistance)?;
        if is_polarised {
            self.put(&prim, names::POLARISED, Value::Bool(true))?;
        }
        if let Some((volts, amperes)) = forward {
            if volts.least != 0.0 || volts.most != volts.value {
                return Err(Refused::new(&prim, Why::Unsayable("the range of a diode's volts")));
            }
            self.number(&prim, names::FORWARD_VOLTAGE, volts.value)?;
            self.number(&prim, names::FORWARD_CURRENT, amperes)?;
        }
        if softness != 1.0 || self.sources.contains_key(&(prim.as_str(), names::SOFTNESS)) {
            self.number(&prim, names::SOFTNESS, softness)?;
        }
        if is_closed {
            self.put(&prim, names::CLOSED, Value::Bool(true))?;
        }
        if position != 0.5 || self.sources.contains_key(&(prim.as_str(), names::POSITION)) {
            self.number(&prim, names::POSITION, position)?;
        }
        self.single(&prim, names::CONTACT_RESISTANCE, contact_resistance)?;
        self.pin(&prim, names::SUPPLY, supply)?;
        self.pin(&prim, names::RETURN, back)?;
        if let Some([idle, most]) = draw {
            if idle != 0.0 || self.sources.contains_key(&(prim.as_str(), names::CURRENT_IDLE)) {
                self.number(&prim, names::CURRENT_IDLE, idle)?;
            }
            self.number(&prim, names::CURRENT_MOST, most)?;
        }
        self.maybe(&prim, names::PINS_CURRENT_MOST, pins_current_most)?;
        self.maybe(&prim, names::THERMAL_RESISTANCE, thermal_resistance)?;
        if let Some(board) = seated_in {
            self.link(&prim, names::SEATED_IN, &[&of.model.part_paths[board as usize]])?;
        }
        for (name, value) in [
            names::RATED_VOLTAGE_LEAST,
            names::RATED_VOLTAGE_MOST,
            names::RATED_CURRENT_MOST,
            names::RATED_POWER_MOST,
            names::RATED_TEMPERATURE_LEAST,
            names::RATED_TEMPERATURE_MOST,
        ]
        .into_iter()
        .zip(rating)
        {
            self.maybe(&prim, name, value)?;
        }
        if let Some((area, length)) = wire {
            self.number(&prim, names::WIRE_AREA, area)?;
            self.number(&prim, names::WIRE_LENGTH, length)?;
            self.plain(&prim, names::MATERIAL, "token", false, token(names::COPPER))?;
        }
        if let Some(source) = source {
            self.pin(&prim, names::SOURCE_PLUS, Some(source.plus))?;
            self.pin(&prim, names::SOURCE_MINUS, Some(source.minus))?;
            self.ranged(&prim, [names::SOURCE_VOLTAGE, names::SOURCE_VOLTAGE_LEAST, names::SOURCE_VOLTAGE_MOST], source.volts)?;
            self.maybe(&prim, names::SOURCE_CURRENT_MOST, source.current_most)?;
            self.single(&prim, names::SOURCE_RESISTANCE, stated(source.resistance))?;
            if !source.is_present {
                self.put(&prim, names::SOURCE_PRESENT, Value::Bool(false))?;
            }
        }
        if let Some(regulator) = regulator {
            self.pin(&prim, names::REGULATOR_INPUT, Some(regulator.input))?;
            self.pin(&prim, names::REGULATOR_OUTPUT, Some(regulator.output))?;
            self.pin(&prim, names::REGULATOR_RETURN, Some(regulator.back))?;
            self.put(&prim, names::REGULATOR_WAY, word(&names::WAYS, &regulator.way))?;
            self.ranged(&prim, [names::REGULATOR_VOLTAGE, names::REGULATOR_VOLTAGE_LEAST, names::REGULATOR_VOLTAGE_MOST], regulator.volts)?;
            self.number(&prim, names::INPUT_LEAST, regulator.input_least)?;
            self.maybe(&prim, names::INPUT_MOST, regulator.input_most)?;
            match regulator.way {
                Way::Linear => self.maybe(&prim, names::DROPOUT, regulator.dropout)?,
                Way::Switching => self.maybe(&prim, names::EFFICIENCY, regulator.efficiency_least)?,
            }
            self.single(&prim, names::REGULATOR_OWN, stated(regulator.own))?;
            self.maybe(&prim, names::REGULATOR_CURRENT_MOST, regulator.current_most)?;
        }
        if let Some(actuator) = actuator {
            let joint = &of.joints[actuator.joint as usize];
            self.link(&prim, names::JOINT, &[&joint.path])?;
            self.pin(&prim, names::ACTUATOR_SIGNAL, Some(actuator.signal))?;
            self.pin(&prim, names::ACTUATOR_SUPPLY, Some(actuator.supply))?;
            self.pin(&prim, names::ACTUATOR_RETURN, Some(actuator.back))?;
            self.put(&prim, names::DECODE, word(&names::DECODES, &()))?;
            self.number(&prim, names::PULSE_LEAST, actuator.pulse[0])?;
            self.number(&prim, names::PULSE_MOST, actuator.pulse[1])?;
            self.maybe(&prim, names::PERIOD_LEAST, Some(actuator.period[0]).filter(|period| *period != 0.0))?;
            self.maybe(&prim, names::PERIOD_MOST, Some(actuator.period[1]).filter(|period| period.is_finite()))?;
            for (name, angle, limit) in [(names::ANGLE_LEAST, actuator.angle[0], joint.limits[0]), (names::ANGLE_MOST, actuator.angle[1], joint.limits[1])] {
                // Where the joint says it, nothing here does.
                if limit.is_none_or(|limit| limit.to_radians() != angle) || self.sources.contains_key(&(prim.as_str(), name)) {
                    self.number(&prim, name, degrees_of(angle))?;
                }
            }
            self.number(&prim, names::SPEED, degrees_of(actuator.speed_most))?;
            self.single(&prim, names::TORQUE, Some(actuator.torque_stall))?;
            self.single(&prim, names::ACTUATOR_IDLE, Some(actuator.current_idle))?;
            self.single(&prim, names::ACTUATOR_STALL, Some(actuator.current_stall))?;
        }
        if let Some(board) = board {
            self.put(&prim, names::BOARD, token(&board.kind))?;
        }
        for pin in first_pin..first_pin + pins {
            self.one_pin(pin as usize)?;
        }
        if kind == Kind::Wire {
            let net = self.prim(&format!("{prim}/{}/wire", names::JOINED), "Scope", &[names::NET])?;
            let ends = [&of.pin_paths[first_pin as usize], &of.pin_paths[first_pin as usize + 1]];
            self.link(&net, names::NET_PINS, &ends.map(String::as_str))?;
        }
        Ok(())
    }

    fn one_pin(&mut self, at: usize) -> Wrote<()> {
        let of = self.of;
        let Pin {
            part: _, number, gpio, role, functions, domain, is_logic_supply, survives, works, current_most, reads_high, reads_low, gives_high, gives_low,
            out_resistance, leak, capacitance, pull, pull_resistance,
        } = of.model.circuit.pins[at];
        let prim = self.prim(&of.pin_paths[at], "Xform", &[names::PIN])?;
        self.plain(&prim, "xformOp:translate", "double3", false, Value::Vec3d(Vec3d::from(of.pin_places[at])))?;
        self.plain(&prim, "xformOpOrder", "token[]", true, Value::TokenVec(vec!["xformOp:translate".into()]))?;
        for (name, number) in [(names::NUMBER, number), (names::GPIO, gpio.map(u32::from))] {
            if let Some(number) = number {
                self.put(&prim, name, Value::Int(i32::try_from(number).map_err(Refused::file)?))?;
            }
        }
        if prim.name() != Some(of.model.pin_names[at].as_str()) {
            self.put(&prim, names::PIN_NAME, string(&of.model.pin_names[at]))?;
        }
        self.put(&prim, names::ROLE, word(&names::ROLES, &role))?;
        if functions != Functions(0) {
            let words = names::FUNCTIONS.iter().filter(|(_, bit)| functions.0 & bit != 0).map(|(word, _)| (*word).into()).collect();
            self.put(&prim, names::FUNCTION, Value::TokenVec(words))?;
        }
        self.pin(&prim, names::DOMAIN, domain)?;
        if is_logic_supply {
            self.put(&prim, names::LOGIC_SUPPLY, Value::Bool(true))?;
        }
        for (name, value) in [
            (names::VOLTAGE, of.pin_volts[at]),
            (names::VOLTAGE_LEAST, survives[0]),
            (names::VOLTAGE_MOST, survives[1]),
            (names::WORKS_LEAST, works[0]),
            (names::WORKS_MOST, works[1]),
            (names::PIN_CURRENT_MOST, current_most),
            (names::READS_HIGH, reads_high),
            (names::READS_LOW, reads_low),
            (names::GIVES_HIGH, gives_high),
            (names::GIVES_LOW, gives_low),
            (names::LEAK, leak),
        ] {
            self.maybe(&prim, name, value)?;
        }
        self.single(&prim, names::OUT_RESISTANCE, out_resistance)?;
        self.single(&prim, names::PIN_CAPACITANCE, capacitance)?;
        if pull != Pull::None {
            self.put(&prim, names::PULL, word(&names::PULLS, &pull))?;
            self.single(&prim, names::PULL_RESISTANCE, pull_resistance)?;
        }
        Ok(())
    }

    /// What touches: seats that a pin names, and what parts join inside. A pin that sits where it stands is found again.
    fn joins(&mut self) -> Wrote<()> {
        let of = self.of;
        let joins = &of.model.circuit.joins;
        let mut at = 0;
        while let (Some(join), Some(from)) = (joins.get(at), of.join_paths.get(at)) {
            at += 1;
            if from.is_empty() {
                continue;
            }
            if join.by == By::Seat {
                self.pin(&path(from)?, names::SEAT, Some(join.b))?;
                continue;
            }
            let mut pins = vec![join.a, join.b];
            while let Some(next) = joins.get(at).filter(|next| of.join_paths.get(at) == Some(from) && pins.last() == Some(&next.a)) {
                pins.push(next.b);
                at += 1;
            }
            let prim = self.prim(from, "Scope", &[names::NET])?;
            let targets: Vec<&str> = pins.iter().map(|pin| of.pin_paths[*pin as usize].as_str()).collect();
            self.link(&prim, names::NET_PINS, &targets)?;
        }
        Ok(())
    }

    fn nets(&mut self) -> Wrote<()> {
        let of = self.of;
        for (at, net) in of.model.circuit.nets.iter().enumerate() {
            let prim = self.prim(&of.net_paths[at], "Scope", &[names::NET])?;
            let mut targets: Vec<&str> = net.pins.iter().map(|pin| of.pin_paths[*pin as usize].as_str()).collect();
            let mut texts = vec![String::new(); targets.len()];
            for pin in of.scripted.iter().filter(|pin| pin.from == From::Net(at as u32)) {
                targets.push(&pin.path);
                texts.push(pin.name.clone());
            }
            self.link(&prim, names::NET_PINS, &targets)?;
            if texts.iter().any(|text| !text.is_empty()) {
                self.put(&prim, names::NET_PINS_NAMES, Value::StringVec(texts))?;
            }
            self.put(&prim, names::NET_ROLE, word(&names::NET_ROLES, &net.role))?;
            self.maybe(&prim, names::NET_VOLTAGE, net.volts)?;
            if let Some(class) = &of.net_classes[at] {
                self.put(&prim, names::NET_CLASS, token(class))?;
            }
        }
        for pin in &of.scripted {
            self.prim(&pin.path, "Xform", &[])?;
            if let From::Seat(from) = pin.from {
                let from = path(&of.pin_paths[from as usize])?;
                self.link(&from, names::SEAT, &[&pin.path])?;
                self.put(&from, names::SEAT_NAME, string(&pin.name))?;
            }
        }
        Ok(())
    }

    fn programs(&mut self) -> Wrote<()> {
        let of = self.of;
        for program in &of.programs {
            let prim = self.prim(&program.path, "Scope", &[names::BEHAVIOUR])?;
            self.put(&prim, names::BEHAVIOUR_SCHEMA, Value::Int(1))?;
            for value in &program.values {
                let Said { name, start, least, most, per_second, is_live, is, unit } = value;
                let mut said = Vec::new();
                for (key, number) in [(names::VALUE_LEAST, least), (names::VALUE_MOST, most), (names::VALUE_SPEED, per_second)] {
                    said.extend(number.map(|number| (key, Value::Double(number))));
                }
                for (key, text) in [(names::VALUE_IS, is), (names::VALUE_UNIT, unit)] {
                    said.extend(text.as_ref().map(|text| (key, string(text))));
                }
                if *is_live {
                    said.push((names::VALUE_LIVE, Value::Bool(true)));
                }
                let spec = self.property(&prim, &format!("{}{name}", names::VALUE), SpecType::Attribute)?;
                spec.add("custom", Value::Bool(true));
                spec.add("typeName", token("double"));
                spec.add("variability", Value::Variability(Variability::Varying));
                spec.add("default", Value::Double(*start));
                spec.add("customData", dictionary(said));
            }
            let own = of.model.circuit.channels.iter().zip(&of.channel_paths).filter(|(channel, _)| channel.controller == program.controller);
            for ((channel, at), follows) in own.zip(&program.follows) {
                let prim = self.prim(at, "Scope", &[names::CHANNEL])?;
                self.pin(&prim, names::CHANNEL_PIN, Some(channel.pin))?;
                self.put(&prim, names::CHANNEL_KIND, word(&names::CHANNEL_KINDS, &channel.kind))?;
                self.maybe(&prim, names::CHANNEL_PERIOD, channel.period)?;
                let name = if channel.kind == ChannelKind::Pwm { names::CHANNEL_WIDTH } else { names::CHANNEL_LEVEL };
                let value = &program.values[*follows as usize].name;
                self.link(&prim, name, &[&format!("{}.{}{value}", program.path, names::VALUE)])?;
                self.put(&prim, names::CHANNEL_UNARMED, word(&names::UNARMED, &channel.unarmed))?;
            }
        }
        Ok(())
    }
}

/// Nought is what holds when nothing is written.
fn stated(number: Number) -> Option<Number> {
    Some(number).filter(|number| number.value != 0.0 || number.is_assumed)
}

/// The share that makes this range, as short as it can be written. `None` when none does.
fn share_of(number: &Number) -> Option<f64> {
    let near = [number.most / number.value - 1.0, 1.0 - number.least / number.value];
    let short = (1..=15).map(|digits| format!("{:.digits$}", near[0]).parse().unwrap_or(near[0]));
    let is_it = |share: &f64| rules::ranged(number.value, [None; 2], *share, number.is_assumed).as_ref() == Some(number);
    std::iter::once(0.0).chain(short).chain(near).find(is_it)
}

/// The degrees that are read as these radians, as short as they can be written.
fn degrees_of(radians: f64) -> f64 {
    let near = radians.to_degrees();
    let short = (0..=12).map(|digits| format!("{near:.digits$}").parse().unwrap_or(near));
    short.chain([near, near.next_up(), near.next_down()]).find(|degrees| degrees.to_radians() == radians).unwrap_or(near)
}

pub(super) fn write(of: &Written) -> Wrote<String> {
    let text = unread(of)?;
    same(of, &text)?;
    Ok(text)
}

/// The text before anybody read it again.
pub(super) fn unread(of: &Written) -> Wrote<String> {
    let circuit = &of.model.circuit;
    let counts = [
        (circuit.parts.len(), of.model.part_paths.len().min(of.part_models.len())),
        (circuit.pins.len(), of.model.pin_names.len().min(of.pin_paths.len()).min(of.pin_places.len()).min(of.pin_volts.len())),
        (circuit.nets.len(), of.net_paths.len().min(of.net_classes.len())),
        (circuit.joins.len(), of.join_paths.len()),
        (circuit.channels.len(), of.channel_paths.len()),
    ];
    if counts.iter().any(|(all, named)| named < all) {
        return Err(Refused::new(&of.path, Why::Unsayable("what has no name here")));
    }
    let mut out = Layer { out: Writer { data: Data::rooted() }, of, sources: HashMap::new() };
    for number in &of.model.sources_of_numbers {
        out.sources.insert((&number.path, &number.name), (&number.source, number.is_assumed));
    }
    if let (Some(root), Some(top)) = (out.out.data.spec_mut(&Path::abs_root()), of.path.split('/').nth(1)) {
        root.add("defaultPrim", token(top));
        root.add("metersPerUnit", Value::Double(0.001));
        root.add("kilogramsPerUnit", Value::Double(1.0));
        root.add("upAxis", token("Z"));
    }
    let top = out.prim(&of.path, "Xform", &[names::CIRCUIT])?;
    out.put(&top, names::SCHEMA, Value::Int(circuit.schema as i32))?;
    if let Some(ground) = circuit.ground {
        let net = circuit.nets.iter().position(|net| net.pins.contains(&ground)).ok_or_else(|| Refused::new(&top, Why::Unsayable("a ground that is on no net")))?;
        out.link(&top, names::GROUND, &[&of.net_paths[net]])?;
    }
    for at in 0..circuit.parts.len() {
        out.part(at)?;
    }
    for inner in &of.inner {
        let is_part = of.model.part_paths.contains(inner);
        let prim = out.prim(inner, if is_part { "Xform" } else { "Scope" }, &[names::CIRCUIT])?;
        out.put(&prim, names::SCHEMA, Value::Int(circuit.schema as i32))?;
    }
    for joint in &of.joints {
        let prim = out.prim(&joint.path, physics::TURNS, &["PhysicsDriveAPI:angular"])?;
        for (name, limit) in [physics::LOWER_LIMIT, physics::UPPER_LIMIT].into_iter().zip(joint.limits) {
            if let Some(limit) = limit {
                out.plain(&prim, name, "float", false, Value::Float(limit as f32))?;
            }
        }
        out.plain(&prim, physics::ANGULAR.most, "float", false, Value::Float((joint.most / NEWTON_METRE) as f32))?;
    }
    out.joins()?;
    out.nets()?;
    out.programs()?;
    usda::TextWriter::write_to_string(&out.out.data).map_err(Refused::file)
}

/// What is written has to say the same when it is read. A wave of rounding is let by only in the drive of a joint, which has 32
/// bits in USD.
fn same(of: &Written, text: &str) -> Wrote<()> {
    // The pins that sat where they stood are the ones that do so again.
    let circuit = &of.model.circuit;
    let seats: Vec<[u32; 2]> = circuit.joins.iter().zip(&of.join_paths).filter(|(_, from)| from.is_empty()).map(|(join, _)| [join.a, join.b]).collect();
    let mut again = again(text, &|_, _| seats.clone())?;
    for (joint, was) in again.joints.iter_mut().zip(&of.joints) {
        if (joint.most - was.most).abs() <= 1e-6 * was.most.abs() {
            joint.most = was.most;
        }
    }
    if again == *of { Ok(()) } else { Err(Refused::new(&of.path, Why::NotTheSame)) }
}

/// The one circuit of a written layer.
pub(super) fn again(text: &str, seats: &Seats<'_>) -> Wrote<Written> {
    let stage = Stage::builder()
        .resolver(Alone(text.to_owned()))
        .schema_registry(openusd_schemas::schema_registry())
        .open(ALONE)
        .map_err(Refused::file)?;
    let mut read = super::read::read(&stage, seats)?;
    let is_one = read.circuits.len() == 1 && read.newer.is_empty();
    read.circuits.pop().filter(|_| is_one).ok_or_else(|| Refused::new("/", Why::NotTheSame))
}

/// The one file that a written layer needs.
struct Alone(String);

const ALONE: &str = "/circuit.usda";

struct Bytes(Cursor<Vec<u8>>);

impl io::Read for Bytes {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        self.0.read(to)
    }
}

impl io::Seek for Bytes {
    fn seek(&mut self, to: io::SeekFrom) -> io::Result<u64> {
        self.0.seek(to)
    }
}

impl Asset for Bytes {
    fn size(&self) -> io::Result<u64> {
        Ok(self.0.get_ref().len() as u64)
    }
}

impl Resolver for Alone {
    fn create_identifier(&self, path: &str, _anchor: Option<&ResolvedPath>) -> String {
        path.to_owned()
    }

    fn resolve(&self, path: &str) -> Option<ResolvedPath> {
        (path == ALONE).then(|| ResolvedPath::new(ALONE))
    }

    fn resolve_for_new_asset(&self, _path: &str) -> Option<ResolvedPath> {
        None
    }

    fn open_asset(&self, _path: &ResolvedPath) -> io::Result<Box<dyn Asset>> {
        Ok(Box::new(Bytes(Cursor::new(self.0.clone().into_bytes()))))
    }
}

/// Where a wire goes: from the seat of its one pin to that of the other.
pub(super) fn cords(of: &Written) -> Vec<Cord> {
    let circuit = &of.model.circuit;
    let seat = |pin: u32| {
        let seated = |join: &&crate::electronics::circuit::Join| join.by == By::Seat && (join.a == pin || join.b == pin);
        let at = circuit.joins.iter().find(seated).map_or(pin, |join| if join.a == pin { join.b } else { join.a });
        of.pin_places[at as usize]
    };
    let wires = circuit.parts.iter().enumerate().filter(|(_, part)| part.kind == Kind::Wire);
    wires.map(|(at, part)| Cord { part: at as u32, ends: [seat(part.first_pin), seat(part.first_pin + 1)] }).collect()
}
