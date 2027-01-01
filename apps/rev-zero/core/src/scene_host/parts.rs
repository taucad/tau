//! The parts of the warehouse in the scene: what a project holds is searched, changed, checked and joined here, as changes of the
//! scene like any others.
//!
//! Nothing here decides: `warehouse/store.rs` works out which files change, by the rules in `protocol/part_*.rs`, and the scene
//! says whether that lands.

use std::collections::BTreeMap;

mod assistant;
mod shown;

pub use assistant::{PartsReady, PartsTold};

use super::*;
use crate::bom::file::FILE;
use crate::git::{join_facts, meet_facts};
use crate::protocol::{PartHash, PartSide, part_copies_land};
use crate::warehouse::index::{Index, Indexed};
use crate::warehouse::search::{Asked, Search};
use crate::warehouse::store::{
    self, APP_LIBRARY, Files, LOCK, Library, Lock, PartUse, PartsChoice, PartsFault, PartsQuestion, PartsRefusal, PartsWish, Project,
    Tree, is_copy, package_of,
};

/// What parts can be taken from and found in.
#[derive(Default)]
pub(super) struct Shelf {
    library: Option<Arc<Library>>,
    search: Search,
    /// The files of the packages that the search knows from the project itself: its own, and those of other libraries.
    known: Vec<(String, PartHash)>,
    /// What an index says of each of those, by the name of its library.
    of_project: BTreeMap<String, Index>,
}

/// A part that answers a search.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct PartsFound {
    /// `<library>/<part>`.
    pub part: String,
    pub name: String,
    pub summary: String,
    pub category: String,
    /// Whether the project holds it.
    pub is_held: bool,
}

/// What came of a wish for parts.
#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum PartsAnswer {
    /// The scene was asked with the whole change.
    Asked { answer: SceneAnswer },
    /// Nothing changes, and this is why.
    Refused { refusal: PartsRefusal },
}

/// A change of parts that nobody has asked the scene for yet.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum PartsPlanned {
    /// To be tried by cameras and handed to [`SceneHost::propose`] with what it was worked out from.
    Change { change: SceneChange, read: Vec<SceneThing> },
    Refused { refusal: PartsRefusal },
}

impl PartsPlanned {
    pub(super) fn of(planned: Result<SceneChange, PartsRefusal>) -> Self {
        match planned {
            Ok(change) => Self::Change { change, read: vec![SceneThing::File { path: LOCK.to_owned() }] },
            Err(refusal) => Self::Refused { refusal },
        }
    }
}

fn hash(address: Address) -> PartHash {
    let mut bytes = [0; 32];
    bytes[..16].copy_from_slice(&address.0.to_be_bytes());
    bytes[16..].copy_from_slice(&address.1.to_be_bytes());
    PartHash(bytes)
}

fn address(hash: PartHash) -> Address {
    let half = |from: usize| hash.0[from..from + 16].iter().fold(0, |number, byte| number << 8 | u128::from(*byte));
    Address(half(0), half(16))
}

/// The scene names a content by the hash that a package's list has, so nothing is hashed again.
impl Tree for Page {
    fn paths(&self) -> Vec<String> {
        let files = self.registers().into_iter().filter_map(|register| match register {
            Register::File(path) => Some(path),
            _ => None,
        });
        files.collect()
    }

    fn digest(&self, path: &str) -> Option<PartHash> {
        match self.value(&Register::File(path.to_owned()))? {
            Value::Content(address) => Some(hash(address)),
            _ => None,
        }
    }

    fn read(&self, path: &str) -> Option<Vec<u8>> {
        match self.value(&Register::File(path.to_owned()))? {
            Value::Content(address) => self.contents.read(address),
            _ => None,
        }
    }
}

pub(super) fn nothing() -> SceneChange {
    SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() }
}

/// What a page has placed: the packages that its things show, and those that its files name.
fn uses(title: &str, page: &Page) -> Vec<PartUse> {
    let shown = items(&page.registers()).into_iter().filter_map(|item| {
        let file = if item == Item::FIRST { Register::Start } else { Register::Property { item, property: Property::Model } };
        let Some(Value::Text(file)) = page.value(&file) else { return None };
        Some(PartUse { part: package_of(&file)?.0.to_owned(), by: called(title, page, item) })
    });
    let mut uses = store::uses(page);
    uses.extend(shown);
    uses.sort();
    uses.dedup();
    uses
}

