//! What a project holds of the parts warehouse: reads and writes `parts/lock.json`, and turns a wish for parts, or two lines of
//! work that meet, into the files that change (docs/decisions/warehouse.md, D704 to D708, D732 and D733).
//!
//! Nothing here decides: what may change is in `protocol/part_plan.rs`, what two sides make of it in `protocol/part_meet.rs`,
//! whether a copy is what was pinned in `protocol/part_lock.rs`, and who may write in `parts/` in `protocol/part_guard.rs`.
//!
//! Nothing here writes to a disk either. A change of parts is a list of files, and the scene lands it with whatever goes with it
//! as one event of its log. **That such an event is there whole or not at all is an assumption**: `scene_log.rs` writes the
//! contents first and then one framed record that names them all, but no proof covers it. A change that was cut short all the
//! same is found when the project opens, because each line is then held against its pin and its files ([`faults`]).

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;
use std::path::PathBuf;
use std::rc::Rc;

use serde_json::{Map, Value, json};

use super::datasheet::{self, DATASHEET, Sheet};
use super::index::{Index, Indexed, needed};
use super::pin::{hash_of, offered, pin_of, resolve as fits};
use crate::engine::ProjectFile;
use crate::protocol::{
    PART_OWN, PartAsk, PartEntry, PartFile, PartHash, PartLine, PartLock, PartName as _, PartNeed, PartPin, PartRefused, PartSide,
    PartSource, PartStep, PartText as _, PartUnfit, part_file_ok, part_libraries_joined, part_lock_parse, part_lock_print, part_meet,
    part_name_ok, part_own_name, part_plan,
};
use crate::reads::{folder, resolve};

/// Where a project says what it holds.
pub const LOCK: &str = "parts/lock.json";
pub(crate) const PARTS: &str = "parts/";
/// What a reader of today understands.
const SCHEMA: u64 = 1;
/// The app's own library, and how the lock file says where that is from.
pub const APP_LIBRARY: &str = "rev0";
pub(crate) const APP: &str = "app";

/// The files of one state of a project.
pub trait Tree {
    fn paths(&self) -> Vec<String>;
    fn digest(&self, path: &str) -> Option<PartHash>;
    fn read(&self, path: &str) -> Option<Vec<u8>>;
}

/// Files in memory.
pub type Files = BTreeMap<String, Vec<u8>>;

impl Tree for Files {
    fn paths(&self) -> Vec<String> {
        self.keys().cloned().collect()
    }

    fn digest(&self, path: &str) -> Option<PartHash> {
        self.get(path).map(|bytes| hash_of(bytes))
    }

    fn read(&self, path: &str) -> Option<Vec<u8>> {
        self.get(path).cloned()
    }
}

/// The package that a path leads into, `<library>/<part>`, and the file's name there. Nothing for any other path.
pub fn package_of(path: &str) -> Option<(&str, &str)> {
    let (place, file) = path.strip_prefix(PARTS)?.rsplit_once('/')?;
    place.to_owned().is_place().then_some((place, file))
}

fn is_own(place: &str) -> bool {
    place.to_owned().is_own()
}

/// Whether only the warehouse writes here: the lock file, and the files of the packages that are copies.
pub fn is_copy(path: &str) -> bool {
    path == LOCK || package_of(path).is_some_and(|(place, file)| !is_own(place) && part_file_ok(file.as_bytes()))
}

/// What `parts/lock.json` says.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Lock {
    pub lines: Vec<PartLine>,
    pub needs: Vec<PartNeed>,
    /// The name of each library and where it is from.
    pub libraries: Vec<(String, String)>,
}

/// The members of an object of JSON in the order they are written, each with the text of its value. One that is there twice is here
/// twice, which a map would hide.
fn members(object: &str) -> Option<Vec<(String, &str)>> {
    let inside = object.trim().strip_prefix('{')?.strip_suffix('}')?;
    let (mut places, mut from, mut colon, mut depth, mut quoted, mut escaped) = (Vec::new(), 0, None, 0, false, false);
    for (at, byte) in inside.bytes().enumerate() {
        match byte {
            _ if escaped => escaped = false,
            b'\\' if quoted => escaped = true,
            b'"' => quoted = !quoted,
            _ if quoted => {}
            b'{' | b'[' => depth += 1,
            b'}' | b']' => depth -= 1,
            b':' if depth == 0 => colon = Some(at),
            b',' if depth == 0 => {
                places.push((from, colon.take()?, at));
                from = at + 1;
            }
            _ => {}
        }
    }
    if let Some(colon) = colon {
        places.push((from, colon, inside.len()));
    }
    let member = |(from, colon, end): (usize, usize, usize)| Some((text(&inside[from..colon])?, inside[colon + 1..end].trim()));
    places.into_iter().map(member).collect()
}

fn text(json: &str) -> Option<String> {
    serde_json::from_str(json.trim()).ok()
}

/// The one field of this name. `Some(None)` where there is none, and nothing where there are two.
fn field<'a>(fields: &[(String, &'a str)], name: &str) -> Option<Option<&'a str>> {
    let mut found = fields.iter().filter(|(field, _)| field == name).map(|(_, value)| *value);
    let first = found.next();
    found.next().is_none().then_some(first)
}

/// `Some(None)` for a field that is not there, and nothing for one that cannot be read.
fn read_field<T>(fields: &[(String, &str)], name: &str, read: impl Fn(&str) -> Option<T>) -> Option<Option<T>> {
    match field(fields, name)? {
        Some(value) => read(value).map(Some),
        None => Some(None),
    }
}

fn pairs(object: &str) -> Option<Vec<(String, String)>> {
    members(object)?.into_iter().map(|(name, value)| Some((name, text(value)?))).collect()
}

/// One line as it is written, before anything of it is believed.
fn entry(name: &str, line: &str) -> Option<PartEntry> {
    let fields = members(line)?;
    // A pin for each need, or the names alone for a part of the project's own.
    let needs = |value: &str| match value.starts_with('[') {
        true => Some(serde_json::from_str::<Vec<String>>(value).ok()?.into_iter().map(|name| (name, None)).collect()),
        false => Some(pairs(value)?.into_iter().map(|(name, pin)| (name, Some(pin))).collect()),
    };
    Some(PartEntry {
        name: name.to_owned(),
        pin: read_field(&fields, "pin", text)?,
        number: read_field(&fields, "at", |value| serde_json::from_str(value).ok())?,
        files: read_field(&fields, "files", pairs)?,
        needs: read_field(&fields, "needs", needs)?.unwrap_or_default(),
    })
}

