//! Joins two pins of a circuit with a wire, or takes one out, by changing the text of the file that the model starts in. The
//! assistant asks for it by two names, and a finger that goes from pin to pin asks the same function.
//!
//! Nothing here decides: `protocol/wiring.rs` says which pin a name means, where each end of the wire goes and what the wire is
//! for. The new text is read by the reader of every circuit, and unless it is the same circuit but for that wire, it is not
//! handed out.

use std::collections::BTreeSet;
use std::sync::Arc;

use super::circuit::{By, Kind, NetRole, Stands};
use super::joined::part_name;
use super::open::{self, OpenCircuit};
use super::usd::Written;
use super::wiring::{NoEnd, is_between, is_taken, role_between, sets, the_one};
use super::{holes_for_wire, names};
use crate::engine::{ProjectFile, on_deep_stack, planner};
use crate::reads::{Files, Planner, ProjectFiles, folder};
use crate::usd::{self, text};

/// What became of a wire.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct WireChange {
    /// The new text of the file that the model starts in. `None`: nothing changes, and `said` is why, in one sentence.
    pub text: Option<String>,
    /// What was joined or taken out and where its ends are or were, whether that is what is meant, and which rules have not passed.
    pub said: String,
}

const JUMPER: &str = "electronics/jumper.usda";
/// How many names are told where more would do.
const MOST_TOLD: usize = 8;

type Known<T> = Result<T, String>;

/// Joins two pins with a jumper, or takes the one between them out. `start` is the path of the file that the model starts in, which
/// is among `files`. A pin goes by its part and its own name, as `Pico GP15`, or by the path of its prim, and a hole likewise, as
/// `Board a20`. To take a wire out, `from` may be the wire's own name, and then `to` is empty.
#[uniffi::export]
pub fn connect_pins(files: Vec<ProjectFile>, start: String, from: String, to: String, remove: bool) -> WireChange {
    let done = on_deep_stack(|| Ok(change(files, &start, &from, &to, remove))).unwrap_or_else(|error| Err(error.to_string()));
    match done {
        Ok((text, said)) => WireChange { text: Some(text), said },
        Err(why) => WireChange { text: None, said: why },
    }
}

struct Project {
    files: ProjectFiles,
    planner: Planner,
    start: String,
}

impl Project {
    fn read(&self, text: &str) -> Known<open::Reading> {
        let mut files = self.files.clone();
        files.set(&self.start, text.as_bytes());
        let files: Arc<dyn Files> = Arc::new(files);
        let stage = usd::opened(&self.planner, &files, &self.start).map_err(|error| error.to_string())?;
        open::read(&stage).map_err(|refused| refused.to_string())
    }
}

fn change(files: Vec<ProjectFile>, start: &str, from: &str, to: &str, remove: bool) -> Known<(String, String)> {
    let mut project = Project { files: ProjectFiles::default(), planner: planner(), start: start.to_owned() };
    for file in &files {
        if let Some(bytes) = &file.bytes {
            project.files.set(&file.path, bytes);
        }
    }
    if usd::is_script(start) {
        return Err("This circuit is written as a script, so its text says what is joined. Join the two pins with a <trace> in it, or in the part's connections.".to_owned());
    }
    let bytes = project.files.read(start).filter(|_| usd::is_layer(start)).ok_or("This model has no circuit, so there is nothing to join.")?;
    let text = std::str::from_utf8(&bytes).map_err(|_| "The file that the model starts in is no text, so no wire can be put in.")?;
    let before = project.read(text)?;
    if before.circuits.is_empty() {
        return Err(before.newer.first().map_or("This model has no circuit, so there is nothing to join.".to_owned(), |newer| format!("{newer}.")));
    }
    let made = if remove { taken_out(&before.circuits, text, from, to)? } else { joined(&before.circuits, text, start, from, to)? };
    let after = project.read(&made.text).map_err(|why| format!("The circuit could not be read any more after that: {why}"))?;
    let old = &before.circuits[made.circuit];
    let new = after.circuits.iter().find(|one| one.path == old.path).filter(|new| is_same_but(old, new, &made.wire, remove));
    if new.is_none() || after.circuits.len() != before.circuits.len() {
        return Err("The wire alone could not be changed in this file, so nothing was.".to_owned());
    }
    let open = open::said(Ok(after));
    let said = open.circuits.iter().find(|one| one.path == old.path).map_or_else(|| open.problems.join(" "), stands);
    Ok((made.text, format!("{}\n{said}", made.said)))
}

