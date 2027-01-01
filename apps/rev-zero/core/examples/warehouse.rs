//! Checks the parts of the app's library, `content/parts/`: that each is admitted, that each of its cases measures what was worked
//! out by hand, and that nothing changed under a number that is out already (docs/decisions/warehouse.md).
//!
//! `cargo run --release --features replicad --example warehouse -- <the folder of the parts> [<part>...]`
//!
//! A case with `refused` has to be refused for exactly the faults that it lists: `above length` for a value that does not fit, or
//! `unfit` with the words of the rule in the model that is broken, or with the parameter that the model refuses by itself.
//!
//! With parts named, only those are built. After them, in any order:
//!
//! - `--step <folder>` writes the STEP of each case there.
//! - `--index <file>` writes the index of the library.
//! - `--record` writes the pins of now in `number`, and raises the number where one is another.
//! - `--since <file>` is an older `number`: with other pins the number has to be higher than there.
//! - `--spoil` spoils the parts in the ways that have to be refused, one at a time, and builds nothing.
//! - `--hardware` writes the table of `core/workshop/hardware.ts` from the datasheets and builds nothing. Without it that table is
//!   held against them (D734).
//! - `--training <folder>` writes the training data of the parts there, a folder for each, and checks neither the limits nor the
//!   number (D726). `scripts/warehouse-training.sh` runs it for all parts and proves where everything is from.
//!
//! Nothing of it is in the app.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::rc::Rc;
use std::time::Instant;

use rev_zero_core::warehouse::datasheet::{self, DATASHEET, Says, Sheet, number, text};
use rev_zero_core::warehouse::index::{self, Index, Indexed};
use rev_zero_core::warehouse::pin::{hash_of, pin_of};
use rev_zero_core::{
    Engine, ParameterOverride, PartChoice, PartDatasheet as _, PartFile, PartHash, PartPin, PartValue, ProjectFile, part_check_instance, part_chosen,
    part_for_model, part_hash_text, part_model_agrees, part_name_ok, part_nearest, part_parameter_ok, part_refused, part_resolved, part_ticks,
};
use rev_zero_replicad as replicad;
use serde_json::{Map, Value, json};

/// What the app's own library is called in a project.
const LIBRARY: &str = "rev0";
/// Beside a package and no part of it: neither pinned nor copied into a project.
const CASES: &str = "cases.json";
const MOST_FILES: usize = 64;
const MOST_BYTES: usize = 256 << 10;

type Values = Vec<(String, PartValue<String>)>;
type Files = BTreeMap<String, Vec<u8>>;

/// The packages of the library, by their names, with their files.
#[derive(Clone, Default)]
struct Shelf(Rc<BTreeMap<String, Files>>);

impl Shelf {
    fn read(root: &Path) -> Result<Self, String> {
        let mut parts = BTreeMap::new();
        for (name, folder) in entries(root)? {
            if !folder.is_dir() {
                continue;
            }
            let mut files = Files::new();
            for (file, path) in entries(&folder)? {
                files.insert(file, std::fs::read(&path).map_err(|error| format!("{}: {error}", path.display()))?);
            }
            parts.insert(name, files);
        }
        Ok(Self(Rc::new(parts)))
    }

    /// With other texts in one file.
    fn spoiled(&self, part: &str, file: &str, edits: &[(&str, &str)]) -> Result<Self, String> {
        let mut parts = (*self.0).clone();
        let bytes = parts.get_mut(part).and_then(|files| files.get_mut(file)).ok_or_else(|| format!("There is no {part}/{file}."))?;
        let mut text = String::from_utf8(std::mem::take(bytes)).map_err(|error| error.to_string())?;
        for (find, put) in edits {
            if !text.contains(find) {
                return Err(format!("{part}/{file} has no “{find}”."));
            }
            text = text.replacen(find, put, 1);
        }
        *bytes = text.into_bytes();
        Ok(Self(Rc::new(parts)))
    }

    /// A file by its place in a project, `rev0/iso-4762/part.usda`.
    fn file(&self, place: &str) -> Option<Vec<u8>> {
        let (part, file) = place.strip_prefix(LIBRARY)?.strip_prefix('/')?.split_once('/')?;
        self.0.get(part)?.get(file).filter(|_| file != CASES).cloned()
    }

    fn text(&self, part: &str, file: &str) -> Option<String> {
        String::from_utf8(self.0.get(part)?.get(file)?.clone()).ok()
    }

    /// The files of the package.
    fn package(&self, part: &str) -> impl Iterator<Item = (&String, &Vec<u8>)> {
        self.0.get(part).into_iter().flatten().filter(|(name, _)| *name != CASES)
    }

    fn sheet(&self, part: &str) -> Result<Sheet, String> {
        let shelf = self.clone();
        datasheet::open(&format!("{LIBRARY}/{part}/{DATASHEET}"), move |place| shelf.file(place))
    }
}

fn entries(folder: &Path) -> Result<Vec<(String, PathBuf)>, String> {
    let failed = |error: std::io::Error| format!("{}: {error}", folder.display());
    let mut all = Vec::new();
    for entry in std::fs::read_dir(folder).map_err(failed)? {
        let path = entry.map_err(failed)?.path();
        all.push((path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default(), path));
    }
    all.sort();
    Ok(all)
}

fn json(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path).map_err(|error| format!("{}: {error}", path.display()))?;
    serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))
}

/// What holds for all parts.
struct Lists {
    /// `<kind>/<variety>`.
    categories: BTreeSet<String>,
    /// The id of each label of a material.
    materials: Map<String, Value>,
}

impl Lists {
    fn read(root: &Path) -> Result<Self, String> {
        let mut categories = BTreeSet::new();
        for (kind, varieties) in json(&root.join("categories.json"))?["categories"].as_object().into_iter().flatten() {
            let all = ["now", "later"].into_iter().flat_map(|when| varieties[when].as_array().into_iter().flatten());
            categories.extend(all.filter_map(Value::as_str).map(|variety| format!("{kind}/{variety}")));
        }
        let materials = json(&root.join("materials.json"))?["materials"].as_object().cloned().unwrap_or_default();
        for (label, id) in &materials {
            if !id.as_str().is_some_and(datasheet::has_material) {
                return Err(format!("materials.json: “{label}” is {id}, which the app does not have."));
            }
        }
        Ok(Self { categories, materials })
    }
}

/// Everything that keeps a part out of the library, in words.
fn refusals(shelf: &Shelf, lists: &Lists, part: &str, sheet: &Sheet) -> Vec<String> {
    let mut told = sheet.refusals();
    if !part_name_ok(part.as_bytes()) {
        told.push(format!("{part} is no name for a part"));
    }
    let (mut count, mut bytes) = (0, 0);
    for (name, file) in shelf.package(part) {
        count += 1;
        bytes += file.len();
        let (stem, ending) = name.rsplit_once('.').unwrap_or((name, ""));
        if !part_name_ok(stem.as_bytes()) || !["usda", "ts", "scad", "field"].contains(&ending) {
            told.push(format!("{name} is no file of a package"));
        }
        if file.contains(&b'\r') || file.starts_with(b"\xef\xbb\xbf") {
            told.push(format!("{name} has a carriage return or a byte-order mark"));
        }
    }
    if count > MOST_FILES || bytes > MOST_BYTES {
        told.push(format!("the package has {count} files with {bytes} bytes, more than {MOST_FILES} with {MOST_BYTES}"));
    }
    for says in sheet.all() {
        if !lists.categories.contains(&says.category) {
            told.push(format!("the category “{}” is none of the list", says.category));
        }
        // The same grade is the same material in every part.
        if let Some(PartValue::Text(label)) = says.declared.iter().find(|one| one.name == "material").map(|one| &one.own)
            && let Some(id) = lists.materials.get(label).and_then(Value::as_str)
            && says.materials.iter().any(|own| own != id)
        {
            told.push(format!("the material {label} is {}, and {id} in materials.json", says.materials.join(", ")));
        }
    }
    if let Some(own) = sheet.own() {
        told.extend(disagreements(shelf, part, own));
    }
    // The parts inside it are held to what a project may say of a part.
    let here = shelf.clone();
    told.extend(datasheet::children_refused(&format!("{LIBRARY}/{part}/{DATASHEET}"), move |place| here.file(place)).unwrap_or_else(|error| vec![error]));
    let mut seen = BTreeSet::new();
    told.retain(|fault| seen.insert(fault.clone()));
    told
}

