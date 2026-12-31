//! Reads a part's datasheet, `part.usda`, as OpenUSD composes it, once for every combination of its choices.
//!
//! Nothing here decides: which combinations there are, what is sound and what a value may be is in `protocol/part_datasheet.rs`.
//! What is told from here beside that is what cannot be read as a datasheet at all: a unit the app does not have, or a value that
//! two places write, of which OpenUSD would show only the stronger.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Display;
use std::io::{self, Cursor};

use openusd::ar::{Asset, ResolvedPath, Resolver};
use openusd::sdf;
use openusd::usd::{Attribute, Prim, PrimPredicate, SpecSite, Stage};
use openusd::vt::{Dictionary, Value};

use crate::materials;
use crate::protocol::units::{ModelUnit, TICKS};
use crate::protocol::{
    PART_MOST_COMBINATIONS, PartChoice, PartDatasheet, PartKind, PartParameter, PartPiece, PartSet, PartUnsound, PartValue, part_admit, part_chosen,
    part_designation, part_made_ok, part_parameter_ok, part_ticks, part_variant_letter, typed,
};
use crate::reads::{folder, resolve};

/// The file of a package that is its datasheet.
pub const DATASHEET: &str = "part.usda";
const PARAMETERS: &str = "tau:part:params:";
/// The words that a declaration may have under `tau` in its `customData`.
const WORDS: [&str; 6] = ["unit", "least", "most", "step", "choices", "role"];

/// A part's datasheet.
#[derive(Clone, Debug, Default)]
pub struct Sheet {
    outer: Vec<PartSet<String>>,
    /// The sets inside others, by the places of the labels they come with.
    inner: HashMap<Vec<usize>, Vec<PartSet<String>>>,
    /// What it says under each combination: the places of the outer labels, and then of the inner ones.
    says: HashMap<Vec<usize>, Says>,
    /// What cannot be read. Such a sheet is not for use.
    faults: Vec<String>,
}

/// What a datasheet says once every choice is made.
#[derive(Clone, Debug, Default)]
pub struct Says {
    pub declared: Vec<PartParameter<String>>,
    /// The rest of each declaration, in the same order.
    pub about: Vec<About>,
    pub name: String,
    pub summary: String,
    pub category: String,
    pub made: String,
    pub words: Vec<String>,
    pub standard: Vec<String>,
    pub maker: Option<String>,
    pub designation: Option<String>,
    /// The number of its maker, which its designation can have in it.
    pub mpn: Option<String>,
    /// In kilograms.
    pub mass: Option<f64>,
    /// The ids of the materials bound to it.
    pub materials: Vec<String>,
    pub mates: Vec<Mate>,
    pub children: Vec<Child>,
    /// The file of the package that builds it.
    pub model: Option<String>,
}

/// What a declaration says to people and to a model.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct About {
    pub doc: String,
    /// `double`, `int`, `bool` or `string`.
    pub kind: String,
    pub unit: Option<(String, ModelUnit)>,
}

/// A place where another thing meets the part.
#[derive(Clone, Debug, PartialEq)]
pub struct Mate {
    pub name: String,
    pub kind: String,
    pub size: Option<String>,
}

/// Another part inside it.
#[derive(Clone, Debug, PartialEq)]
pub struct Child {
    pub name: String,
    /// `<library>/<part>`.
    pub part: String,
    /// The values its parameters have there.
    pub values: Vec<(String, PartValue<String>)>,
}

impl PartDatasheet<String> for Sheet {
    fn outer(&self) -> &[PartSet<String>] {
        &self.outer
    }

    fn inner(&self, outer: &[usize]) -> &[PartSet<String>] {
        self.inner.get(outer).map_or(&[], Vec::as_slice)
    }

    fn declared(&self, choice: &PartChoice) -> &[PartParameter<String>] {
        self.says(choice).map_or(&[], |says| &says.declared)
    }

    fn has_set(&self, name: &String) -> bool {
        self.outer.iter().chain(self.inner.values().flatten()).any(|set| set.name == *name)
    }
}

impl Sheet {
    pub fn says(&self, choice: &PartChoice) -> Option<&Says> {
        self.says.get(&[choice.outer(), choice.inner()].concat())
    }