impl Lock {
    /// What the file says, or the name at which it cannot be read.
    pub fn read(bytes: &[u8]) -> Result<Self, String> {
        let whole = || {
            let text = std::str::from_utf8(bytes).ok()?;
            serde_json::from_str::<Value>(text).ok()?;
            let fields = members(text)?;
            let schema: u64 = read_field(&fields, "schema", |value| serde_json::from_str(value).ok())??;
            let libraries = field(&fields, "libraries")?.map_or(Some(Vec::new()), members)?;
            let parts = field(&fields, "parts")?.map_or(Some(Vec::new()), members)?;
            (schema == SCHEMA).then_some((libraries, parts))
        };
        let (named, parts) = whole().ok_or_else(|| LOCK.to_owned())?;
        let mut libraries: Vec<(String, String)> = Vec::with_capacity(named.len());
        for (name, about) in named {
            let from = members(about).and_then(|fields| read_field(&fields, "from", text)?);
            let known = libraries.iter().any(|(known, _)| *known == name);
            match from.filter(|_| !known && name != PART_OWN && part_name_ok(name.as_bytes())) {
                Some(from) => libraries.push((name, from)),
                None => return Err(name),
            }
        }
        let entries = parts.iter().map(|(name, line)| entry(name, line).ok_or_else(|| name.clone()));
        let (lines, needs) = part_lock_parse(&entries.collect::<Result<Vec<_>, _>>()?)?;
        Ok(Self { lines, needs, libraries })
    }

    /// The same text for the same parts, in the order of the names.
    pub fn text(&self) -> String {
        let entries: Vec<PartEntry> = part_lock_print(self.lock());
        let line = |entry: PartEntry| {
            let mut fields = Map::new();
            let object = |pairs: Vec<(String, String)>| Value::Object(pairs.into_iter().map(|(name, value)| (name, json!(value))).collect());
            match (entry.pin, entry.number, entry.files) {
                (Some(pin), Some(number), Some(files)) => {
                    fields.insert("pin".into(), json!(pin));
                    fields.insert("at".into(), json!(number));
                    fields.insert("files".into(), object(files));
                    fields.insert("needs".into(), object(entry.needs.into_iter().filter_map(|(name, pin)| Some((name, pin?))).collect()));
                }
                _ => _ = fields.insert("needs".into(), entry.needs.into_iter().map(|(name, _)| name).collect()),
            }
            (entry.name, Value::Object(fields))
        };
        let parts: Map<_, _> = entries.into_iter().map(line).collect();
        let libraries: BTreeMap<_, _> = self.libraries.iter().cloned().collect();
        let libraries: Map<_, _> = libraries.into_iter().map(|(name, from)| (name, json!({ "from": from }))).collect();
        format!("{:#}\n", json!({ "schema": SCHEMA, "libraries": libraries, "parts": parts }))
    }

    pub fn lock(&self) -> PartLock<'_> {
        PartLock { lines: &self.lines, needs: &self.needs }
    }

    /// What a project holds. The lines of its own parts are those that their files ask for now, because a person may have changed
    /// them outside the app. A project without the file holds nothing yet.
    pub fn of(tree: &dyn Tree) -> Result<Self, String> {
        let lock = tree.read(LOCK).map_or(Ok(Self::default()), |bytes| Self::read(&bytes))?;
        Ok(lock.with_own(own_needs(tree)))
    }

    fn with_own(mut self, own: Vec<(String, BTreeSet<String>)>) -> Self {
        self.lines.retain(|line| line.added.is_some());
        self.needs.retain(|need| need.pin.is_some());
        for (by, needs) in own {
            self.needs.extend(needs.into_iter().map(|name| PartNeed { by: by.clone(), name, pin: None }));
            self.lines.push(PartLine { name: by, added: None });
        }
        self
    }

    pub(crate) fn line(&self, name: &str) -> Option<&PartLine> {
        self.lines.iter().find(|line| line.name == name)
    }
}

/// A place in a file that names a file of some package.
struct Mention {
    /// The path from the project's root.
    path: String,
    /// The bytes of the path as it is written.
    at: Range<usize>,
    /// The prim that it is written on, in a USD file.
    prim: String,
}

const TEXTS: [&str; 6] = [".usda", ".ts", ".scad", ".field", ".kcl", ".py"];

/// The files of packages that a text names: what a USD file refers to, and what a model imports.
fn mentions(path: &str, text: &str) -> Vec<Mention> {
    let found = if path.ends_with(".usda") { named_in_usd(text) } else { named_in_script(text, path.ends_with(".py")) };
    let from = folder(path);
    let leads = |(at, prim): (Range<usize>, String)| {
        let written = &text[at.clone()];
        let path = resolve(written, if written.starts_with('/') { "" } else { from })?;
        package_of(&path)?;
        Some(Mention { path, at, prim })
    };
    found.into_iter().filter_map(leads).collect()
}

/// How many bytes a quoted text has from its first quote on, and how many quotes stand at either end.
fn quoted(text: &[u8], can_escape: bool) -> (usize, usize) {
    let quote = text[0];
    let ends = if text.starts_with(&[quote; 3]) { 3 } else { 1 };
    let mut at = ends;
    while at < text.len() && !(text[at..].starts_with(&[quote; 3][..ends])) {
        at += if can_escape && text[at] == b'\\' { 2 } else { 1 };
    }
    ((at + ends).min(text.len()), ends)
}

/// The inside of a quoted text that begins at `at`. Nothing if it never ends.
fn inside(text: &[u8], at: usize, (length, ends): (usize, usize)) -> Range<usize> {
    let end = (at + length).saturating_sub(ends).max(at + ends).min(text.len());
    (at + ends).min(end)..end
}

fn line_end(text: &[u8], at: usize) -> usize {
    text[at..].iter().position(|byte| *byte == b'\n').map_or(text.len(), |length| at + length)
}

/// Every asset path of a USD file with the prim that it is written on.
fn named_in_usd(text: &str) -> Vec<(Range<usize>, String)> {
    let bytes = text.as_bytes();
    // The prims around this place. A brace that opens no prim has none, such as that of a variant or of a dictionary.
    let (mut around, mut next, mut defines, mut metadata): (Vec<Option<&str>>, Option<&str>, bool, usize) = (Vec::new(), None, false, 0);
    let (mut found, mut at) = (Vec::new(), 0);
    while at < bytes.len() {
        match bytes[at] {
            b'#' => at = line_end(bytes, at),
            b'"' | b'\'' => {
                let length = quoted(&bytes[at..], true);
                if std::mem::take(&mut defines) {
                    next = Some(&text[inside(bytes, at, length)]);
                }
                at += length.0;
            }
            b'@' => {
                let length = quoted(&bytes[at..], false);
                let prims: Vec<&str> = around.iter().flatten().copied().chain(next).collect();
                found.push((inside(bytes, at, length), prims.join("/")));
                at += length.0;
            }
            b'{' => {
                around.push(if metadata == 0 { next.take() } else { None });
                at += 1;
            }
            b'}' => {
                around.pop();
                at += 1;
            }
            b'(' => {
                metadata += 1;
                at += 1;
            }
            b')' => {
                metadata = metadata.saturating_sub(1);
                at += 1;
            }
            byte if byte.is_ascii_alphabetic() => {
                let length = bytes[at..].iter().take_while(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b':')).count();
                defines |= metadata == 0 && matches!(&bytes[at..at + length], b"def" | b"over" | b"class");
                at += length;
            }
            _ => at += 1,
        }
    }
    found
}

