//! What stays the same about a circuit across launches and edits: the names of its parts, pins and nets, and of each island
//! with all that its answer depends on.
//!
//! Nothing here decides: `protocol/wiring.rs` says how a pin is called, in which order the lines of a name come, which pins
//! a net reaches and which names an island is handed, and this writes the fields one by one. A field that is new in
//! `circuit.rs` does not compile here until somebody says whether a name has it.
//!
//! What no name has: where a part stands and in what, how it looks, where a number is from, which joint a servo turns by its
//! place in the scene, and the order of the file.

use std::hash::Hasher;

use super::circuit::*;
use super::islands::Found;
use super::joined::part_name;
use super::model::Model;
use super::wiring::{Called, Holding, Row, arrange, called, ends, held_metals, is_real, name_in_order, net_sets, settle, unite_all};
use crate::kernel::{Identity, KeyHasher};

/// All names of a circuit are made with this one identity, whichever language said it. Its version changes when what a name
/// is made from does.
const MODEL: Identity = Identity { id: "electronics", version: "1" };

/// Names one thing by what it is. It is not the same in another build of the core.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Key(pub [u8; 16]);

impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.iter().try_for_each(|byte| write!(f, "{byte:02x}"))
    }
}

/// The names of one version of a circuit, each list beside the circuit's own.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Keys {
    /// What each part is. Not what it is called or where it is.
    pub parts: Vec<Key>,
    /// Which pins of real parts touch, wires included. What "wired as meant" and the confirmed bench stand on.
    pub joined: Key,
    pub nets: Vec<Key>,
    /// Everything that each island's answer depends on, in the order of [`Found::islands`].
    pub islands: Vec<Key>,
    pub circuit: Key,
}

/// The names of a circuit whose prim is at `root`.
pub fn keys(model: &Model, root: &str, found: &Found) -> Keys {
    // What a part is does not depend on which of its pins a program drives.
    let idle = Circuit { channels: Vec::new(), ..model.circuit.clone() };
    let naming = Naming { model, circuit: &model.circuit, idle: &idle, root };
    let parts: Vec<Key> = (0..model.circuit.parts.len() as u32).map(|part| naming.part(part)).collect();
    let nets: Vec<Key> = naming.nets(&parts);
    let islands = naming.islands(found);
    let circuit = naming.circuit(&islands, &nets);
    Keys { joined: naming.joined(&found.sets), parts, nets, islands, circuit }
}

/// A program's name, from its table as `core/link` writes it: its values, formulas and channels.
pub fn program_key(table: &[u8]) -> Key {
    let mut text = Text::of("program");
    text.bytes(table);
    text.key()
}

/// What a name is made from, so that no two contents write the same bytes: each list and each word begins with its length,
/// and everything else has one width.
#[derive(Clone, Default, PartialEq, Eq, PartialOrd, Ord)]
struct Text(Vec<u8>);

impl Text {
    fn of(what: &str) -> Self {
        let mut text = Self::default();
        text.word(what);
        text
    }

    fn key(&self) -> Key {
        let mut hasher = KeyHasher::new(MODEL);
        hasher.write(&self.0);
        Key(hasher.key().0)
    }

    fn byte(&mut self, byte: u8) {
        self.0.push(byte);
    }

    fn whole(&mut self, number: u32) {
        self.0.extend(number.to_le_bytes());
    }

    fn bytes(&mut self, bytes: &[u8]) {
        self.0.extend((bytes.len() as u64).to_le_bytes());
        self.0.extend(bytes);
    }

    fn word(&mut self, word: &str) {
        self.bytes(word.as_bytes());
    }

    fn real(&mut self, number: f64) {
        // Nought below nought is nought.
        self.0.extend((number + 0.0).to_bits().to_le_bytes());
    }

    fn maybe<T>(&mut self, value: Option<T>, write: impl FnOnce(&mut Self, T)) {
        self.byte(value.is_some().into());
        if let Some(value) = value {
            write(self, value);
        }
    }

    fn number(&mut self, number: Number) {
        let Number { least, value, most, is_assumed } = number;
        [least, value, most].into_iter().for_each(|one| self.real(one));
        self.byte(is_assumed.into());
    }