    /// Every combination there is, by the places of its labels, in their order.
    pub fn all(&self) -> Vec<&Says> {
        let mut all: Vec<_> = self.says.iter().collect();
        all.sort_by_key(|(at, _)| *at);
        all.into_iter().map(|(_, says)| says).collect()
    }

    /// What it says as it is, when nobody has chosen anything.
    pub fn own(&self) -> Option<&Says> {
        self.says(&part_chosen(self, &[]))
    }

    /// The sets that are there under any choice, each with every label it has anywhere, and the set that it lies in.
    pub fn sets(&self) -> Vec<(PartSet<String>, Option<String>)> {
        let mut all: Vec<_> = self.outer.iter().map(|set| (set.clone(), None)).collect();
        let mut inner: Vec<_> = self.inner.iter().collect();
        inner.sort_by_key(|(at, _)| *at);
        for set in inner.into_iter().flat_map(|(_, sets)| sets) {
            match all.iter_mut().find(|(one, _)| one.name == set.name) {
                Some((one, _)) => {
                    let more = set.labels.iter().filter(|label| !one.labels.contains(label)).cloned();
                    let more: Vec<_> = more.collect();
                    one.labels.extend(more);
                }
                None => all.push((set.clone(), self.outer.first().map(|set| set.name.clone()))),
            }
        }
        all
    }

    /// The parts that it is made of, under any choice.
    pub fn needs(&self) -> BTreeSet<String> {
        self.says.values().flat_map(|says| &says.children).map(|child| child.part.clone()).collect()
    }

    /// Why it does not get into a library, in words. None when it does.
    pub fn refusals(&self) -> Vec<String> {
        let mut told = self.faults.clone();
        part_admit(self, &mut |choice, what| told.push(format!("{}: {}", self.label(choice), self.unsound(choice, &what))));
        told.dedup();
        told
    }

    /// `thread M3, material 12.9`.
    pub fn label(&self, choice: &PartChoice) -> String {
        let (outer, inner) = (self.outer.iter().zip(choice.outer()), self.inner(choice.outer()).iter().zip(choice.inner()));
        let label = |(set, at): (&PartSet<String>, &usize)| format!("{} {}", set.name, set.labels.get(*at).map_or("none".to_owned(), text));
        let all: Vec<_> = outer.chain(inner).map(label).collect();
        if all.is_empty() { "as it is".to_owned() } else { all.join(", ") }
    }

    fn unsound(&self, choice: &PartChoice, what: &PartUnsound<String>) -> String {
        let own = |name: &String| {
            let one = self.declared(choice).iter().find(|one| one.name == *name);
            one.map_or("nothing".to_owned(), |one| text(&one.own))
        };
        match what {
            PartUnsound::TooMany => format!("there are more than {PART_MOST_COMBINATIONS} combinations"),
            PartUnsound::NamedTwice(name) => format!("{name} is there twice"),
            PartUnsound::LabelledTwice(name) => format!("two choices of {name} have one label"),
            PartUnsound::NoSuchChoice(name) => format!("what {name} chooses itself is not among its choices"),
            PartUnsound::NotSaid(name) => format!("the choice {name} is not a declared parameter with the label as its value"),
            PartUnsound::Misfit(name, kind) => format!("{name} is {}, which does not fit: {}", own(name), kind.word()),
            PartUnsound::Ends(name) => format!("{name} needs both ends, the least below the most"),
            PartUnsound::Step(name) => format!("the step of {name} is not above nought"),
            PartUnsound::NoneInside(name) => format!("no choice of {name} lies inside its ends"),
        }
    }
}

impl Says {
    /// The designation, or the size of a mate, with what stands for each name in it. `None` when a name stands for nothing.
    pub fn filled(&self, pattern: &str, values: &[(String, PartValue<String>)]) -> Option<String> {
        let value = |name: &str| match values.iter().find(|(one, _)| one == name) {
            Some((_, value)) => Some(text(value)),
            None if name == "mpn" => self.mpn.clone(),
            None => None,
        };
        let mut whole = String::new();
        let word = |piece: &[u8]| String::from_utf8_lossy(piece).into_owned();
        let taken = part_designation(pattern.as_bytes(), |name| value(&word(name)).is_some(), &mut |piece| match piece {
            PartPiece::Words(words) => whole.push_str(&word(words)),
            PartPiece::Place(name) => whole.extend(value(&word(name))),
        });
        taken.then_some(whole)
    }
}

