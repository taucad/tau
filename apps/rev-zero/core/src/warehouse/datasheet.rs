//! Reads a part's datasheet, `part.usda`, as OpenUSD composes it, once for every combination of its choices.
//!
//! Nothing here decides: which combinations there are, what is sound and what a value may be is in `protocol/part_datasheet.rs`.
//! What is told from here beside that is what cannot be read as a datasheet at all: a unit the app does not have, or a value that
//! two places write, of which OpenUSD would show only the stronger.
//!
//! What one use of a part gives it is read here too, from a prim or from a thing of the scene, and what comes of that is one
//! [`Used`] for both (D731).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Display;
use std::io::{self, Cursor};
use std::sync::{Arc, Mutex, PoisonError};

use openrscad_syntax::customizer::{self, ParamValue};
use openusd::ar::{Asset, ResolvedPath, Resolver};
use openusd::sdf;
use openusd::usd::{Attribute, Prim, PrimPredicate, SpecSite, Stage};
use openusd::vt::{Dictionary, Value};

use crate::materials;
use crate::protocol::units::{ModelUnit, TICKS};
use crate::protocol::{
    PART_MOST_COMBINATIONS, PartChoice, PartDatasheet, PartFault, PartFaultKind, PartKind, PartParameter, PartPiece, PartSet, PartUnsound, PartValue, part_admit,
    part_check_instance, part_chosen, part_designation, part_made_ok, part_nearest, part_parameter_ok, part_resolved, part_ticks, part_variant_letter, typed,
};
use crate::reads::{Digest, Files as _, Recorder, folder, resolve};
use crate::source;
use crate::warehouse::moves::{self, Moves, Piece};
use crate::warehouse::seal::{self, Breach, Brought, IN_PROJECT, is_inside};

/// The file of a package that is its datasheet.
pub const DATASHEET: &str = "part.usda";
const PARAMETERS: &str = "tau:part:params:";
const SUPPLY: &str = "tau:supply:";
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
    /// Whether this is the one that people mean when they say only what kind of thing it is.
    pub usual: bool,
    pub standard: Vec<String>,
    pub maker: Option<String>,
    pub designation: Option<String>,
    /// The number of its maker, which its designation can have in it.
    pub mpn: Option<String>,
    pub licence: Option<String>,
    pub author: Option<String>,
    /// Where to buy it, `shop:sku` and what it is.
    pub lines: Vec<(String, String)>,
    /// In kilograms.
    pub mass: Option<f64>,
    /// The ids of the materials bound to it.
    pub materials: Vec<String>,
    pub mates: Vec<Mate>,
    /// What it is made of where its pieces move against each other, and the joints between these.
    pub pieces: Vec<Piece>,
    pub moves: Vec<Moves>,
    pub children: Vec<Child>,
    /// The files of the package that build it, in the part's order. A device takes the first that it reads.
    pub models: Vec<String>,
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

/// What one use of a part gives it, whether it is a prim of an assembly or a thing of the scene (D731).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Supply {
    /// The label of each choice that it makes. [`PartValue::Nothing`] for one that is not there.
    pub picks: Vec<(String, PartValue<String>)>,
    /// The other values. For one that follows the project's, the number that came out, and [`PartValue::Nothing`] when none did.
    pub values: Vec<(String, PartValue<String>)>,
    /// The formulas of those that follow.
    pub follows: Vec<(String, String)>,
    /// How it is made, where that is not left to the part.
    pub made: Option<String>,
    /// Where to buy it, `shop:sku` and what it is.
    pub lines: Vec<(String, String)>,
}

/// What a part says for its line in a list, under the choices made.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Card {
    pub name: String,
    pub category: String,
    /// As it stands on an order, with every value in its place.
    pub designation: Option<String>,
    pub standard: Vec<String>,
    pub maker: Option<String>,
    pub mpn: Option<String>,
    pub licence: Option<String>,
    pub author: Option<String>,
    /// Where the part itself says it can be bought, as in [`Supply::lines`].
    pub lines: Vec<(String, String)>,
}