/// The parts of a page that the library has a newer state of, each with those that go with it.
fn updates(page: &Page, library: Option<&Library>) -> Vec<Vec<String>> {
    store::updates(&Project { tree: page, uses: &[], library, history: &|_| None })
}

/// The lines of the project's own parts, set right in the plain files before the scene takes those in.
pub(super) fn with_own_lines(mut found: SceneChange) -> SceneChange {
    let files: Files = found.files.iter().filter_map(|file| Some((file.path.clone(), file.bytes.clone()?))).collect();
    if let Some(lock) = store::own_lines(&files) {
        found.files.retain(|file| file.path != LOCK);
        found.files.push(ProjectFile { path: LOCK.to_owned(), bytes: Some(lock) });
    }
    found
}

/// What the parts of two views come to in one: each file's value, the contents that neither has, and what is still to be chosen.
#[derive(Default)]
pub(super) struct Joined {
    pub met: Vec<Entry<Register, Value>>,
    pub contents: Vec<Vec<u8>>,
    pub questions: Vec<PartsQuestion>,
}

impl Owner {
    /// A version with these writes over it.
    fn page_with(&self, recorded: HashMap<Register, Value>, writes: &[Entry<Register, Value>], contents: &[Vec<u8>]) -> Page {
        Page { recorded: Arc::new(recorded), hand: writes.to_vec(), contents: self.log.contents().with(contents.to_vec()) }
    }

    /// Adds the lines of the project's own parts to a change that writes such a part, so that both are one step of Undo.
    pub(super) fn add_own_lines(&self, view: View, writes: &mut Vec<Entry<Register, Value>>, contents: &mut Vec<Vec<u8>>) {
        let is_own = |(register, _): &Entry<Register, Value>| match register {
            Register::File(path) => package_of(path).is_some_and(|_| !is_copy(path)),
            _ => false,
        };
        if !writes.iter().any(is_own) {
            return;
        }
        if let Some(lock) = store::own_lines(&self.page_with(self.recorded(view), writes, contents)) {
            let register = Register::File(LOCK.to_owned());
            writes.retain(|(written, _)| *written != register);
            writes.push((register, Some(Value::Content(address_of(&lock)))));
            contents.push(lock);
        }
    }

    /// Whether a change may land for what it writes in the copies of libraries.
    pub(super) fn copies_land(&self, is_agents: bool, view: View, writes: &[Entry<Register, Value>], contents: &[Vec<u8>]) -> bool {
        let written = |(register, _): &Entry<Register, Value>| match register {
            Register::File(path) if is_copy(path) => Some(path.clone()),
            _ => None,
        };
        let written: Vec<String> = writes.iter().filter_map(written).collect();
        if written.is_empty() {
            return true;
        }
        let (before, after) = (self.recorded_page(view), self.page_with(self.recorded(view), writes, contents));
        part_copies_land(is_agents, store::is_whole_after(&before, &after, &written))
    }

