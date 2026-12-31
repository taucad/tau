//! Fetches parts from another project of the person's, or from a link. Every project is a library: what it has in `parts/own/` can
//! be added to another one, and gets its pin then (docs/decisions/warehouse.md, D702 and D721).
//!
//! Nothing here decides: which links are read, how a project is called as a library, what its number is and how a clash is settled
//! are in `protocol/link.rs`, and what may be added in `protocol/part_plan.rs`.
//!
//! # What the app calls
//!
//! 1. **A source**, a [`PartsSource`], from one of three places. `name` is what that project is called, and it goes into the name of
//!    its library here once.
//!    - Another project on this device: `Versions.partsSource(name:project:)`. It reads the newest saved version, so save first
//!      (`VersionKeeper.record`). `project` is its id in Tau (`TauPlace.id(of:)`), whether or not Tau has it. Nothing is fetched.
//!    - A link to GitHub: `PartsSource(link:name:)` with what `readVersionLink(path:)` gave.
//!    - A link to Tau: ask `v1/projects/<repository>/git/versions/<version>?folder=<folder>` as for opening it, but with the folder
//!      of [`parts_folder`], and hand the answer to `PartsSource.whole(link:name:answer:)`. That Tau knows no such folder means
//!      that the project has no parts. If the project is on this device, take it from there: only then is its history known.
//! 2. **Fetching**, for GitHub alone: `while let request = source.request() { source.receive(answer: …) }`, each request sent to
//!    the repository's `git-upload-pack` as `GitHubVersion.read` does. The other two have no request.
//! 3. **What it has**: `host.partsIn(source:)` gives a [`PartsTheirs`] for each part of that project's own. `part` is its name in the
//!    project that is open, `<library>/<part>`, and a file that places it refers to `parts/<library>/<part>/part.usda`.
//! 4. **Choosing**: `source.choose(parts:)` with the names of the offers, then 2 again. That fetches the files of these and of what
//!    they need, and nothing else.
//! 5. **Adding**: `host.bringParts(view:source:parts:with:)`, as one step of Undo. It gives a `PartsAnswer` like
//!    `changeParts(view:wish:with:)`. An agent takes `host.bringChangeAt(version:source:parts:with:)`. Taking a part again from a
//!    later version of its project updates it.
//!
//! When the two projects hold two states of one part, such as a bolt, the answer is `.refused` with `why` `.open`: `part` needs
//! `other`, and not as it is here. `remedies` says what helps, the best first ([`PartsRemedy`]). `takeTogether` has the names to
//! call 4 and 5 with.
//!
//! For a person `host.partsGoods(version:source:)` has the same list in words, `host.partsClash(version:source:parts:way:isNear:)`
//! says what stands in the way with the buttons that help, and `host.bringChangeBy(version:source:parts:way:with:)` works out the
//! change for one of these, in one step of Undo.
//!
//! From then on the parts are copies in the project like any others. Nothing asks the source again.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::rc::Rc;
use std::sync::{Mutex, MutexGuard, PoisonError};

use tau_git_engine::object::{Commit, Mode, entries};
use tau_git_engine::{Error, Kind, ObjectId, ObjectId256};

use super::datasheet::{self, DATASHEET};
use super::index::Index;
use super::pin::{hash_of, library_name, pin_of};
use super::store::{
    APP, APP_LIBRARY, Files, LOCK, Library, Lock, PartsRefusal, PartsRemedy, PartsWhy, Tree, astray, package_of, unfit,
};
use crate::protocol::{
    LinkEntry, LinkStep, LinkUpdate, LinkWalk, PART_OWN, PartAdded, PartFile, PartLine, PartName as _, PartNeed, PartPin, PartText as _,
    PartUnfit, link_copy_ok, link_number, link_remedies, link_step, part_file_ok,
};
use crate::version::{
    FILES, Held, Numbered, POINTER, TREES, VersionError, VersionHost, VersionLink, fetch, fetch_history, link_from, need, packed_objects,
};

