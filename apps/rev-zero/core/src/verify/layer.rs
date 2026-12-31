//! The checks of a model as a USD layer of their own. The model's file is never touched for them.
//!
//! ```usda
//! over "Bracket" (
//!     prepend apiSchemas = ["TauCheckedAPI"]
//! )
//! {
//!     custom rel tau:checks = </Checks/holds>
//! }
//!
//! def Scope "Checks"
//! {
//!     custom rel tau:checks:parts = </Bracket>
//!     def "holds"
//!     {
//!         custom uniform string tau:check:name = "Holds a full shelf"
//!         custom uniform token tau:check:kind = "study"
//!         custom rel tau:check:of = </Bracket>
//!         custom uniform asset tau:check:study = @studies/holds.usda@
//!         custom uniform token tau:check:state = "passed"
//!         custom uniform string tau:check:read = "5f1c…"
//!     }
//! }
//! ```
//!
//! A part that is a path is a relationship, so that another USD program can follow it. What a test is of stands with the test.
//! That the part names its tests as well is for those programs, and is not read back.
//!
//! Nothing here decides: the words, the names and what counts as a report are in `protocol/checks_file.rs`, with their proofs.

use openusd::sdf::{ChildrenKey, Data, ListOp, Path, SpecType, Specifier};
use openusd::usda;
use openusd::usdz::Archive;
use openusd::vt::Value;

use super::file::{checked, from_hex, hex, id_of, prim_name, same};
use super::names as is;
use super::{ChecksFault, ChecksFile, SaidResult, TestAsks, TestLimit, TestNumber, TestSaid, WrittenTest};
use crate::protocol::{LimitSide, said_from_words, said_words};
use crate::study::layer::{Reader, Writer, target, token};

const KIND_STUDY: &str = "study";
const KIND_CLAIM: &str = "claim";
const KIND_RULE: &str = "rule";

/// The checks as the text of a USD layer. Reading it gives the same checks.
#[uniffi::export]
pub fn checks_to_usd(file: ChecksFile) -> Result<String, ChecksFault> {
    text(file, Data::rooted())
}

/// The checks as a layer that lies over a model which was exported as USDZ. `name` is what the model's file is called, beside
/// the layer. Whoever opens the layer sees the model with its checks.
#[uniffi::export]
pub fn checks_over_model(file: ChecksFile, name: &str, model: &[u8]) -> Result<String, ChecksFault> {
    if name.is_empty() || name.contains(['@', '/', '\\']) || name.contains(char::is_control) {
        return Err(ChecksFault::one(format!("“{name}” is no name for the file of a model.")));
    }
    let mut package = Archive::from_bytes(model.to_vec()).map_err(ChecksFault::one)?;
    let root = package.read_root().map_err(ChecksFault::one)?;
    let model = Data::from_abstract(&*root).map_err(ChecksFault::one)?;
    let is_there = |path: &Path| model.spec(path).is_some();
    let lost: Vec<String> = linked(&file)
        .filter(|(_, path)| !is_there(path))
        .map(|(part, _)| format!("The model has no part “{part}”, and there are checks for it."))
        .collect();
    if !lost.is_empty() {
        return Err(ChecksFault::Problems { problems: lost });
    }
    if is_there(&checks()?) {
        return Err(taken());
    }
    let mut data = Data::rooted();
    if let (Some(to), Some(from)) = (data.spec_mut(&Path::abs_root()), model.spec(&Path::abs_root())) {
        // How a stage measures, and which way is up, is said by its first layer alone.
        for (field, value) in &from.fields {
            if field != ChildrenKey::PrimChildren.as_ref() {
                to.add(field, value.clone());
            }
        }
        to.add("subLayers", Value::StringVec(vec![format!("./{name}")]));
    }
    text(file, data)
}