/// Where a model says other values than the datasheet as it is (D715).
fn disagreements(shelf: &Shelf, part: &str, own: &Says) -> Vec<String> {
    own.models.iter().flat_map(|file| disagrees(shelf, part, own, file)).collect()
}

fn disagrees(shelf: &Shelf, part: &str, own: &Says, file: &str) -> Vec<String> {
    let Some(source) = shelf.text(part, file) else { return vec![format!("the model {file} is not there")] };
    let all = declared(file, &source);
    let mut told = Vec::new();
    // What the reader leaves out would pass unseen: a value that has to be worked out, or a unit that is not imported.
    let given = source.lines().skip_while(|line| !line.contains("const defaultParams")).skip(1).take_while(|line| !line.starts_with('}'));
    for (name, _) in given.filter_map(|line| line.trim().split_once(':')).filter(|(name, _)| part_parameter_ok(name.as_bytes())) {
        if !all.iter().any(|one| one.name == name) {
            told.push(format!("{file} gives {name} no plain value"));
        }
    }
    for model in all {
        // Which piece it is to build is said where the piece is, and with nothing said it builds the whole part.
        if own.pieces.iter().any(|piece| piece.given.iter().any(|(name, _)| *name == model.name)) {
            if model.value != PartValue::Text(String::new()) {
                told.push(format!("{file} builds {} where nothing is said of {}, and not the whole part", model.said, model.name));
            }
            continue;
        }
        let at = own.declared.iter().position(|one| one.name == model.name);
        let Some((one, about)) = at.map(|at| (&own.declared[at], &own.about[at])) else {
            told.push(format!("{file} declares {}, which the datasheet does not", model.name));
            continue;
        };
        let unit = about.unit.as_ref().map(|(_, unit)| *unit);
        let (inside, written) = model.unit.unzip();
        if !part_model_agrees((unit, &one.own), (written, inside, &model.value)) {
            told.push(format!(
                "{file} declares {} as {}, and the datasheet as {} {}",
                model.name,
                model.said,
                text(&one.own),
                about.unit.as_ref().map_or("", |(word, _)| word),
            ));
        }
    }
    told
}

/// A value that a model takes.
struct Declared {
    name: String,
    value: PartValue<String>,
    /// What the model counts in, and what it was written in.
    unit: Option<(rev_zero_core::units::ModelUnit, rev_zero_core::units::ModelUnit)>,
    /// `0.5 cm`.
    said: String,
}

fn declared(file: &str, source: &str) -> Vec<Declared> {
    if !file.ends_with(".ts") {
        let all = rev_zero_core::parameters(source.to_owned()).into_iter().map(|one| Declared {
            value: serde_json::from_str(&one.literal).map_or(PartValue::Nothing, |value| read(&value)),
            unit: one.unit.map(|unit| (unit, one.shown_in.unwrap_or(unit))),
            said: one.literal,
            name: one.name,
        });
        return all.collect();
    }
    let all = replicad::defaults(source).unwrap_or_default().into_iter().map(|one| {
        let value = serde_json::from_str(&one.value).map_or(PartValue::Nothing, |value| read(&value));
        let unit = one.said.unit.and_then(datasheet::helper);
        // As it is written, and not as the model counts it.
        let shown = match (&value, unit) {
            (PartValue::Number(_), Some((inside, written))) => part_for_model(Some(inside), Some(written), &value).unwrap_or(PartValue::Nothing),
            _ => value.clone(),
        };
        Declared { name: one.name, value, unit, said: format!("{} {}", text(&shown), one.said.unit.unwrap_or_default()).trim_end().to_owned() }
    });
    all.collect()
}

fn read(value: &Value) -> PartValue<String> {
    match value {
        Value::Bool(flag) => PartValue::Flag(*flag),
        Value::String(text) => PartValue::Text(text.clone()),
        Value::Number(number) => number.as_f64().and_then(part_ticks).map_or(PartValue::Nothing, PartValue::Number),
        _ => PartValue::Nothing,
    }
}

fn values(of: &Value) -> Values {
    of.as_object().into_iter().flatten().map(|(name, value)| (name.clone(), read(value))).collect()
}

/// The pin of every part, or why it can have none.
struct Pins<'a> {
    shelf: &'a Shelf,
    sheets: &'a BTreeMap<String, Sheet>,
    known: BTreeMap<String, (PartPin, BTreeMap<String, PartPin>)>,
}

impl Pins<'_> {
    /// `over` are the parts that need this one.
    fn of(&mut self, part: &str, over: &[&str]) -> Result<PartPin, String> {
        if let Some((pin, _)) = self.known.get(part) {
            return Ok(*pin);
        }
        if over.contains(&part) {
            return Err(format!("{} needs itself: {}", part, over.join(" needs ")));
        }
        let sheet = self.sheets.get(part).ok_or_else(|| format!("there is no {part}, which {} needs", over.last().unwrap_or(&"nothing")))?;
        let over = [over, &[part]].concat();
        let mut needs = BTreeMap::new();
        for need in sheet.needs() {
            let of = need.strip_prefix(&format!("{LIBRARY}/")).ok_or_else(|| format!("{part} needs {need} of another library"))?;
            needs.insert(need.clone(), self.of(of, &over)?);
        }
        let pin = pin_of(&index::listed(&self.files(part)), &index::needed(&needs));
        self.known.insert(part.to_owned(), (pin, needs));
        Ok(pin)
    }

    fn files(&self, part: &str) -> BTreeMap<String, PartHash> {
        self.shelf.package(part).map(|(name, bytes)| (name.clone(), hash_of(bytes))).collect()
    }

    fn index(self, number: u64) -> Index {
        let one = |(part, sheet): (&String, &Sheet)| {
            let (_, needs) = self.known.get(part)?;
            Some((part.clone(), Indexed::of(sheet, self.files(part), needs.clone())?))
        };
        Index { library: LIBRARY.to_owned(), number, parts: self.sheets.iter().filter_map(one).collect() }
    }
}

/// `content/parts/number`: the number of the library, and under it the pin of every part that it had then.
#[derive(Clone, PartialEq)]
struct Record {
    number: u64,
    pins: BTreeMap<String, String>,
}

impl Record {
    fn read(text: &str) -> Option<Self> {
        let mut lines = text.lines();
        let number = lines.next()?.parse().ok()?;
        let pins = lines.map(|line| line.split_once("  ").map(|(pin, part)| (part.to_owned(), pin.to_owned())));
        Some(Self { number, pins: pins.collect::<Option<_>>()? })
    }

    fn text(&self) -> String {
        let mut text = format!("{}\n", self.number);
        for (part, pin) in &self.pins {
            let _ = writeln!(text, "{pin}  {part}");
        }
        text
    }

    /// The parts whose pins are others.
    fn apart(&self, other: &Self) -> Vec<String> {
        let all: BTreeSet<_> = self.pins.keys().chain(other.pins.keys()).collect();
        all.into_iter().filter(|part| self.pins.get(*part) != other.pins.get(*part)).cloned().collect()
    }
}