/// The value that a parameter has in the end.
#[derive(Clone, Debug, PartialEq)]
pub struct Held {
    pub name: String,
    pub value: PartValue<String>,
    /// As the datasheet writes it. [`unit`] reads it.
    pub unit: Option<String>,
}

/// Why a use of a part is not built.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    /// A value or a choice does not fit.
    Value(PartFaultKind),
    /// A rule of the part's model does not hold.
    Unfit,
    /// Something from outside says what only the part may say.
    Sealed,
    /// The project does not hold the part.
    Missing,
    /// The part's datasheet, or a model of it, cannot be read here.
    Unreadable,
}

impl Trouble {
    /// As the assistant has it.
    pub fn word(self) -> &'static str {
        match self {
            Self::Value(kind) => kind.word(),
            Self::Unfit => "unfit",
            Self::Sealed => "sealed",
            Self::Missing => "missing",
            Self::Unreadable => "unreadable",
        }
    }

    pub fn named(word: &str) -> Option<Self> {
        use PartFaultKind::{Above, Below, NotAmong, NotFree, OffStep, Unknown, WrongKind};
        let values = [Unknown, WrongKind, Below, Above, NotAmong, NotFree, OffStep].map(Self::Value);
        values.into_iter().chain([Self::Unfit, Self::Sealed, Self::Missing, Self::Unreadable]).find(|one| one.word() == word)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Fault {
    pub kind: Trouble,
    /// The parameter it is about. Empty when it is about no single one.
    pub about: String,
    /// For the assistant, without the use's own name: `above length: 35; 5 to 30 with thread M3`.
    pub told: String,
    /// For a person, with no name of a file or a parameter: “with thread M3 the length under the head goes from 5 to 30 mm. It is 35.”
    pub said: String,
}

/// One use of a part, checked. Everything that asks what a part is in a model goes by this: the build, the list of parts, the
/// scales and the trials.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Used {
    /// The prim, such as `/World/Bolt_1`. The parts of a build that it makes have names that begin with it. For a thing of the
    /// scene it is the prim of the datasheet itself.
    pub name: String,
    /// `<library>/<part>`.
    pub part: String,
    pub supply: Supply,
    /// The label in force of every choice.
    pub chosen: Vec<(String, PartValue<String>)>,
    /// The value of every parameter, the choices among them, in the datasheet's order. Empty when there are `faults`.
    pub resolved: Vec<Held>,
    /// It is not built when there are any.
    pub faults: Vec<Fault>,
    /// What it weighs with everything in it, in kilograms, where the part gives that.
    pub mass: Option<f64>,
    /// How it is made: the use's own word, or else the part's.
    pub made: String,
    pub card: Card,
}

impl Used {
    /// Its faults, each with the prim that has it.
    pub fn told(&self) -> impl Iterator<Item = String> {
        self.faults.iter().map(|fault| format!("{}: {}", self.name, fault.told))
    }
}

/// The use that a prim belongs to: the innermost, where one part is inside another.
pub fn used_at<'a>(used: &'a [Arc<Used>], prim: &str) -> Option<&'a Arc<Used>> {
    used.iter().filter(|one| is_at(&one.name, prim)).max_by_key(|one| one.name.len())
}