/// A value as people read it: `12`, `2.5`, `yes`, `M3`.
pub fn text(value: &PartValue<String>) -> String {
    match value {
        PartValue::Number(ticks) => number(*ticks).to_string(),
        PartValue::Flag(true) => "yes".to_owned(),
        PartValue::Flag(false) => "no".to_owned(),
        PartValue::Text(text) => text.clone(),
        PartValue::Nothing => "nothing".to_owned(),
    }
}

/// The number that is written for so many ticks.
pub fn number(ticks: i64) -> f64 {
    ticks as f64 / TICKS as f64
}

/// The unit that a datasheet may write, in its short form only.
pub fn unit(word: &str) -> Option<ModelUnit> {
    match word {
        "count" => Some(ModelUnit::Piece),
        "share" => Some(ModelUnit::One),
        "N" => Some(ModelUnit::Newton),
        "MPa" => Some(ModelUnit::Megapascal),
        "um" | "mm" | "cm" | "m" | "in" | "ft" | "deg" | "rad" | "turns" | "%" | "mg" | "g" | "kg" | "oz" | "lb" | "mm2" | "cm2"
        | "mm3" | "ml" | "l" | "s" | "celsius" => typed::unit(word),
        _ => None,
    }
}

/// What a helper of `@taucad/params` such as `cm` stands for in a model: the unit the model then counts in, and the one it is
/// written in.
pub fn helper(name: &str) -> Option<(ModelUnit, ModelUnit)> {
    crate::facts::meant(name)
}

/// Whether the app's table of materials has a row with this id.
pub fn has_material(id: &str) -> bool {
    materials::material(id).is_some()
}

/// The name of the variant that has this label.
pub fn variant_name(label: &str) -> String {
    label.chars().map(part_variant_letter).collect()
}

/// Reads the datasheet at `place`, such as `rev0/iso-4762/part.usda`, among the files that `read` has.
pub fn open(place: &str, read: impl Fn(&str) -> Option<Vec<u8>> + 'static) -> Result<Sheet, String> {
    let bytes = read(place).ok_or_else(|| format!("There is no {place}."))?;
    let mut faults = Vec::new();
    if bytes.contains(&b'\r') || bytes.starts_with(b"\xef\xbb\xbf") {
        faults.push("the file has a carriage return or a byte-order mark".to_owned());
    }
    // The part as an instance has it, so that a choice made here is stronger than the part's own and can be taken back.
    let around = format!("#usda 1.0\ndef \"Part\" (\n    references = @/{place}@\n)\n{{\n}}\n");
    let stage = Stage::builder()
        .resolver(Shelf { read: Box::new(read), around })
        .schema_registry(openusd_schemas::schema_registry())
        .open(AROUND)
        .map_err(failed)?;
    // This composes it, and only then is its layer there.
    let mut sheet = read_prim(&stage.prim("/Part").map_err(failed)?)?;
    faults.extend(stage.composition_errors().iter().map(|error| format!("it does not go together: {error}")));
    let part = stage.layer(&format!("/{place}")).map_err(failed)?.ok_or("The datasheet cannot be read.")?;
    let said = |name: &str| part.borrow().data().try_field(&sdf::Path::abs_root(), name).ok().flatten().map(|value| value.into_owned());
    if said("defaultPrim").as_ref().and_then(word).as_deref() != Some("Part") {
        faults.push("the default prim is not Part".to_owned());
    }
    if said("upAxis").as_ref().and_then(word).as_deref() != Some("Z") || said("metersPerUnit").as_ref().and_then(real) != Some(0.001) {
        faults.push("it is not in millimetres with Z up".to_owned());
    }
    faults.append(&mut sheet.faults);
    faults.dedup();
    Ok(Sheet { faults, ..sheet })
}