    /// The parts of an alternative and of the view that it goes into, brought together. Everything else is taken as the taking in
    /// takes it: what the alternative changed is as it has it.
    pub(super) fn join_parts(&self, source: View, choices: &[PartsChoice]) -> Result<Joined, String> {
        let views = &self.log.state().views;
        let Some(start) = find_view(views, source).map(|shown| shown.start) else { return Ok(Joined::default()) };
        let target = target_of(views, source);
        let (start, mine, theirs) = (self.values_in(start), self.recorded(target), self.recorded(source));
        let lock = Register::File(LOCK.to_owned());
        if ![&start, &mine, &theirs].into_iter().any(|side| side.contains_key(&lock)) {
            return Ok(Joined::default());
        }
        let mut joined = mine.clone();
        for register in start.keys().chain(theirs.keys()) {
            match theirs.get(register) {
                now if now == start.get(register) => {}
                Some(value) => drop(joined.insert(register.clone(), value.clone())),
                None => drop(joined.remove(register)),
            }
        }
        let page = |recorded| self.page_with(recorded, &[], &[]);
        let (start, mine, theirs, joined) = (page(start), page(mine), page(theirs), page(joined));
        let met = store::meet(&start, &mine, &theirs, &joined, &uses(&self.title, &joined), choices)?;
        let mut entries: Vec<Entry<Register, Value>> = Vec::with_capacity(met.files.len() + 1);
        for (path, side) in met.files {
            let register = Register::File(path);
            let value = side.and_then(|side| if side == PartSide::Mine { &mine } else { &theirs }.value(&register));
            entries.push((register, value));
        }
        let text = met.lock.text().into_bytes();
        entries.push((lock, Some(Value::Content(address_of(&text)))));
        Ok(Joined { met: entries, contents: vec![text], questions: met.questions })
    }

    /// Takes an alternative in, with its parts and those that are there brought together first. A group of parts that both changed
    /// waits for the person's choice, unless they said that it does not matter: then the alternative's are taken.
    pub(super) fn take(&mut self, who: Who, source: View, regardless: bool, choices: &[PartsChoice]) -> Result<SceneAnswer, SceneFault> {
        let person = who.actor == Actor::PERSON;
        let clash = || SceneAnswer::Conflict { things: vec![SceneThing::File { path: LOCK.to_owned() }] };
        let joined = match self.join_parts(source, if person { choices } else { &[] }) {
            Ok(joined) => joined,
            // Nobody can join a list that cannot be read. The person can take the alternative's as it is.
            Err(_) if person && regardless => Joined::default(),
            Err(_) => return Ok(clash()),
        };
        if !joined.questions.is_empty() && !(person && regardless) {
            return Ok(clash());
        }
        let Joined { mut met, mut contents, .. } = joined;
        match self.join_facts(source, person && regardless) {
            Some(Some(text)) => {
                met.push((Register::File(FILE.to_owned()), text.as_ref().map(|text| Value::Content(address_of(text)))));
                contents.extend(text);
            }
            // Nobody can join a table that cannot be read. The person can take the alternative's as it is.
            Some(None) if !(person && regardless) => return Ok(SceneAnswer::Conflict { things: vec![SceneThing::File { path: FILE.to_owned() }] }),
            _ => {}
        }
        self.ask_with(who, Ask::Adopt { source, regardless, met: met.into_iter().collect() }, contents, None)
    }

    /// What is said of the pieces in an alternative and in the view that it goes into, brought together word by word. `None` when
    /// only one of them changed it, and within that `None` when somebody has to choose. With `regardless` the alternative's word holds
    /// where both said one, and every other word of both stays.
    fn join_facts(&self, source: View, regardless: bool) -> Option<Option<Option<Vec<u8>>>> {
        let views = &self.log.state().views;
        let start = find_view(views, source)?.start;
        let register = Register::File(FILE.to_owned());
        let sides = [self.values_in(start), self.recorded(target_of(views, source)), self.recorded(source)];
        let [old, mine, theirs] = sides.map(|side| side.get(&register).cloned());
        if old == mine || old == theirs || mine == theirs {
            return None;
        }
        let text = |value: Option<Value>| match value {
            Some(Value::Content(address)) => self.log.contents().read(address),
            _ => None,
        };
        let (old, mine, theirs) = (text(old), text(mine), text(theirs));
        Some(if regardless { join_facts(old, theirs, mine) } else { meet_facts(old, mine, theirs) })
    }

    /// What changes for a wish, together with `with`, or why nothing does.
    pub(super) fn plan_parts(
        &self,
        version: &str,
        wish: &PartsWish,
        with: SceneChange,
        library: Option<&Library>,
    ) -> Option<Result<SceneChange, PartsRefusal>> {
        let page = self.laid_over(version, with.clone())?;
        let uses = uses(&self.title, &page);
        let history = |hash: PartHash| page.contents.read(address(hash));
        let project = Project { tree: &page, uses: &uses, library, history: &history };
        Some(store::change(&project, wish).map(|files| {
            let mut change = with;
            if let PartsWish::MakeYours { part, things, .. } = wish {
                self.repoint(&page, part, things, &mut change);
            }
            change.files.extend(files);
            change
        }))
    }