/// Whether a prim is this one or lies in it.
pub fn is_at(whole: &str, prim: &str) -> bool {
    prim.strip_prefix(whole).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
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

    /// The sets that are there under a choice, each with the place of its label.
    pub fn in_force<'a>(&'a self, choice: &'a PartChoice) -> impl Iterator<Item = (&'a PartSet<String>, usize)> {
        let (outer, inner) = (self.outer.iter().zip(choice.outer()), self.inner(choice.outer()).iter().zip(choice.inner()));
        outer.chain(inner).map(|(set, at)| (set, *at))
    }

    /// Whether it has a parameter of this name under any choice.
    pub fn declares(&self, name: &str) -> bool {
        self.says.values().flat_map(|says| &says.declared).any(|one| one.name == name)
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
        let label = |(set, at): (&PartSet<String>, usize)| format!("{} {}", set.name, set.labels.get(at).map_or("none".to_owned(), text));
        let all: Vec<_> = self.in_force(choice).map(label).collect();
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

/// A value as a control has it. `None` for what no control has.
pub(crate) fn literal(value: &PartValue<String>) -> Option<String> {
    Some(source::literal(&match value {
        PartValue::Number(ticks) => ParamValue::Number(number(*ticks)),
        PartValue::Flag(flag) => ParamValue::Bool(*flag),
        PartValue::Text(text) => ParamValue::Text(text.clone()),
        PartValue::Nothing => return None,
    }))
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
    let stage = around(place, Box::new(read))?;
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

/// The part as a use of it has it, so that a choice made here is stronger than the part's own and can be taken back.
fn around(place: &str, read: Box<dyn Fn(&str) -> Option<Vec<u8>>>) -> Result<Stage, String> {
    let around = format!("#usda 1.0\ndef \"Part\" (\n    references = @/{place}@\n)\n{{\n}}\n");
    let builder = Stage::builder().resolver(Shelf { read, around }).schema_registry(openusd_schemas::schema_registry());
    builder.open(AROUND).map_err(failed)
}

/// A part's datasheet with the packages that belong to the part: its own, and all that it needs.
pub struct Opened {
    pub sheet: Arc<Sheet>,
    pub own: BTreeSet<String>,
}

/// A datasheet that was read before, with what each file was then.
struct Kept {
    part: String,
    reads: Vec<(String, Option<Digest>)>,
    sheet: Arc<Sheet>,
}

/// More parts than most projects have. Reading one goes through every combination of its choices.
const MOST_KEPT: usize = 64;
static KEPT: Mutex<Vec<Kept>> = Mutex::new(Vec::new());

/// The datasheet of a part that the project holds, as `<library>/<part>`. It is read by itself, so nothing that the project says
/// of the part is in it. `None` when the project does not hold it.
pub(crate) fn of_project(part: &str, files: &Recorder) -> Option<Result<Opened, String>> {
    let sheet = match sheet_of(part, files)? {
        Ok(sheet) => sheet,
        Err(reason) => return Some(Err(reason)),
    };
    let own = closure(part, &mut |part| sheet_of(part, files)?.ok().map(|sheet| sheet.needs()));
    Some(Ok(Opened { sheet, own }))
}

fn sheet_of(part: &str, files: &Recorder) -> Option<Result<Arc<Sheet>, String>> {
    let place = format!("{part}/{DATASHEET}");
    files.digest(&format!("{IN_PROJECT}{place}"))?;
    let is_same = |kept: &Kept| kept.part == part && kept.reads.iter().all(|(path, was)| files.digest(path) == *was);
    {
        let mut all = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(at) = all.iter().position(is_same) {
            let kept = all.remove(at);
            let sheet = Arc::clone(&kept.sheet);
            all.insert(0, kept);
            return Some(Ok(sheet));
        }
    }
    let (book, files) = (Arc::new(Mutex::new(BTreeMap::new())), files.clone());
    let notes = Arc::clone(&book);
    let read = move |place: &str| {
        let path = format!("{IN_PROJECT}{place}");
        notes.lock().unwrap_or_else(PoisonError::into_inner).insert(path.clone(), files.digest(&path));
        files.read(&path).map(|bytes| bytes.to_vec())
    };
    let sheet = match open(&place, read) {
        Ok(sheet) => Arc::new(sheet),
        Err(reason) => return Some(Err(reason)),
    };
    let reads = std::mem::take(&mut *book.lock().unwrap_or_else(PoisonError::into_inner)).into_iter().collect();
    let mut all = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    all.insert(0, Kept { part: part.to_owned(), reads, sheet: Arc::clone(&sheet) });
    all.truncate(MOST_KEPT);
    Some(Ok(sheet))
}

/// The part and everything that it needs, at any depth.
fn closure(part: &str, needs: &mut dyn FnMut(&str) -> Option<BTreeSet<String>>) -> BTreeSet<String> {
    let (mut own, mut left) = (BTreeSet::new(), vec![part.to_owned()]);
    while let Some(next) = left.pop() {
        if own.insert(next.clone()) {
            left.extend(needs(&next).unwrap_or_default());
        }
    }
    own
}

/// What a supply was written as where that is not in it: a choice that is not there, by its set, and why a formula came to nothing,
/// by its parameter.
pub type Notes = HashMap<String, String>;

/// What a prim gives the part that it is a use of: only what stands outside the packages `own`. A choice is read from the
/// selection alone. `came` says for a parameter that follows a formula whether that came to a value.
pub fn supply_of_prim(prim: &Prim, root: &str, own: &BTreeSet<String>, sheet: &Sheet, came: &dyn Fn(&str) -> bool) -> Result<(Supply, Notes), String> {
    let (mut supply, mut notes) = (Supply::default(), Notes::new());
    let is_outside = |site: &&SpecSite| !is_inside(root, own, &site.layer);
    let mut selected: BTreeMap<String, String> = BTreeMap::new();
    for site in prim.prim_stack().map_err(failed)?.iter().filter(is_outside) {
        let Some(Value::VariantSelectionMap(all)) = field(site, "variantSelection") else { continue };
        for (set, variant) in all {
            selected.entry(set).or_insert(variant);
        }
    }
    let labels: HashMap<String, Vec<PartValue<String>>> = sheet.sets().into_iter().map(|(set, _)| (set.name, set.labels)).collect();
    for (set, variant) in selected {
        let label = labels.get(&set).and_then(|labels| labels.iter().find(|label| label_name(label) == variant));
        if label.is_none() {
            notes.insert(set.clone(), variant);
        }
        supply.picks.push((set, label.cloned().unwrap_or(PartValue::Nothing)));
    }
    for attribute in prim.authored_attributes().map_err(failed)? {
        let name = attribute.name();
        if !name.starts_with("tau:") {
            continue;
        }
        let stack = attribute.property_stack().map_err(failed)?;
        let outside: Vec<&SpecSite> = stack.iter().filter(is_outside).collect();
        if outside.is_empty() {
            continue;
        }
        let value = || Ok::<_, String>(attribute.get::<Value>().map_err(failed)?);
        if let Some(name) = name.strip_prefix(PARAMETERS) {
            let formula = outside.iter().find_map(|site| formula(site));
            // One that only adds a word to the part's own value gives none.
            let is_given = outside.iter().any(|site| field(site, "default").is_some_and(|value| value != Value::ValueBlock));
            if !is_given && formula.is_none() && sheet.declares(name) {
                continue;
            }
            let value = if formula.is_some() && !came(name) { None } else { value()? };
            supply.values.push((name.to_owned(), value.as_ref().map_or(PartValue::Nothing, part_value)));
            supply.follows.extend(formula.map(|formula| (name.to_owned(), formula)));
        } else if name == "tau:part:made" {
            supply.made = value()?.as_ref().and_then(word);
        } else if let Some(name) = name.strip_prefix(SUPPLY) {
            supply.lines.extend(value()?.as_ref().and_then(plain).map(|value| (name.to_owned(), value)));
        }
    }
    Ok((supply, notes))
}

/// What a thing of the scene gives its part. The literal of a choice is its label, in quotes or as `true` and `false`.
pub(crate) fn supply_of_values(sheet: &Sheet, values: &[(String, String)]) -> (Supply, Notes) {
    let (mut supply, mut notes) = (Supply::default(), Notes::new());
    for (name, literal) in values {
        let value = match customizer::parse_value(literal) {
            Some(ParamValue::Number(number)) => part_ticks(number).map_or(PartValue::Nothing, PartValue::Number),
            Some(ParamValue::Bool(flag)) => PartValue::Flag(flag),
            Some(ParamValue::Text(text)) => PartValue::Text(text),
            _ => PartValue::Nothing,
        };
        if sheet.has_set(name) {
            notes.insert(name.clone(), if value == PartValue::Nothing { literal.clone() } else { text(&value) });
            supply.picks.push((name.clone(), value));
        } else {
            supply.values.push((name.clone(), value));
        }
    }
    (supply, notes)
}

/// The name of the variant with this label.
pub fn label_name(label: &PartValue<String>) -> String {
    match label {
        PartValue::Text(label) => variant_name(label),
        PartValue::Flag(flag) => flag.to_string(),
        _ => String::new(),
    }
}

/// The formula that a site has beside a value.
fn formula(site: &SpecSite) -> Option<String> {
    let Some(Value::Dictionary(data)) = field(site, "customData") else { return None };
    let Some(Value::Dictionary(tau)) = data.get("tau") else { return None };
    tau.get("is").and_then(word)
}

/// A line of a supplier as text.
fn plain(value: &Value) -> Option<String> {
    word(value).or_else(|| real(value).map(|number| number.to_string()))
}

/// Checks what a use gives its part, and works out what it is then. `faults` are those that were found before.
pub fn used(name: String, part: String, sheet: &Sheet, supply: Supply, notes: &Notes, mut faults: Vec<Fault>) -> Used {
    let choice = part_chosen(sheet, &supply.picks);
    let words = Words { sheet, choice: &choice, supply: &supply, notes };
    part_check_instance(sheet, &supply.picks, &supply.values, &mut |fault| faults.push(words.fault(&fault)));
    let chosen = sheet.in_force(&choice).filter_map(|(set, at)| Some((set.name.clone(), set.labels.get(at)?.clone()))).collect();
    let mut used = Used { name, part, chosen, faults, ..Used::default() };
    if let Some(says) = sheet.says(&choice) {
        let mut all = Vec::new();
        part_resolved(&says.declared, &supply.values, &mut |name, value| all.push((name.clone(), value.clone())));
        used.mass = says.mass;
        used.made = supply.made.clone().unwrap_or_else(|| says.made.clone());
        used.card = Card {
            name: says.name.clone(),
            category: says.category.clone(),
            designation: says.designation.as_ref().and_then(|pattern| says.filled(pattern, &all)),
            standard: says.standard.clone(),
            maker: says.maker.clone(),
            mpn: says.mpn.clone(),
            licence: says.licence.clone(),
            author: says.author.clone(),
            lines: says.lines.clone(),
        };
        if used.faults.is_empty() {
            let unit = |about: &About| about.unit.as_ref().map(|(word, _)| word.clone());
            used.resolved = all.into_iter().zip(&says.about).map(|((name, value), about)| Held { name, value, unit: unit(about) }).collect();
        }
    }
    used.supply = supply;
    used
}

/// What says why a value does not fit.
struct Words<'a> {
    sheet: &'a Sheet,
    choice: &'a PartChoice,
    supply: &'a Supply,
    notes: &'a Notes,
}

impl Words<'_> {
    /// The words for a person that a parameter has under some choice, in the middle of a sentence.
    fn doc(&self, name: &str) -> String {
        let of = |says: &Says| says.declared.iter().position(|one| one.name == name).map(|at| says.about[at].doc.clone());
        let doc = self.sheet.says(self.choice).and_then(of).or_else(|| self.sheet.all().into_iter().find_map(of));
        let doc = doc.filter(|doc| !doc.is_empty()).unwrap_or_else(|| name.replace('_', " "));
        let mut letters = doc.chars();
        match (letters.next(), letters.clone().next()) {
            (Some(first), Some(second)) if second.is_lowercase() => first.to_lowercase().chain(letters).collect(),
            _ => doc,
        }
    }

    /// The choices without which the parameter would have other ends or numbers: `thread M3`.
    fn hangs_on(&self, name: &str, is_for_person: bool) -> String {
        let at = [self.choice.outer(), self.choice.inner()].concat();
        let limits = |says: &Says| says.declared.iter().find(|one| one.name == name).map(|one| (one.least, one.most, one.step, one.among.clone()));
        let Some(now) = self.sheet.says(self.choice).map(limits) else { return String::new() };
        let matters = |place: usize| {
            self.sheet.says.iter().any(|(other, says)| {
                let is_beside = other.len() == at.len() && other.iter().zip(&at).enumerate().all(|(one, (a, b))| one == place || a == b);
                is_beside && limits(says) != now
            })
        };
        let sets = self.sheet.in_force(self.choice).enumerate().filter(|(place, _)| matters(*place));
        let words = sets.map(|(_, (set, at))| {
            let label = set.labels.get(at).map(text).unwrap_or_default();
            format!("{} {label}", if is_for_person { self.doc(&set.name) } else { set.name.clone() })
        });
        words.collect::<Vec<_>>().join(" and ")
    }

    fn fault(&self, fault: &PartFault<String>) -> Fault {
        let (told, said) = self.words(fault);
        Fault { kind: Trouble::Value(fault.kind), about: fault.name.clone(), told: format!("{} {}{told}", fault.kind.word(), fault.name), said }
    }

    fn words(&self, PartFault { kind, name }: &PartFault<String>) -> (String, String) {
        let doc = self.doc(name);
        let given = self.supply.values.iter().find(|(one, _)| one == name).map(|(_, value)| value);
        if let Some(label) = self.supply.picks.iter().any(|(set, _)| set == name).then(|| self.notes.get(name).cloned().unwrap_or_default())
            && matches!(kind, PartFaultKind::NotAmong | PartFaultKind::Unknown)
        {
            return self.choice_words(*kind, name, &doc, &label);
        }
        let says = self.sheet.says(self.choice);
        let at = says.and_then(|says| says.declared.iter().position(|one| one.name == *name));
        let Some((one, about)) = says.zip(at).map(|(says, at)| (&says.declared[at], &says.about[at])) else {
            let known: Vec<_> = says.iter().flat_map(|says| &says.declared).filter(|one| one.free || self.sheet.has_set(&one.name)).map(|one| one.name.as_str()).collect();
            return (format!("; has {}", known.join(", ")), format!("it has nothing called “{name}”"));
        };
        let unit = about.unit.as_ref().map(|(_, unit)| *unit);
        let shown = |ticks: i64| unit.map_or_else(|| number(ticks).to_string(), |unit| unit.beside(&number(ticks).to_string()));
        let value = given.map(text).unwrap_or_default();
        let with = |is_for_person| Some(self.hangs_on(name, is_for_person)).filter(|words| !words.is_empty());
        let (told_with, said_with) = (with(false).map(|words| format!(" with {words}")).unwrap_or_default(), with(true).map(|words| format!("with {words} ")).unwrap_or_default());
        let ticks = match given {
            Some(PartValue::Number(ticks)) => *ticks,
            _ => 0,
        };
        match kind {
            PartFaultKind::Unknown => unreachable!("it is declared"),
            PartFaultKind::WrongKind => {
                let kind = match (one.kind, one.step) {
                    (PartKind::Number, Some(TICKS)) => "a whole number",
                    (PartKind::Number, _) => "a number",
                    (PartKind::Flag, _) => "yes or no",
                    (PartKind::Text, _) => "a text",
                };
                match (self.supply.follows.iter().find(|(one, _)| one == name), self.notes.get(name)) {
                    (Some((_, formula)), why) => {
                        let why = why.map_or_else(|| "does not come to a value".to_owned(), Clone::clone);
                        (format!(": “{formula}” {why}"), format!("the {doc} follows something that does not come to {kind}"))
                    }
                    _ => (format!(": {}", kind.trim_start_matches("a ")), format!("the {doc} is {kind}")),
                }
            }
            PartFaultKind::Below | PartFaultKind::Above => {
                let (told, said) = match (one.least, one.most) {
                    (Some(least), Some(most)) => {
                        let range = format!("{} to {}", number(least), shown(most));
                        (range.clone(), format!("goes from {range}"))
                    }
                    (Some(least), None) => (format!("at least {}", shown(least)), format!("is at least {}", shown(least))),
                    (_, most) => (format!("at most {}", shown(most.unwrap_or(0))), format!("is at most {}", shown(most.unwrap_or(0)))),
                };
                (format!(": {value}; {told}{told_with}"), format!("{said_with}the {doc} {said}. It is {value}"))
            }
            PartFaultKind::OffStep => {
                let (step, from) = (one.step.unwrap_or(TICKS), one.least.unwrap_or(0));
                let is_whole = step == TICKS && from % TICKS == 0;
                let said = if is_whole { "is a whole number".to_owned() } else { format!("goes in steps of {} from {}", shown(step), shown(from)) };
                (format!(": {value}; step {} from {}", number(step), number(from)), format!("the {doc} {said}. It is {value}"))
            }
            PartFaultKind::NotAmong => {
                let near: Vec<i64> = <[_; 2]>::from(part_nearest(one, ticks)).into_iter().flatten().collect();
                let told = near.iter().map(|ticks| number(*ticks).to_string()).collect::<Vec<_>>().join(", ");
                let said = match near.as_slice() {
                    [under, over] => format!(". The nearest are {} and {}", number(*under), shown(*over)),
                    [only] => format!(". The nearest is {}", shown(*only)),
                    _ => String::new(),
                };
                (format!(": {value}; nearest {told}{told_with}"), format!("{said_with}there is no {doc} of {}{said}", shown(ticks)))
            }
            PartFaultKind::NotFree if self.sheet.has_set(name) => {
                let is_there = self.sheet.in_force(self.choice).any(|(set, _)| set.name == *name && given.is_some_and(|given| set.labels.contains(given)));
                let told = match given {
                    Some(label) if is_there => format!("select the variant {}", label_name(label)),
                    _ => format!("it is chosen by its variant set, and there is no {value}"),
                };
                (format!(": {told}"), format!("the {doc} is chosen, not typed{}", if is_there { format!(". Choose {value}") } else { String::new() }))
            }
            PartFaultKind::NotFree => {
                let own = if let PartValue::Number(ticks) = one.own { shown(ticks) } else { text(&one.own) };
                (format!(": {value}; the part itself has {own}"), format!("the {doc} comes with the part and is {own}"))
            }
        }
    }

    /// A choice that is not there, or whose set is not.
    fn choice_words(&self, kind: PartFaultKind, name: &str, doc: &str, label: &str) -> (String, String) {
        let known: Vec<_> = self.sheet.sets().into_iter().map(|(set, _)| set.name).collect();
        if kind == PartFaultKind::Unknown {
            return (format!(": there is no such choice; has {}", known.join(", ")), format!("it has no choice called “{name}”"));
        }
        let Some((set, _)) = self.sheet.in_force(self.choice).find(|(set, _)| set.name == *name) else {
            return (format!(": {label}; there is nothing to choose with {}", self.sheet.label(self.choice)), format!("there is no {doc} to choose here"));
        };
        let labels = set.labels.iter().map(text).collect::<Vec<_>>().join(", ");
        (format!(": {label}; there are {labels}"), format!("there is no {doc} {label}. There are {labels}"))
    }
}

