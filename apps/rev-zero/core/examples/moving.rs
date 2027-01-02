//! Puts parts with moving pieces together in many ways, moves each joint all the way, and looks whether everything stays where it is
//! fastened: that a door hangs on its hinges, and a wheel on its fork.
//!
//! `cargo run --release --example moving -- <empty folder> [<name>]`
//!
//! Each file of `examples/moving` says what has to be so, and this knows nothing else of it:
//!
//! - `moves: <control>`: it has this slider, and no others than those it names.
//! - `stands: <control> <position>`: where that is before anybody moves it.
//! - `still: <prim>`: this stays where it is, whatever moves.
//! - `meets: <prim> <x> <y> <z> = <prim> <x> <y> <z>`: these two points, each in the space of its own piece, are always at one place.
//! - `tells: <words>`: what the person is told begins with this. Of a file without one nothing is.
//!
//! Besides, whatever a fixed joint holds together never moves by itself, which is asked of every one.
//!
//! The parts are the library's. In the place of their models stand blocks that take the same values, so that this needs no kernel.

use std::collections::BTreeMap;
use std::error::Error;
use std::path::Path;

use rev_zero_core::warehouse::store::{self, Files, Library, PartsWish, Project, index_of};
use rev_zero_core::warehouse::pin::read_folder;
use rev_zero_core::{Build, Engine, ParameterControl, ParameterOverride, ProjectFile};

type Failure = Box<dyn Error>;
type Place = [f64; 16];

/// A block that takes what the datasheet gives the model.
fn block(sheet: &str) -> String {
    let mut given = BTreeMap::new();
    for line in sheet.lines().filter_map(|line| line.trim().strip_prefix("custom ")) {
        let Some((name, value)) = line.split_once("tau:part:params:").and_then(|(_, rest)| rest.split_once(" = ")) else { continue };
        if !name.contains(':') {
            given.entry(name).or_insert_with(|| value.trim_end_matches([' ', '(']).to_owned());
        }
    }
    let values: String = given.iter().map(|(name, value)| format!("{name} = {value};\n")).collect();
    format!("{values}cube(1);\n")
}

/// The library with blocks for models, in a folder of its own.
fn library(root: &Path, names: &[String]) -> Result<Library, Failure> {
    let (from, folder) = (Path::new(env!("CARGO_MANIFEST_DIR")).join("../content/parts"), root.join("library"));
    let mut files = Files::new();
    for name in names {
        for file in read_folder(&from.join(name))?.files {
            let text = std::fs::read(from.join(name).join(&file.name))?;
            let (to, text) = match file.name.as_str() {
                "part.usda" => ("part.usda", String::from_utf8(text)?.replace("@./model.ts@", "@./model.scad@").into_bytes()),
                "model.ts" => ("model.scad", block(&std::fs::read_to_string(from.join(name).join("part.usda"))?).into_bytes()),
                other => (other, text),
            };
            std::fs::create_dir_all(folder.join(name))?;
            std::fs::write(folder.join(name).join(to), &text)?;
            files.insert(format!("rev0/{name}/{to}"), text);
        }
    }
    let (index, wrong) = index_of("rev0", 1, files);
    if !wrong.is_empty() {
        return Err(format!("the library is not sound: {wrong:?}").into());
    }
    Ok(Library::of_app(&index.text(), folder)?)
}

/// Where each thing with a shape is.
fn places(build: &Build) -> BTreeMap<String, Place> {
    let mut found = BTreeMap::new();
    for one in &build.instances {
        let (Some(name), Ok(place)) = (one.name.clone(), <[f32; 16]>::try_from(&one.transform[..])) else { continue };
        found.entry(name).or_insert(place.map(f64::from));
    }
    found
}

/// The place of a prim, or of the first thing in it: both move as one.
fn place<'a>(places: &'a BTreeMap<String, Place>, prim: &str) -> Option<&'a Place> {
    places.get(prim).or_else(|| places.iter().find(|(name, _)| name.strip_prefix(prim).is_some_and(|rest| rest.starts_with('/'))).map(|(_, place)| place))
}