const PARTS: &str = "parts";
/// How many files are asked for at once. More are asked for one after another.
const AT_ONCE: usize = 500;

/// A part that another project has.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct PartsTheirs {
    /// `<library>/<part>`, as the project that is open calls it.
    pub part: String,
    pub name: String,
    pub summary: String,
    pub category: String,
    /// Whether the project that is open has it already. Adding it again updates it.
    pub is_held: bool,
    /// Why it cannot be added, in words for the assistant. The rest of what a part must be is only known once its files are here.
    pub told: Option<String>,
}

/// What is known of the other project's files.
#[derive(Default)]
pub(crate) struct Found {
    /// Those of its packages and its lock file, as far as they are here.
    pub files: Files,
    /// Those of them that are not here yet, or were not, by the names of their objects.
    listed: BTreeMap<String, ObjectId>,
    /// Every file that it has, as far as that is known.
    there: BTreeSet<String>,
    /// The packages in which a file only points elsewhere.
    elsewhere: BTreeSet<String>,
    /// How many versions there are up to this one.
    pub counted: Option<u64>,
}

impl Found {
    /// Notes a path of the project, and says whether its file is wanted here.
    pub fn see(&mut self, path: &str, is_file: bool) -> bool {
        self.there.insert(path.to_owned());
        let place = package_of(path).filter(|(_, file)| part_file_ok(file.as_bytes())).map(|(place, _)| place);
        if let Some(place) = place.filter(|_| !is_file) {
            self.elsewhere.insert(place.to_owned());
        }
        is_file && (place.is_some() || path == LOCK)
    }

    /// Notes every path in the project's folder. What is not in `parts/` may be missing in an answer.
    fn walk(&mut self, held: &Held, root: ObjectId, folder: &str) -> Result<(), VersionError> {
        let mut at = root;
        for name in folder.split('/').filter(|name| !name.is_empty()) {
            let mut below = entries(need(held, at, Kind::Tree)?).filter_map(Result::ok);
            at = below.find(|entry| entry.name == name.as_bytes() && entry.mode == Mode::Tree).ok_or(VersionError::NoFolder)?.id;
        }
        let mut next = vec![(at, String::new())];
        while let Some((tree, inside)) = next.pop() {
            let is_parts = inside.is_empty() || inside.starts_with("parts/");
            if !is_parts && !held.contains_key(&tree) {
                continue;
            }
            for entry in entries(need(held, tree, Kind::Tree)?) {
                let entry = entry?;
                let Ok(name) = std::str::from_utf8(entry.name) else { continue };
                let path = format!("{inside}{name}");
                if entry.mode == Mode::Tree {
                    next.push((entry.id, path + "/"));
                } else if self.see(&path, entry.mode.kind() == Some(Kind::Blob) && entry.mode != Mode::Link) {
                    self.listed.insert(path, entry.id);
                }
            }
        }
        Ok(())
    }

    /// These packages and everything that they need, to any depth, as far as the files that are here tell.
    fn around(&self, asked: &BTreeSet<String>) -> Result<BTreeSet<String>, String> {
        let lock = Lock::of(&self.files)?;
        let (mut reached, mut next) = (asked.clone(), Vec::from_iter(asked.iter().cloned()));
        while let Some(by) = next.pop() {
            for need in lock.needs.iter().filter(|need| need.by == by) {
                if reached.insert(need.name.clone()) {
                    next.push(need.name.clone());
                }
            }
        }
        Ok(reached)
    }

    /// The package with which these have more files than are opened from a link.
    fn too_many(&self, places: &BTreeSet<String>) -> Option<String> {
        let paths: BTreeSet<&String> = self.files.keys().chain(self.listed.keys()).collect();
        let mut taken = LinkWalk::default();
        for path in paths {
            let Some((place, _)) = package_of(path).filter(|(place, _)| places.contains(*place)) else { continue };
            match link_step(taken, LinkEntry::File, path.as_bytes(), false) {
                LinkStep::Take(next) => taken = next,
                LinkStep::Skip => {}
                LinkStep::Refuse(_) => return Some(place.to_owned()),
            }
        }
        None
    }