/// Every quoted text of a script, and what OpenSCAD writes as `use <...>`.
fn named_in_script(text: &str, is_python: bool) -> Vec<(Range<usize>, String)> {
    let bytes = text.as_bytes();
    let (mut found, mut at) = (Vec::new(), 0);
    while at < bytes.len() {
        match bytes[at] {
            b'#' if is_python => at = line_end(bytes, at),
            b'/' if !is_python && bytes[at..].starts_with(b"//") => at = line_end(bytes, at),
            b'/' if !is_python && bytes[at..].starts_with(b"/*") => {
                at += 2;
                while at < bytes.len() && !bytes[at..].starts_with(b"*/") {
                    at += 1;
                }
                at += 2;
            }
            b'"' | b'\'' | b'`' => {
                let length = quoted(&bytes[at..], true);
                found.push((inside(bytes, at, length), String::new()));
                at += length.0;
            }
            b'<' => {
                let end = line_end(bytes, at);
                if let Some(length) = bytes[at..end].iter().position(|byte| *byte == b'>') {
                    let words = text[..at].trim_end();
                    if words.ends_with("use") || words.ends_with("include") {
                        found.push((at + 1..at + length, String::new()));
                    }
                }
                at += 1;
            }
            _ => at += 1,
        }
    }
    found
}

fn texts<'a>(tree: &'a dyn Tree, wants: impl Fn(&str) -> bool + 'a) -> impl Iterator<Item = (String, String)> + 'a {
    let paths = tree.paths().into_iter().filter(move |path| TEXTS.iter().any(|ending| path.ends_with(ending)) && wants(path));
    paths.filter_map(|path| Some((String::from_utf8(tree.read(&path)?).ok()?, path))).map(|(text, path)| (path, text))
}

/// The project's own parts, each with the packages that its files name.
pub(crate) fn own_needs(tree: &dyn Tree) -> Vec<(String, BTreeSet<String>)> {
    let paths = tree.paths();
    let own = paths.iter().filter_map(|path| package_of(path)).filter(|(place, file)| is_own(place) && *file == DATASHEET);
    let mut own: BTreeMap<String, BTreeSet<String>> = own.map(|(place, _)| (place.to_owned(), BTreeSet::new())).collect();
    for (path, text) in texts(tree, |path| package_of(path).is_some_and(|(place, _)| is_own(place))) {
        let Some((place, _)) = package_of(&path) else { continue };
        let Some(needs) = own.get_mut(place) else { continue };
        needs.extend(mentions(&path, &text).iter().filter_map(|to| package_of(&to.path)).map(|(to, _)| to.to_owned()));
        needs.remove(place);
    }
    own.into_iter().collect()
}

/// What a part of the project's own names that would not be there, or would be something else, in a project that calls this one's
/// parts `library`: a file outside every package, or another part by the name `own`. `is_there` says which files the project has.
pub(crate) fn astray(tree: &dyn Tree, place: &str, library: &str, is_there: &dyn Fn(&str) -> bool) -> Option<String> {
    let moved = |path: &str| path.strip_prefix("parts/own/").map_or_else(|| path.to_owned(), |rest| format!("{PARTS}{library}/{rest}"));
    for (path, text) in texts(tree, |path| package_of(path).is_some_and(|(of, _)| of == place)) {
        let found = if path.ends_with(".usda") { named_in_usd(&text) } else { named_in_script(&text, path.ends_with(".py")) };
        for (at, _) in found {
            let written = &text[at];
            let from = |path: &str| resolve(written, if written.starts_with('/') { "" } else { folder(path) });
            // A script has many texts that are no paths.
            let is_path = path.ends_with(".usda") || written.starts_with("./") || written.starts_with("../");
            let fits = match from(&path) {
                None => !is_path,
                Some(to) => match package_of(&to) {
                    Some((_, file)) => (part_file_ok(file.as_bytes()) || !is_there(&to)) && from(&moved(&path)) == Some(moved(&to)),
                    None => !is_path && !is_there(&to),
                },
            };
            if !fits {
                return Some(written.to_owned());
            }
        }
    }
    None
}

/// A package, and what in the project is made of it.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct PartUse {
    /// `<library>/<part>`.
    pub part: String,
    /// The name of a thing of the scene or of a prim, or a file that names the part outside any.
    pub by: String,
}

/// Which packages the files of a project have placed, outside the parts themselves. What a part of the project's own is made of is
/// in its line of the lock file.
///
/// This reads what the files name and does not compose them, so a reference that another file takes back counts as well: a part is
/// then kept that could go. Whoever knows better can give another list to what takes one.
pub fn uses(tree: &dyn Tree) -> Vec<PartUse> {
    let mut uses = BTreeSet::new();
    for (path, text) in texts(tree, |path| package_of(path).is_none()) {
        for to in mentions(&path, &text) {
            let Some((part, _)) = package_of(&to.path) else { continue };
            let by = to.prim.rsplit('/').next().filter(|prim| !prim.is_empty()).unwrap_or(&path);
            uses.insert(PartUse { part: part.to_owned(), by: by.to_owned() });
        }
    }
    uses.into_iter().collect()
}

/// The prims of the project's USD files that refer to this part.
pub fn prims_of(tree: &dyn Tree, part: &str) -> Vec<PartsPrim> {
    let mut prims = Vec::new();
    for (file, text) in texts(tree, |path| path.ends_with(".usda") && package_of(path).is_none()) {
        let is_of = |to: &Mention| !to.prim.is_empty() && package_of(&to.path).is_some_and(|(place, _)| place == part);
        prims.extend(mentions(&file, &text).into_iter().filter(is_of).map(|to| PartsPrim { file: file.clone(), prim: to.prim }));
    }
    prims
}

/// Where the packages of a library lie.
enum Place {
    /// Each in a folder of its own, by its name.
    Folder(PathBuf),
    /// In memory, by `<library>/<part>/<file>`.
    Files(Files),
}

/// A library that parts can be taken from.
pub struct Library {
    pub index: Index,
    place: Place,
    /// How the lock file says where it is from, and where the other libraries are from that it brings parts of.
    named: Vec<(String, String)>,
    lines: Vec<PartLine>,
    needs: Vec<PartNeed>,
}

impl Library {
    pub fn new(index: Index, folder: PathBuf, from: String) -> Self {
        let (lines, needs) = offered(&index);
        Self { named: vec![(index.library.clone(), from)], index, place: Place::Folder(folder), lines, needs }
    }

    /// Parts of another project. `named` begins with that project itself, and goes on with the libraries of what its parts need.
    /// `lines` has those as well, each as that project holds it.
    pub fn of_project(named: Vec<(String, String)>, lines: Vec<PartLine>, needs: Vec<PartNeed>, files: Files) -> Self {
        let library = named.first().map(|(name, _)| name.clone()).unwrap_or_default();
        Self { index: Index { library, number: 0, parts: BTreeMap::new() }, place: Place::Files(files), named, lines, needs }
    }