fn apply(place: &Place, point: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|row| place[row] * point[0] + place[4 + row] * point[1] + place[8 + row] * point[2] + place[12 + row])
}

fn apart(one: [f64; 3], other: [f64; 3]) -> f64 {
    one.iter().zip(other).map(|(a, b)| (a - b) * (a - b)).sum::<f64>().sqrt()
}

/// A point of the world as a thing has it.
fn within(place: &Place, point: [f64; 3]) -> [f64; 3] {
    let from: [f64; 3] = std::array::from_fn(|row| point[row] - place[12 + row]);
    std::array::from_fn(|column| (0..3).map(|row| place[4 * column + row] * from[row]).sum())
}

/// What is held to what: the two sides of each fixed joint, without the frames that they name.
fn held(text: &str) -> Vec<[String; 2]> {
    let mut all = Vec::new();
    for joint in text.split("def PhysicsFixedJoint").skip(1) {
        let side = |name: &str| {
            let path = joint.split_once(name)?.1.split_once('<')?.1.split_once('>')?.0;
            Some(path.to_owned())
        };
        all.extend(side("physics:body0").zip(side("physics:body1")).map(|(one, other)| [one, other]));
    }
    all
}

/// The thing that a path means: itself, or what the frame is on.
fn carrier<'a>(places: &'a BTreeMap<String, Place>, path: &str) -> Option<&'a Place> {
    place(places, path).or_else(|| place(places, path.rsplit_once('/')?.0))
}

/// The places it was looked at in, and what was not so.
fn look(files: &Files, name: &str) -> Result<(usize, Vec<String>), Failure> {
    let text = String::from_utf8(files[name].clone())?;
    let said = |kind: &str| text.lines().filter_map(|line| Some(line.strip_prefix("# ")?.strip_prefix(kind)?.trim().to_owned())).collect::<Vec<_>>();
    let engine = Engine::new(64 << 20, None);
    engine.set_entry(name.to_owned());
    engine.set_files(files.iter().map(|(path, bytes)| ProjectFile { path: path.clone(), bytes: Some(bytes.clone()) }).collect());
    let mut wrong = Vec::new();

    let mut sliders = BTreeMap::new();
    for one in engine.controls(text.clone(), Vec::new()).ok_or("its controls cannot be read")? {
        if let (ParameterControl::Slider { min, max, .. }, true) = (&one.control, one.name.ends_with(".position")) {
            sliders.insert(one.name.clone(), (*min, *max, one.literal.parse::<f64>()?));
        }
    }
    let mut moves = said("moves:");
    moves.sort();
    if !moves.iter().eq(sliders.keys()) {
        wrong.push(format!("it moves by {:?}", sliders.keys()));
    }
    for line in said("stands:") {
        let (control, at) = line.rsplit_once(' ').ok_or("a place without a control")?;
        let (is, should) = (sliders.get(control).map(|(_, _, at)| *at), at.parse::<f64>()?);
        if is.is_none_or(|is| (is - should).abs() > 0.001) {
            wrong.push(format!("{control} stands at {is:?}"));
        }
    }

    // Every joint alone at each of its places, and then all of them at once.
    let set = |name: &String, at: f64| ParameterOverride { name: name.clone(), literal: at.to_string() };
    let mut all = vec![Vec::new()];
    for (name, (least, most, _)) in &sliders {
        all.extend([0.0, 0.21, 0.5, 0.83, 1.0].map(|part| vec![set(name, least + (most - least) * part)]));
    }
    all.extend([0.3, 0.64].map(|part| sliders.iter().map(|(name, (least, most, _))| set(name, least + (most - least) * part)).collect()));
    let tells = said("tells:");
    let fixed = held(&text);
    let mut first: Option<BTreeMap<String, Place>> = None;
    for values in &all {
        let at = values.iter().map(|one| format!("{}={}", one.name, one.literal)).collect::<Vec<_>>().join(", ");
        // Each is built from nothing, so that every shape says where it is.
        let build = engine.build(text.clone(), values.clone(), Vec::new())?;
        for told in &build.warnings {
            if !tells.iter().any(|words| told.starts_with(words)) {
                wrong.push(format!("{at}: it tells “{told}”"));
            }
        }
        if let Some(words) = tells.iter().find(|words| !build.warnings.iter().any(|told| told.starts_with(*words))) {
            wrong.push(format!("{at}: it does not tell “{words}”"));
        }
        let now = places(&build);
        let start = first.get_or_insert_with(|| now.clone());
        for prim in said("still:") {
            let (Some(is), Some(was)) = (place(&now, &prim), place(start, &prim)) else {
                wrong.push(format!("{prim} is not there"));
                continue;
            };
            let far = [[0.0; 3], [100.0, 0.0, 0.0], [0.0, 100.0, 0.0]].map(|point| apart(apply(is, point), apply(was, point)));
            if far.iter().any(|far| *far > 0.01) {
                wrong.push(format!("{at}: {prim} moves by {far:?}"));
            }
        }
        for line in said("meets:") {
            let mut sides = Vec::new();
            for side in line.split(" = ") {
                let words: Vec<&str> = side.split_whitespace().collect();
                let [prim, x, y, z] = words[..] else { return Err(format!("no point: {side}").into()) };
                let own = place(&now, prim).ok_or_else(|| format!("{prim} is not there"))?;
                sides.push(apply(own, [x.parse()?, y.parse()?, z.parse()?]));
            }
            let far = apart(sides[0], sides[1]);
            if far > 0.01 {
                wrong.push(format!("{at}: {far:.3} mm apart: {line}"));
            }
        }
        // What is held together looks the same from either side as at the start.
        for [one, other] in &fixed {
            let sides = [one, other].map(|path| carrier(&now, path).zip(carrier(start, path)));
            let [Some((one_now, one_start)), Some((other_now, other_start))] = sides else {
                wrong.push(format!("{one} or {other} is not there"));
                continue;
            };
            let far = [[0.0; 3], [100.0, 0.0, 0.0], [0.0, 100.0, 0.0]]
                .map(|point| apart(within(one_now, apply(other_now, point)), within(one_start, apply(other_start, point))));
            if far.iter().any(|far| *far > 0.01) {
                wrong.push(format!("{at}: {other} comes off {one} by {far:?}"));
            }
        }
    }
    Ok((all.len(), wrong))
}