    /// The files to ask for next: first the lock file and every datasheet, and then all files of what was chosen and what that needs.
    fn wanted(&self, chosen: &BTreeSet<String>) -> Vec<ObjectId> {
        // A list that cannot be read is told when something is added.
        let around = self.around(chosen).ok().filter(|places| self.too_many(places).is_none()).unwrap_or_default();
        let is_wanted = |path: &String| path == LOCK || package_of(path).is_some_and(|(place, file)| file == DATASHEET || around.contains(place));
        let lacks = self.listed.iter().filter(|(path, _)| !self.files.contains_key(*path) && is_wanted(path));
        lacks.map(|(_, object)| *object).collect::<BTreeSet<_>>().into_iter().take(AT_ONCE).collect()
    }

    /// The files of a package, or nothing if one of them is not here.
    fn package(&self, place: &str) -> Option<Vec<(String, &Vec<u8>)>> {
        let is_of = |path: &str| package_of(path).filter(|(of, file)| *of == place && part_file_ok(file.as_bytes())).map(|(_, file)| file.to_owned());
        if self.listed.keys().any(|path| is_of(path).is_some() && !self.files.contains_key(path)) {
            return None;
        }
        Some(self.files.iter().filter_map(|(path, bytes)| Some((is_of(path)?, bytes))).collect())
    }

    /// The files by `<library>/<part>/<file>`, with the project's own parts in the library of this name.
    fn shelf(&self, library: &str) -> Rc<Files> {
        let files = self.files.iter().filter(|(path, _)| package_of(path).is_some());
        Rc::new(files.filter_map(|(path, bytes)| Some((renamed(path.strip_prefix("parts/")?, library), bytes.clone()))).collect())
    }
}

/// `<library>/bracket` for `own/bracket`, and any other name as it is.
fn renamed(place: &str, library: &str) -> String {
    match place.split_once('/') {
        Some((PART_OWN, part)) => format!("{library}/{part}"),
        _ => place.to_owned(),
    }
}

/// How many versions there are up to this one, itself among them, on every line that led to it. `read` has the text of each.
pub(crate) fn count<E: From<Error>>(version: ObjectId, mut read: impl FnMut(ObjectId) -> Result<Vec<u8>, E>) -> Result<u64, E> {
    let (mut seen, mut next) = (HashSet::from([version]), vec![version]);
    while let Some(version) = next.pop() {
        next.extend(Commit::parse(&read(version)?)?.parents().filter(|parent| seen.insert(*parent)));
    }
    Ok(seen.len() as u64)
}

/// A project that parts can be added from. The head of this file says how it is used.
#[derive(uniffi::Object)]
pub struct PartsSource {
    /// What the project is called.
    label: String,
    /// How a lock file says where its parts are from.
    from: String,
    /// The version to ask GitHub for, and the project's folder in it.
    asks: Option<(ObjectId, String)>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// Set once the version's folders are here.
    is_listed: bool,
    found: Found,
    chosen: BTreeSet<String>,
}

/// The folder to ask Tau for when parts are added from this link.
#[uniffi::export]
pub fn parts_folder(link: &VersionLink) -> String {
    if link.folder.is_empty() { PARTS.to_owned() } else { format!("{}/{PARTS}", link.folder) }
}

#[uniffi::export]
impl PartsSource {
    /// The project that a link to GitHub names.
    #[uniffi::constructor]
    pub fn new(link: VersionLink, name: String) -> Result<Self, VersionError> {
        let from = link_from(&link).filter(|_| link.host == VersionHost::GitHub).ok_or(VersionError::Missing)?;
        let version = ObjectId::from_hex(link.version.as_bytes()).ok_or(VersionError::Missing)?;
        Ok(Self { label: name, from, asks: Some((version, link.folder)), state: Mutex::default() })
    }