    /// Lands what is planned for the newest version of a view, for the person.
    pub(super) fn change_parts(
        &mut self,
        view: &str,
        plan: impl FnOnce(&Self, &str) -> Option<Result<SceneChange, PartsRefusal>>,
    ) -> Result<PartsAnswer, SceneFault> {
        let asked = |answer| Ok(PartsAnswer::Asked { answer });
        let Some(view) = view_of(view) else { return asked(SceneAnswer::Refused) };
        match find_view(&self.log.state().views, view) {
            None => return asked(SceneAnswer::Refused),
            Some(shown) if shown.end.is_some() => return asked(SceneAnswer::Closed),
            Some(_) => {}
        }
        self.lift()?;
        let change = match plan(self, &version_text(self.newest(view))) {
            None => return asked(SceneAnswer::Refused),
            Some(Err(refusal)) => return Ok(PartsAnswer::Refused { refusal }),
            Some(Ok(change)) => change,
        };
        let Some((writes, contents)) = writes(change) else { return asked(SceneAnswer::Refused) };
        let who = self.person();
        asked(self.propose(who, view, writes, contents)?)
    }

    pub(super) fn library(&self) -> Option<&Library> {
        self.shelf.library.as_deref()
    }

    pub(super) fn updates_of(&self, page: &Page) -> Vec<Vec<String>> {
        updates(page, self.library())
    }

    pub(super) fn app_library(&self) -> Option<&Index> {
        self.shelf.library.as_ref().map(|library| &library.index)
    }

    /// Has these things show the project's own copy of a part.
    fn repoint(&self, page: &Page, part: &str, things: &[String], change: &mut SceneChange) {
        for (text, item) in things.iter().filter_map(|text| Some((text, item_of(text)?))) {
            let is_first = item == Item::FIRST;
            let file = if is_first { Register::Start } else { Register::Property { item, property: Property::Model } };
            let Some(Value::Text(path)) = page.value(&file) else { continue };
            let Some(path) = store::own_file(&path, part) else { continue };
            if is_first {
                change.start = Some(path);
            } else {
                change.items.push(SceneItemChange { item: text.clone(), change: SceneTrait::Model { path: Some(path) } });
            }
        }
    }

    /// Has the search know the packages that only the project has: its own, and those of libraries other than the app's.
    pub(super) fn search_project(&mut self) {
        let page = Arc::clone(&self.page);
        let of_others = |path: &String| package_of(path).is_some_and(|(place, _)| !place.starts_with(&format!("{APP_LIBRARY}/")));
        let paths: Vec<String> = page.paths().into_iter().filter(of_others).collect();
        let known: Vec<_> = paths.into_iter().filter_map(|path| page.digest(&path).map(|digest| (path, digest))).collect();
        if known == self.shelf.known {
            return;
        }
        let library = |path: &str| path.split('/').nth(1).unwrap_or_default().to_owned();
        let libraries: BTreeSet<String> = known.iter().map(|(path, _)| library(path)).collect();
        for gone in std::mem::take(&mut self.shelf.of_project).into_keys().filter(|name| !libraries.contains(name)) {
            self.shelf.search.remove(&gone);
        }
        let packages = page.paths().into_iter().filter(|path| package_of(path).is_some());
        let packages = packages.filter_map(|path| Some((path.strip_prefix("parts/")?.to_owned(), page.read(&path)?)));
        let packages: Files = packages.collect();
        for name in libraries {
            // What is wrong with a package that is left out here is said where it is checked.
            let (index, _) = store::index_of(&name, 0, packages.clone());
            self.shelf.search.put(&index);
            self.shelf.of_project.insert(name, index);
        }
        self.shelf.known = known;
    }
}