fn pin_text(pin: PartPin) -> String {
    part_hash_text(pin.0).iter().map(|byte| char::from(*byte)).collect()
}

/// What a case came to.
struct Built {
    size: [f64; 3],
    solids: usize,
    volume: f64,
    triangles: usize,
    first: f64,
    again: f64,
    meshed: f64,
    kept: usize,
    step: Option<String>,
}

struct Run<'a> {
    shelf: &'a Shelf,
    part: &'a str,
    sheet: &'a Sheet,
    exact: &'a replicad::Engine,
    step: Option<&'a Path>,
    /// Builds each case one time only, and so says nothing of how long it takes.
    once: bool,
    /// How much longer this computer may take than the limits say.
    slower: f64,
}

impl Run<'_> {
    fn cases(&self, line: &mut String) -> Vec<String> {
        let started = Instant::now();
        let text = self.shelf.text(self.part, CASES);
        let Some(all) = text.and_then(|text| serde_json::from_str::<Value>(&text).ok()) else { return vec![format!("{CASES} is not there or cannot be read")] };
        let mut told = Vec::new();
        if all["schema"] != json!(2) {
            told.push(format!("{CASES} has the schema {}", all["schema"]));
        }
        let limits = &all["limits"];
        let bytes: usize = self.shelf.package(self.part).map(|(_, file)| file.len()).sum();
        if limits["package_bytes"].as_u64().is_none_or(|most| most < bytes as u64) {
            told.push(format!("the package has {bytes} bytes, over its limit"));
        }
        let mut worst = [("first_build_ms", 0.0_f64), ("build_again_ms", 0.0), ("mesh_ms", 0.0), ("triangles", 0.0), ("kept_bytes", 0.0)];
        let (mut built, mut refused) = (Vec::new(), 0);
        for (at, case) in all["cases"].as_array().into_iter().flatten().enumerate() {
            let label = format!("case {} {}", at + 1, case["set"]);
            match self.case(case, at) {
                Ok(None) => refused += 1,
                Ok(Some((values, choice, made))) => {
                    for (file, made) in &made {
                        for ((_, worst), now) in worst.iter_mut().zip([made.first, made.again, made.meshed, made.triangles as f64, made.kept as f64]) {
                            *worst = worst.max(now);
                        }
                        told.extend(compare(case, made).into_iter().map(|fault| format!("{label}: {file}: {fault}")));
                    }
                    built.push((values, choice));
                }
                Err(faults) => told.extend(faults.into_iter().map(|fault| format!("{label}: {fault}"))),
            }
        }
        for (name, worst) in worst {
            // What a step keeps is counted where the step takes long, so a slow computer counts more of it.
            let slower = if name.ends_with("_ms") || name == "kept_bytes" { self.slower } else { 1.0 };
            match limits[name].as_f64() {
                Some(most) if worst <= most * slower => {}
                most => told.push(format!("{name} is {worst:.1}, and its class has {}", most.unwrap_or_default())),
            }
        }
        // What failed is not missing as well.
        if told.is_empty() {
            told.extend(self.missing(&built));
        }
        let _ = write!(
            line,
            "{} cases built and {refused} refused in {:.1} s; at most {:.0} ms at first, {:.0} ms again, {:.0} ms for {} triangles, {} KB kept",
            built.len(),
            started.elapsed().as_secs_f64(),
            worst[0].1,
            worst[1].1,
            worst[2].1,
            worst[3].1,
            worst[4].1 as usize >> 10,
        );
        told
    }

    /// Builds one case with every model of the part. `None` when it was refused as it has to be.
    fn case(&self, case: &Value, at: usize) -> Result<Option<(Values, PartChoice, Vec<(String, Built)>)>, Vec<String>> {
        let (picks, mut given): (Values, Values) = values(&case["set"]).into_iter().partition(|(name, _)| self.sheet.has_set(name));
        given.extend(values(&case["typed"]));
        let mut faults = Vec::new();
        let mut words = BTreeSet::new();
        part_check_instance(self.sheet, &picks, &given, &mut |fault| {
            words.insert(format!("{} {}", fault.kind.word(), fault.name));
            faults.push(format!("{} is {}{}", fault.name, fault.kind.word(), self.nearest(&picks, &given, &fault.name)));
        });
        // The rules of a model are asked of values that fit, as in the app.
        if let Some(expected) = case["refused"].as_array() {
            let expected: BTreeSet<String> = expected.iter().filter_map(Value::as_str).map(str::to_owned).collect();
            let all = if words.is_empty() { self.unfit(&picks, &given).map_err(|error| vec![error])? } else { vec![words] };
            return match all.iter().find(|words| **words != expected) {
                Some(words) => Err(vec![format!("refused for {words:?} and not for {expected:?}")]),
                None => Ok(None),
            };
        }
        if !faults.is_empty() {
            return Err(faults);
        }
        let choice = part_chosen(self.sheet, &picks);
        let says = self.sheet.says(&choice).ok_or_else(|| vec!["the datasheet says nothing of this".to_owned()])?;
        let mut resolved = Values::new();
        part_resolved(&says.declared, &given, &mut |name, value| resolved.push((name.clone(), value.clone())));

        let designation = says.designation.as_ref().and_then(|pattern| says.filled(pattern, &resolved));
        if designation.as_deref() != case["designation"].as_str() {
            faults.push(format!("the designation is {designation:?} and not {}", case["designation"]));
        }
        faults.extend(self.children(case, says));
        if says.models.is_empty() {
            return Err(vec!["the part has no model of its own".to_owned()]);
        }
        let mut made = Vec::new();
        for file in &says.models {
            let (source, taken) = self.taken(says, file, &resolved).map_err(|error| vec![error])?;
            if let Some(broken) = self.rules(file, &source, &taken).first() {
                return Err(vec![format!("a rule of {file} does not hold: {broken}")]);
            }
            let built = self.build(file, &source, &taken).map_err(|error| vec![format!("{file} does not build: {error}")])?;
            if let (Some(folder), Some(step)) = (self.step, &built.step) {
                let path = folder.join(format!("{}-{}.step", self.part, at + 1));
                std::fs::create_dir_all(folder).and_then(|()| std::fs::write(&path, step)).map_err(|error| vec![format!("{}: {error}", path.display())])?;
            }
            faults.extend(self.pieces(says, file, &taken, &built)?);
            made.push((file.clone(), built));
        }
        if faults.is_empty() { Ok(Some((resolved, choice, made))) } else { Err(faults) }
    }

    /// Where the pieces of a part are not together what the model builds as a whole, or a place on one of them is not on it.
    fn pieces(&self, says: &Says, file: &str, taken: &Map<String, Value>, whole: &Built) -> Result<Vec<String>, Vec<String>> {
        let (mut faults, mut solids, mut volume) = (Vec::new(), 0, 0.0);
        for piece in &says.pieces {
            let mut taken = taken.clone();
            for (name, value) in &piece.given {
                let PartValue::Text(text) = value else { continue };
                taken.insert(name.clone(), json!(text));
            }
            let corners = self.corners(file, &taken).map_err(|error| vec![format!("{} of {file} does not build: {error}", piece.name)])?;
            solids += corners.0;
            volume += measured(corners.1.iter().copied()).volume;
            for frame in &piece.frames {
                let far = |by: f64| {
                    let at: [f64; 3] = std::array::from_fn(|i| frame.at[i] - by * frame.out[i]);
                    corners.1.iter().map(|triangle| distance(at, triangle)).fold(f64::INFINITY, f64::min)
                };
                match frame.kind.as_str() {
                    // Something flat of the piece lies in the plane that touches the other thing.
                    "seat" if !corners.1.iter().any(|all| all.iter().all(|at| (0..3).map(|i| (at[i] - frame.at[i]) * frame.out[i]).sum::<f64>().abs() < 0.05)) => {
                        faults.push(format!("nothing of its piece lies in the plane of {}", frame.name));
                    }
                    "hole" | "bore" if far(0.0) < 0.2 || far(0.3) < 0.2 => faults.push(format!("{} is in the material and not in a hole", frame.name)),
                    _ => {}
                }
            }
        }
        if !says.pieces.is_empty() && (solids != whole.solids || (volume / whole.volume - 1.0).abs() > 0.002) {
            faults.push(format!("its pieces are {solids} solids of {volume:.1} mm³ together, and the whole is {} of {:.1} mm³", whole.solids, whole.volume));
        }
        Ok(faults)
    }

    /// How many solids a model builds, and their triangles.
    fn corners(&self, file: &str, taken: &Map<String, Value>) -> Result<(usize, Vec<[[f64; 3]; 3]>), String> {
        let failed = |error: replicad::Error| format!("{error:?}");
        let program = replicad::Program::load(file, &|name| self.shelf.text(self.part, name)).map_err(failed)?;
        let model = self.exact.run(&program, &Value::Object(taken.clone()).to_string(), &|| false).map_err(failed)?;
        let size = self.exact.size(&model.parts.iter().map(|part| &part.shape).collect::<Vec<_>>()).map_err(failed)?;
        let mut all = Vec::new();
        for part in &model.parts {
            let mesh = self.exact.mesh(&[&part.shape], size / 8_000.0, 12_f64.to_radians(), &|| false).map_err(failed)?;
            all.extend(mesh.triangles.iter().map(|triangle| triangle.map(|at| mesh.points[at as usize])));
        }
        Ok((model.parts.iter().map(|part| part.pieces.len().max(1)).sum(), all))
    }

    /// `, and there is 12 and 16`.
    fn nearest(&self, picks: &Values, given: &Values, name: &str) -> String {
        let declared = self.sheet.declared(&part_chosen(self.sheet, picks));
        let value = given.iter().find(|(one, _)| one == name).map(|(_, value)| value);
        let (Some(one), Some(PartValue::Number(value))) = (declared.iter().find(|one| one.name == name), value) else { return String::new() };
        let (under, over) = part_nearest(one, *value);
        let all: Vec<_> = under.into_iter().chain(over).map(|ticks| number(ticks).to_string()).collect();
        if all.is_empty() { String::new() } else { format!(", and there is {}", all.join(" and ")) }
    }

    fn children(&self, case: &Value, says: &Says) -> Vec<String> {
        let mut faults = Vec::new();
        let expected: &[Value] = case["children"].as_array().map_or(&[], Vec::as_slice);
        if expected.len() != says.children.len() {
            let there: Vec<_> = says.children.iter().map(|child| child.name.as_str()).collect();
            faults.push(format!("the parts in it are {there:?} and not {} parts", expected.len()));
        }
        for child in expected {
            let found = says.children.iter().find(|one| Some(one.name.as_str()) == child["prim"].as_str());
            let Some(found) = found.filter(|one| Some(one.part.as_str()) == child["part"].as_str()) else {
                faults.push(format!("there is no {} at {}", child["part"], child["prim"]));
                continue;
            };
            for one in values(&child["set"]) {
                if !found.values.contains(&one) {
                    faults.push(format!("{} has not {} at {}", child["prim"], text(&one.1), one.0));
                }
            }
        }
        faults
    }

    /// What of the part no case builds: a label of a set, or an end of a range.
    fn missing(&self, built: &[(Values, PartChoice)]) -> Vec<String> {
        let (mut wanted, mut have) = (BTreeSet::new(), BTreeSet::new());
        let labels = |choice: &PartChoice, into: &mut BTreeSet<String>| {
            let outer = self.sheet.outer().iter().zip(choice.outer());
            let label = |(set, at): (&rev_zero_core::PartSet<String>, &usize)| format!("{} {}", set.name, set.labels.get(*at).map_or(String::new(), text));
            let over: Vec<_> = outer.map(label).collect();
            for one in self.sheet.inner(choice.outer()).iter().zip(choice.inner()) {
                into.insert(format!("{} with {}", label(one), over.join(", ")));
            }
            into.extend(over);
        };
        rev_zero_core::part_combinations(self.sheet, &mut |choice| labels(choice, &mut wanted));
        for (_, choice) in built {
            labels(choice, &mut have);
        }
        let ends = |choice: &PartChoice| {
            let one = |one: &rev_zero_core::PartParameter<String>| {
                let inside = |end: i64, other: i64| {
                    let among = one.among.iter().flatten().copied().filter(|n| (end.min(other)..=end.max(other)).contains(n));
                    among.min_by_key(|n| (n - end).abs()).unwrap_or(end)
                };
                let (least, most) = (one.least?, one.most?);
                one.free.then(|| (one.name.clone(), [inside(least, most), inside(most, least)]))
            };
            self.sheet.declared(choice).iter().filter_map(one).collect::<Vec<_>>()
        };
        rev_zero_core::part_combinations(self.sheet, &mut |choice| {
            wanted.extend(ends(choice).into_iter().flat_map(|(name, ends)| ends.map(|end| format!("{name} {} of {} to {}", number(end), number(ends[0]), number(ends[1])))));
        });
        for (values, choice) in built {
            for (name, ends) in ends(choice) {
                let value = values.iter().find(|(one, _)| *one == name).map(|(_, value)| value);
                for end in ends {
                    if value == Some(&PartValue::Number(end)) {
                        have.insert(format!("{name} {} of {} to {}", number(end), number(ends[0]), number(ends[1])));
                    }
                }
            }
        }
        wanted.difference(&have).map(|what| format!("no case builds {what}")).collect()
    }

    /// What each model of the part refuses of values that fit: `unfit` with the rule that is broken, or with the parameter that the
    /// model names itself when it runs. Every model has to say the same.
    fn unfit(&self, picks: &Values, given: &Values) -> Result<Vec<BTreeSet<String>>, String> {
        let says = self.sheet.says(&part_chosen(self.sheet, picks)).ok_or("the datasheet says nothing of this")?;
        let mut resolved = Values::new();
        part_resolved(&says.declared, given, &mut |name, value| resolved.push((name.clone(), value.clone())));
        let of = |file: &String| {
            let (source, taken) = self.taken(says, file, &resolved)?;
            let mut broken = self.rules(file, &source, &taken);
            if broken.is_empty()
                && let Err(error) = self.build(file, &source, &taken)
            {
                broken.push(refusal(&error).filter(|name| resolved.iter().any(|(one, _)| one == name)).ok_or(error.clone())?.to_owned());
            }
            Ok(broken.iter().map(|rule| format!("unfit {}", refusal(rule).unwrap_or(rule))).collect())
        };
        let all = says.models.iter().map(of).collect::<Result<Vec<_>, String>>()?;
        // A part without a model refuses nothing.
        Ok(if all.is_empty() { vec![BTreeSet::new()] } else { all })
    }

    /// The text of a model, and the values that it takes as the app gives them.
    fn taken(&self, says: &Says, file: &str, values: &Values) -> Result<(String, Map<String, Value>), String> {
        let source = self.shelf.text(self.part, file).ok_or("the model is not there")?;
        let mut taken = Map::new();
        for model in declared(file, &source) {
            if says.pieces.iter().any(|piece| piece.given.iter().any(|(name, _)| *name == model.name)) {
                continue;
            }
            let at = says.declared.iter().position(|one| one.name == model.name).ok_or("the model takes what the datasheet does not have")?;
            let value = values.iter().find(|(name, _)| *name == model.name).map(|(_, value)| value).ok_or("a value is missing")?;
            let unit = says.about[at].unit.as_ref().map(|(_, unit)| *unit);
            let value = part_for_model(unit, model.unit.map(|(inside, _)| inside), value).ok_or("a value is too large for the model")?;
            let value = match value {
                PartValue::Number(ticks) => json!(number(ticks)),
                PartValue::Flag(flag) => json!(flag),
                PartValue::Text(text) => json!(text),
                PartValue::Nothing => return Err("a value is nothing".to_owned()),
            };
            taken.insert(model.name, value);
        }
        Ok((source, taken))
    }

    fn build(&self, file: &str, source: &str, taken: &Map<String, Value>) -> Result<Built, String> {
        if file.ends_with(".ts") { self.exactly(file, taken) } else { meshed(&self.engine(file), source, taken) }
    }

    /// The app's engine with the files of the package.
    fn engine(&self, file: &str) -> Engine {
        let engine = Engine::new(256 << 20, None);
        engine.set_entry(file.to_owned());
        engine.set_files(self.shelf.package(self.part).map(|(path, bytes)| ProjectFile { path: path.clone(), bytes: Some(bytes.clone()) }).collect());
        engine
    }

    /// The rules that the model says of its sizes and that do not hold for these (D712).
    fn rules(&self, file: &str, source: &str, taken: &Map<String, Value>) -> Vec<String> {
        let facts = self.engine(file).facts(source.to_owned(), overrides(taken));
        facts.rules.into_iter().filter(|rule| !rule.holds).map(|rule| rule.name).collect()
    }

    fn exactly(&self, file: &str, taken: &Map<String, Value>) -> Result<Built, String> {
        // Only its reason, because a refusal is told by how that begins.
        let failed = |error: replicad::Error| match error {
            replicad::Error::Failed(reason) | replicad::Error::Script { fault: replicad::Fault { reason, .. }, .. } => reason,
            error => format!("{error:?}"),
        };
        let program = replicad::Program::load(file, &|name| self.shelf.text(self.part, name)).map_err(failed)?;
        let values = Value::Object(taken.clone()).to_string();
        let engine = self.exact;
        let build = || {
            let started = Instant::now();
            let model = engine.run(&program, &values, &|| false).map_err(failed)?;
            Ok::<_, String>((model, milliseconds(started)))
        };
        // The best of three, because what else the machine does is no part of the model.
        let (mut first, mut again, mut kept) = (f64::INFINITY, f64::INFINITY, usize::MAX);
        for _ in 0..if self.once { 0 } else { 3 } {
            engine.trim(0);
            first = first.min(build()?.1);
            again = again.min(build()?.1);
            // Its size is counted for every step that took more than a millisecond, and the script's rubbish as long as it lies there.
            kept = kept.min(engine.trim(usize::MAX));
        }
        let model = build()?.0;
        let started = Instant::now();
        // As fine as the app shows it.
        let size = engine.size(&model.parts.iter().map(|part| &part.shape).collect::<Vec<_>>()).map_err(failed)?;
        let (stray, turn) = (size / 8_000.0, 12_f64.to_radians());
        let meshes = model.parts.iter().map(|part| engine.mesh(&[&part.shape], stray, turn, &|| false));
        let meshes = meshes.collect::<Result<Vec<_>, _>>().map_err(failed)?;
        let mesh_ms = milliseconds(started);
        let corners = meshes.iter().flat_map(|mesh| mesh.triangles.iter().map(|triangle| triangle.map(|at| mesh.points[at as usize])));
        let step = self.step.map(|_| engine.step(&model.parts, &|| false)).transpose().map_err(failed)?;
        Ok(Built { solids: model.parts.iter().map(|part| part.pieces.len().max(1)).sum(), first, again, meshed: mesh_ms, kept: kept.min(engine.trim(usize::MAX)), step, ..measured(corners) })
    }
}