    /// The project that a link to Tau names, with Tau's answer for the folder of [`parts_folder`].
    #[uniffi::constructor]
    pub fn whole(link: VersionLink, name: String, answer: &[u8]) -> Result<Self, VersionError> {
        let from = link_from(&link).filter(|_| link.host == VersionHost::Tau).ok_or(VersionError::Missing)?;
        let version = ObjectId256::from_hex(link.version.as_bytes()).ok_or(VersionError::Missing)?;
        let mut objects = Numbered::read(answer)?;
        let root = objects.top(version)?;
        let mut found = Found::default();
        found.walk(&objects.held, root, &link.folder)?;
        for (path, object) in &found.listed {
            found.files.insert(path.clone(), need(&objects.held, *object, Kind::Blob)?.to_vec());
        }
        Ok(Self { label: name, from, asks: None, state: Mutex::new(State { is_listed: true, found, chosen: BTreeSet::new() }) })
    }

    /// The next thing to send to GitHub, or `None` when all is here that was asked for.
    pub fn request(&self) -> Option<Vec<u8>> {
        let ((version, _), state) = (self.asks.as_ref()?, self.state());
        if !state.is_listed {
            return Some(fetch(&[*version], true));
        }
        let wanted = state.found.wanted(&state.chosen);
        if !wanted.is_empty() {
            return Some(fetch(&wanted, false));
        }
        (!state.chosen.is_empty() && state.found.counted.is_none()).then(|| fetch_history(*version))
    }

    /// Takes GitHub's answer to the last request. An object is known by the hash of its own bytes, so what comes in is what the
    /// version has, whoever answers.
    pub fn receive(&self, answer: Vec<u8>) -> Result<(), VersionError> {
        let Some((version, folder)) = &self.asks else { return Err(VersionError::Missing) };
        let mut state = self.state();
        let mut held = Held::new();
        let mut hold = |id, kind, data| drop(held.insert(id, (kind, data)));
        if !state.is_listed {
            packed_objects(&answer, TREES, |kind, _| kind != Kind::Blob, &mut hold)?;
            let root = Commit::parse(need(&held, *version, Kind::Commit)?)?.tree;
            let mut found = Found::default();
            found.walk(&held, root, folder)?;
            (state.found, state.is_listed) = (found, true);
            return Ok(());
        }
        let wanted: HashSet<ObjectId> = state.found.wanted(&state.chosen).into_iter().collect();
        if wanted.is_empty() {
            packed_objects(&answer, TREES, |kind, _| kind == Kind::Commit, &mut hold)?;
            state.found.counted = Some(count(*version, |version| need(&held, version, Kind::Commit).map(<[u8]>::to_vec))?);
            return Ok(());
        }
        packed_objects(&answer, FILES, |_, id| wanted.contains(&id), &mut hold)?;
        let came: Vec<(String, ObjectId)> = state.found.listed.iter().filter(|(_, object)| wanted.contains(object)).map(|(path, object)| (path.clone(), *object)).collect();
        for (path, object) in came {
            let bytes = need(&held, object, Kind::Blob)?.to_vec();
            state.found.files.insert(path, bytes);
        }
        Ok(())
    }

    /// Has the files fetched of these parts and of all that they need. They have the names of their offers, or those that a clash
    /// names. What was chosen before is forgotten.
    pub fn choose(&self, parts: Vec<String>) {
        let mut state = self.state();
        state.chosen = parts.iter().map(|part| state.found.place(part)).collect();
    }
}

impl Found {
    /// Where this project has the part that another one calls this.
    fn place(&self, part: &str) -> String {
        let is_copy = self.files.keys().chain(self.listed.keys()).any(|path| package_of(path).is_some_and(|(place, _)| place == part));
        if is_copy { part.to_owned() } else { format!("{PART_OWN}/{}", part.rsplit('/').next().unwrap_or(part)) }
    }
}