#[uniffi::export]
impl SceneHost {
    /// Gives the project the app's library, by the text of its index and the folder that its packages lie in. Called when the
    /// project opens. Without it a project can be opened, built, and lose parts, but not take any.
    pub fn set_library(&self, index: String, folder: String) -> Result<(), SceneFault> {
        let library = Library::of_app(&index, PathBuf::from(folder)).map_err(|reason| SceneFault::Unreadable { reason })?;
        let mut owner = self.owner();
        owner.shelf.search.put(&library.index);
        owner.shelf.library = Some(Arc::new(library));
        Ok(())
    }

    /// The parts that answer, best first, in the app's library and in the project itself.
    pub fn find_parts(&self, query: String, category: Option<String>, standard: Option<String>, limit: Option<u32>) -> Vec<PartsFound> {
        let mut owner = self.owner();
        owner.search_project();
        let held = Lock::of(&*owner.page).map(|lock| lock.lines).unwrap_or_default();
        let asked = Asked {
            query: &query,
            category: category.as_deref(),
            standard: standard.as_deref(),
            limit: limit.map(|limit| limit as usize),
        };
        let about = |library: &str, part: &str| -> Option<&Indexed> {
            let of_app = owner.shelf.library.as_ref().map(|library| &library.index).filter(|index| index.library == library);
            of_app.or_else(|| owner.shelf.of_project.get(library))?.parts.get(part)
        };
        let found = owner.shelf.search.find(&asked).into_iter().filter_map(|found| {
            let about = about(&found.library, &found.part)?;
            let part = format!("{}/{}", found.library, found.part);
            Some(PartsFound {
                is_held: held.iter().any(|line| line.name == part),
                part,
                name: about.name.clone(),
                summary: about.summary.clone(),
                category: about.category.clone(),
            })
        });
        found.collect()
    }

    /// Changes the parts of the project for the person, together with `with`, which can place what is added or take away what is
    /// dropped. All of it is one step of Undo.
    pub fn change_parts(&self, view: String, wish: PartsWish, with: SceneChange) -> Result<PartsAnswer, SceneFault> {
        self.owner().change_parts(&view, |owner, version| owner.plan_parts(version, &wish, with, owner.shelf.library.as_deref()))
    }

    /// What an agent has to propose for a wish, worked out from `version` with `with` laid over it. `None` when there is no such
    /// version, or when `with` could not be proposed.
    pub fn parts_change_at(&self, version: String, wish: PartsWish, with: SceneChange) -> Option<PartsPlanned> {
        let owner = self.owner();
        owner.plan_parts(&version, &wish, with, owner.shelf.library.as_deref()).map(PartsPlanned::of)
    }

    /// Everything that is wrong with the parts of a version, or of what is on the screen. The app asks when the project opens. A
    /// build asks by itself for what it reads.
    pub fn part_faults(&self, version: Option<String>) -> Vec<PartsFault> {
        let (page, title) = {
            let owner = self.owner();
            let page = version.map_or_else(|| Some(Arc::clone(&owner.page)), |version| owner.laid_over(&version, nothing()).map(Arc::new));
            (page, owner.title.clone())
        };
        page.map(|page| store::faults(&*page, &uses(&title, &page))).unwrap_or_default()
    }

    /// The parts on the screen that the library has a newer state of, each with those that go with it.
    pub fn part_updates(&self) -> Vec<Vec<String>> {
        let (page, library) = {
            let owner = self.owner();
            (Arc::clone(&owner.page), owner.shelf.library.clone())
        };
        updates(&page, library.as_deref())
    }

    /// What the person has to choose before an alternative can be taken in: groups of parts that both changed. `mine` is what is
    /// there and `theirs` the alternative's.
    pub fn part_questions(&self, view: String) -> Vec<PartsQuestion> {
        let owner = self.owner();
        let joined = view_of(&view).and_then(|source| owner.join_parts(source, &[]).ok());
        joined.unwrap_or_default().questions
    }

    /// Takes an alternative in for the person, with their choices about its parts.
    pub fn adopt_with(&self, view: String, regardless: bool, choices: Vec<PartsChoice>) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let Some(source) = view_of(&view) else { return Ok(SceneAnswer::Refused) };
        let who = owner.person();
        owner.take(who, source, regardless, &choices)
    }
}