    fn list<T>(&mut self, all: &[T], mut write: impl FnMut(&mut Self, &T)) {
        self.whole(all.len() as u32);
        all.iter().for_each(|one| write(self, one));
    }

    /// Things without an order of their own.
    fn set<T: Ord>(&mut self, mut all: Vec<T>, write: impl FnMut(&mut Self, &T)) {
        arrange(&mut all, |one| one);
        self.list(&all, write);
    }

    /// Lines with ends, in the one order.
    fn rows(&mut self, mut rows: Vec<Row<Text>>) {
        settle(&mut rows);
        self.list(&rows, |text, row| {
            text.bytes(&row.key.0);
            row.ends.iter().for_each(|end| text.whole(*end));
        });
    }
}

struct Naming<'a> {
    model: &'a Model,
    circuit: &'a Circuit,
    /// The circuit without its channels.
    idle: &'a Circuit,
    root: &'a str,
}

impl Naming<'_> {
    /// A pin by its part's name and its number, or its own name.
    fn pin(&self, text: &mut Text, pin: u32) {
        text.word(part_name(self.model, self.root, self.circuit.pins[pin as usize].part));
        self.own_pin(text, pin);
    }

    fn own_pin(&self, text: &mut Text, pin: u32) {
        let name = &self.model.pin_names[pin as usize];
        match called(self.circuit, pin) {
            Called::Number(number) => {
                text.byte(0);
                text.whole(number);
            }
            Called::NumberAndName(number) => {
                text.byte(1);
                text.whole(number);
                text.word(name);
            }
            Called::Name => {
                text.byte(2);
                text.word(name);
            }
        }
    }

    /// The part and every part inside it, however deep.
    fn family(&self, part: u32) -> Vec<u32> {
        let parts = &self.circuit.parts;
        let is_in = |one: &u32| {
            let mut at = Some(*one);
            // No chain is longer than the list.
            parts.iter().find_map(|_| {
                let here = at?;
                at = parts[here as usize].inside;
                (here == part).then_some(())
            })
        };
        (0..parts.len() as u32).filter(|one| is_in(one).is_some()).collect()
    }

    fn part(&self, part: u32) -> Key {
        let family = self.family(part);
        // A pin is called from the part that is named, so that its own name is not in it. One of another part is called
        // from the circuit.
        let within = &self.model.part_paths[part as usize];
        let say = |text: &mut Text, pin: u32| {
            let owner = &self.model.part_paths[self.circuit.pins[pin as usize].part as usize];
            let below = if family.contains(&self.circuit.pins[pin as usize].part) { owner.strip_prefix(within.as_str()) } else { None };
            text.byte(below.is_some().into());
            text.word(below.unwrap_or(part_name(self.model, self.root, self.circuit.pins[pin as usize].part)));
            self.own_pin(text, pin);
        };
        let mut text = Text::of("part");
        let own = family.iter().map(|one| {
            let mut text = Text::default();
            text.word(self.model.part_paths[*one as usize].strip_prefix(within.as_str()).unwrap_or_default());
            self.numbers(&mut text, &self.circuit.parts[*one as usize], &say);
            let mut lines = Vec::new();
            for law in laws(self.idle, *one) {
                let mut line = Text::default();
                self.law(&mut line, &law, &[], &say);
                lines.push(line);
            }
            text.set(lines, |text, line| text.bytes(&line.0));
            text
        });
        text.set(own.collect(), |text, one| text.bytes(&one.0));

        let pins: Vec<u32> = (0..self.circuit.pins.len() as u32).filter(|pin| family.contains(&self.circuit.pins[*pin as usize].part)).collect();
        let is_own = |join: &&Join| join.by == By::Inside && pins.binary_search(&join.a).is_ok() && pins.binary_search(&join.b).is_ok();
        let joined = unite_all(self.circuit.pins.len(), self.circuit.joins.iter().filter(is_own).map(|join| [join.a, join.b]));
        text.rows(
            pins.iter()
                .map(|pin| {
                    let mut line = Text::default();
                    say(&mut line, *pin);
                    self.limits(&mut line, &self.circuit.pins[*pin as usize], &say);
                    Row { key: line, ends: [joined[*pin as usize]; 3] }
                })
                .collect(),
        );
        text.key()
    }

    /// Everything that a part says of itself.
    fn numbers(&self, text: &mut Text, part: &Part, say: &impl Fn(&mut Text, u32)) {
        // Which pins it has follows with them, and their order from the laws.
        let Part {
            kind,
            inside: _,
            first_pin: _,
            pins: _,
            resistance,
            capacitance,
            inductance,
            series_resistance,
            is_polarised,
            forward,
            softness,
            is_closed,
            position,
            contact_resistance,
            supply,
            back,
            draw,
            pins_current_most,
            thermal_resistance,
            seated_in: _,
            wire,
            source,
            regulator,
            actuator,
            rating,
        } = part;
        text.word(kind_word(*kind));
        for number in [resistance, capacitance, inductance, series_resistance, contact_resistance] {
            text.maybe(*number, Text::number);
        }
        text.byte((*is_polarised).into());
        text.maybe(*forward, |text, (volts, amperes)| {
            text.number(volts);
            text.real(amperes);
        });
        text.real(*softness);
        text.byte((*is_closed).into());
        text.real(*position);
        for pin in [supply, back] {
            text.maybe(*pin, say);
        }
        text.maybe(*draw, |text, draw| draw.into_iter().for_each(|one| text.real(one)));
        text.maybe(*pins_current_most, Text::real);
        text.maybe(*thermal_resistance, Text::real);
        text.maybe(*wire, |text, (area, length)| {
            text.real(area);
            text.real(length);
        });
        text.maybe(*source, |text, source| {
            let Source { plus, minus, volts, current_most, resistance, is_present } = source;
            say(text, plus);
            say(text, minus);
            text.number(volts);
            text.maybe(current_most, Text::real);
            text.number(resistance);
            text.byte(is_present.into());
        });
        text.maybe(*regulator, |text, regulator| {
            let Regulator { input, output, back, way, volts, input_least, input_most, dropout, efficiency_least, own, current_most } = regulator;
            [input, output, back].into_iter().for_each(|pin| say(text, pin));
            text.byte(way_byte(way));
            text.number(volts);
            text.real(input_least);
            for one in [input_most, dropout, efficiency_least, current_most] {
                text.maybe(one, Text::real);
            }
            text.number(own);
        });
        text.maybe(*actuator, |text, actuator| {
            let Actuator { joint: _, signal, supply, back, pulse, period, angle, speed_most, torque_stall, current_idle, current_stall } = actuator;
            [signal, supply, back].into_iter().for_each(|pin| say(text, pin));
            [pulse, period, angle].into_iter().flatten().for_each(|one| text.real(one));
            text.real(speed_most);
            [torque_stall, current_idle, current_stall].into_iter().for_each(|one| text.number(one));
        });
        rating.iter().for_each(|one| text.maybe(*one, Text::real));
    }

    /// Everything that a pin says of itself, but for its number and its name.
    fn limits(&self, text: &mut Text, pin: &Pin, say: &impl Fn(&mut Text, u32)) {
        let Pin {
            part: _,
            number: _,
            gpio,
            role,
            functions: Functions(functions),
            domain,
            is_logic_supply,
            survives,
            works,
            current_most,
            reads_high,
            reads_low,
            gives_high,
            gives_low,
            out_resistance,
            leak,
            capacitance,
            pull,
            pull_resistance,
        } = pin;
        text.maybe(*gpio, Text::byte);
        text.word(role_word(*role));
        text.byte(*functions);
        text.maybe(*domain, say);
        text.byte((*is_logic_supply).into());
        for one in survives.iter().chain(works).chain([current_most, reads_high, reads_low, gives_high, gives_low, leak]) {
            text.maybe(*one, Text::real);
        }
        for number in [out_resistance, capacitance, pull_resistance] {
            text.maybe(*number, Text::number);
        }
        text.byte(match pull {
            Pull::None => 0,
            Pull::Up => 1,
            Pull::Down => 2,
        });
    }

    /// A law with its numbers and the pins that it lies between.
    fn law(&self, text: &mut Text, law: &Law, channels: &[Channel], say: &impl Fn(&mut Text, u32)) {
        let Law { part: _, a, b, form, sort, when } = *law;
        say(text, a);
        say(text, b);
        text.byte(match sort {
            Sort::Edge => 0,
            Sort::Load => 1,
            Sort::Hold => 2,
        });
        text.byte(match when {
            When::Always => 0,
            When::OverTime => 1,
            When::Steady => 2,
        });
        match form {
            Form::Resists(ohms) => {
                text.byte(0);
                text.number(ohms);
            }
            Form::Stores(farads) => {
                text.byte(1);
                text.number(farads);
            }
            Form::Coils(henries) => {
                text.byte(2);
                text.number(henries);
            }
            Form::Passes { volts, amperes, softness } => {
                text.byte(3);
                text.number(volts);
                text.real(amperes);
                text.real(softness);
            }
            Form::Switches { is_closed } => {
                text.byte(4);
                text.byte(is_closed.into());
            }
            Form::Follows => text.byte(5),
            Form::Feeds { volts, ohms } => {
                text.byte(6);
                text.number(volts);
                text.number(ohms);
            }
            Form::Holds(volts) => {
                text.byte(7);
                text.number(volts);
            }
            Form::Takes(amperes) => {
                text.byte(8);
                amperes.into_iter().for_each(|one| text.real(one));
            }
            Form::Converts { way, efficiency_least, own } => {
                text.byte(9);
                text.byte(way_byte(way));
                text.maybe(efficiency_least, Text::real);
                text.number(own);
            }
            Form::Drives { ohms, low } => {
                text.byte(10);
                text.number(ohms);
                say(text, low);
                // Which states the pin has is its channel's to say.
                let mut lines = Vec::new();
                for channel in channels.iter().filter(|channel| channel.pin == a) {
                    let Channel { controller: _, pin: _, kind, period, unarmed } = *channel;
                    let mut line = Text::default();
                    line.byte(match kind {
                        ChannelKind::Level => 0,
                        ChannelKind::Pwm => 1,
                    });
                    line.maybe(period, Text::real);
                    line.byte(match unarmed {
                        Unarmed::Low => 0,
                        Unarmed::High => 1,
                        Unarmed::Open => 2,
                    });
                    lines.push(line);
                }
                text.set(lines, |text, line| text.bytes(&line.0));
            }
        }
    }

    /// The sets of two or more pins of real parts that touch.
    fn joined(&self, sets: &Sets) -> Key {
        let is_real = |pin: &u32| is_real(self.circuit.parts[self.circuit.pins[*pin as usize].part as usize].kind);
        let real: Vec<u32> = (0..self.circuit.pins.len() as u32).filter(is_real).collect();
        let mut sizes = vec![0u32; sets.touch.len()];
        real.iter().for_each(|pin| sizes[sets.touch[*pin as usize] as usize] += 1);
        let touching = real.iter().map(|pin| (pin, sets.touch[*pin as usize])).filter(|(_, set)| sizes[*set as usize] > 1);
        let mut text = Text::of("joined");
        text.rows(
            touching
                .map(|(pin, set)| {
                    let mut line = Text::default();
                    self.pin(&mut line, *pin);
                    Row { key: line, ends: [set; 3] }
                })
                .collect(),
        );
        text.key()
    }

    fn nets(&self, parts: &[Key]) -> Vec<Key> {
        let sets = net_sets(self.circuit);
        let mut named: Vec<u32> = self.circuit.nets.iter().flat_map(|net| net.pins.iter().copied()).collect();
        named.sort_unstable();
        named.dedup();
        let name = |net: &Net| {
            let Net { pins, role, volts } = net;
            let mut text = Text::of("net");
            text.byte(match role {
                NetRole::Signal => 0,
                NetRole::Power => 1,
                NetRole::Ground => 2,
            });
            text.maybe(*volts, Text::real);
            let is_reached = |pin: &&u32| pins.first().is_some_and(|first| sets[*first as usize] == sets[**pin as usize]);
            let reached = named.iter().filter(is_reached).map(|pin| {
                let mut line = Text::default();
                self.pin(&mut line, *pin);
                line.0.extend(parts[self.circuit.pins[*pin as usize].part as usize].0);
                line
            });
            text.set(reached.collect(), |text, line| text.bytes(&line.0));
            text.key()
        };
        self.circuit.nets.iter().map(name).collect()
    }

    fn islands(&self, found: &Found) -> Vec<Key> {
        let Found { sets, laws, islands, holdings } = found;
        let metal = |pin: u32| sets.metal[pin as usize];
        let is_held = held_metals(self.circuit, sets, laws);
        let mut home = vec![None; is_held.len()];
        for (at, island) in islands.iter().enumerate() {
            island.metals.iter().for_each(|metal| home[*metal as usize] = Some(at));
        }
        let ground = self.circuit.ground.map(metal);
        name_in_order(islands, |at, island, read: &[Key]| {
            // Its laws, and the holds that give its edge its volts, down to the ground.
            let mut lines = island.laws.clone();
            let mut edge = island.held.clone();
            let mut next = 0;
            while let Some(one) = edge.get(next).copied() {
                next += 1;
                for (place, law) in laws.iter().enumerate().filter(|(_, law)| law.sort == Sort::Hold && metal(law.a) == one) {
                    if is_held[metal(law.b) as usize] && !lines.contains(&(place as u32)) {
                        lines.push(place as u32);
                        if !edge.contains(&metal(law.b)) {
                            edge.push(metal(law.b));
                        }
                    }
                }
            }
            let line = |place: &u32| {
                let law = &laws[*place as usize];
                let mut line = Text::default();
                self.law(&mut line, law, &self.circuit.channels, &|text, pin| self.pin(text, pin));
                let ends = ends(law).map(metal);
                for end in ends {
                    line.byte((ground == Some(end)).into());
                    // What a load takes is nought while nothing holds its other end, so whether anything does is in the name.
                    line.byte(match home[end as usize].filter(|other| *other != at && law.sort == Sort::Load).map(|other| holdings[other]) {
                        None => 0,
                        Some(Holding::Always) => 1,
                        Some(Holding::Sometimes) => 2,
                        Some(Holding::Never) => 3,
                    });
                }
                Row { key: line, ends }
            };
            let mut text = Text::of("island");
            text.rows(lines.iter().map(line).collect());
            text.set(read.to_vec(), |text, key| text.bytes(&key.0));
            text.key()
        })
    }

    fn circuit(&self, islands: &[Key], nets: &[Key]) -> Key {
        let mut text = Text::of("circuit");
        for keys in [islands, nets] {
            text.set(keys.to_vec(), |text, key| text.bytes(&key.0));
        }
        text.key()
    }
}