/// The parameter that a model refuses in its own words.
fn refusal(said: &str) -> Option<&str> {
    part_refused(said.as_bytes()).and_then(|(name, _)| said.get(name))
}

fn overrides(taken: &Map<String, Value>) -> Vec<ParameterOverride> {
    taken.iter().map(|(name, value)| ParameterOverride { name: name.clone(), literal: value.to_string() }).collect()
}

/// A model in `OpenSCAD`, which has no exact surfaces and so no STEP.
fn meshed(engine: &Engine, source: &str, taken: &Map<String, Value>) -> Result<Built, String> {
    let failed = |error: rev_zero_core::EngineError| match error {
        rev_zero_core::EngineError::Source { reason, .. } | rev_zero_core::EngineError::Geometry { reason } => reason,
        error => error.to_string(),
    };
    let build = engine.build(source.to_owned(), overrides(taken), Vec::new()).map_err(failed)?;
    let mut corners = Vec::new();
    for instance in &build.instances {
        let mesh = engine.take_mesh(instance.mesh_key).ok_or("a mesh is missing")?;
        let number = |bytes: &[u8]| f64::from(f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
        for index in mesh.indices.chunks_exact(12) {
            let corner = |at: usize| {
                let from = u32::from_le_bytes([index[at], index[at + 1], index[at + 2], index[at + 3]]) as usize * 24;
                [0, 4, 8].map(|axis| number(&mesh.vertices[from + axis..]))
            };
            corners.push([corner(0), corner(4), corner(8)]);
        }
    }
    if !build.degradations.is_empty() {
        return Err(format!("it is wrong somewhere: {}", build.degradations.join("; ")));
    }
    let again = engine.build(source.to_owned(), overrides(taken), Vec::new()).map_err(failed)?.milliseconds;
    // The mesh is what is built.
    Ok(Built { solids: build.instances.len(), first: build.milliseconds, again, ..measured(corners.into_iter()) })
}

fn measured(corners: impl Iterator<Item = [[f64; 3]; 3]>) -> Built {
    let (mut low, mut high, mut volume, mut triangles) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0.0, 0);
    for [a, b, c] in corners {
        triangles += 1;
        volume += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
        for axis in 0..3 {
            low[axis] = low[axis].min(a[axis]).min(b[axis]).min(c[axis]);
            high[axis] = high[axis].max(a[axis]).max(b[axis]).max(c[axis]);
        }
    }
    let size = std::array::from_fn(|axis| high[axis] - low[axis]);
    Built { size, volume: volume / 6.0, triangles, solids: 0, first: 0.0, again: 0.0, meshed: 0.0, kept: 0, step: None }
}