/// The checks in the text of a USD layer. What the layer holds beside them is passed over, as USD programs do.
#[uniffi::export]
pub fn checks_from_usd(text: String) -> Result<ChecksFile, ChecksFault> {
    let data = usda::parse(&text).map_err(|error| ChecksFault::one(format!("This is not a USD layer: {error}.")))?;
    checked(read(&Reader { data: &data })?)
}

fn text(file: ChecksFile, data: Data) -> Result<String, ChecksFault> {
    let file = checked(file)?;
    let text = usda::TextWriter::write_to_string(&written(&file, data)?).map_err(ChecksFault::one)?;
    same(&file, checks_from_usd(text.clone()))?;
    Ok(text)
}

fn checks() -> Result<Path, ChecksFault> {
    Path::abs_root().append_child(is::CHECKS).map_err(ChecksFault::one)
}

fn taken() -> ChecksFault {
    ChecksFault::one(format!("The model has something called “{}”, which is where its checks go. Give it another name.", is::CHECKS))
}

/// The parts that are prims, with their paths.
fn linked(file: &ChecksFile) -> impl Iterator<Item = (&String, Path)> {
    file.parts.iter().filter_map(|part| Some((part, target(part)?)))
}

/// The prim on the way to a part of the model. What it is stays with the model.
fn over(out: &mut Writer, path: &Path) -> Result<(), ChecksFault> {
    let mut at = Path::abs_root();
    for name in path.as_str().split('/').filter(|name| !name.is_empty()) {
        let below = at.append_child(name).map_err(ChecksFault::one)?;
        if out.data.spec(&below).is_none() {
            out.data.create_spec(below.clone(), SpecType::Prim).add("specifier", Value::Specifier(Specifier::Over));
            out.list(&at, ChildrenKey::PrimChildren.as_ref(), name);
        }
        at = below;
    }
    Ok(())
}

fn string(text: &str) -> Value {
    Value::String(text.to_owned())
}

fn written(file: &ChecksFile, data: Data) -> Result<Data, ChecksFault> {
    let checks = checks()?;
    let mut out = Writer { data };
    if let Some(root) = out.data.spec_mut(&Path::abs_root())
        && !root.contains("subLayers")
    {
        root.add("defaultPrim", token(is::CHECKS));
        root.add("metersPerUnit", Value::Double(0.001));
        root.add("upAxis", token("Z"));
    }
    for (part, path) in linked(file) {
        if path.has_prefix(&checks) {
            return Err(taken());
        }
        over(&mut out, &path)?;
        if let Some(spec) = out.data.spec_mut(&path) {
            spec.add("apiSchemas", Value::TokenListOp(ListOp::prepended(vec![is::CHECKED.into()])));
        }
        let own = file.tests.iter().filter(|test| test.of.contains(part));
        let own: Result<Vec<Path>, _> = own.map(|test| checks.append_child(&prim_name(&test.id))).collect();
        out.link(&path, is::OF_PART, own.map_err(ChecksFault::one)?)?;
    }
    let top = out.prim(&Path::abs_root(), is::CHECKS)?;
    if let Some(spec) = out.data.spec_mut(&top) {
        spec.add("typeName", token("Scope"));
    }
    write_parts(&mut out, &top, is::PARTS, is::PARTS_NAMES, file, &file.parts)?;
    for test in &file.tests {
        write_test(&mut out, &top, file, test)?;
    }
    Ok(out.data)
}

/// One list in one order, so either all of them are links or none is. A part that the model does not have any more is no link,
/// because it would lead nowhere.
fn write_parts(out: &mut Writer, prim: &Path, link: &str, text: &str, file: &ChecksFile, parts: &[String]) -> Result<(), ChecksFault> {
    let paths = parts.iter().map(|part| target(part).filter(|_| file.parts.contains(part))).collect::<Option<Vec<Path>>>();
    match paths {
        Some(paths) => out.link(prim, link, paths)?,
        None => out.put(prim, text, "string[]", Value::StringVec(parts.to_vec()))?,
    }
    Ok(())
}

