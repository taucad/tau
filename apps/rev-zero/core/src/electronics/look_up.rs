//! Tells a model of the parts that come with the app: which there are, and of one how a file uses it, its pins and its numbers.
//!
//! Nothing here decides: all of it is read from the files of the library by the reader of every circuit. How a part is put on
//! a breadboard is told as the example of the app does it, and what a number means and counts in is what `names.rs` says of it.

use std::fmt::Write as _;
use std::sync::Arc;

use openusd::sdf::Path;
use openusd::usd::Stage;
use openusd::vt::Value;

use super::circuit::Kind;
#[cfg(feature = "scripts")]
use super::circuit::Role;
use super::joined::part_name;
use super::names::{self, Name, SCHEMAS};
use super::open;
use super::usd::Written;
use super::{Basis, lines};
use crate::engine::{EngineError, on_deep_stack, planner};
use crate::reads::{Files, Planner, ProjectFiles, library_file, library_files};
#[cfg(feature = "scripts")]
use crate::tscircuit::{Bought, BoughtPin};
use crate::usd;

/// The example that shows how the parts are put together.
const EXAMPLE: &str = include_str!("../../../content/examples/servo-on-a-pico/servo-on-a-pico.usda");
const ENTRY: &str = "look-up.usda";
/// Where a part stands while it is looked at.
const ROOT: &str = "/Look/Part";
/// More pins than these that are one metal are told by the first and the last.
const MOST_NAMED: usize = 12;

/// The parts of circuits that every project has: all of them, one line each, for an empty text or one that fits several, and one
/// of them with all that a file needs to know of it. A part goes by its file, its kind or what a shop calls it.
#[uniffi::export]
pub fn look_up_part(query: String) -> String {
    on_deep_stack(|| Ok(told(&query))).unwrap_or_else(|error| error.to_string())
}

struct Part {
    /// Its file, as `electronics/sg90.usda`.
    file: String,
    stage: Stage,
    of: Written,
}

fn told(query: &str) -> String {
    let planner = planner();
    let all: Result<Vec<Part>, EngineError> = library_files().into_iter().filter(|file| file.starts_with("electronics/")).map(|file| look(&planner, file)).collect();
    let all = match all {
        Ok(all) => all,
        Err(error) => return format!("The library cannot be read. {error}"),
    };
    let asked = plain(query);
    let is_asked = |part: &&Part| [&part.file, kind(part), &part.of.part_models[0]].iter().any(|name| plain(name).contains(&asked));
    // A file that is named is that one, also when its name is a part of others.
    let named = all.iter().find(|part| plain(&part.file) == asked || plain(stem(&part.file)) == asked);
    let found: Vec<&Part> = named.map_or_else(|| all.iter().filter(is_asked).collect(), |one| vec![one]);
    match found.as_slice() {
        [one] => one_part(&planner, one),
        [] => format!("The library has no part “{}”. It has:\n{}", query.trim(), rows(&all.iter().collect::<Vec<_>>())),
        several => format!("{}\nAsk for one by its file to get its pins and numbers.", rows(several)),
    }
}

/// Reads a part by the reader of circuits: alone in one.
fn look(planner: &Planner, file: String) -> Result<Part, EngineError> {
    let text = format!(
        "#usda 1.0\n(\n    metersPerUnit = 0.001\n    kilogramsPerUnit = 1\n    upAxis = \"Z\"\n)\n\ndef Xform \"Look\" (\n    prepend apiSchemas = [\"{}\"]\n)\n{{\n    uniform int {} = {}\n\n    def Xform \"Part\" (\n        prepend references = @./{file}@\n    )\n    {{\n    }}\n}}\n",
        names::CIRCUIT, names::SCHEMA, names::VERSION,
    );
    let (stage, of) = read(planner, &text)?;
    Ok(Part { file, stage, of })
}

/// Every part that a circuit's script can name by what a shop calls it. What belongs to a breadboard is none of them.
#[cfg(feature = "scripts")]
pub(crate) fn bought() -> &'static [Bought] {
    static BOUGHT: std::sync::OnceLock<Vec<Bought>> = std::sync::OnceLock::new();
    BOUGHT.get_or_init(|| {
        let planner = planner();
        let files = library_files().into_iter().filter(|file| file.starts_with("electronics/"));
        // The library comes with the app, and `core/examples/electronics_library.rs` reads all of it.
        let parts = files.filter_map(|file| look(&planner, file).ok());
        parts.filter(|part| !matches!(part.of.model.circuit.parts[0].kind, Kind::Breadboard | Kind::Wire)).map(|part| as_bought(&part)).collect()
    })
}