    pub(crate) fn line(&self, name: &str) -> Option<&PartLine> {
        self.lines.iter().find(|line| line.name == name)
    }

    /// The first of these, or of what they need, that needs this one.
    pub(crate) fn needing(&self, name: &str, asked: &[String]) -> Option<&str> {
        let (_, needs) = self.around(asked.iter().cloned().collect());
        needs.iter().find(|need| need.name == name).and_then(|need| self.line(&need.by)).map(|line| line.name.as_str())
    }

    /// The app's own, with the text of its index.
    pub fn of_app(index: &str, folder: PathBuf) -> Result<Self, String> {
        Ok(Self::new(Index::read(index)?, folder, APP.to_owned()))
    }

    /// What it offers of these and of all that they need, to any depth. A plan takes nothing else, and it goes over every line that
    /// it is given many times.
    fn around(&self, names: BTreeSet<String>) -> (Vec<PartLine>, Vec<PartNeed>) {
        let (mut reached, mut next) = (names.clone(), names);
        while !next.is_empty() {
            let more = self.needs.iter().filter(|need| next.contains(&need.by)).map(|need| need.name.clone());
            next = more.filter(|name| !reached.contains(name)).collect();
            reached.extend(next.iter().cloned());
        }
        let lines = self.lines.iter().filter(|line| reached.contains(&line.name)).cloned();
        (lines.collect(), self.needs.iter().filter(|need| reached.contains(&need.by)).cloned().collect())
    }

    pub fn offers(&self, part: &str) -> bool {
        self.lines.iter().any(|line| line.name == part)
    }

    /// A file of one of its packages, as `<library>/<part>/<file>`. Only to be read: what a project takes is held against the index.
    pub fn file(&self, place: &str) -> Option<Vec<u8>> {
        let (part, file) = place.rsplit_once('/')?;
        let (_, folder) = part.split_once('/').filter(|_| self.offers(part) && part_file_ok(file.as_bytes()))?;
        match &self.place {
            Place::Folder(parts) => std::fs::read(parts.join(folder).join(file)).ok(),
            Place::Files(files) => files.get(place).cloned(),
        }
    }

    fn read(&self, line: &PartLine) -> Option<Vec<(String, Vec<u8>)>> {
        let (_, part) = line.name.split_once('/')?;
        listed_bytes(line, |file| match &self.place {
            Place::Folder(folder) => std::fs::read(folder.join(part).join(&file.name)).ok(),
            Place::Files(files) => files.get(&format!("{}/{}", line.name, file.name)).cloned(),
        })
    }
}

/// The files that a line lists, if there are bytes for each and they are what it says.
fn listed_bytes(line: &PartLine, read: impl Fn(&PartFile) -> Option<Vec<u8>>) -> Option<Vec<(String, Vec<u8>)>> {
    let whole = |file: &PartFile| read(file).filter(|bytes| hash_of(bytes) == file.hash).map(|bytes| (file.name.clone(), bytes));
    line.added.as_ref()?.files.iter().map(whole).collect()
}

/// What the person or the assistant wants of the parts of a project.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum PartsWish {
    /// To have these as the library has them now, and with them whatever the change places and the project lacks. For what the
    /// project holds already this is an update.
    Take { parts: Vec<String> },
    /// To hold it no more.
    Drop { part: String },
    /// To have the files that were added again. `saved` has them from a saved version, if one was found
    /// ([`crate::Versions::copies_of`]). The scene's own history is asked before that, and the library after.
    PutBack { part: String, saved: Vec<ProjectFile> },
    /// To have an own copy of it, and to have these things and prims made of the copy.
    MakeYours { part: String, things: Vec<String>, prims: Vec<PartsPrim> },
}

/// A prim of a USD file of the project.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct PartsPrim {
    pub file: String,
    /// The names from the file's root on, with `/` between them.
    pub prim: String,
}

/// Why nothing changes.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartsWhy {
    /// The library does not have it, or there is no library.
    NotThere,
    NotHeld,
    /// It is a part of the project's own, or there is one of that name.
    Own,
    /// It would have to change too, and nobody asked for that. Asking for both does it.
    Moves,
    /// The app here is older than the one that added it.
    Older,
    Differs,
    /// It needs `other`, which would not be held as it is needed.
    Open,
    Circle,
    TooMany,
    /// `other` needs it.
    Needed,
    /// `other` is made of it.
    Used,
    /// Nobody has its files any more.
    Lost,
    /// The lock file cannot be read there.
    Unreadable,
    /// The library's files are not what its index says.
    Damaged,
    /// It is a part of another project's own, and is not fit to be one of a library.
    Unsound,
}

/// A way out when a part of another project cannot be taken, because the two projects hold two states of one part.
#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum PartsRemedy {
    /// Ask for these together. That would be carried out.
    TakeTogether { parts: Vec<String> },
    /// Update this one in the other project, save that, and take the part again.
    UpdateThere { part: String },
    /// Update this one here first, with what needs it.
    UpdateHere { part: String },
    /// Make this one the project's own, with all that is made of it, and drop it. Then the other project's can come.
    MakeYours { part: String },
}

#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct PartsRefusal {
    pub why: PartsWhy,
    pub part: String,
    pub other: Option<String>,
    /// The same in words for the assistant. They have names that a person never reads (D738).
    pub told: String,
    /// What helps. Only a part of another project's has some.
    pub remedies: Vec<PartsRemedy>,
}

impl PartsRefusal {
    pub(crate) fn new(why: PartsWhy, part: &str, other: Option<&str>) -> Self {
        let other_said = other.unwrap_or_default();
        let told = match why {
            PartsWhy::NotThere => format!("the library has no {part}"),
            PartsWhy::NotHeld => format!("the project does not hold {part}"),
            PartsWhy::Own => format!("{part} is a part of the project's own"),
            PartsWhy::Moves => format!("{part} would have to change too; ask for both"),
            PartsWhy::Older => format!("{part} was added by a newer version of the app than this one"),
            PartsWhy::Differs => format!("{part} has the same number in the library and in the project, and not the same content"),
            PartsWhy::Open => format!("open {part} needs {other_said}"),
            PartsWhy::Circle => format!("{part} would need itself"),
            PartsWhy::TooMany => format!("with {part} there are more files than one change may copy"),
            PartsWhy::Needed => format!("{part} is needed by {other_said}"),
            PartsWhy::Used => format!("{part} is used by {other_said}"),
            PartsWhy::Lost => format!("nobody has the files of {part} any more; update it, or make it the project's own"),
            PartsWhy::Unreadable => format!("{LOCK} cannot be read at {part}"),
            PartsWhy::Damaged => format!("the library's files of {part} are not what its index says"),
            PartsWhy::Unsound => format!("{part} is not fit to be a part of a library: {other_said}"),
        };
        Self { why, part: part.to_owned(), other: other.map(str::to_owned), told, remedies: Vec::new() }
    }