/// Reads the datasheet that this prim refers to. It makes every choice there is on the way, where the stage is edited, and takes
/// each back.
pub fn read_prim(prim: &Prim) -> Result<Sheet, String> {
    let mut sheet = Sheet::default();
    let outer = sets(prim, false)?;
    let count = |sets: &[Variants]| sets.iter().fold(1, |count: usize, set| count.saturating_mul(set.names.len().max(1)));
    let mut left = PART_MOST_COMBINATIONS;
    let too_many = || format!("There are more than {PART_MOST_COMBINATIONS} combinations.");
    if count(&outer) > left {
        return Err(too_many());
    }
    let mut labels = Labels::default();
    let mut inner_of = Vec::new();
    for at in places(&outer) {
        choose(prim, &outer, &at)?;
        let inner = sets(prim, true)?;
        left = left.checked_sub(count(&inner)).ok_or_else(too_many)?;
        for within in places(&inner) {
            choose(prim, &inner, &within)?;
            let chosen: Vec<_> = outer.iter().zip(&at).chain(inner.iter().zip(&within)).collect();
            let label: Vec<_> = chosen.iter().map(|(set, at)| format!("{}={}", set.name, set.names[**at])).collect();
            let label = if label.is_empty() { "as it is".to_owned() } else { label.join(", ") };
            let mut faults = Vec::new();
            let says = says(prim, &chosen, &mut faults)?;
            for (set, at) in chosen {
                labels.take(&set.name, &set.names[*at], &says, &mut faults);
            }
            sheet.faults.extend(faults.into_iter().map(|fault| format!("{label}: {fault}")));
            sheet.says.insert([at.clone(), within].concat(), says);
        }
        unchoose(prim, &inner)?;
        inner_of.push((at, inner));
    }
    unchoose(prim, &outer)?;
    sheet.outer = outer.into_iter().map(|set| labels.set(set)).collect();
    sheet.inner = inner_of.into_iter().map(|(at, sets)| (at, sets.into_iter().map(|set| labels.set(set)).collect())).collect();
    Ok(sheet)
}

/// A variant set by the names of its variants.
struct Variants {
    name: String,
    names: Vec<String>,
    own: usize,
}

/// What people call each variant, by its set and its name.
#[derive(Default)]
struct Labels(HashMap<(String, String), PartValue<String>>);

impl Labels {
    fn take(&mut self, set: &str, variant: &str, says: &Says, faults: &mut Vec<String>) {
        let Some(label) = says.declared.iter().find(|one| one.name == set).map(|one| one.own.clone()) else { return };
        let name = match &label {
            PartValue::Text(label) => variant_name(label),
            PartValue::Flag(flag) => flag.to_string(),
            _ => "none".to_owned(),
        };
        if name != variant {
            faults.push(format!("the variant {variant} of {set} has the label {}, whose name is {name}", text(&label)));
        }
        let known = self.0.entry((set.to_owned(), variant.to_owned())).or_insert_with(|| label.clone());
        if *known != label {
            faults.push(format!("the variant {variant} of {set} has two labels"));
        }
    }

    fn set(&self, set: Variants) -> PartSet<String> {
        let label = |name: &String| {
            let known = self.0.get(&(set.name.clone(), name.clone()));
            known.cloned().unwrap_or_else(|| PartValue::Text(name.clone()))
        };
        PartSet { labels: set.names.iter().map(label).collect(), own: set.own, name: set.name }
    }
}

/// The sets that lie in the part itself, or those that lie in a variant of it.
fn sets(prim: &Prim, inside: bool) -> Result<Vec<Variants>, String> {
    let mut names: Vec<(String, usize)> = Vec::new();
    for site in prim.prim_stack().map_err(failed)? {
        let deep = site.path.to_string().matches('{').count();
        let Some(Value::StringListOp(own)) = field(&site, "variantSetNames") else { continue };
        for name in own.iter() {
            if !names.iter().any(|(one, _)| one == name) {
                names.push((name.clone(), deep));
            }
        }
    }
    if let Some((name, _)) = names.iter().find(|(_, deep)| *deep > 1) {
        return Err(format!("The set {name} lies two deep, and one inside another is as deep as they go."));
    }
    let of = names.into_iter().filter(|(_, deep)| (*deep > 0) == inside).map(|(name, _)| {
        let set = prim.variant_set(name.as_str());
        let (names, own) = (set.names().map_err(failed)?, set.selection().map_err(failed)?);
        let own = own.and_then(|own| names.iter().position(|name| *name == own)).unwrap_or(names.len());
        Ok(Variants { name, names, own })
    });
    of.collect()
}

/// The places of every combination of some sets. A set without a variant leaves none.
fn places(sets: &[Variants]) -> Vec<Vec<usize>> {
    let mut all = vec![Vec::new()];
    for set in sets {
        all = all.iter().flat_map(|at: &Vec<usize>| (0..set.names.len()).map(|next| [at.as_slice(), &[next]].concat())).collect();
    }
    all
}