/// How far a point is from a triangle.
fn distance(from: [f64; 3], [a, b, c]: &[[f64; 3]; 3]) -> f64 {
    let less = |a: [f64; 3], b: [f64; 3]| -> [f64; 3] { std::array::from_fn(|i| a[i] - b[i]) };
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let (u, v, w) = (less(*b, *a), less(*c, *a), less(from, *a));
    let (uu, uv, vv, wu, wv) = (dot(u, u), dot(u, v), dot(v, v), dot(w, u), dot(w, v));
    let flat = uu * vv - uv * uv;
    let (s, t) = ((vv * wu - uv * wv) / flat, (uu * wv - uv * wu) / flat);
    if s >= 0.0 && t >= 0.0 && s + t <= 1.0 {
        return dot(w, w).sqrt().min({
            let off: [f64; 3] = std::array::from_fn(|i| w[i] - s * u[i] - t * v[i]);
            dot(off, off).sqrt()
        });
    }
    let edge = |p: [f64; 3], q: [f64; 3]| {
        let (along, to) = (less(q, p), less(from, p));
        let at = (dot(to, along) / dot(along, along)).clamp(0.0, 1.0);
        let off: [f64; 3] = std::array::from_fn(|i| to[i] - at * along[i]);
        dot(off, off).sqrt()
    };
    edge(*a, *b).min(edge(*b, *c)).min(edge(*c, *a))
}