    fn of(refused: PartRefused<String>, uses: &[PartUse]) -> Self {
        let by = |name: &String| uses.iter().find(|one| one.part == *name).map(|one| one.by.as_str());
        match refused {
            PartRefused::NotThere(name) => Self::new(PartsWhy::NotThere, name, None),
            PartRefused::NotHeld(name) => Self::new(PartsWhy::NotHeld, name, None),
            PartRefused::Own(name) => Self::new(PartsWhy::Own, name, None),
            PartRefused::Moves(name) => Self::new(PartsWhy::Moves, name, None),
            PartRefused::Older(name) => Self::new(PartsWhy::Older, name, None),
            PartRefused::Differs(name) => Self::new(PartsWhy::Differs, name, None),
            PartRefused::Open { name, need } => Self::new(PartsWhy::Open, name, Some(need)),
            PartRefused::Circle(name) => Self::new(PartsWhy::Circle, name, None),
            PartRefused::TooMany(name) => Self::new(PartsWhy::TooMany, name, None),
            PartRefused::Needed { name, by } => Self::new(PartsWhy::Needed, name, Some(by)),
            PartRefused::Used(name) => Self::new(PartsWhy::Used, name, by(name)),
            PartRefused::Lost(name) => Self::new(PartsWhy::Lost, name, None),
        }
    }
}

/// What a change of parts goes by.
pub struct Project<'a> {
    /// The files, with whatever goes into the same change laid over them.
    pub tree: &'a dyn Tree,
    /// What is placed then.
    pub uses: &'a [PartUse],
    pub library: Option<&'a Library>,
    /// The bytes that the scene's history has for a hash.
    pub history: &'a dyn Fn(PartHash) -> Option<Vec<u8>>,
}

/// The files that change for a wish, those of the copies and the lock file, or why nothing does. They go into one change of the scene,
/// whole or absent: the head of this file says what that rests on.
pub fn change(project: &Project, wish: &PartsWish) -> Result<Vec<ProjectFile>, PartsRefusal> {
    let tree = project.tree;
    let mut held = Lock::of(tree).map_err(|name| PartsRefusal::new(PartsWhy::Unreadable, &name, None))?;
    let used: Vec<String> = project.uses.iter().map(|one| one.part.clone()).collect();
    let around = |names: BTreeSet<String>| project.library.map(|library| library.around(names)).unwrap_or_default();
    let (mut asked, mut saved, mut own) = (Vec::new(), Vec::new(), Lock::default());
    let mut copy = Vec::new();
    let (lines, needs) = match wish {
        PartsWish::Take { parts } => {
            let lacks = used.iter().filter(|name| held.line(name).is_none() && !is_own(name));
            let names: BTreeSet<String> = parts.iter().chain(lacks).cloned().collect();
            asked.extend(names.iter().cloned());
            around(names.into_iter().chain(held.needs.iter().filter(|need| need.pin.is_none()).map(|need| need.name.clone())).collect())
        }
        PartsWish::PutBack { part, saved: files } => {
            saved = files.iter().filter_map(|file| Some((package_of(&file.path)?.1.to_owned(), file.bytes.clone()?))).collect();
            let offered = around(BTreeSet::from([part.clone()]));
            relist(&mut held, part, &saved, &offered.0);
            offered
        }
        PartsWish::MakeYours { part, .. } => {
            let name = part_own_name(part).unwrap_or_default();
            let pin = held.line(part).and_then(PartLine::pin);
            copy = pin.map(|pin| copied(tree, part, &name, pin)).unwrap_or_default();
            let files: Files = copy.iter().cloned().collect();
            let line = own_needs(&files).into_iter().find(|(own, _)| *own == name).unwrap_or((name, BTreeSet::new()));
            own = own.with_own(vec![line]);
            <_>::default()
        }
        PartsWish::Drop { .. } => <_>::default(),
    };
    let line = |name: &String| held.line(name);
    let in_history = |file: &PartFile| (project.history)(file.hash);
    let in_saved = |file: &PartFile| saved.iter().find(|(name, _)| *name == file.name).map(|(_, bytes)| bytes.clone());
    let ask = match wish {
        PartsWish::Take { .. } => PartAsk::Take(&asked),
        PartsWish::Drop { part } => PartAsk::Drop(part),
        PartsWish::PutBack { part, .. } => PartAsk::PutBack {
            name: part,
            history: line(part).is_some_and(|line| listed_bytes(line, in_history).is_some()),
            saved: line(part).is_some_and(|line| listed_bytes(line, in_saved).is_some()),
        },
        PartsWish::MakeYours { part, .. } => PartAsk::MakeYours { name: part, own: own.lock() },
    };
    let plan = part_plan(held.lock(), PartLock { lines: &lines, needs: &needs }, &used, ask).map_err(|refused| PartsRefusal::of(refused, project.uses))?;

    let there = tree.paths();
    let mut changed: Files = Files::new();
    let mut gone = BTreeSet::new();
    let mut clear = |name: &str| gone.extend(there.iter().filter(|path| package_of(path).is_some_and(|(place, _)| place == name)).cloned());
    for step in plan.steps() {
        match step {
            PartStep::Write { line, from } => {
                let bytes = match from {
                    PartSource::History => listed_bytes(line, in_history),
                    PartSource::Saved => listed_bytes(line, in_saved),
                    PartSource::Library => project.library.and_then(|library| library.read(line)),
                };
                let bytes = bytes.ok_or_else(|| PartsRefusal::new(PartsWhy::Damaged, &line.name, None))?;
                clear(&line.name);
                changed.extend(bytes.into_iter().map(|(file, bytes)| (format!("{PARTS}{}/{file}", line.name), bytes)));
            }
            PartStep::Copy { .. } => changed.extend(std::mem::take(&mut copy)),
            PartStep::Remove(name) => clear(name),
        }
    }
    if let PartsWish::MakeYours { part, prims, .. } = wish {
        let name = part_own_name(part).unwrap_or_default();
        changed.extend(repointed(tree, part, &name, prims));
    }
    let lines: Vec<PartLine> = plan.lines().cloned().collect();
    let from_library = lines.iter().any(|line| held.line(&line.name).is_none() && line.added.is_some());
    let named = project.library.filter(|_| from_library).map(|library| library.named.as_slice()).unwrap_or_default();
    let libraries = part_libraries_joined(&held.libraries, named);
    let lock = Lock { lines, needs: plan.needs().cloned().collect(), libraries };
    changed.insert(LOCK.to_owned(), lock.text().into_bytes());

    gone.retain(|path| !changed.contains_key(path) && package_of(path).is_some_and(|(_, file)| part_file_ok(file.as_bytes())));
    let gone = gone.into_iter().map(|path| ProjectFile { path, bytes: None });
    changed.retain(|path, bytes| tree.digest(path) != Some(hash_of(bytes)));
    Ok(gone.chain(changed.into_iter().map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes) })).collect())
}