fn choose(prim: &Prim, sets: &[Variants], at: &[usize]) -> Result<(), String> {
    let mut all = sets.iter().zip(at);
    all.try_for_each(|(set, at)| prim.variant_set(set.name.as_str()).set_selection(&set.names[*at]).map_err(failed))
}

fn unchoose(prim: &Prim, sets: &[Variants]) -> Result<(), String> {
    sets.iter().try_for_each(|set| prim.variant_set(set.name.as_str()).clear_selection().map_err(failed))
}

/// What the datasheet says as it is composed now.
fn says(prim: &Prim, chosen: &[(&Variants, &usize)], faults: &mut Vec<String>) -> Result<Says, String> {
    let mut says = Says::default();
    let get = |name: &str| prim.attribute(name).get::<Value>().map_err(failed);
    let said = |name: &str| Ok::<_, String>(get(name)?.as_ref().and_then(word));
    let list = |name: &str| Ok::<_, String>(get(name)?.as_ref().map(words).unwrap_or_default());
    says.name = said("tau:part:name")?.unwrap_or_default();
    says.summary = said("tau:part:summary")?.unwrap_or_default();
    says.category = said("tau:part:category")?.unwrap_or_default();
    says.made = said("tau:part:made")?.unwrap_or_default();
    says.words = list("tau:part:words")?;
    says.standard = list("tau:part:standard")?;
    says.maker = said("tau:part:maker")?;
    says.mpn = said("tau:part:mpn")?;
    says.designation = said("tau:part:designation")?;
    for (name, value) in [("name", &says.name), ("summary", &says.summary)] {
        if value.is_empty() {
            faults.push(format!("the part has no {name}"));
        }
    }
    if !part_made_ok(&says.made) {
        faults.push(format!("the part is made by “{}”, which the app does not have", says.made));
    }

    let mut declared = Vec::new();
    for attribute in prim.authored_attributes().map_err(failed)? {
        let name = attribute.name().to_owned();
        if !name.starts_with("tau:") && !name.starts_with("physics:") {
            continue;
        }
        let stack = attribute.property_stack().map_err(failed)?;
        if let Some(name) = name.strip_prefix(PARAMETERS) {
            let is_choice = chosen.iter().any(|(set, _)| set.name == name);
            declared.push((stack.iter().map(written_at).min(), declaration(&attribute, name, is_choice, &stack, faults)?));
        } else if stack.len() > 1 {
            let at: Vec<_> = stack.iter().map(|site| site.path.to_string()).collect();
            faults.push(format!("{name} is written twice ({})", at.join("; ")));
        }
    }
    // As the file has them, and not by the alphabet.
    declared.sort_by_key(|(at, _)| *at);
    (says.declared, says.about) = declared.into_iter().map(|(_, one)| one).unzip();
    for (set, _) in chosen {
        if !says.declared.iter().any(|one| one.name == set.name) {
            faults.push(format!("the variant set {} is no declared parameter", set.name));
        }
    }

    weight(prim, &mut says, faults)?;
    for below in prim.filtered_descendants(PrimPredicate::ALL).map_err(failed)? {
        beneath(prim, &below.map_err(failed)?, &mut says, faults)?;
    }
    models(prim, &mut says, faults)?;
    let known = |name: &str| says.declared.iter().any(|one| one.name == name) || name == "mpn" && says.mpn.is_some();
    let patterns = says.designation.iter().chain(says.mates.iter().filter_map(|mate| mate.size.as_ref()));
    for pattern in patterns {
        let unknown = std::cell::Cell::new(None);
        let taken = part_designation(pattern.as_bytes(), |name| {
            let name = String::from_utf8_lossy(name);
            known(&name) || {
                unknown.set(Some(name.into_owned()));
                false
            }
        }, &mut |_| {});
        match unknown.into_inner() {
            Some(name) => faults.push(format!("{{{name}}} names no declared parameter")),
            None if !taken => faults.push(format!("a brace of “{pattern}” stands alone")),
            None => {}
        }
    }
    Ok(says)
}