/// What a part says of the parts inside it that it may not, or that does not fit them, under every combination of its choices
/// (D716). A part with any of it does not get into a library. `place` and `read` are as in [`open`].
pub fn children_refused(place: &str, read: impl Fn(&str) -> Option<Vec<u8>> + Clone + 'static) -> Result<Vec<String>, String> {
    let stage = around(place, Box::new(read.clone()))?;
    let part = stage.prim("/Part").map_err(failed)?;
    let mut sheets: HashMap<String, Option<Arc<Sheet>>> = HashMap::new();
    let mut sheet = |part: &str| {
        let open = || open(&format!("{part}/{DATASHEET}"), read.clone()).ok().map(Arc::new);
        sheets.entry(part.to_owned()).or_insert_with(open).clone()
    };
    let mut told = BTreeSet::new();
    let outer = sets(&part, false)?;
    for at in places(&outer) {
        choose(&part, &outer, &at)?;
        let inner = sets(&part, true)?;
        for within in places(&inner) {
            choose(&part, &inner, &within)?;
            for below in part.filtered_descendants(PrimPredicate::ALL).map_err(failed)? {
                let below = below.map_err(failed)?;
                let Some(brought) = seal::brought(&below, "")? else { continue };
                let Some(sheet_there) = sheet(&brought.part) else {
                    told.insert(format!("missing {}", brought.part));
                    continue;
                };
                let own = closure(&brought.part, &mut |part| sheet(part).map(|sheet| sheet.needs()));
                let faults = sealed_faults(&below, "", &brought, &own, &sheet_there, &[])?;
                let (supply, notes) = supply_of_prim(&below, "", &own, &sheet_there, &|_| false)?;
                let name = below.path().to_string();
                let used = used(name.clone(), brought.part.clone(), &sheet_there, supply, &notes, faults);
                told.extend(used.faults.iter().map(|fault| format!("{}: {}", name.trim_start_matches("/Part/"), fault.told)));
            }
        }
        unchoose(&part, &inner)?;
    }
    unchoose(&part, &outer)?;
    let layers = stage.layer_identifiers().into_iter().filter_map(|name| stage.layer(&name).ok().flatten());
    told.extend(layers.filter(|layer| !layer.borrow().relocates().is_empty()).map(|layer| format!("{} moves prims to other places", layer.identifier())));
    Ok(told.into_iter().collect())
}