/// Gives a line whose listing is not that of its pin the listing that is, if the saved files or the library have it. The pin says
/// what the part was, and a listing that somebody wrote over cannot say what to put back.
fn relist(held: &mut Lock, name: &str, saved: &[(String, Vec<u8>)], offered: &[PartLine]) {
    let needs: Vec<(String, PartPin)> = held.needs.iter().filter(|need| need.by == name).filter_map(|need| Some((need.name.clone(), need.pin?))).collect();
    let Some(added) = held.lines.iter_mut().find(|line| line.name == name).and_then(|line| line.added.as_mut()) else { return };
    let saved: Vec<PartFile> = saved.iter().map(|(name, bytes)| PartFile { name: name.clone(), hash: hash_of(bytes) }).collect();
    let library = offered.iter().filter(|line| line.name == name).filter_map(|line| line.added.as_ref()).map(|added| added.files.clone());
    let listings = std::iter::once(added.files.clone()).chain([saved]).chain(library);
    if let Some(files) = listings.into_iter().find(|files| pin_of(files, &needs) == added.pin) {
        added.files = files;
    }
}

/// The files of the project's own copy of a part, as they are in the project now. They name the other packages from where the copy
/// lies, and the datasheet says which part it was.
fn copied(tree: &dyn Tree, part: &str, own: &str, pin: PartPin) -> Vec<(String, Vec<u8>)> {
    let mut copy = Vec::new();
    for path in tree.paths() {
        let Some((_, file)) = package_of(&path).filter(|(place, file)| *place == part && part_file_ok(file.as_bytes())) else { continue };
        let Some(bytes) = tree.read(&path) else { continue };
        let bytes = match String::from_utf8(bytes) {
            Ok(text) => {
                let others = mentions(&path, &text).into_iter().filter_map(|to| {
                    let (place, file) = package_of(&to.path)?;
                    (place != part).then(|| (to.at, format!("../../{place}/{file}")))
                });
                let text = replaced(&text, others.collect());
                if file == DATASHEET { with_origin(&text, part, pin) } else { text }.into_bytes()
            }
            Err(binary) => binary.into_bytes(),
        };
        copy.push((format!("{PARTS}{own}/{file}"), bytes));
    }
    copy
}

/// The text with other words in some places, which are in order and do not meet.
fn replaced(text: &str, places: Vec<(Range<usize>, String)>) -> String {
    let (mut made, mut from) = (String::with_capacity(text.len()), 0);
    for (at, words) in places {
        made.push_str(&text[from..at.start]);
        made.push_str(&words);
        from = at.end;
    }
    made + &text[from..]
}

/// The datasheet with a line that says which part it was. One that was a copy already says the last.
fn with_origin(text: &str, part: &str, pin: PartPin) -> String {
    const ORIGIN: &str = "custom string tau:part:origin = ";
    let line = format!("{ORIGIN}\"{part}@{}\"", String::write(pin));
    if let Some(at) = text.find(ORIGIN) {
        return replaced(text, vec![(at..line_end(text.as_bytes(), at), line)]);
    }
    // The first brace outside the brackets of a prim opens the part.
    let (mut at, mut metadata) = (0, 0_usize);
    let bytes = text.as_bytes();
    while at < bytes.len() {
        match bytes[at] {
            b'#' => at = line_end(bytes, at),
            b'"' | b'\'' => at += quoted(&bytes[at..], true).0,
            b'{' if metadata == 0 => return replaced(text, vec![(at + 1..at + 1, format!("\n    {line}"))]),
            byte => {
                metadata = match byte {
                    b'(' => metadata + 1,
                    b')' => metadata.saturating_sub(1),
                    _ => metadata,
                };
                at += 1;
            }
        }
    }
    text.to_owned()
}

/// The USD files in which these prims refer to the copy now.
fn repointed(tree: &dyn Tree, part: &str, own: &str, prims: &[PartsPrim]) -> Files {
    let mut changed = Files::new();
    for file in prims.iter().map(|one| &one.file).collect::<BTreeSet<_>>() {
        let Some(text) = tree.read(file).and_then(|bytes| String::from_utf8(bytes).ok()) else { continue };
        let up = "../".repeat(file.matches('/').count());
        let up = if up.is_empty() { "./".to_owned() } else { up };
        let chosen = |to: &Mention| prims.iter().any(|one| one.file == *file && one.prim.trim_matches('/') == to.prim);
        let places = mentions(file, &text).into_iter().filter(chosen).filter_map(|to| {
            let (place, name) = package_of(&to.path)?;
            (place == part).then(|| (to.at, format!("{up}{PARTS}{own}/{name}")))
        });
        changed.insert(file.clone(), replaced(&text, places.collect()).into_bytes());
    }
    changed
}

/// The lock file as it has to be for the project's own parts as they are now. Nothing if it is so already, or cannot be read.
pub fn own_lines(tree: &dyn Tree) -> Option<Vec<u8>> {
    let now = tree.read(LOCK).map_or(Ok(Lock::default()), |bytes| Lock::read(&bytes)).ok()?;
    let own = |lock: &Lock| lock.lines.iter().any(|line| line.added.is_none());
    let (text, right) = (now.text(), Lock::of(tree).ok()?);
    ((own(&now) || own(&right)) && right.text() != text).then(|| right.text().into_bytes())
}

/// Of what the project holds, the parts that can be updated, each with those that have to be updated with it. Every offer is a plan
/// that would be carried out.
pub fn updates(project: &Project) -> Vec<Vec<String>> {
    let (Ok(held), Some(library)) = (Lock::of(project.tree), project.library) else { return Vec::new() };
    let mut updates = Vec::new();
    for line in held.lines.iter().filter(|line| line.added.is_some() && library.lines.iter().any(|new| new.name == line.name)) {
        let mut asked = vec![line.name.clone()];
        loop {
            let names = asked.iter().chain(held.needs.iter().filter(|need| need.pin.is_none()).map(|need| &need.name));
            let (lines, needs) = library.around(names.cloned().collect());
            let more = match part_plan(held.lock(), PartLock { lines: &lines, needs: &needs }, &[], PartAsk::Take(&asked)) {
                Err(PartRefused::Moves(name) | PartRefused::Open { name, .. }) if !asked.contains(name) => name.clone(),
                Ok(plan) => {
                    if plan.steps().iter().any(|step| matches!(step, PartStep::Write { line: new, .. } if new.name == line.name)) {
                        updates.push(asked);
                    }
                    break;
                }
                Err(_) => break,
            };
            asked.push(more);
        }
    }
    updates
}

/// What is wrong with a part of the project.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartsWrong {
    /// A copy is not what was added. `other` is the file, and nothing if it is the line of the lock file.
    Changed,
    /// It needs `other`, which is not held as it is needed.
    Open,
    /// Something is made of it and the project does not hold it.
    Missing,
    /// The lock file cannot be read there, so nothing is known of any part.
    Unreadable,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct PartsFault {
    pub wrong: PartsWrong,
    pub part: String,
    pub other: Option<String>,
    /// What is made of it.
    pub by: Vec<String>,
    /// The same in words for the assistant.
    pub told: String,
}