/// Where in its file a property stands: after how many others of the same prim.
fn written_at(site: &SpecSite) -> usize {
    let Some(prim) = site.path.parent() else { return usize::MAX };
    let all = site.layer.borrow().data().try_field(&prim, "propertyChildren").ok().flatten().map(|value| words(&value));
    let name = site.path.name().unwrap_or_default().to_owned();
    // What only a variant writes comes after what the part writes itself.
    let deep = site.path.to_string().matches('{').count() * 1_000;
    deep + all.and_then(|all| all.iter().position(|one| *one == name)).unwrap_or(999)
}

fn declaration(
    attribute: &Attribute,
    name: &str,
    is_choice: bool,
    stack: &[SpecSite],
    faults: &mut Vec<String>,
) -> Result<(PartParameter<String>, About), String> {
    let kind_word = attribute.type_name().map_err(failed)?.map(|kind| kind.as_str().to_owned()).unwrap_or_default();
    let kind = match kind_word.as_str() {
        "double" | "int" => PartKind::Number,
        "bool" => PartKind::Flag,
        "string" => PartKind::Text,
        other => {
            faults.push(format!("{name} is declared {other}, which is no kind of a parameter"));
            PartKind::Text
        }
    };
    if !part_parameter_ok(name.as_bytes()) {
        faults.push(format!("{name} is no name for a parameter"));
    }
    let value = attribute.get::<Value>().map_err(failed)?;
    if value.is_none() {
        faults.push(format!("{name} has no value"));
    }
    let own = value.as_ref().map_or(PartValue::Nothing, part_value);

    let mut twice = Vec::new();
    let count = |is: &dyn Fn(&SpecSite) -> bool| stack.iter().filter(|site| is(site)).count();
    if count(&|site| field(site, "default").is_some()) > 1 {
        twice.push("its value".to_owned());
    }
    if count(&|site| field(site, "documentation").is_some()) > 1 {
        twice.push("its doc".to_owned());
    }
    let mut said: BTreeMap<String, Value> = BTreeMap::new();
    for site in stack {
        let Some(Value::Dictionary(there)) = field(site, "customData") else { continue };
        let Some(Value::Dictionary(tau)) = there.get("tau") else { continue };
        for (key, value) in entries(tau) {
            if said.insert(key.clone(), value).is_some() {
                twice.push(key);
            }
        }
    }
    if !twice.is_empty() {
        faults.push(format!("{name} has {} written twice", twice.join(", ")));
    }
    for key in said.keys().filter(|key| !WORDS.contains(&key.as_str())) {
        faults.push(format!("{name} says {key}, which is no word of a declaration"));
    }
    let unit = match said.get("unit") {
        None => None,
        Some(given) => {
            let given = word(given).unwrap_or_default();
            let known = unit(&given);
            if known.is_none() {
                faults.push(format!("{name} has the unit “{given}”, which the app does not have"));
            }
            known.map(|unit| (given, unit))
        }
    };
    let role = said.get("role").map(|role| word(role).unwrap_or_default());
    if role.as_deref().is_some_and(|role| role != "fixed") {
        faults.push(format!("{name} has the role “{}”", role.as_deref().unwrap_or_default()));
    }
    let mut ticks = |key: &str| {
        let value = said.get(key)?;
        let ticks = real(value).and_then(part_ticks);
        if ticks.is_none() {
            faults.push(format!("{name} says {key} with what is no number"));
        }
        ticks
    };
    let (least, most, step) = (ticks("least"), ticks("most"), ticks("step"));
    let is_whole = kind_word == "int" || unit.as_ref().is_some_and(|(_, unit)| *unit == ModelUnit::Piece);
    let among = said.get("choices").map(|all| reals(all).into_iter().map(|one| one.and_then(part_ticks)).collect::<Option<Vec<_>>>());
    if among == Some(None) {
        faults.push(format!("{name} says choices with what is no number"));
    }
    let parameter = PartParameter {
        name: name.to_owned(),
        kind,
        own,
        free: !is_choice && role.is_none(),
        least,
        most,
        step: step.or(is_whole.then_some(TICKS)),
        among: among.flatten(),
    };
    let doc = attribute.metadata::<String>("documentation").map_err(failed)?.unwrap_or_default();
    if doc.is_empty() {
        faults.push(format!("{name} has no doc"));
    }
    Ok((parameter, About { doc, kind: kind_word, unit }))
}