/// A text with a wire more or less.
struct Made {
    text: String,
    /// The path of the wire's prim.
    wire: String,
    circuit: usize,
    said: String,
}

fn joined(circuits: &[Written], text: &str, start: &str, from: &str, to: &str) -> Known<Made> {
    let (at, [a, b]) = pins(circuits, from, to)?;
    let of = &circuits[at];
    let circuit = &of.model.circuit;
    let sets = sets(circuit);
    if sets.touch[a as usize] == sets.touch[b as usize] {
        return Err(format!("{} and {} are joined already.", called(of, a), called(of, b)));
    }
    let places: Vec<_> = of.pin_places.iter().copied().map(Some).collect();
    let ends = holes_for_wire(circuit, &sets, &places, a, b).map_err(|(pin, why)| {
        let pin = called(of, pin);
        match why {
            NoEnd::Taken => format!("Something is in {pin} already, and it takes one end. Take that out, or bring both to one strip of the breadboard."),
            NoEnd::Covered => format!("A part lies over {pin}, so no wire gets there."),
            NoEnd::Full => format!("Every hole that {pin} touches is taken or lies under a part."),
        }
    })?;
    let role = role_between(circuit, &sets.metal, a, b);
    // As the leads of a servo are.
    let (word, colour) = match role {
        NetRole::Ground => ("Ground", "0.12, 0.05, 0.02"),
        NetRole::Power => ("Power", "0.7, 0.03, 0.03"),
        NetRole::Signal => ("Signal", "1, 0.35, 0.02"),
    };
    let is_used = |name: &str| {
        let path = format!("{}/{name}", of.path);
        let is_there = |other: &String| other.strip_prefix(&path).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
        text::has(text, &path) || of.model.part_paths.iter().chain(&of.net_paths).any(is_there)
    };
    let wire = std::iter::once(format!("Wire{word}")).chain((2..).map(|more| format!("Wire{word}{more}"))).find(|name| !is_used(name));
    let wire = wire.unwrap_or_default();
    let up = "../".repeat(folder(start).split('/').filter(|name| !name.is_empty()).count());
    let reference = if up.is_empty() { format!("./{JUMPER}") } else { format!("{up}{JUMPER}") };
    let seat = |name: &str, pin: u32| {
        let hole = &of.pin_paths[pin as usize];
        format!("        over \"{name}\"\n        {{\n            rel {} = <{hole}>\n        }}\n", names::SEAT)
    };
    let lines = format!(
        "def Xform \"{wire}\" (\n    prepend references = @{reference}@\n)\n{{\n    color3f[] primvars:displayColor = [({colour})]\n\n    over \"Pins\"\n    {{\n{}\n{}    }}\n}}\n",
        seat("A", ends[0]),
        seat("B", ends[1]),
    );
    let text = text::with(text, &of.path, &lines).ok_or_else(|| elsewhere(&of.path))?;
    let said = format!("{wire} joins {} to {}. Its ends are in {} and {}.", called(of, a), called(of, b), called(of, ends[0]), called(of, ends[1]));
    Ok(Made { text, wire: format!("{}/{wire}", of.path), circuit: at, said })
}