/// Where what was built is not what was worked out by hand.
fn compare(case: &Value, made: &Built) -> Vec<String> {
    let mut faults = Vec::new();
    let stray = case["tolerance"]["size"].as_f64().unwrap_or(0.0);
    for (axis, name) in ["X", "Y", "Z"].into_iter().enumerate() {
        let wanted = case["size"][axis].as_f64().unwrap_or(f64::NAN);
        if (made.size[axis] - wanted).abs().is_nan() || (made.size[axis] - wanted).abs() > stray {
            faults.push(format!("it is {:.3} long in {name} and not {wanted}", made.size[axis]));
        }
    }
    if case["solids"].as_u64() != Some(made.solids as u64) {
        faults.push(format!("it has {} solids and not {}", made.solids, case["solids"]));
    }
    let end = |end: &str| case["volume"][end].as_f64().unwrap_or(f64::NAN);
    if !(end("from")..=end("to")).contains(&made.volume) {
        faults.push(format!("its volume is {:.2} and not {} to {}", made.volume, end("from"), end("to")));
    }
    faults
}

fn milliseconds(from: Instant) -> f64 {
    from.elapsed().as_secs_f64() * 1e3
}

/// A number of the table in `core/workshop/hardware.ts`: its row, its place in the row, and each part and parameter that gives it.
type Given = (&'static str, usize, &'static [(&'static str, &'static str)]);

/// What a datasheet gives of that table (D734). Parts that give the same number have to agree.
const GIVEN: [Given; 15] = [
    ("d", 0, &[("iso-4762", "d"), ("iso-7380", "d"), ("iso-10642", "d"), ("iso-4017", "d"), ("iso-4032", "d"), ("heat-set-insert", "d")]),
    ("pitch", 0, &[("iso-4762", "pitch"), ("iso-7380", "pitch"), ("iso-10642", "pitch"), ("iso-4017", "pitch"), ("iso-4032", "pitch"), ("heat-set-insert", "pitch")]),
    ("socket", 0, &[("iso-4762", "dk")]),
    ("socket", 1, &[("iso-4762", "k")]),
    ("key", 0, &[("iso-4762", "s")]),
    ("button", 0, &[("iso-7380", "dk")]),
    ("button", 1, &[("iso-7380", "k")]),
    ("sunk", 0, &[("iso-10642", "dk")]),
    ("hex", 0, &[("iso-4017", "s"), ("iso-4032", "s")]),
    ("head", 0, &[("iso-4017", "k")]),
    ("nut", 0, &[("iso-4032", "m")]),
    ("washer", 0, &[("iso-7089", "d2")]),
    ("washer", 1, &[("iso-7089", "h")]),
    ("insert", 0, &[("heat-set-insert", "hole")]),
    // The length that the part has when only its thread is chosen.
    ("insert", 1, &[("heat-set-insert", "l")]),
];
const HARDWARE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/workshop/hardware.ts");
const BY_HAND: &str = "// by hand";

/// `hardware.ts` with the numbers of the datasheets in its table. A row that no datasheet has keeps its numbers and is marked.
fn hardware(sheets: &BTreeMap<String, Sheet>, source: &str) -> Result<String, String> {
    let (before, rest) = source.split_once("const sizes = {\n").ok_or("hardware.ts has no table of sizes")?;
    let (table, after) = rest.split_once("} as const;\n").ok_or("the table of hardware.ts has no end")?;
    let mut lines = String::new();
    let mut thread = String::new();
    for line in table.lines() {
        let row = line.trim().split_once(": ");
        if let Some((name, "{")) = row {
            thread = name.trim_matches('\'').to_owned();
        }
        let Some((name, old)) = row.filter(|(_, rest)| *rest != "{") else {
            let _ = writeln!(lines, "{line}");
            continue;
        };
        let old = old.split("//").next().unwrap_or_default().trim().trim_end_matches(',');
        let count = old.split(',').count();
        let numbers = (0..count).map(|place| given(sheets, &thread, name, place)).collect::<Result<Vec<_>, _>>()?;
        let numbers: Option<Vec<_>> = numbers.into_iter().collect();
        let _ = match numbers {
            Some(numbers) if old.starts_with('[') => writeln!(lines, "    {name}: [{}],", numbers.join(", ")),
            Some(numbers) => writeln!(lines, "    {name}: {},", numbers.join(", ")),
            None => writeln!(lines, "    {name}: {old}, {BY_HAND}"),
        };
    }
    Ok(format!("{before}const sizes = {{\n{lines}}} as const;\n{after}"))
}

/// The number that the datasheets give for one place of the table. `None` when none has this thread.
fn given(sheets: &BTreeMap<String, Sheet>, thread: &str, row: &str, place: usize) -> Result<Option<String>, String> {
    let of = GIVEN.iter().find(|(name, at, _)| (*name, *at) == (row, place)).map_or(&[][..], |(_, _, of)| *of);
    let mut found: Option<(&str, String)> = None;
    for (part, parameter) in of {
        let sheet = sheets.get(*part).ok_or_else(|| format!("hardware.ts needs {part}, which is not there"))?;
        let label = PartValue::Text(thread.to_owned());
        if !sheet.outer().iter().any(|set| set.name == "thread" && set.labels.contains(&label)) {
            continue;
        }
        let says = sheet.says(&part_chosen(sheet, &[("thread".to_owned(), label)]));
        let value = says.and_then(|says| says.declared.iter().find(|one| one.name == *parameter)).map(|one| text(&one.own));
        let value = value.ok_or_else(|| format!("{part} has no {parameter} for {thread}"))?;
        match &found {
            Some((other, known)) if *known != value => return Err(format!("{row} of {thread} is {known} in {other} and {value} in {part}")),
            _ => found = Some((part, value)),
        }
    }
    Ok(found.map(|(_, value)| value))
}

/// Where everything in the training data is from (D726). A file from anywhere else would say so here.
const OWN: &str = "own";