#[cfg(feature = "scripts")]
fn as_bought(part: &Part) -> Bought {
    let circuit = &part.of.model.circuit;
    let own = pins(part);
    let minus = circuit.parts[0].source.as_ref().and_then(|source| own.iter().position(|pin| *pin as u32 == source.minus));
    let pin = |pin: &usize| BoughtPin {
        path: below(&part.of.pin_paths[*pin]).to_owned(),
        name: part.of.model.pin_names[*pin].clone(),
        number: circuit.pins[*pin].number,
        place: part.of.pin_places[*pin],
        is_ground: circuit.pins[*pin].role == Role::Ground,
    };
    Bought { file: part.file.clone(), model: part.of.part_models[0].clone(), pins: own.iter().map(pin).collect(), minus }
}

fn read(planner: &Planner, text: &str) -> Result<(Stage, Written), EngineError> {
    let mut files = ProjectFiles::default();
    files.set(ENTRY, text.as_bytes());
    let files: Arc<dyn Files> = Arc::new(files);
    let stage = usd::opened(planner, &files, ENTRY)?;
    let failed = |reason: String| EngineError::Geometry { reason };
    let of = open::read(&stage).map_err(|refused| failed(refused.to_string()))?.circuits.pop();
    Ok((stage, of.ok_or_else(|| failed("A part of the library is no circuit.".to_owned()))?))
}