fn weight(prim: &Prim, says: &mut Says, faults: &mut Vec<String>) -> Result<(), String> {
    let mass = prim.attribute("physics:mass");
    if mass.has_authored_value().map_err(failed)? {
        says.mass = mass.get::<Value>().map_err(failed)?.as_ref().and_then(real);
        if says.mass.is_none_or(|mass| mass <= 0.0) {
            faults.push("physics:mass is not above nought, and a mass that is given is above nought".to_owned());
            says.mass = None;
        }
        let kind = mass.type_name().map_err(failed)?;
        if kind.as_ref().is_some_and(|kind| kind.as_str() != "float") {
            faults.push("physics:mass is no float, and USD's physics types it float".to_owned());
        }
    }
    let bound = prim.relationship("material:binding").targets().map_err(failed)?;
    for target in &bound {
        let id = prim.stage().prim(target.clone()).map_err(failed)?.attribute(materials::usd::ID).get::<Value>().map_err(failed)?;
        let id = id.as_ref().and_then(word).unwrap_or_default();
        if !has_material(&id) {
            faults.push(format!("the material “{id}” is none that the app has"));
        }
        says.materials.push(id);
    }
    if says.mass.is_none() && bound.is_empty() {
        faults.push("the part has no weight: neither a mass that is given nor a material".to_owned());
    }
    Ok(())
}

/// Reads one prim below the part: a mate, or another part.
fn beneath(part: &Prim, prim: &Prim, says: &mut Says, faults: &mut Vec<String>) -> Result<(), String> {
    let get = |name: &str| Ok::<_, String>(prim.attribute(name).get::<Value>().map_err(failed)?.as_ref().and_then(word));
    let own = part.path().to_string();
    let path = prim.path().to_string();
    let name = path.strip_prefix(&own).unwrap_or(&path).trim_start_matches('/').to_owned();
    // What a part inside brings along is that part's own.
    if says.children.iter().any(|child| name.starts_with(&format!("{}/", child.name))) {
        return Ok(());
    }
    if let Some(kind) = get("tau:mate:kind")? {
        says.mates.push(Mate { name: name.clone(), kind, size: get("tau:mate:size")? });
    }
    for site in prim.prim_stack().map_err(failed)? {
        let Some(Value::ReferenceListOp(all)) = field(&site, "references") else { continue };
        for reference in all.iter().filter(|reference| !reference.asset_path.is_empty()) {
            let layer = site.layer.identifier().to_string();
            let to = resolve(&reference.asset_path, folder(layer.trim_start_matches('/')));
            let part = to.as_deref().and_then(|to| to.strip_suffix(DATASHEET)?.strip_suffix('/')).filter(|part| part.matches('/').count() == 1);
            let Some(part) = part else {
                faults.push(format!("{name} refers to {}, which is no part", reference.asset_path));
                continue;
            };
            if part.starts_with("own/") {
                faults.push(format!("{name} is a part of a project's own"));
            }
            let mut values = Vec::new();
            for attribute in prim.authored_attributes().map_err(failed)? {
                let Some(parameter) = attribute.name().strip_prefix(PARAMETERS) else { continue };
                let value = attribute.get::<Value>().map_err(failed)?;
                values.push((parameter.to_owned(), value.as_ref().map_or(PartValue::Nothing, part_value)));
            }
            says.children.push(Child { name: name.clone(), part: part.to_owned(), values });
        }
        // A part's own references are not the ones that put it here.
        if says.children.last().is_some_and(|child| child.name == name) {
            break;
        }
    }
    Ok(())
}

/// The file that builds the part: the payload of the part, or of a prim below it that is no part itself.
fn models(part: &Prim, says: &mut Says, faults: &mut Vec<String>) -> Result<(), String> {
    let own = part.path().to_string();
    let mut found = BTreeSet::new();
    for prim in part.filtered_subtree(PrimPredicate::ALL).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        let path = prim.path().to_string();
        let name = path.strip_prefix(&own).unwrap_or(&path).trim_start_matches('/').to_owned();
        if says.children.iter().any(|child| name == child.name || name.starts_with(&format!("{}/", child.name))) {
            continue;
        }
        for site in prim.prim_stack().map_err(failed)? {
            let Some(Value::PayloadListOp(all)) = field(&site, "payload") else { continue };
            found.extend(all.iter().map(|payload| payload.asset_path.trim_start_matches("./").to_owned()));
        }
    }
    if found.iter().any(|file| file.contains('/')) {
        faults.push("a model lies outside the package".to_owned());
    }
    if found.len() > 1 {
        faults.push("the part has more than one model".to_owned());
    }
    says.model = found.into_iter().next();
    Ok(())
}