fn read_parts(from: &Reader<'_>, prim: &Path, link: &str, text: &str) -> Result<Vec<String>, ChecksFault> {
    match from.links(prim, link) {
        Some(paths) => Ok(paths.iter().map(|path| path.as_str().to_owned()).collect()),
        None => Ok(from.texts(prim, text)?),
    }
}

fn write_test(out: &mut Writer, top: &Path, file: &ChecksFile, test: &WrittenTest) -> Result<(), ChecksFault> {
    // Every field is named, so that a new one cannot be forgotten here.
    let WrittenTest { id, title, of, asks, said } = test;
    let prim = out.prim(top, &prim_name(id))?;
    out.put(&prim, is::NAME, "string", string(title))?;
    let (kind, asset) = match asks {
        TestAsks::Study { file } => (KIND_STUDY, Some((is::STUDY, file))),
        TestAsks::Claim { file } => (KIND_CLAIM, Some((is::CLAIM, file))),
        TestAsks::Rule => (KIND_RULE, None),
    };
    out.put(&prim, is::KIND, "token", token(kind))?;
    if !of.is_empty() {
        write_parts(out, &prim, is::OF, is::OF_NAMES, file, of)?;
    }
    if let Some((name, file)) = asset {
        out.put(&prim, name, "asset", Value::AssetPath(file.as_str().into()))?;
    }
    let Some(TestSaid { state, result }) = said else { return Ok(()) };
    let (state, was) = said_words(*state);
    out.put(&prim, is::STATE, "token", token(state))?;
    if let Some(was) = was {
        out.put(&prim, is::WAS, "token", token(was))?;
    }
    let Some(SaidResult { read, words, numbers, when, took_milliseconds, found, assumed }) = result else { return Ok(()) };
    out.put(&prim, is::READ, "string", string(&hex(read)))?;
    out.put(&prim, is::WORDS, "string", string(words))?;
    out.put(&prim, is::WHEN, "int64", Value::Int64(i64::try_from(*when).map_err(ChecksFault::one)?))?;
    out.put(&prim, is::TOOK, "int64", Value::Int64(i64::from(*took_milliseconds)))?;
    for (name, sentences) in [(is::FOUND, found), (is::ASSUMED, assumed)] {
        if !sentences.is_empty() {
            out.put(&prim, name, "string[]", Value::StringVec(sentences.clone()))?;
        }
    }
    for (index, number) in (1..).zip(numbers) {
        let TestNumber { name, value, unit, least, most, limit } = number;
        let prim = out.prim(&prim, &format!("{}{index}", is::NUMBER))?;
        out.put(&prim, is::NAME, "string", string(name))?;
        out.put(&prim, is::VALUE, "double", Value::Double(*value))?;
        out.put(&prim, is::UNIT, "string", string(unit))?;
        let (above, below) = match limit {
            Some(TestLimit { side: LimitSide::Above, value }) => (Some(value), None),
            Some(TestLimit { side: LimitSide::Below, value }) => (None, Some(value)),
            None => (None, None),
        };
        for (name, value) in [(is::LEAST, least.as_ref()), (is::MOST, most.as_ref()), (is::ABOVE, above), (is::BELOW, below)] {
            if let Some(value) = value {
                out.put(&prim, name, "double", Value::Double(*value))?;
            }
        }
    }
    Ok(())
}

fn needed<T>(prim: &Path, name: &str, value: Option<T>) -> Result<T, ChecksFault> {
    value.ok_or_else(|| ChecksFault::one(format!("{prim} needs {name}.")))
}

fn read(from: &Reader<'_>) -> Result<ChecksFile, ChecksFault> {
    let top = checks()?;
    if from.data.spec(&top).is_none() {
        return Err(ChecksFault::one(format!("There are no checks in this layer. They would be in the prim {top}.")));
    }
    let parts = read_parts(from, &top, is::PARTS, is::PARTS_NAMES)?;
    let tests = from.below(&top, "").iter().map(|prim| read_test(from, prim)).collect::<Result<_, _>>()?;
    Ok(ChecksFile { parts, tests })
}