fn plain(text: &str) -> String {
    text.chars().filter(|letter| letter.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

fn stem(file: &str) -> &str {
    file.trim_start_matches("electronics/").trim_end_matches(".usda")
}

fn kind(part: &Part) -> &'static str {
    word(&names::KINDS, &part.of.model.circuit.parts[0].kind)
}

/// The word of the file for one of a list.
fn word<T: PartialEq>(list: &[(&'static str, T)], is: &T) -> &'static str {
    list.iter().find(|(_, known)| known == is).map_or("", |(word, _)| word)
}

/// The pins of the part itself, without those of what is inside it.
fn pins(part: &Part) -> Vec<usize> {
    let circuit = &part.of.model.circuit;
    (0..circuit.pins.len()).filter(|pin| circuit.pins[*pin].part == 0).collect()
}

/// A path below the part, without what is the same in all of them.
fn below(path: &str) -> &str {
    path.strip_prefix(ROOT).map_or(path, |rest| rest.trim_start_matches('/'))
}

fn own_name(part: &Part, pin: usize) -> &str {
    let path = &part.of.pin_paths[pin];
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}

fn rows(all: &[&Part]) -> String {
    let row = |part: &&Part| {
        let own = pins(part);
        let has = if own.len() > MOST_NAMED { format!("{} pins", own.len()) } else { format!("pins {}", own.iter().map(|pin| own_name(part, *pin)).collect::<Vec<_>>().join(", ")) };
        format!("- {}: {} ({}), {has}", part.file, part.of.part_models[0], kind(part))
    };
    all.iter().map(row).collect::<Vec<_>>().join("\n")
}

fn one_part(planner: &Planner, part: &Part) -> String {
    let mut out = format!("{}: {} ({}).\n", part.file, part.of.part_models[0], kind(part));
    // Writing to a string cannot fail.
    let _ = write!(out, "\nTo use it, from a file beside the folder electronics:\n{}", placed(planner, part));
    let _ = write!(out, "\n{}{}", pins_told(part), numbers_told(part));
    out
}

/// How the example refers to the part, where it stands there and in what it is plugged.
fn placed(planner: &Planner, part: &Part) -> String {
    let reference = |name: &str| format!("def Xform \"{name}\" (prepend references = @./{}@)", part.file);
    let kind = part.of.model.circuit.parts[0].kind;
    // The library calls the prim of each part by a word that a file can take over.
    let own = library_file(part.file.clone()).unwrap_or_default();
    let own = own.split_once("defaultPrim = \"").and_then(|(_, rest)| rest.split_once('"')).map_or("Part", |(name, _)| name);
    let loose = format!("  {}\nEach of its pins is loose and takes one wire. It lies beside the breadboard, where its xformOp:translate puts it.\n", reference(own));
    let Ok((stage, example)) = read(planner, EXAMPLE) else { return loose };
    let model = &example.model;
    // Which part of the example is this one: the one that a shop calls the same.
    let is_it = |at: &usize| example.part_models[*at] == part.of.part_models[0] && model.circuit.parts[*at].inside.is_none();
    let Some(at) = (0..model.circuit.parts.len()).find(is_it) else { return loose };
    let place = |part: usize| -> Option<[f64; 3]> {
        match stage.prim(model.part_paths[part].as_str()).ok()?.attribute("xformOp:translate").get::<Value>().ok()? {
            Some(Value::Vec3d(at)) => Some(at.into()),
            _ => None,
        }
    };
    let name = part_name(model, &example.path, at as u32);
    let mut out = format!("  {}\n", reference(name));
    if kind == Kind::Wire {
        out.push_str("connect_pins writes it and chooses its holes. Its two ends are the pins A and B, each with a rel tau:elec:pin:seat to what it is in.\n");
        return out;
    }
    let numbers = |at: [f64; 3]| at.map(|along| ((along * 1000.0).round() / 1000.0).to_string()).join(", ");
    if let Some(at) = place(at) {
        let _ = writeln!(out, "In the example that comes with the app it has double3 xformOp:translate = ({}), in millimetres.", numbers(at));
    }
    let board = model.circuit.parts.iter().position(|part| part.kind == Kind::Breadboard);
    if let (Some(into), Some(own)) = (model.circuit.parts[at].seated_in, place(at)) {
        let into = into as usize;
        let from = place(into).unwrap_or_default();
        // One further along each way, and the two on either side of the middle.
        let holes = ["a1", "b1", "a2", "e1", "f1"].map(|name| {
            let hole = example.pin_paths.iter().position(|path| *path == format!("{}/Pins/{name}", model.part_paths[into]));
            let at = hole.map(|hole| example.pin_places[hole]).unwrap_or_default();
            format!("{name} ({})", numbers(std::array::from_fn(|axis| at[axis] - from[axis])))
        });
        let _ = writeln!(
            out,
            "It is seated in the breadboard by rel {} = <{}>, and then each pin is in the hole that it stands over. That is ({}) from where the breadboard stands. Holes from there: {}.",
            names::SEATED_IN, model.part_paths[into], numbers(std::array::from_fn(|axis| own[axis] - from[axis])), holes.join(", "),
        );
    }
    let own = format!("{name}: ");
    match lines(model, &example.path).into_iter().find(|line| line.starts_with(&own)) {
        Some(line) => {
            let _ = writeln!(out, "What is plugged where there: {line}.");
        }
        None if board != Some(at) => out.push_str("Each of its pins is loose and takes one wire.\n"),
        None => out.push_str("Other parts are plugged into it. Holes open upwards, so it lies flat.\n"),
    }
    out
}

fn pins_told(part: &Part) -> String {
    let circuit = &part.of.model.circuit;
    let own = pins(part);
    let mut out = String::new();
    // What a part joins inside, each metal with the name that the file has for it.
    let metal = super::wiring::sets(circuit).metal;
    let mut metals: Vec<(u32, Vec<usize>)> = Vec::new();
    for pin in &own {
        match metals.iter_mut().find(|(one, _)| *one == metal[*pin]) {
            Some((_, pins)) => pins.push(*pin),
            None => metals.push((metal[*pin], vec![*pin])),
        }
    }
    let names = |pins: &[usize]| pins.iter().map(|pin| own_name(part, *pin)).collect::<Vec<_>>().join(" ");
    if circuit.parts[0].kind == Kind::Breadboard {
        let _ = writeln!(out, "Its {} holes are pins, as Pins/a20. What is in one strip is joined:", own.len());
        let long = |pins: &[usize]| format!("{} to {}", own_name(part, pins[0]), own_name(part, pins[pins.len() - 1]));
        let (rails, rows): (Vec<_>, Vec<_>) = metals.into_iter().map(|(_, pins)| pins).partition(|pins| pins.len() > MOST_NAMED);
        if let [first, second, .., last] = rows.as_slice() {
            let _ = writeln!(out, "- {} strips of {}: {}; {}; and so on to {}", rows.len(), first.len(), names(first), names(second), names(last));
        }
        if let Some(first) = rails.first() {
            let _ = writeln!(out, "- {} rails of {}: {}", rails.len(), first.len(), rails.iter().map(|pins| long(pins)).collect::<Vec<_>>().join("; "));
        }
        return out;
    }
    out.push_str("Pins, each by the name of its prim below Pins:\n");
    for pin in &own {
        let one = &circuit.pins[*pin];
        let printed = &part.of.model.pin_names[*pin];
        let mut says = vec![word(&names::ROLES, &one.role).to_owned()];
        if printed != own_name(part, *pin) {
            says.insert(0, format!("“{printed}” on the part"));
        }
        says.extend(one.number.map(|number| format!("number {number}")));
        says.extend(one.gpio.map(|gpio| format!("gpio {gpio}")));
        let can: Vec<&str> = names::FUNCTIONS.iter().filter(|(word, bit)| *word != "gpio" && one.functions.0 & bit != 0).map(|(word, _)| *word).collect();
        if !can.is_empty() {
            says.push(can.join(" and "));
        }
        if one.is_logic_supply {
            says.push("for chips alone, never for a servo or a motor".to_owned());
        }
        let _ = writeln!(out, "- {}: {}", own_name(part, *pin), says.join(", "));
    }
    for (_, pins) in metals.iter().filter(|(_, pins)| pins.len() > 1) {
        let _ = writeln!(out, "Joined inside it: {}.", names(pins));
    }
    out
}

/// A number of the file as it is told: what it is called, its value, and what it stands on.
#[derive(PartialEq)]
struct Stated<'a> {
    name: &'a str,
    value: f64,
    basis: Basis,
}

/// Every number, those that several pins have alike once, then what each name means, and where the numbers are from.
fn numbers_told(part: &Part) -> String {
    let mut of: Vec<(Vec<&str>, Vec<Stated<'_>>)> = Vec::new();
    let mut all: Vec<(&str, Vec<Stated<'_>>)> = Vec::new();
    let (mut sheets, mut guesses): (Vec<&str>, Vec<(&str, &str)>) = (Vec::new(), Vec::new());
    for number in &part.of.model.sources_of_numbers {
        let value = Path::new(&number.path).ok().and_then(|path| part.stage.prim(path).ok()).and_then(|prim| prim.attribute(number.name.as_str()).get::<Value>().ok().flatten());
        let value = match value {
            Some(Value::Double(value)) => value,
            Some(Value::Float(value)) => f64::from(value),
            _ => continue,
        };
        let (basis, name) = (number.basis(), number.name.trim_start_matches(names::OURS));
        if basis == Basis::Assumed && !guesses.contains(&(name, &number.source)) {
            guesses.push((name, &number.source));
        } else if basis == Basis::Known && !sheets.contains(&number.source.as_str()) {
            sheets.push(&number.source);
        }
        let stated = Stated { name, value, basis };
        match all.last_mut().filter(|(path, _)| *path == number.path) {
            Some((_, stated_there)) => stated_there.push(stated),
            None => all.push((&number.path, vec![stated])),
        }
    }
    for (path, stated) in all {
        match of.iter_mut().find(|(_, known)| *known == stated) {
            Some((paths, _)) => paths.push(path),
            None => of.push((vec![path], stated)),
        }
    }
    let mut out = String::from("\nNumbers, each an attribute behind tau:elec: that a file may state anew:\n");
    let mut meant: Vec<&Name> = Vec::new();
    for (paths, stated) in &of {
        let who: Vec<&str> = paths.iter().map(|path| below(path).trim_start_matches("Pins/")).map(|name| if name.is_empty() { "the part" } else { name }).collect();
        let one = |one: &Stated<'_>| format!("{} = {}{}{}", one.name, one.value, unit(one.name), if one.basis == Basis::Assumed { " (assumed)" } else { "" });
        let _ = writeln!(out, "- {}: {}", who.join(", "), stated.iter().map(one).collect::<Vec<_>>().join("; "));
        for name in stated.iter().filter_map(|one| known(one.name)) {
            if !meant.iter().any(|other| other.text == name.text) {
                meant.push(name);
            }
        }
    }
    out.push_str("What they mean:\n");
    for name in meant {
        let _ = writeln!(out, "- {}: {}", name.text.trim_start_matches(names::OURS), name.says.trim().trim_start_matches("Required. "));
    }
    if !guesses.is_empty() {
        out.push_str("Assumed, so say so when an answer stands on one:\n");
        for (name, why) in guesses {
            let _ = writeln!(out, "- {name}: {why}");
        }
    }
    if !sheets.is_empty() {
        let _ = writeln!(out, "Sources of the others:\n- {}", sheets.join("\n- "));
    }
    out
}

fn known(name: &str) -> Option<&'static Name> {
    SCHEMAS.iter().flat_map(|schema| schema.names).find(|known| known.text.strip_prefix(names::OURS) == Some(name))
}

/// What a number counts in, by the first word for it in what its name says. A least and a most count in what the number between
/// them does.
fn unit(name: &str) -> &'static str {
    const UNITS: [(&str, &str); 14] = [
        ("Newton metres", " N m"), ("Kelvin for each watt", " K/W"), ("Degrees a second", " deg/s"), ("Square metres", " m2"), ("volts", " V"), ("amperes", " A"),
        ("ohms", " ohm"), ("farads", " F"), ("henries", " H"), ("kelvin", " K"), ("watts", " W"), ("seconds", " s"), ("degrees", " deg"), ("metres", " m"),
    ];
    let of = |name: &str| {
        let says = known(name)?.says.to_lowercase();
        let first = |(word, _): &&(&str, &str)| says.find(&word.to_lowercase());
        UNITS.iter().filter(|unit| first(unit).is_some()).min_by_key(|unit| first(unit)).map(|(_, unit)| *unit)
    };
    let beside = |end: &str| name.strip_suffix(end).and_then(|base| of(base).or_else(|| of(&format!("{base}:min"))));
    of(name).or_else(|| beside(":min")).or_else(|| beside(":max")).unwrap_or_default()
}