impl PartsSource {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A project on this device, by its id in Tau. `None` when that is not one.
    pub(crate) fn of_project(name: String, project: &str, found: Found) -> Option<Self> {
        // Of a link only the project counts here.
        let link = VersionLink { host: VersionHost::Tau, repository: project.to_owned(), version: "0".repeat(ObjectId256::LENGTH * 2), folder: String::new() };
        let state = State { is_listed: true, found, chosen: BTreeSet::new() };
        Some(Self { label: name, from: link_from(&link)?, asks: None, state: Mutex::new(state) })
    }

    pub(crate) fn label(&self) -> &str {
        &self.label
    }

    /// Whether every file is here that will ever be, so that one that is missing is missing there too.
    pub(crate) fn is_whole(&self) -> bool {
        self.asks.is_none()
    }

    /// What the project offers one that holds this.
    pub(crate) fn offers(&self, here: &Lock) -> Vec<PartsTheirs> {
        let state = self.state();
        let (library, taken) = match library_name(&self.label, &self.from, &here.libraries) {
            Ok(name) => (name, None),
            Err(name) => (name.clone(), Some(is_taken(&name))),
        };
        let shelf = state.found.shelf(&library);
        let own = state.found.there.iter().filter_map(|path| package_of(path)).filter(|(place, file)| place.starts_with("own/") && *file == DATASHEET);
        let offer = |place: &str| {
            let part = renamed(place, &library);
            let files = Rc::clone(&shelf);
            let sheet = datasheet::open(&format!("{part}/{DATASHEET}"), move |path| files.get(path).cloned());
            let (said, told) = match &sheet {
                Ok(sheet) => (sheet.own(), None),
                Err(problem) => (None, Some(problem.clone())),
            };
            let text = |read: fn(&datasheet::Says) -> &String| said.map(read).cloned().unwrap_or_default();
            PartsTheirs {
                name: text(|says| &says.name),
                summary: text(|says| &says.summary),
                category: text(|says| &says.category),
                is_held: here.line(&part).is_some(),
                told: taken.clone().or(told),
                part,
            }
        };
        own.map(|(place, _)| offer(place)).collect()
    }