fn field(site: &SpecSite, name: &str) -> Option<Value> {
    site.layer.borrow().data().try_field(&site.path, name).ok().flatten().map(|value| value.into_owned())
}

fn entries(of: &Dictionary) -> Vec<(String, Value)> {
    of.iter().map(|(key, value)| (key.clone(), value.clone())).collect()
}

fn part_value(value: &Value) -> PartValue<String> {
    match value {
        Value::Bool(flag) => PartValue::Flag(*flag),
        Value::String(text) => PartValue::Text(text.clone()),
        other => real(other).and_then(part_ticks).map_or(PartValue::Nothing, PartValue::Number),
    }
}

fn real(value: &Value) -> Option<f64> {
    match value {
        Value::Double(number) => Some(*number),
        // Through text, so 0.1 in single precision stays 0.1.
        Value::Float(number) => number.to_string().parse().ok(),
        Value::Int(number) => Some(f64::from(*number)),
        _ => None,
    }
}

fn reals(value: &Value) -> Vec<Option<f64>> {
    match value {
        Value::DoubleVec(all) => all.iter().map(|one| Some(*one)).collect(),
        Value::IntVec(all) => all.iter().map(|one| Some(f64::from(*one))).collect(),
        _ => vec![None],
    }
}

fn word(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Token(token) => Some(token.as_str().to_owned()),
        _ => None,
    }
}

fn words(value: &Value) -> Vec<String> {
    match value {
        Value::StringVec(all) => all.clone(),
        Value::TokenVec(all) => all.iter().map(|one| one.as_str().to_owned()).collect(),
        _ => Vec::new(),
    }
}

fn failed(error: impl Display) -> String {
    error.to_string()
}

const AROUND: &str = "/around.usda";
/// What stands for a model where a datasheet points at one. The geometry is the engine's.
const MODEL: &[u8] = b"#usda 1.0\n(\n    defaultPrim = \"Model\"\n)\n\ndef Xform \"Model\"\n{\n}\n";
/// USD picks its reader by the ending.
const AS_LAYER: &str = "#model.usda";

/// The files of the libraries, and nothing outside them.
struct Shelf {
    read: Box<dyn Fn(&str) -> Option<Vec<u8>>>,
    around: String,
}

struct Bytes(Cursor<Vec<u8>>);

impl io::Read for Bytes {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.0.read(buffer)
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

impl Resolver for Shelf {
    fn create_identifier(&self, path: &str, anchor: Option<&ResolvedPath>) -> String {
        let anchor = anchor.map(|anchor| anchor.to_string()).unwrap_or_default();
        let from = if path.starts_with('/') { "" } else { folder(anchor.trim_start_matches('/')) };
        resolve(path, from).map_or_else(String::new, |path| format!("/{path}"))
    }

    fn resolve(&self, path: &str) -> Option<ResolvedPath> {
        if path == AROUND || path.ends_with(AS_LAYER) {
            return Some(ResolvedPath::new(path.to_owned()));
        }
        (self.read)(path.trim_start_matches('/'))?;
        let is_layer = path.ends_with(".usda");
        Some(ResolvedPath::new(format!("{path}{}", if is_layer { "" } else { AS_LAYER })))
    }

    fn resolve_for_new_asset(&self, _: &str) -> Option<ResolvedPath> {
        None
    }

    fn open_asset(&self, resolved: &ResolvedPath) -> io::Result<Box<dyn Asset>> {
        let path = resolved.to_string();
        let bytes = if path == AROUND {
            self.around.clone().into_bytes()
        } else if path.ends_with(AS_LAYER) {
            MODEL.to_vec()
        } else {
            (self.read)(path.trim_start_matches('/')).ok_or(io::ErrorKind::NotFound)?
        };
        Ok(Box::new(Bytes(Cursor::new(bytes))))
    }

    fn modification_timestamp(&self, _: &str, _: &ResolvedPath) -> Option<std::time::SystemTime> {
        None
    }
}