fn read_test(from: &Reader<'_>, prim: &Path) -> Result<WrittenTest, ChecksFault> {
    let id = prim.name().and_then(id_of).ok_or_else(|| {
        ChecksFault::one(format!(
            "{prim} is no name for a check. It has letters and digits; write _ as __, and any other sign as _ and its two digits."
        ))
    })?;
    let asset = |name: &str| match from.value(prim, name) {
        Some(Value::AssetPath(path)) => Ok(path.authored_path.clone()),
        _ => Err(ChecksFault::one(format!("{prim} needs {name}, a file."))),
    };
    let kind = needed(prim, is::KIND, from.text(prim, is::KIND)?)?;
    let asks = match kind.as_str() {
        KIND_STUDY => TestAsks::Study { file: asset(is::STUDY)? },
        KIND_CLAIM => TestAsks::Claim { file: asset(is::CLAIM)? },
        KIND_RULE => TestAsks::Rule,
        _ => return Err(ChecksFault::one(format!("{prim}: this app does not know “{kind}”."))),
    };
    let said = match from.text(prim, is::STATE)? {
        None => None,
        Some(state) => {
            let was = from.text(prim, is::WAS)?;
            let found = said_from_words(&state, was.as_deref());
            let state = found.ok_or_else(|| ChecksFault::one(format!("{prim}: this app does not know “{state}”.")))?;
            Some(TestSaid { state, result: read_result(from, prim)? })
        }
    };
    Ok(WrittenTest { id, title: needed(prim, is::NAME, from.text(prim, is::NAME)?)?, of: read_parts(from, prim, is::OF, is::OF_NAMES)?, asks, said })
}

fn read_result(from: &Reader<'_>, prim: &Path) -> Result<Option<SaidResult>, ChecksFault> {
    let Some(read) = from.text(prim, is::READ)? else { return Ok(None) };
    let read = from_hex(&read).ok_or_else(|| ChecksFault::one(format!("{prim}: {} has to be pairs of the digits 0 to f.", is::READ)))?;
    let whole = |name: &str| match from.value(prim, name) {
        Some(Value::Int64(value)) => Ok(*value),
        _ => Err(ChecksFault::one(format!("{prim} needs {name}, an int64."))),
    };
    let mut numbers = Vec::new();
    for prim in from.below(prim, is::NUMBER) {
        let limit = match (from.number(&prim, is::ABOVE)?, from.number(&prim, is::BELOW)?) {
            (Some(value), None) => Some(TestLimit { side: LimitSide::Above, value }),
            (None, Some(value)) => Some(TestLimit { side: LimitSide::Below, value }),
            (None, None) => None,
            _ => return Err(ChecksFault::one(format!("{prim} has two limits. Write a number for each."))),
        };
        numbers.push(TestNumber {
            name: needed(&prim, is::NAME, from.text(&prim, is::NAME)?)?,
            value: needed(&prim, is::VALUE, from.number(&prim, is::VALUE)?)?,
            unit: needed(&prim, is::UNIT, from.text(&prim, is::UNIT)?)?,
            least: from.number(&prim, is::LEAST)?,
            most: from.number(&prim, is::MOST)?,
            limit,
        });
    }
    Ok(Some(SaidResult {
        read,
        words: needed(prim, is::WORDS, from.text(prim, is::WORDS)?)?,
        numbers,
        when: u64::try_from(whole(is::WHEN)?).map_err(ChecksFault::one)?,
        took_milliseconds: u32::try_from(whole(is::TOOK)?).map_err(ChecksFault::one)?,
        found: from.texts(prim, is::FOUND)?,
        assumed: from.texts(prim, is::ASSUMED)?,
    }))
}