impl PartsFault {
    fn new(part: &str, unfit: &PartUnfit, uses: &[PartUse]) -> Self {
        let by: Vec<String> = uses.iter().filter(|one| one.part == part).map(|one| one.by.clone()).collect();
        let (wrong, other, told) = match unfit {
            PartUnfit::Missing if by.is_empty() => (PartsWrong::Missing, None, format!("missing {part}")),
            PartUnfit::Missing => (PartsWrong::Missing, None, format!("missing {part}, used by {}", by.join(", "))),
            PartUnfit::Relisted => (PartsWrong::Changed, None, format!("changed {part}: its line in {LOCK}")),
            PartUnfit::Changed(file) => (PartsWrong::Changed, Some(file.clone()), format!("changed {part}: {file}")),
            PartUnfit::Open(need) => (PartsWrong::Open, Some(need.clone()), format!("open {part} needs {need}")),
        };
        Self { wrong, part: part.to_owned(), other, by, told }
    }
}

/// The files of a package's folder that belong to one.
fn found(tree: &dyn Tree, paths: &[String], place: &str) -> Vec<PartFile> {
    let files = paths.iter().filter_map(|path| Some((path, package_of(path)?)));
    let files = files.filter(|(_, (one, file))| *one == place && part_file_ok(file.as_bytes()));
    files.filter_map(|(path, (_, file))| Some(PartFile { name: file.to_owned(), hash: tree.digest(path)? })).collect()
}

/// Everything that is wrong with the parts of a project: each line is held against its pin, its files and what it needs, and each
/// use against the lines.
pub fn faults(tree: &dyn Tree, uses: &[PartUse]) -> Vec<PartsFault> {
    let lock = match Lock::of(tree) {
        Ok(lock) => lock,
        Err(name) => {
            let told = format!("{LOCK} cannot be read at {name}");
            return vec![PartsFault { wrong: PartsWrong::Unreadable, part: name, other: None, by: Vec::new(), told }];
        }
    };
    let paths = tree.paths();
    let names: BTreeSet<&str> = lock.lines.iter().map(|line| line.name.as_str()).chain(uses.iter().map(|one| one.part.as_str())).collect();
    let unfit = |name: &&str| fits(lock.lock(), name, &found(tree, &paths, name)).err().map(|unfit| PartsFault::new(name, &unfit, uses));
    names.iter().filter_map(unfit).collect()
}

/// What keeps a package from being built, in it or in anything it needs, with the name of the package that it is about. `digest`
/// answers for the project's files. A file in the folder that no line lists is not seen here: nothing that is listed names it, or
/// the listing would have another pin.
pub fn unfit(lock: &Lock, name: &str, digest: &dyn Fn(&str) -> Option<PartHash>) -> Option<(String, PartUnfit)> {
    let (mut seen, mut next) = (BTreeSet::new(), vec![name.to_owned()]);
    while let Some(name) = next.pop() {
        if !seen.insert(name.clone()) {
            continue;
        }
        let listed = lock.line(&name).and_then(|line| line.added.as_ref()).map(|added| added.files.as_slice()).unwrap_or_default();
        let is = |file: &PartFile| Some(PartFile { name: file.name.clone(), hash: digest(&format!("{PARTS}{name}/{}", file.name))? });
        if let Err(unfit) = fits(lock.lock(), &name, &listed.iter().filter_map(is).collect::<Vec<_>>()) {
            return Some((name, unfit));
        }
        next.extend(lock.needs.iter().filter(|need| need.by == name).map(|need| need.name.clone()));
    }
    None
}

/// Why a build may not take the package that this file belongs to, in words for a person. The project's own parts are taken as they
/// are, and so is a folder in `parts/` that is no package: one without a datasheet in a project without a lock file.
///
/// `digest` and `read` are the build's, so it is made again when the lock file or one of these files changes.
pub fn keeps_out(path: &str, digest: &dyn Fn(&str) -> Option<PartHash>, read: &dyn Fn(&str) -> Option<Vec<u8>>) -> Option<String> {
    let (place, _) = package_of(path).filter(|_| is_copy(path))?;
    let lock = match read(LOCK) {
        None if digest(&format!("{PARTS}{place}/{DATASHEET}")).is_none() => return None,
        None => Ok(Lock::default()),
        Some(bytes) => Lock::read(&bytes),
    };
    let called = |place: &str| place.rsplit('/').next().unwrap_or(place).to_owned();
    let Ok(lock) = lock else { return Some("The list of the project's parts cannot be read, so no part of it can be built.".to_owned()) };
    let (name, unfit) = unfit(&lock, place, digest)?;
    let part = called(&name);
    Some(match unfit {
        PartUnfit::Missing => format!("The part “{part}” is not in this project's list of parts. Add it again."),
        PartUnfit::Relisted | PartUnfit::Changed(_) => {
            format!("The part “{part}” is not as it was added. Put it back, update it, or make it the project's own.")
        }
        PartUnfit::Open(need) => format!("The part “{part}” needs “{}”, which this project does not have as it is needed. Update both.", called(&need)),
    })
}

/// Whether the packages that these files lie in, and those whose lines changed, are what the lock file lists afterwards, with all
/// they need, or are gone without a trace.
pub fn is_whole_after(before: &dyn Tree, after: &dyn Tree, written: &[String]) -> bool {
    let read = |tree: &dyn Tree| tree.read(LOCK).map_or(Ok(Lock::default()), |bytes| Lock::read(&bytes));
    let Ok(now) = read(after) else { return false };
    let then = read(before).unwrap_or_default();
    let mut names: BTreeSet<&str> = written.iter().filter_map(|path| package_of(path)).map(|(place, _)| place).collect();
    let copies = then.lines.iter().chain(&now.lines).filter(|line| line.added.is_some());
    names.extend(copies.filter(|line| then.line(&line.name) != now.line(&line.name)).map(|line| line.name.as_str()));
    let paths = after.paths();
    names.into_iter().all(|name| {
        let files = found(after, &paths, name);
        match now.line(name) {
            Some(_) => fits(now.lock(), name, &files).is_ok() && unfit(&now, name, &|path| after.digest(path)).is_none(),
            None => files.is_empty(),
        }
    })
}

/// The same file in the project's own copy of a part. Nothing if this path is not in the part.
pub fn own_file(path: &str, part: &str) -> Option<String> {
    let (_, file) = package_of(path).filter(|(place, _)| *place == part)?;
    Some(format!("{PARTS}{}/{file}", part_own_name(part)?))
}

/// Parts of which the person has to choose a side, together.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct PartsQuestion {
    pub parts: Vec<String>,
    /// What is left without its part if this side is taken: the project's as it is here, or the one that an idea goes into.
    pub without_mine: Vec<PartUse>,
    /// The same for the other side: what the cloud has, or the idea.
    pub without_theirs: Vec<PartUse>,
}

/// The person's answer for the parts that are chosen with this one.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct PartsChoice {
    pub part: String,
    pub is_mine: bool,
}