fn taken_out(circuits: &[Written], text: &str, from: &str, to: &str) -> Known<Made> {
    let (at, part) = if to.trim().is_empty() {
        let is_it = |of: &Written, part: u32| {
            let name = part_name(&of.model, &of.path, part);
            of.model.part_paths[part as usize] == from.trim() || name.eq_ignore_ascii_case(from.trim())
        };
        let mut found = all_wires(circuits).filter(|(at, part)| is_it(&circuits[*at], *part));
        found.next().filter(|_| found.next().is_none()).ok_or_else(|| format!("No wire is called “{}”. {}", from.trim(), wires(circuits)))?
    } else {
        let (at, [a, b]) = pins(circuits, from, to)?;
        let of = &circuits[at];
        let metal = sets(&of.model.circuit).metal;
        let between: Vec<u32> = (0..of.model.circuit.parts.len() as u32).filter(|part| is_between(&of.model.circuit, &metal, *part, a, b)).collect();
        match between.as_slice() {
            [one] => (at, *one),
            [] => return Err(format!("No single wire goes from {} to {}. {}", called(of, a), called(of, b), wires(circuits))),
            several => {
                let names: Vec<&str> = several.iter().map(|part| part_name(&of.model, &of.path, *part)).collect();
                return Err(format!("Several wires go from {} to {}: {}. Say which by its name.", called(of, a), called(of, b), names.join(", ")));
            }
        }
    };
    let of = &circuits[at];
    let wire = of.model.part_paths[part as usize].clone();
    let text = text::without(text, &wire).ok_or_else(|| elsewhere(&wire))?;
    Ok(Made { text, said: format!("{} is out. It went{}.", part_name(&of.model, &of.path, part), run(of, part)), wire, circuit: at })
}

fn elsewhere(path: &str) -> String {
    format!("{path} is not written in the file that the model starts in, so its wires are changed in the file that has it.")
}

fn all_wires(circuits: &[Written]) -> impl Iterator<Item = (usize, u32)> + '_ {
    let of = |(at, of): (usize, &'_ Written)| {
        let is_wire = |part: &u32| of.model.circuit.parts[*part as usize].kind == Kind::Wire;
        (0..of.model.circuit.parts.len() as u32).filter(is_wire).map(|part| (at, part)).collect::<Vec<_>>()
    };
    circuits.iter().enumerate().flat_map(of)
}

/// What the wires are called and where each goes, for whoever named another.
fn wires(circuits: &[Written]) -> String {
    let all: Vec<String> = all_wires(circuits).map(|(at, part)| format!("{}{}", part_name(&circuits[at].model, &circuits[at].path, part), run(&circuits[at], part))).collect();
    if all.is_empty() { "There is no wire.".to_owned() } else { format!("The wires are: {}.", all.join("; ")) }
}

/// ` from … to …`, for a wire.
fn run(of: &Written, part: u32) -> String {
    let circuit = &of.model.circuit;
    let first = circuit.parts[part as usize].first_pin;
    let seat = |pin: u32| {
        let join = circuit.joins.iter().find(|join| join.by == By::Seat && (join.a == pin || join.b == pin));
        join.map_or("nowhere".to_owned(), |join| called(of, if join.a == pin { join.b } else { join.a }))
    };
    format!(" from {} to {}", seat(first), seat(first + 1))
}

/// A pin by its part and its own name in the file, with what is printed on it where that is another word.
fn called(of: &Written, pin: u32) -> String {
    let own = own_name(of, pin);
    let printed = &of.model.pin_names[pin as usize];
    let part = part_name(&of.model, &of.path, of.model.circuit.pins[pin as usize].part);
    if own == printed { format!("{part} {own}") } else { format!("{part} {own} ({printed})") }
}

/// The name of a pin's prim.
fn own_name(of: &Written, pin: u32) -> &str {
    let path = &of.pin_paths[pin as usize];
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}

// ---- Which pin a name means

/// Both pins, in the one circuit that has them.
fn pins(circuits: &[Written], from: &str, to: &str) -> Known<(usize, [u32; 2])> {
    let mut found = Vec::new();
    let mut refused = Vec::new();
    for (at, of) in circuits.iter().enumerate() {
        match pin(of, from).and_then(|a| Ok([a, pin(of, to)?])) {
            Ok(both) => found.push((at, both)),
            Err(why) => refused.push(why),
        }
    }
    match (found.as_slice(), refused.into_iter().next()) {
        ([one], _) => Ok(*one),
        ([], Some(why)) => Err(why),
        _ => Err("Several circuits of this model have both pins. Give the paths of their prims.".to_owned()),
    }
}