/// Writes what can be learned from a part into a folder of its own: the files of its package, the STEP of each case that builds,
/// `cases.jsonl` with a line for each case, and `files.jsonl` with a line for each other file. Every line says its `source`.
/// `cases.json` is not among them, because it names the tables of others. What is measured is what the engine measured, and a case
/// that does not measure what was worked out by hand is a fault and is not written. Gives how many were built and refused.
fn training(run: &Run<'_>, folder: &Path) -> Result<(usize, usize), Vec<String>> {
    let failed = |path: &Path, error: std::io::Error| vec![format!("{}: {error}", path.display())];
    let is_own = |says: &&Says| says.author.as_deref() == Some("Rev0") && says.children.iter().all(|child| child.part.starts_with(&format!("{LIBRARY}/")));
    if !run.sheet.all().iter().all(is_own) {
        return Err(vec!["it is not ours, or a part in it is not".to_owned()]);
    }
    let cases = run.shelf.text(run.part, CASES).and_then(|text| serde_json::from_str::<Value>(&text).ok()).ok_or_else(|| vec![format!("{CASES} cannot be read")])?;
    // Nothing that was there before gets among them.
    std::fs::create_dir(folder).map_err(|error| failed(folder, error))?;
    let mut files = String::new();
    let mut listed = |name: &str, bytes: &[u8]| {
        let _ = writeln!(files, "{}", json!({ "source": OWN, "file": name, "bytes": bytes.len(), "sha256": pin_text(PartPin(hash_of(bytes))) }));
    };
    let write = |name: &str, bytes: &[u8]| std::fs::write(folder.join(name), bytes).map_err(|error| failed(&folder.join(name), error));
    for (name, bytes) in run.shelf.package(run.part) {
        write(name, bytes)?;
        listed(name, bytes);
    }
    let (mut lines, mut told, mut built, mut refused) = (String::new(), Vec::new(), 0, 0);
    for (at, case) in cases["cases"].as_array().into_iter().flatten().enumerate() {
        let used = used(run, case);
        // One line for each model of the part that was built with this.
        let made: Vec<(Option<String>, Built)> = match run.case(case, at) {
            Ok(None) => Vec::new(),
            Ok(Some((.., made))) => made.into_iter().map(|(file, built)| (Some(file), built)).collect(),
            Err(faults) => {
                told.extend(faults.into_iter().map(|fault| format!("case {}: {fault}", at + 1)));
                continue;
            }
        };
        let mut line = json!({ "source": OWN, "part": used.part, "datasheet": DATASHEET, "given": case["set"] });
        if !case["typed"].is_null() {
            line["typed"] = case["typed"].clone();
        }
        if made.is_empty() {
            refused += 1;
            let words = |fault: &datasheet::Fault| json!({ "kind": fault.kind.word(), "about": fault.about, "told": fault.told, "said": fault.said });
            let mut faults: Vec<_> = used.faults.iter().map(words).collect();
            // What only the model can tell, such as a rule of it that does not hold. The case was held against it above.
            if faults.is_empty() {
                let told = case["refused"].as_array().into_iter().flatten().filter_map(Value::as_str);
                faults.extend(told.map(|told| told.split_once(' ').map_or(json!({ "kind": told }), |(kind, about)| json!({ "kind": kind, "about": about }))));
            }
            line["refused"] = json!(faults);
            let _ = writeln!(lines, "{line}");
        }
        for (model, made) in made {
            let faults = compare(case, &made);
            if !faults.is_empty() {
                told.extend(faults.into_iter().map(|fault| format!("case {}: {fault}", at + 1)));
                continue;
            }
            built += 1;
            let values: Map<String, Value> = used.resolved.iter().map(|held| (held.name.clone(), plain(&held.value))).collect();
            let units: Map<String, Value> = used.resolved.iter().filter_map(|held| Some((held.name.clone(), json!(held.unit.as_ref()?)))).collect();
            line["model"] = json!(model);
            line["values"] = json!(values);
            line["units"] = json!(units);
            line["designation"] = json!(used.card.designation);
            line["measured"] = json!({ "size": made.size, "solids": made.solids, "volume": made.volume, "triangles": made.triangles });
            if let Some(step) = &made.step {
                let name = format!("{}-{}.step", run.part, at + 1);
                listed(&name, step.as_bytes());
                line["step"] = json!(name);
            }
            let _ = writeln!(lines, "{line}");
        }
    }
    listed("cases.jsonl", lines.as_bytes());
    write("cases.jsonl", lines.as_bytes())?;
    write("files.jsonl", files.as_bytes())?;
    if told.is_empty() { Ok((built, refused)) } else { Err(told) }
}

/// What a case gives the part, checked as the app checks it, with the app's words for what does not fit.
fn used(run: &Run<'_>, case: &Value) -> datasheet::Used {
    let (picks, mut given): (Values, Values) = values(&case["set"]).into_iter().partition(|(name, _)| run.sheet.has_set(name));
    given.extend(values(&case["typed"]));
    let notes = picks.iter().map(|(name, label)| (name.clone(), text(label))).collect();
    let supply = datasheet::Supply { picks, values: given, ..datasheet::Supply::default() };
    datasheet::used("/Part".to_owned(), format!("{LIBRARY}/{}", run.part), run.sheet, supply, &notes, Vec::new())
}

fn plain(value: &PartValue<String>) -> Value {
    match value {
        PartValue::Number(ticks) => json!(number(*ticks)),
        PartValue::Flag(flag) => json!(flag),
        PartValue::Text(text) => json!(text),
        PartValue::Nothing => Value::Null,
    }
}