/// What two lines of work come to in `parts/`, without the project's own parts, which are files like any others.
pub struct Met {
    pub lock: Lock,
    /// Where each file of a copy comes from that either side has. One without a side is gone.
    pub files: Vec<(String, Option<PartSide>)>,
    pub questions: Vec<PartsQuestion>,
}

/// Joins the parts of two sides that both came from `base`. `joined` is the project with everything else joined already, and `uses`
/// what is placed in it. Fails with the name at which a lock file cannot be read.
pub fn meet(base: &dyn Tree, mine: &dyn Tree, theirs: &dyn Tree, joined: &dyn Tree, uses: &[PartUse], chosen: &[PartsChoice]) -> Result<Met, String> {
    let read = |tree: &dyn Tree| tree.read(LOCK).map_or(Ok(Lock::default()), |bytes| Lock::read(&bytes));
    let (ours, other) = (read(mine)?, read(theirs)?);
    // A start that cannot be read is one that both have changed.
    let start = read(base).unwrap_or_default();
    let own = Lock::default().with_own(own_needs(joined));
    let used: Vec<String> = uses.iter().map(|one| one.part.clone()).collect();
    let chosen: Vec<(String, PartSide)> =
        chosen.iter().map(|choice| (choice.part.clone(), if choice.is_mine { PartSide::Mine } else { PartSide::Theirs })).collect();
    let met = part_meet(start.lock(), ours.lock(), other.lock(), &own.needs, &used, &chosen);

    let by = |names: Vec<&String>| {
        let own = own.needs.iter().map(|need| PartUse { part: need.name.clone(), by: need.by.clone() });
        let all: Vec<PartUse> = uses.iter().cloned().chain(own).filter(|one| names.contains(&&one.part)).collect();
        all
    };
    let questions = met.questions().into_iter().map(|question| PartsQuestion {
        parts: question.group.into_iter().cloned().collect(),
        without_mine: by(question.without_mine),
        without_theirs: by(question.without_theirs),
    });
    let questions = questions.collect();

    let paths = (mine.paths(), theirs.paths());
    let is_whole = |tree: &dyn Tree, paths: &[String], line: &PartLine| {
        let (found, listed) = (found(tree, paths, &line.name), line.added.as_ref().map(|added| added.files.as_slice()).unwrap_or_default());
        found.len() == listed.len() && listed.iter().all(|file| found.contains(file))
    };
    let mut side: HashMap<&str, PartSide> = HashMap::new();
    for line in met.lines() {
        // Where both have it, a copy that nobody spoiled is taken.
        let has = |lock: &Lock| lock.line(&line.name).is_some_and(|held| held.pin() == line.pin());
        let is_mine = has(&ours) && (!has(&other) || is_whole(mine, &paths.0, line));
        side.insert(&line.name, if is_mine { PartSide::Mine } else { PartSide::Theirs });
    }
    let has = |tree: &[String], path: &String| tree.binary_search(path).is_ok();
    let (mut mine_paths, mut their_paths) = paths.clone();
    mine_paths.sort_unstable();
    their_paths.sort_unstable();
    let all: BTreeSet<&String> = mine_paths.iter().chain(&their_paths).filter(|path| *path != LOCK && is_copy(path)).collect();
    let from = |path: &String| {
        let side = side.get(package_of(path)?.0)?;
        has(if *side == PartSide::Mine { &mine_paths } else { &their_paths }, path).then_some(*side)
    };
    let files = all.into_iter().map(|path| (path.clone(), from(path))).collect();
    let lines: Vec<PartLine> = met.lines().cloned().chain(own.lines.iter().cloned()).collect();
    let needs = met.needs().cloned().chain(own.needs.iter().cloned()).collect();
    let lock = Lock { lines, needs, libraries: part_libraries_joined(&ours.libraries, &other.libraries) };
    Ok(Met { lock, files, questions })
}

/// The parts of one library as an index, with what keeps the others out. `shelf` has the files by `<library>/<part>/<file>`, those of
/// the libraries that they need as well.
pub fn index_of(library: &str, number: u64, shelf: Files) -> (Index, Vec<String>) {
    let shelf = Rc::new(shelf);
    let places: BTreeSet<&str> = shelf.keys().filter_map(|path| path.strip_suffix(DATASHEET)?.strip_suffix('/')).collect();
    let mut wrong = Vec::new();
    let mut sheets: BTreeMap<String, Sheet> = BTreeMap::new();
    for place in places {
        let files = Rc::clone(&shelf);
        match datasheet::open(&format!("{place}/{DATASHEET}"), move |path| files.get(path).cloned()) {
            Ok(sheet) => drop(sheets.insert(place.to_owned(), sheet)),
            Err(problem) => wrong.push(format!("{place}: {problem}")),
        }
    }
    let pinned = Pinned { shelf: &shelf, sheets: &sheets, known: RefCell::default() };
    let mut parts = BTreeMap::new();
    for (place, sheet) in &sheets {
        let Some(part) = place.strip_prefix(library).and_then(|part| part.strip_prefix('/')) else { continue };
        let indexed = pinned.needs(place, &mut Vec::new()).and_then(|needs| {
            Indexed::of(sheet, pinned.files(place), needs).ok_or_else(|| format!("{place} says nothing as it is"))
        });
        match indexed {
            Ok(indexed) => drop(parts.insert(part.to_owned(), indexed)),
            Err(problem) => wrong.push(problem),
        }
    }
    (Index { library: library.to_owned(), number, parts }, wrong)
}

/// The pins of packages that lie beside each other.
struct Pinned<'a> {
    shelf: &'a Files,
    sheets: &'a BTreeMap<String, Sheet>,
    known: RefCell<HashMap<String, PartPin>>,
}

impl Pinned<'_> {
    fn files(&self, place: &str) -> BTreeMap<String, PartHash> {
        let files = self.shelf.iter().filter_map(|(path, bytes)| Some((path.strip_prefix(place)?.strip_prefix('/')?, bytes)));
        files.filter(|(file, _)| part_file_ok(file.as_bytes())).map(|(file, bytes)| (file.to_owned(), hash_of(bytes))).collect()
    }

    fn needs(&self, place: &str, over: &mut Vec<String>) -> Result<BTreeMap<String, PartPin>, String> {
        if over.iter().any(|one| one == place) {
            return Err(format!("{place} needs itself"));
        }
        let sheet = self.sheets.get(place).ok_or_else(|| format!("there is no {place}, which {} needs", over.last().map_or("nothing", String::as_str)))?;
        over.push(place.to_owned());
        let needs = sheet.needs().into_iter().map(|need| {
            let known = self.known.borrow().get(&need).copied();
            let pin = match known {
                Some(pin) => pin,
                None => {
                    let files: Vec<PartFile> = self.files(&need).into_iter().map(|(name, hash)| PartFile { name, hash }).collect();
                    pin_of(&files, &needed(&self.needs(&need, over)?))
                }
            };
            self.known.borrow_mut().insert(need.clone(), pin);
            Ok((need, pin))
        });
        let needs = needs.collect();
        over.pop();
        needs
    }
}