/// A word without what people write in different ways.
fn plain(word: &str) -> String {
    word.chars().filter(|letter| letter.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// How well the words fit a pin: its part and its name, its name alone, and the same by a name without the number behind it, as
/// `GND` for every ground of a Pico.
fn fit(of: &Written, words: &[String], pin: u32) -> Option<u8> {
    let circuit = &of.model.circuit;
    let one = &circuit.pins[pin as usize];
    let part = part_name(&of.model, &of.path, one.part);
    let last = part.rsplit_once('/').map_or(part, |(_, last)| last);
    let parts = [plain(part), plain(last), plain(&of.part_models[one.part as usize])];
    let own = plain(own_name(of, pin));
    let mut names = vec![plain(&of.model.pin_names[pin as usize])];
    names.extend(one.number.map(|number| number.to_string()));
    // No name of USD begins with a digit, so the pin `3V3` is called `P3V3` there.
    names.extend(own.strip_prefix('p').filter(|rest| rest.starts_with(|first: char| first.is_ascii_digit())).map(str::to_owned));
    let stem = own.trim_end_matches(|last: char| last.is_ascii_digit()).to_owned();
    names.push(own);
    let is_part = |words: &[String]| parts.contains(&words.concat());
    let fits = |is_pin: &dyn Fn(&[String]) -> bool| {
        let is_both = (1..words.len()).any(|at| (is_part(&words[..at]) && is_pin(&words[at..])) || (is_pin(&words[..at]) && is_part(&words[at..])));
        if is_both { Some(1) } else { is_pin(words).then_some(0) }
    };
    fits(&|words| names.contains(&words.concat())).map(|well| well + 2).or_else(|| fits(&|words| !stem.is_empty() && stem == words.concat()))
}

fn pin(of: &Written, name: &str) -> Known<u32> {
    let name = name.trim();
    if let Some(pin) = of.pin_paths.iter().position(|path| path == name) {
        return Ok(pin as u32);
    }
    let circuit = &of.model.circuit;
    // The pins of a wire are where it goes, and nobody gets to those inside a module.
    let can_be_meant = |pin: &u32| {
        let part = &circuit.parts[circuit.pins[*pin as usize].part as usize];
        part.kind != Kind::Wire && part.inside.is_none()
    };
    let small = |word: &&str| !["", "pin", "hole", "the", "of", "on", "in", "s"].contains(&word.to_lowercase().as_str());
    let words: Vec<String> = name.split(|letter: char| letter.is_whitespace() || "./,:'’()".contains(letter)).filter(small).map(plain).filter(|word| !word.is_empty()).collect();
    let mut all: Vec<u32> = (0..circuit.pins.len() as u32).filter(can_be_meant).collect();
    // Of pins that are one metal, one that is free is the better answer.
    all.sort_by_key(|pin| is_taken(circuit, *pin));
    let mut fits: Vec<(u8, u32)> = all.iter().filter_map(|pin| Some((fit(of, &words, *pin)?, *pin))).collect();
    let metal = sets(circuit).metal;
    let with_metal: Vec<(u8, u32)> = fits.iter().map(|(well, pin)| (*well, metal[*pin as usize])).collect();
    if let Some(at) = the_one(&with_metal) {
        return Ok(fits[at].1);
    }
    let best = fits.iter().map(|(well, _)| *well).max();
    fits.retain(|(well, _)| Some(*well) == best);
    fits.sort_by_key(|(_, pin)| *pin);
    if !fits.is_empty() {
        return Err(format!("“{name}” could be {}. Say which.", list(fits.iter().map(|(_, pin)| called(of, *pin)), "or")));
    }
    let is_said = |part: &u32| {
        let own = part_name(&of.model, &of.path, *part);
        words.iter().any(|word| *word == plain(own)) && all.iter().any(|pin| circuit.pins[*pin as usize].part == *part)
    };
    let Some(part) = (0..circuit.parts.len() as u32).find(is_said) else {
        let mut parts: Vec<String> = Vec::new();
        for pin in &all {
            let part = part_name(&of.model, &of.path, circuit.pins[*pin as usize].part).to_owned();
            if !parts.contains(&part) {
                parts.push(part);
            }
        }
        parts.sort();
        return Err(format!("There is no pin “{name}”. Give a part and its pin. The parts are {}.", list(parts.into_iter(), "and")));
    };
    let own = (0..circuit.pins.len() as u32).filter(|pin| circuit.pins[*pin as usize].part == part).map(|pin| own_name(of, pin).to_owned());
    // The forty of a board are told whole, since the next try needs them, and the holes of a breadboard by how they are named.
    let has = if circuit.parts[part as usize].kind == Kind::Breadboard {
        let own: Vec<String> = own.collect();
        format!("Its holes go by the letter of their column and the number of their row, from {} on", own.first().cloned().unwrap_or_default())
    } else {
        format!("Its pins are {}", own.collect::<Vec<_>>().join(", "))
    };
    Err(format!("{} has no pin “{name}”. {has}.", part_name(&of.model, &of.path, part)))
}

fn list(all: impl Iterator<Item = String>, and: &str) -> String {
    let mut all: Vec<String> = all.collect();
    let more = all.len().saturating_sub(MOST_TOLD);
    all.truncate(MOST_TOLD);
    let last = if more > 0 { format!("{more} more") } else { all.pop().unwrap_or_default() };
    if all.is_empty() { last } else { format!("{} {and} {last}", all.join(", ")) }
}

// ---- What is told, and what is held against the old circuit

/// How the circuit stands after the change.
fn stands(open: &OpenCircuit) -> String {
    let mut said = Vec::new();
    if !open.says_both {
        said.push("Nothing says what is meant to be joined, so nobody can hold the wires against it.".to_owned());
    } else if open.not_as_meant.is_empty() {
        said.push("It is wired as its nets say.".to_owned());
    } else {
        said.push(format!("It is NOT wired as its nets say. {}", open.not_as_meant.join(" ")));
    }
    let left: Vec<String> = open.rules.iter().filter(|rule| rule.stands != Stands::Passed).map(|rule| {
        let word = if rule.stands == Stands::Failed { "failed" } else { "not known" };
        let is_safety = if rule.is_safety { ", a rule of safety" } else { "" };
        format!("- {} ({word}{is_safety}): {}", rule.id, rule.sentences.join(" "))
    }).collect();
    said.push(if left.is_empty() { "Every rule of wiring passes.".to_owned() } else { format!("These rules have not passed:\n{}", left.join("\n")) });
    said.join("\n")
}

/// Whether the new circuit is the old one with the wire, or without it.
fn is_same_but(old: &Written, new: &Written, wire: &str, is_out: bool) -> bool {
    let is_of_wire = |path: &str| path.strip_prefix(wire).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    let has_wire = |of: &Written| of.model.part_paths.iter().any(|path| path == wire);
    let said = |of: &Written| -> BTreeSet<String> {
        let circuit = &of.model.circuit;
        let pin = |pin: u32| of.pin_paths[pin as usize].as_str();
        let kept = |path: &&String| !is_of_wire(path);
        let mut all: BTreeSet<String> = of.model.part_paths.iter().chain(&of.pin_paths).chain(&of.net_paths).chain(&of.channel_paths).filter(kept).cloned().collect();
        all.extend(circuit.joins.iter().filter(|join| ![join.a, join.b].iter().any(|end| is_of_wire(pin(*end)))).map(|join| {
            let ends = [pin(join.a), pin(join.b)];
            format!("{:?} {} {}", join.by, ends[0], ends[1])
        }));
        all.extend(circuit.nets.iter().zip(&of.net_paths).map(|(net, path)| format!("{path} {:?} {:?} {:?}", net.role, net.volts, net.pins.iter().map(|one| pin(*one)).collect::<Vec<_>>())));
        all.extend(of.model.sources_of_numbers.iter().filter(|number| !is_of_wire(&number.path)).map(|number| format!("{number:?}")));
        all.extend(of.programs.iter().map(|program| format!("{} {:?}", program.path, program.values)));
        all.insert(format!("{:?} {:?}", circuit.ground.map(pin), of.inner));
        all
    };
    has_wire(old) == is_out && has_wire(new) != is_out && said(old) == said(new)
}