fn main() -> Result<(), Failure> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [root, only @ ..] = &arguments[..] else { return Err("name an empty folder".into()) };
    let mut files = Files::new();
    for entry in std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("examples/moving"))? {
        let path = entry?.path();
        files.insert(path.file_name().unwrap_or_default().to_string_lossy().into_owned(), std::fs::read(&path)?);
    }
    let mut names: Vec<String> = Vec::new();
    for text in files.values().filter_map(|bytes| std::str::from_utf8(bytes).ok()) {
        names.extend(text.split("@./parts/rev0/").skip(1).filter_map(|rest| Some(rest.split_once('/')?.0.to_owned())));
    }
    names.sort();
    names.dedup();
    let library = library(Path::new(root), &names)?;
    let project = Project { tree: &files, uses: &[], library: Some(&library), history: &|_| None };
    let wish = PartsWish::Take { parts: names.iter().map(|name| format!("rev0/{name}")).collect() };
    let brought = store::change(&project, &wish).map_err(|refused| format!("{refused:?}"))?;
    files.extend(brought.into_iter().filter_map(|file| Some((file.path, file.bytes?))));

    let (mut count, mut bad) = (0, 0);
    let all: Vec<&String> = files.keys().filter(|name| !name.contains('/') && name.ends_with(".usda")).collect();
    for name in all {
        if !only.is_empty() && !only.iter().any(|one| name.starts_with(one)) {
            continue;
        }
        let (at, wrong) = look(&files, name)?;
        println!("{} {name}: {at} places", if wrong.is_empty() { "ok" } else { "WRONG" });
        wrong.iter().for_each(|wrong| println!("    {wrong}"));
        (count, bad) = (count + 1, bad + usize::from(!wrong.is_empty()));
    }
    println!("{count} assemblies, {bad} wrong");
    if bad > 0 { Err("not everything stays where it is fastened".into()) } else { Ok(()) }
}