fn way_byte(way: Way) -> u8 {
    match way {
        Way::Linear => 0,
        Way::Switching => 1,
    }
}

/// The schema's own words, so that a kind that is put between others changes no name.
fn kind_word(kind: Kind) -> &'static str {
    match kind {
        Kind::Resistor => "resistor",
        Kind::Capacitor => "capacitor",
        Kind::Inductor => "inductor",
        Kind::Diode => "diode",
        Kind::Led => "led",
        Kind::Switch => "switch",
        Kind::Button => "button",
        Kind::Potentiometer => "potentiometer",
        Kind::Transistor => "transistor",
        Kind::Source => "source",
        Kind::Battery => "battery",
        Kind::Regulator => "regulator",
        Kind::Fuse => "fuse",
        Kind::Crystal => "crystal",
        Kind::Connector => "connector",
        Kind::Wire => "wire",
        Kind::Breadboard => "breadboard",
        Kind::Module => "module",
        Kind::Chip => "chip",
        Kind::Servo => "servo",
        Kind::Motor => "motor",
        Kind::Sensor => "sensor",
    }
}

fn role_word(role: Role) -> &'static str {
    match role {
        Role::Passive => "passive",
        Role::PowerIn => "power_in",
        Role::PowerOut => "power_out",
        Role::Power => "power",
        Role::Ground => "ground",
        Role::Input => "input",
        Role::Output => "output",
        Role::Bidirectional => "bidirectional",
        Role::OpenDrain => "open_drain",
        Role::Analog => "analog",
        Role::NoConnect => "no_connect",
    }
}