    /// The parts asked for and all that they need, as a library for a project that holds `here`. The project's own parts get their
    /// pins now, over their files as they are and over what the project holds of what they need. `app` is the app's own library.
    pub(crate) fn library(&self, here: &Lock, app: Option<&Index>, parts: &[String]) -> Result<Library, PartsRefusal> {
        let state = self.state();
        let found = &state.found;
        let about = |why, part: &str, other: Option<&str>| PartsRefusal::new(why, part, other);
        let first = parts.first().map(String::as_str).unwrap_or_default();
        let name = library_name(&self.label, &self.from, &here.libraries).map_err(|name| about(PartsWhy::Unsound, first, Some(&is_taken(&name))))?;
        let there = Lock::of(&found.files).map_err(|name| about(PartsWhy::Unreadable, &name, None))?;
        let asked = parts.iter().map(|part| found.place(part)).collect();
        let places = found.around(&asked).map_err(|name| about(PartsWhy::Unreadable, &name, None))?;
        if let Some(place) = found.too_many(&places) {
            return Err(about(PartsWhy::TooMany, &renamed(&place, &name), None));
        }

        let shelf = found.shelf(&name);
        let held = here.lines.iter().filter(|line| line.name.split_once('/').is_some_and(|(library, _)| library == name));
        let number = link_number(found.counted, held.filter_map(|line| Some(line.added.as_ref()?.number)).max());
        let mut named = vec![(name.clone(), self.from.clone())];
        let mut pins = Pins { found, there: &there, library: &name, known: BTreeMap::new() };
        let (mut lines, mut needs) = (Vec::new(), Vec::new());
        for place in &places {
            let part = renamed(place, &name);
            let unsound = |why: &str| about(PartsWhy::Unsound, &part, Some(why));
            let files = found.package(place).filter(|files| files.iter().any(|(file, _)| file == DATASHEET));
            let files = files.ok_or_else(|| about(PartsWhy::NotThere, &part, None))?;
            if found.elsewhere.contains(place) || files.iter().any(|(_, bytes)| bytes.starts_with(POINTER)) {
                return Err(unsound("one of its files only points at another"));
            }
            if place.is_own() {
                if let Some(path) = astray(&found.files, place, &name, &|path| found.there.contains(path)) {
                    return Err(unsound(&format!("it names {path}, which does not come with it")));
                }
                let files = Rc::clone(&shelf);
                let sheet = datasheet::open(&format!("{part}/{DATASHEET}"), move |path| files.get(path).cloned()).map_err(|problem| unsound(&problem))?;
                if let Some(problem) = sheet.refusals().first() {
                    return Err(unsound(problem));
                }
                let pin = pins.of(place, &mut Vec::new())?;
                lines.push(PartLine { name: part.clone(), added: Some(PartAdded { pin, number, files: hashed(&found.package(place).unwrap_or_default()) }) });
                for need in there.needs.iter().filter(|need| need.by == *place) {
                    let pin = Some(pins.of(&need.name, &mut Vec::new())?);
                    needs.push(PartNeed { by: part.clone(), name: renamed(&need.name, &name), pin });
                }
                continue;
            }
            let line = there.line(place).ok_or_else(|| about(PartsWhy::NotThere, place, None))?;
            if let Some((name, unfit)) = unfit(&there, place, &|path| found.files.digest(path)) {
                return Err(match unfit {
                    PartUnfit::Open(need) => about(PartsWhy::Open, &name, Some(&need)),
                    PartUnfit::Missing => about(PartsWhy::NotThere, &name, None),
                    PartUnfit::Relisted | PartUnfit::Changed(_) => {
                        PartsRefusal { told: format!("{name} was changed in that project after it was added there"), ..about(PartsWhy::Damaged, &name, None) }
                    }
                });
            }
            let (library, id) = place.split_once('/').unwrap_or_default();
            let from = there.libraries.iter().find(|(known, _)| known == library).map(|(_, from)| from.as_str());
            let from = from.ok_or_else(|| about(PartsWhy::Unreadable, place, None))?;
            let is_other = here.libraries.iter().any(|(known, other)| known == library && other != from);
            if library == name || is_other || (library == APP_LIBRARY) != (from == APP) {
                return Err(unsound(&is_taken(library)));
            }
            if let (APP_LIBRARY, Some(app), Some(added)) = (library, app, &line.added) {
                let is_same = app.parts.get(id).is_some_and(|part| part.pin == added.pin);
                if !link_copy_ok(added.number, Some(app.number), is_same) {
                    let told = format!("{place} in that project says that it is the app's, and the app here has another at that number");
                    return Err(PartsRefusal { told, ..about(PartsWhy::Differs, place, None) });
                }
            }
            if !named.iter().any(|(known, _)| known == library) {
                named.push((library.to_owned(), from.to_owned()));
            }
            lines.push(line.clone());
            needs.extend(there.needs.iter().filter(|need| need.by == *place).cloned());
        }
        Ok(Library::of_project(named, lines, needs, Rc::unwrap_or_clone(shelf)))
    }
}

fn is_taken(library: &str) -> String {
    format!("this project knows another library as {library}")
}

fn hashed(files: &[(String, &Vec<u8>)]) -> Vec<PartFile> {
    files.iter().map(|(name, bytes)| PartFile { name: name.clone(), hash: hash_of(bytes) }).collect()
}

/// The pins that a project's own parts get.
struct Pins<'a> {
    found: &'a Found,
    there: &'a Lock,
    library: &'a str,
    known: BTreeMap<String, PartPin>,
}