/// What is said of a part from outside and may not be, as faults. A parameter that the part does not have is told as unknown, by
/// the check of the values.
pub fn sealed_faults(prim: &Prim, root: &str, brought: &Brought, own: &BTreeSet<String>, sheet: &Sheet, moving: &[String]) -> Result<Vec<Fault>, String> {
    let all = seal::breaches(prim, root, brought, own, &|name| sheet.declares(name), moving)?;
    let is_unknown = |breach: &Breach| breach.what.strip_prefix(PARAMETERS).is_some_and(|name| !sheet.declares(name));
    let fault = |Breach { what, file }| Fault {
        kind: Trouble::Sealed,
        about: String::new(),
        told: format!("sealed {what} in {file}"),
        said: "something changes it from outside. A part from a library cannot be changed. Make it yours to change it".to_owned(),
    };
    Ok(all.into_iter().filter(|breach| !is_unknown(breach)).map(fault).collect())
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
    says.usual = get("tau:part:usual")?.is_some_and(|value| matches!(value, Value::Bool(true)));
    says.maker = said("tau:part:maker")?;
    says.mpn = said("tau:part:mpn")?;
    says.licence = said("tau:part:licence")?;
    says.author = said("tau:part:author")?;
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
        if let Some(line) = name.strip_prefix(SUPPLY) {
            says.lines.extend(get(&name)?.as_ref().and_then(plain).map(|value| (line.to_owned(), value)));
        }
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
    let is_others = |name: &str| says.children.iter().any(|child| name == child.name || name.starts_with(&format!("{}/", child.name)));
    (says.pieces, says.moves) = moves::read(prim, &is_others, faults)?;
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

/// Says which files of the package build the part, where there are several (D727).
const MODELS: &str = "tau:part:models";

/// The files that a part names there.
pub fn named_models(part: &Prim) -> Result<Vec<String>, String> {
    Ok(part.attribute(MODELS).get::<Value>().map_err(failed)?.as_ref().map(words).unwrap_or_default())
}

/// The files that build the part: the payload of the part, or of a prim below it that is no part itself, and the others that
/// stand for it.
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
        faults.push("the part has more than one payload".to_owned());
    }
    says.models = named_models(part)?;
    if says.models.is_empty() {
        says.models.extend(found.into_iter().next());
        return Ok(());
    }
    if found.iter().any(|file| !says.models.contains(file)) || found.is_empty() {
        faults.push(format!("its payload is none of {MODELS}"));
    }
    if says.models.iter().collect::<BTreeSet<_>>().len() < says.models.len() {
        faults.push(format!("{MODELS} has a model twice"));
    }
    if says.models.iter().any(|file| file.contains('/')) {
        faults.push("a model lies outside the package".to_owned());
    }
    Ok(())
}

pub(super) fn field(site: &SpecSite, name: &str) -> Option<Value> {
    site.layer.borrow().data().try_field(&site.path, name).ok().flatten().map(|value| value.into_owned())
}

fn entries(of: &Dictionary) -> Vec<(String, Value)> {
    of.iter().map(|(key, value)| (key.clone(), value.clone())).collect()
}

pub(super) fn part_value(value: &Value) -> PartValue<String> {
    match value {
        Value::Bool(flag) => PartValue::Flag(*flag),
        Value::String(text) => PartValue::Text(text.clone()),
        other => real(other).and_then(part_ticks).map_or(PartValue::Nothing, PartValue::Number),
    }
}

pub(super) fn real(value: &Value) -> Option<f64> {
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

pub(super) fn failed(error: impl Display) -> String {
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