/// One way to spoil a part, and words of the reason that it has to be refused for.
type Spoil = (&'static str, &'static str, &'static str, &'static [(&'static str, &'static str)], &'static str);

const SPOILS: [Spoil; 16] = [
    ("the label of another variant", "iso-7089", DATASHEET, &[("tau:part:params:thread = \"M3\"", "tau:part:params:thread = \"M3.5\"")], "whose name is M3_5"),
    ("a value written twice", "iso-7089", DATASHEET, &[("tau:part:params:d1 (", "tau:part:params:d1 = 3.2 (")], "its value written twice"),
    ("a unit the app does not have", "iso-7089", DATASHEET, &[("string unit = \"mm\"", "string unit = \"furlong\"")], "which the app does not have"),
    ("a word that is none of a declaration", "iso-7089", DATASHEET, &[("string role = \"fixed\"", "string role = \"fixed\"\n                string colour = \"red\"")], "no word of a declaration"),
    ("a model with another first value", "iso-7089", "model.ts", &[("d2: mm(7)", "d2: mm(8)")], "declares d2 as 8 mm"),
    ("a model with another unit", "iso-7089", "model.ts", &[("{ mm }", "{ cm, mm }"), ("h: mm(0.5)", "h: cm(0.5)")], "declares h as 0.5 cm"),
    ("a model with a value of its own", "iso-7089", "model.ts", &[("h: mm(0.5),", "h: mm(0.5),\n  bevel: mm(0.1),")], "declares bevel, which the datasheet does not"),
    ("a model with a value that is worked out", "iso-7089", "model.ts", &[("h: mm(0.5)", "h: mm(Math.min(0.5, 1))")], "gives h no plain value"),
    ("a list of models without the one it points at", "iso-7089", DATASHEET, &[("    custom string tau:part:version", "    custom string[] tau:part:models = [\"model.scad\"]\n    custom string tau:part:version")], "its payload is none of tau:part:models"),
    ("a joint that holds no pieces", "iso-7089", DATASHEET, &[("    def Xform \"Under\"\n", "    def PhysicsRevoluteJoint \"Pin\"\n    {\n    }\n\n    def Xform \"Under\"\n")], "Pin does not hold two pieces of the part"),
    ("a hinge that holds fast", "butt-hinge", DATASHEET, &[("def PhysicsRevoluteJoint \"Turn\"", "def PhysicsFixedJoint \"Turn\"")], "Turn is a joint of a kind that a part cannot have"),
    ("a hinge from a leaf to the same leaf", "butt-hinge", DATASHEET, &[("physics:body1 = </Part/Swing>", "physics:body1 = </Part/Leaf>")], "Turn holds a piece to itself"),
    ("a hinge drawn where it cannot stand", "butt-hinge", DATASHEET, &[("physics:lowerLimit = -154", "physics:lowerLimit = 10")], "Turn does not go from below 0 to above it"),
    ("a part inside it that is changed", "raspberry-pi-pico", DATASHEET, &[("def Xform \"Radio\" (\n", "def Xform \"Radio\" (\n                    kind = \"group\"\n")], "sealed kind"),
    ("a mass of nought and no material", "cyw43439", DATASHEET, &[("float physics:mass = ", "float physics:mass = 0 # ")], "above nought"),
    ("no mass and no material", "cyw43439", DATASHEET, &[("float physics:mass = ", "# ")], "the part has no weight"),
];

fn spoil(shelf: &Shelf, lists: &Lists) -> bool {
    let mut good = true;
    for (name, part, file, edits, words) in SPOILS {
        let told = shelf.spoiled(part, file, edits).and_then(|shelf| Ok(refusals(&shelf, lists, part, &shelf.sheet(part)?)));
        let told = told.unwrap_or_else(|error| vec![format!("(could not be read) {error}")]);
        let found = told.iter().find(|fault| fault.contains(words));
        good &= found.is_some();
        match found {
            Some(fault) => println!("refused: {name}: {fault}"),
            None => println!("FAULT: {name}: “{words}” was expected, and it was refused for {told:?}"),
        }
    }
    // And one byte more, without a word of it in `number`.
    let files = |shelf: &Shelf| shelf.package("iso-7089").map(|(name, bytes)| PartFile { name: name.clone(), hash: hash_of(bytes) }).collect::<Vec<_>>();
    let pin = |shelf: &Shelf| pin_of(&files(shelf), &[]);
    let changed = shelf.spoiled("iso-7089", "model.ts", &[("\n", "\n\n")]).is_ok_and(|other| pin(&other) != pin(shelf));
    println!("{}: a byte more gives another pin", if changed { "refused" } else { "FAULT" });
    good && changed
}

struct Asked {
    root: PathBuf,
    parts: Vec<String>,
    step: Option<PathBuf>,
    index: Option<PathBuf>,
    since: Option<PathBuf>,
    training: Option<PathBuf>,
    record: bool,
    spoil: bool,
    hardware: bool,
    slower: f64,
}

fn asked() -> Result<Asked, String> {
    let mut words = std::env::args().skip(1);
    let root = words.next().ok_or("Name the folder of the parts.")?.into();
    let mut asked = Asked { root, parts: Vec::new(), step: None, index: None, since: None, training: None, record: false, spoil: false, hardware: false, slower: 1.0 };
    while let Some(word) = words.next() {
        if word == "--slower" {
            asked.slower = words.next().and_then(|times| times.parse().ok()).ok_or("--slower needs a number.")?;
            continue;
        }
        let mut path = || words.next().map(PathBuf::from).ok_or_else(|| format!("{word} needs a path."));
        match word.as_str() {
            "--step" => asked.step = Some(path()?),
            "--index" => asked.index = Some(path()?),
            "--since" => asked.since = Some(path()?),
            "--training" => asked.training = Some(path()?),
            "--record" => asked.record = true,
            "--spoil" => asked.spoil = true,
            "--hardware" => asked.hardware = true,
            _ if word.starts_with('-') => return Err(format!("There is no {word}.")),
            _ => asked.parts.push(word.trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_owned()),
        }
    }
    Ok(asked)
}

fn run(asked: &Asked) -> Result<bool, String> {
    let shelf = Shelf::read(&asked.root)?;
    let lists = Lists::read(&asked.root)?;
    if asked.spoil {
        return Ok(spoil(&shelf, &lists));
    }
    if let Some(unknown) = asked.parts.iter().find(|part| !shelf.0.contains_key(*part)) {
        return Err(format!("There is no part {unknown}."));
    }
    let good = Cell::new(true);
    let fault = |part: &str, fault: &str| {
        good.set(false);
        println!("  FAULT: {part}: {fault}");
    };
    let mut sheets = BTreeMap::new();
    for part in shelf.0.keys() {
        match shelf.sheet(part) {
            Ok(sheet) => drop(sheets.insert(part.clone(), sheet)),
            Err(error) => fault(part, &error),
        }
    }
    let table = std::fs::read_to_string(HARDWARE).map_err(|error| format!("{HARDWARE}: {error}"))?;
    if asked.hardware {
        std::fs::write(HARDWARE, hardware(&sheets, &table)?).map_err(|error| format!("{HARDWARE}: {error}"))?;
        println!("the table of hardware.ts is written");
        return Ok(good.get());
    }
    let mut pins = Pins { shelf: &shelf, sheets: &sheets, known: BTreeMap::new() };
    for part in sheets.keys() {
        if let Err(error) = pins.of(part, &[]) {
            fault(part, &error);
        }
    }
    if let Some(folder) = &asked.training {
        for (part, sheet) in sheets.iter().filter(|(part, _)| asked.parts.is_empty() || asked.parts.contains(part)) {
            let exact = replicad::Engine::default();
            let started = Instant::now();
            let folder = folder.join(part);
            let refused = refusals(&shelf, &lists, part, sheet);
            let run = Run { shelf: &shelf, part, sheet, exact: &exact, step: Some(&folder), once: true, slower: 1.0 };
            match if refused.is_empty() { training(&run, &folder) } else { Err(refused) } {
                Ok((built, refused)) => println!("{part}: {built} cases built and {refused} refused in {:.1} s", started.elapsed().as_secs_f64()),
                Err(told) => told.iter().for_each(|told| fault(part, told)),
            }
        }
        return Ok(good.get());
    }
    for (part, sheet) in sheets.iter().filter(|(part, _)| asked.parts.is_empty() || asked.parts.contains(part)) {
        let refused = refusals(&shelf, &lists, part, sheet);
        let mut line = format!("{part}: {} combinations, {}", sheet.all().len(), if refused.is_empty() { "admitted; " } else { "REFUSED" });
        let told = if refused.is_empty() {
            // An engine of its own, because one keeps some of every part that it has built, and that is no part of this one.
            let exact = replicad::Engine::default();
            Run { shelf: &shelf, part, sheet, exact: &exact, step: asked.step.as_deref(), once: false, slower: asked.slower }.cases(&mut line)
        } else {
            refused
        };
        println!("{line}");
        told.iter().for_each(|told| fault(part, told));
    }
    if asked.parts.is_empty() {
        match hardware(&sheets, &table) {
            Ok(now) if now == table => println!("hardware.ts has the numbers of the datasheets"),
            Ok(_) => fault("hardware.ts", "its table is not what the datasheets give. Run with --hardware."),
            Err(error) => fault("hardware.ts", &error),
        }
    }

    // The number and what it stands for.
    let path = asked.root.join("number");
    let known = std::fs::read_to_string(&path).ok().and_then(|text| Record::read(&text));
    let mut now = Record { number: 0, pins: pins.known.iter().map(|(part, (pin, _))| (part.clone(), pin_text(*pin))).collect() };
    let since = match &asked.since {
        Some(path) => Record::read(&std::fs::read_to_string(path).map_err(|error| format!("{}: {error}", path.display()))?),
        None => None,
    };
    now.number = known.as_ref().map_or(1, |known| known.number);
    // A part that is refused gets no number.
    if asked.record && good.get() {
        let older = since.as_ref().or(known.as_ref());
        if let Some(older) = older.filter(|older| !older.apart(&now).is_empty()) {
            now.number = older.number + 1;
        }
        std::fs::write(&path, now.text()).map_err(|error| format!("{}: {error}", path.display()))?;
        println!("number {} with {} pins is written", now.number, now.pins.len());
    } else {
        let apart = known.map_or_else(|| now.pins.keys().cloned().collect(), |known| known.apart(&now));
        if !apart.is_empty() {
            fault("number", &format!("other files than number {} was given for: {}. Run with --record.", now.number, apart.join(", ")));
        }
    }
    if let Some(since) = since.filter(|since| !since.apart(&now).is_empty() && now.number <= since.number) {
        fault("number", &format!("{} was out already with other files, and the number has to rise", since.number));
    }
    if let Some(path) = &asked.index {
        let index = pins.index(now.number);
        let text = index.text();
        if Index::read(&text).as_ref() != Ok(&index) {
            fault("index", "it does not read back as it was written");
        }
        std::fs::write(path, text).map_err(|error| format!("{}: {error}", path.display()))?;
        println!("the index of number {} with {} parts is written", index.number, index.parts.len());
    }
    Ok(good.get())
}

fn main() -> ExitCode {
    match asked().and_then(|asked| run(&asked)) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(2)
        }
    }
}