impl Pins<'_> {
    /// `over` has the parts that led here.
    fn of(&mut self, place: &str, over: &mut Vec<String>) -> Result<PartPin, PartsRefusal> {
        let part = renamed(place, self.library);
        if let Some(pin) = self.known.get(place).copied().or_else(|| self.there.line(place)?.pin()) {
            return Ok(pin);
        }
        if over.iter().any(|one| one == place) {
            return Err(PartsRefusal::new(PartsWhy::Circle, &part, None));
        }
        let files = self.found.package(place).filter(|files| !files.is_empty()).ok_or_else(|| PartsRefusal::new(PartsWhy::NotThere, &part, None))?;
        over.push(place.to_owned());
        let mut needs = Vec::new();
        for need in self.there.needs.iter().filter(|need| need.by == place) {
            needs.push((renamed(&need.name, self.library), self.of(&need.name, over)?));
        }
        over.pop();
        let pin = pin_of(&hashed(&files), &needs);
        self.known.insert(place.to_owned(), pin);
        Ok(pin)
    }
}

/// A refusal of parts from another project, said as what it is there: a part needs another one that is not held here as it is
/// needed, with what helps. `try_out` says what would come of asking for these.
pub(crate) fn clash(
    refusal: PartsRefusal,
    here: &Lock,
    library: &Library,
    asked: &[String],
    try_out: &dyn Fn(&[String]) -> Option<Result<(), PartsRefusal>>,
) -> PartsRefusal {
    let (by, part) = match (refusal.why, &refusal.other) {
        (PartsWhy::Moves | PartsWhy::Older | PartsWhy::Differs, _) => match library.needing(&refusal.part, asked) {
            Some(by) => (by.to_owned(), refusal.part.clone()),
            // It is what was asked for itself.
            None => {
                let told = match refusal.why {
                    PartsWhy::Older => format!("{} is here from a later version of that project", refusal.part),
                    _ => format!("{} has the same number in that project and here, and not the same content", refusal.part),
                };
                return PartsRefusal { told, ..refusal };
            }
        },
        (PartsWhy::Open, Some(need)) => (refusal.part.clone(), need.clone()),
        _ => return refusal,
    };
    let number = |line: Option<&PartLine>| line.and_then(|line| line.added.as_ref()).map(|added| added.number);
    let (Some(there), Some(now)) = (number(library.line(&part)), number(here.line(&part))) else { return refusal };

    let mut together = asked.to_vec();
    let mut more = Some(part.clone()).filter(|part| !asked.contains(part));
    let mut goes = more.is_none().then_some(false);
    while let (None, Some(part)) = (goes, more.take()) {
        together.push(part);
        match try_out(&together) {
            Some(Ok(())) => goes = Some(true),
            Some(Err(next)) if matches!(next.why, PartsWhy::Moves | PartsWhy::Open) => {
                more = Some(next.part).filter(|part| !together.contains(part) && library.line(part).is_some());
            }
            _ => {}
        }
    }
    let is_needed = here.needs.iter().any(|need| need.name == part && !asked.contains(&need.by));
    let (update, own) = link_remedies(there, now, goes == Some(true), is_needed);
    let (update, words) = match update {
        LinkUpdate::Together => (PartsRemedy::TakeTogether { parts: together.clone() }, format!("take {} together", together.join(", "))),
        LinkUpdate::There => (PartsRemedy::UpdateThere { part: part.clone() }, format!("update {part} in that project, save it and take {by} again")),
        LinkUpdate::Here => (PartsRemedy::UpdateHere { part: part.clone() }, format!("update {part} here first, with what needs it")),
    };
    let pin = [library.line(&part), here.line(&part)].map(|line| line.and_then(PartLine::pin).map(String::write).unwrap_or_default());
    let needed = if library.line(&by).is_some() { &pin[0] } else { &pin[1] };
    let mut told = format!("open {by} needs {part}@{needed}; {words}");
    let mut remedies = vec![update];
    if own {
        told += &format!(", or make {part} the project's own and drop it");
        remedies.push(PartsRemedy::MakeYours { part: part.clone() });
    }
    PartsRefusal { why: PartsWhy::Open, part: by, other: Some(part), told, remedies }
}
