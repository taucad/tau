//! A scene on disk, and the one owner of its state.
//!
//! The log is the truth: every record that a step made, in the order they were made, each with its length and a digest.
//! The names that people read, of the views and of the agents, stand beside them in the log. No rule looks at a name.
//! A file's text is kept by its own address and written before the record that names it. Opening a project works the
//! scene out from the whole log, so nothing on disk can disagree with it. A second file, the sitting, holds what is not
//! history: the view in front and what the person's hand is on. It may be lost.
//!
//! All that is decided is decided by [`step`], and all that is read back is admitted by [`take`]. This file only keeps
//! their events and moves bytes.
//!
//! The events stay in memory, a few hundred bytes for each change, and their files on disk. A project with a hundred
//! thousand changes would take some tens of megabytes: read the older ones from the log when one comes near that.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sha2::{Digest, Sha256};

use crate::protocol::scene::*;

type SceneState = State<Register, Value>;
type SceneEvent = Event<Register, Value>;
type SceneRecord = Record<Register, Value>;

const MAGIC: &[u8; 8] = b"rev0log1";
/// In front of every record: its length and its digest.
const HEADER: usize = 4 + 32;

#[derive(Debug, thiserror::Error)]
pub enum SceneError {
    /// Nothing of the ask was kept, and the scene is as it was.
    #[error("The change could not be saved: {0}")]
    NotRecorded(std::io::Error),
    #[error("The scene could not be read: {0}")]
    Unreadable(std::io::Error),
    /// The log is whole, but this build cannot take it in. It is left as it is.
    #[error("The scene was made by another version of the app")]
    Unknown,
}

/// The address of some content or of an event's bytes.
pub fn address_of(bytes: &[u8]) -> Address {
    let digest: [u8; 32] = Sha256::digest(bytes).into();
    let [mut front, mut back] = [0; 2];
    for (at, byte) in digest.into_iter().enumerate() {
        let half: &mut u128 = if at < 16 { &mut front } else { &mut back };
        *half = *half << 8 | u128::from(byte);
    }
    Address(front, back)
}

fn bytes_of(thing: &impl Bytes) -> Vec<u8> {
    let mut bytes = Vec::new();
    thing.write(&mut |byte| bytes.push(byte));
    bytes
}

/// Reads a thing that takes up all of the bytes.
fn read_all<T: Bytes>(bytes: &[u8]) -> Option<T> {
    let mut rest = bytes.iter().copied();
    T::read(&mut rest).filter(|_| rest.next().is_none())
}

fn event_address(event: &SceneEvent) -> Address {
    address_of(&bytes_of(event))
}

/// The length and digest that go in front of some bytes, and the bytes.
fn framed(bytes: &[u8]) -> std::io::Result<Vec<u8>> {
    let length = u32::try_from(bytes.len()).map_err(|_| std::io::ErrorKind::FileTooLarge)?;
    let mut frame = Vec::with_capacity(HEADER + bytes.len());
    frame.extend_from_slice(&length.to_be_bytes());
    frame.extend_from_slice(&Sha256::digest(bytes));
    frame.extend_from_slice(bytes);
    Ok(frame)
}

/// The bytes of the first frame, and what is behind it. `None` when it was cut short or is damaged.
fn unframed(bytes: &[u8]) -> Option<(&[u8], &[u8])> {
    let (length, rest) = bytes.split_first_chunk::<4>()?;
    let (digest, rest) = rest.split_first_chunk::<32>()?;
    let (inside, rest) = rest.split_at_checked(usize::try_from(u32::from_be_bytes(*length)).ok()?)?;
    (Sha256::digest(inside)[..] == digest[..]).then_some((inside, rest))
}

/// Writes a file beside its place and renames it into it, so it is there whole or not at all.
fn put(path: &Path, bytes: &[u8], lasting: bool) -> std::io::Result<()> {
    let unfinished = path.with_extension("part");
    let written = File::create(&unfinished).and_then(|mut file| {
        file.write_all(bytes)?;
        if lasting { file.sync_all() } else { Ok(()) }
    });
    written.and_then(|()| fs::rename(&unfinished, path)).inspect_err(|_| {
        let _ = fs::remove_file(&unfinished);
    })
}

/// One line of the log.
enum Entered {
    /// What a step made. When it started a view, with the name that people know it by.
    Record { record: SceneRecord, name: Option<String> },
    /// An agent began to work.
    Admitted { actor: Actor, name: String },
}

impl Bytes for Entered {
    fn write(&self, out: &mut impl FnMut(u8)) {
        match self {
            Entered::Record { record, name } => {
                out(0);
                record.write(out);
                name.write(out);
            }
            Entered::Admitted { actor, name } => {
                out(1);
                actor.write(out);
                name.write(out);
            }
        }
    }

    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Entered> {
        Some(match u8::read(bytes)? {
            0 => Entered::Record { record: Bytes::read(bytes)?, name: Bytes::read(bytes)? },
            1 => Entered::Admitted { actor: Bytes::read(bytes)?, name: Bytes::read(bytes)? },
            _ => return None,
        })
    }
}

/// The files and pictures that a value names.
fn contents_of(value: Option<&Value>) -> Option<Address> {
    match value {
        Some(Value::Content(address)) => Some(*address),
        Some(Value::Finish(finish)) => finish.picture.map(|picture| picture.content),
        _ => None,
    }
}

fn content_path(folder: &Path, address: Address) -> PathBuf {
    folder.join("contents").join(format!("{:032x}{:032x}", address.0, address.1))
}

fn read_content(folder: &Path, texts: &HashMap<Address, Vec<u8>>, address: Address) -> Option<Vec<u8>> {
    let held = texts.get(&address).cloned();
    held.or_else(|| fs::read(content_path(folder, address)).ok().filter(|bytes| address_of(bytes) == address))
}

/// The contents of a scene as they were at one moment. A recorded one is never changed or removed, so it needs no lock.
#[derive(Clone)]
pub struct Contents {
    folder: PathBuf,
    texts: Arc<HashMap<Address, Vec<u8>>>,
}

impl Contents {
    /// The bytes that an address names. `None` when they are not held, or are not what was written.
    pub fn read(&self, address: Address) -> Option<Vec<u8>> {
        read_content(&self.folder, &self.texts, address)
    }

    /// These, with others that are held nowhere else.
    pub fn with(&self, brought: Vec<Vec<u8>>) -> Contents {
        let mut texts = HashMap::clone(&self.texts);
        texts.extend(brought.into_iter().map(|bytes| (address_of(&bytes), bytes)));
        Contents { folder: self.folder.clone(), texts: Arc::new(texts) }
    }
}

/// The events of a project, with an index of who wrote and who marked what.
#[derive(Default)]
struct Events {
    held: HashMap<Address, SceneEvent>,
    writers: HashMap<Register, Vec<(Place, Address)>>,
    marks: HashMap<Address, Vec<(Place, u32)>>,
    /// For each view with an event of its own, the version that its first event follows.
    starts: HashMap<View, Version>,
}

impl Events {
    fn place(&self, event: Address) -> Option<Place> {
        self.held.get(&event).map(|event| (event.view, event.depth))
    }

    fn start(&self, view: View) -> Option<Place> {
        self.starts.get(&view).copied().flatten().and_then(|event| self.place(event))
    }

    fn insert(&mut self, address: Address, event: SceneEvent) {
        let place = (event.view, event.depth);
        self.starts.entry(event.view).or_insert(event.follows);
        match &event.body {
            Body::Change { writes, .. } => {
                for (register, _) in writes {
                    self.writers.entry(register.clone()).or_default().push((place, address));
                }
            }
            Body::Mark(marks) => {
                for (change, times) in marks {
                    self.marks.entry(*change).or_default().push((place, *times));
                }
            }
        }
        self.held.insert(address, event);
    }
}

impl Past<Register, Value> for Events {
    fn head(&self, event: Address) -> Head {
        // Every address that the rules ask for came from an event that is held: `take` lets no other in.
        self.held.get(&event).map_or(
            Head {
                follows: None,
                depth: 0,
                view: View::MAIN,
                origin: Origin { actor: Actor::PERSON, request: Request(0), task: None, step: Step(0) },
                change: false,
            },
            Event::head,
        )
    }

    fn written(&self, event: Address, place: usize) -> Option<Register> {
        match &self.held.get(&event)?.body {
            Body::Change { writes, .. } => writes.get(place).map(|(register, _)| register.clone()),
            Body::Mark(_) => None,
        }
    }

    fn given(&self, event: Address, register: &Register) -> Option<Value> {
        match &self.held.get(&event)?.body {
            Body::Change { writes, .. } => writes.iter().find(|(written, _)| written == register)?.1.clone(),
            Body::Mark(_) => None,
        }
    }

    fn behind(&self, event: Address, place: usize) -> Option<Register> {
        match &self.held.get(&event)?.body {
            Body::Change { reads, .. } => reads.get(place).cloned(),
            Body::Mark(_) => None,
        }
    }

    fn marked(&self, event: Address, place: usize) -> Option<(Address, u32)> {
        match &self.held.get(&event)?.body {
            Body::Change { .. } => None,
            Body::Mark(marks) => marks.get(place).copied(),
        }
    }

    fn writer(&self, at: Version, register: &Register) -> Version {
        newest_in(self.place(at?)?, self.writers.get(register)?, |view| self.start(view))
    }

    fn undone(&self, at: Version, change: Address) -> u32 {
        let place = at.and_then(|event| self.place(event));
        let found = place.zip(self.marks.get(&change));
        found.and_then(|(place, marks)| newest_in(place, marks, |view| self.start(view))).unwrap_or(0)
    }
}

/// What the person has in front of them and under their hand. The texts are those of the draft that no record names yet.
struct Sitting {
    front: View,
    draft: Option<Draft<Register, Value>>,
    texts: Vec<Vec<u8>>,
}

impl Bytes for Sitting {
    fn write(&self, out: &mut impl FnMut(u8)) {
        out(FORMAT);
        self.front.write(out);
        self.draft.as_ref().map(|d| ((d.view, (d.base, d.request)), (d.before.clone(), d.now.clone()))).write(out);
        self.texts.write(out);
    }

    fn read(bytes: &mut impl Iterator<Item = u8>) -> Option<Sitting> {
        if u8::read(bytes)? != FORMAT {
            return None;
        }
        let front = Bytes::read(bytes)?;
        type Parts = ((View, (Version, Request)), (List<Entry<Register, Value>>, List<Entry<Register, Value>>));
        let draft: Option<Parts> = Bytes::read(bytes)?;
        let draft = draft.map(|((view, (base, request)), (before, now))| Draft { view, base, request, before, now });
        Some(Sitting { front, draft, texts: Bytes::read(bytes)? })
    }
}

/// What came of an ask.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reply {
    pub answer: Answer<Register>,
    /// The registers touched in the view between the version the ask named and this ask.
    pub touched: Vec<Register>,
}

/// A project's scene. There is one for a project at a time, and it answers one ask after the other.
pub struct SceneLog {
    folder: PathBuf,
    log: File,
    /// Where the last whole record ends.
    end: u64,
    /// Whether something may be behind `end`, because a record could not be written.
    torn: bool,
    events: Events,
    state: SceneState,
    /// The names of the views and agents, for people to read. The main view and the person have none.
    views: HashMap<View, String>,
    actors: HashMap<Actor, String>,
    /// Contents that the draft names and no record does, by their addresses.
    texts: HashMap<Address, Vec<u8>>,
}

impl SceneLog {
    /// Opens the scene in a folder, or starts one there. `fresh` is the name of a step, for a draft that the app left
    /// behind when it was stopped.
    pub fn open(folder: PathBuf, fresh: Step) -> Result<SceneLog, SceneError> {
        fs::create_dir_all(folder.join("contents")).map_err(SceneError::Unreadable)?;
        let path = folder.join("log");
        if !path.try_exists().map_err(SceneError::Unreadable)? {
            put(&path, MAGIC, true).map_err(SceneError::NotRecorded)?;
        }
        let bytes = fs::read(&path).map_err(SceneError::Unreadable)?;
        let Some((MAGIC, mut rest)) = bytes.split_first_chunk::<8>() else { return Err(SceneError::Unknown) };
        let (mut events, mut state) = (Events::default(), SceneState::default());
        let (mut views, mut actors) = (HashMap::new(), HashMap::new());
        while let Some((entered, behind)) = unframed(rest) {
            rest = behind;
            let (record, name) = match read_all(entered).ok_or(SceneError::Unknown)? {
                Entered::Record { record, name } => (record, name),
                Entered::Admitted { actor, name } => {
                    actors.insert(actor, name);
                    continue;
                }
            };
            for (address, event) in &record.events {
                if *address != event_address(event) || events.held.contains_key(address) {
                    return Err(SceneError::Unknown);
                }
                events.insert(*address, event.clone());
            }
            state = take(&state, &events, &record).ok_or(SceneError::Unknown)?;
            if let Some((started, name)) = record.started.zip(name) {
                views.insert(started.name, name);
            }
        }
        let end = (bytes.len() - rest.len()) as u64;
        if !rest.is_empty() {
            // Most often half a record that the app was stopped in. It is kept, in case it is more than that.
            put(&folder.join(format!("cut-{end}")), rest, true).map_err(SceneError::NotRecorded)?;
        }
        let log = File::options().write(true).open(&path).map_err(SceneError::Unreadable)?;
        let torn = !rest.is_empty();
        let mut scene = SceneLog { folder, log, end, torn, events, state, views, actors, texts: HashMap::new() };
        scene.mend().map_err(SceneError::NotRecorded)?;
        scene.sit_down(fresh)?;
        Ok(scene)
    }

    /// Takes up what the person was doing when the app was stopped: the view in front, and the draft as one change.
    fn sit_down(&mut self, fresh: Step) -> Result<(), SceneError> {
        let saved = fs::read(self.folder.join("sitting")).ok();
        let sitting = saved.as_deref().and_then(unframed).and_then(|(sitting, _)| read_all::<Sitting>(sitting));
        let Some(Sitting { front, draft, texts }) = sitting else { return Ok(()) };
        if find_view(&self.state.views, front).is_some() {
            self.state.front = front;
        }
        let Some(draft) = draft.filter(|draft| keeps_draft(&self.state, &self.events, draft)) else { return Ok(()) };
        let who = Who { actor: Actor::PERSON, request: draft.request, task: None };
        let view = draft.view;
        self.state.draft = Some(draft);
        self.texts = texts.into_iter().map(|bytes| (address_of(&bytes), bytes)).collect();
        match self.ask(who, Ask::Lift { view }, Vec::new(), None, Fresh { draft: fresh, step: fresh, view: View::MAIN }) {
            // The project opens on a full disk as well. The draft stays, and whatever the person does next records it.
            Err(SceneError::NotRecorded(_)) => Ok(()),
            done => done.map(|_| ()),
        }
    }

    pub fn state(&self) -> &SceneState {
        &self.state
    }

    /// What a register of a view reads as, the person's hand left out.
    pub fn read(&self, view: View, register: &Register) -> Option<Value> {
        let shown = find_view(&self.state.views, view)?;
        value_of(&self.events, winning(&shown.winners, register), register)
    }

    /// What a register read as in any version.
    pub fn read_at(&self, version: Version, register: &Register) -> Option<Value> {
        read(&self.events, version, register)
    }

    /// The registers that are set in a version, in their own order, which is the same on every way to one scene.
    pub fn set_in(&self, version: Version) -> Vec<Register> {
        let registers = touched_since(&self.events, version, None).unwrap_or_default();
        let mut set: Vec<Register> =
            registers.into_iter().filter(|register| self.read_at(version, register).is_some()).collect();
        set.sort_unstable();
        set
    }

    pub fn event(&self, event: Address) -> Option<&SceneEvent> {
        self.events.held.get(&event)
    }

    /// The name that people know a view by. The main view has none.
    pub fn view_name(&self, view: View) -> Option<&str> {
        self.views.get(&view).map(String::as_str)
    }

    /// The name that people know an agent by. The person has none.
    pub fn actor_name(&self, actor: Actor) -> Option<&str> {
        self.actors.get(&actor).map(String::as_str)
    }

    /// Keeps the name of an agent that begins to work, for as long as the history says what it did.
    pub fn admit(&mut self, actor: Actor, name: String) -> Result<(), SceneError> {
        self.append(&Entered::Admitted { actor, name: name.clone() }).map_err(SceneError::NotRecorded)?;
        self.actors.insert(actor, name);
        Ok(())
    }

    /// The rows of a view's history, the newest first, each with the registers it wrote. The change that opened the
    /// project is the last one.
    pub fn rows(&self, view: View) -> Vec<(Run, Vec<Register>)> {
        let newest = find_view(&self.state.views, view).and_then(|shown| shown.newest);
        let mut rows = Vec::new();
        let mut below = newest;
        while let Some(run) = run_below(&self.events, newest, below) {
            below = run.before;
            let written = written_by(&self.events, &run.changes);
            rows.push((run, written));
        }
        rows
    }

    /// Whether a version is one that the view has passed through, or the past that it started from.
    pub fn has(&self, view: View, version: Address) -> bool {
        let newest = find_view(&self.state.views, view).and_then(|shown| shown.newest);
        touched_since(&self.events, newest, Some(version)).is_some()
    }

    /// The bytes that an address names. `None` when they are not held, or are not what was written.
    pub fn content(&self, address: Address) -> Option<Vec<u8>> {
        read_content(&self.folder, &self.texts, address)
    }

    /// The contents that can be named now, to read from while the scene goes on.
    pub fn contents(&self) -> Contents {
        Contents { folder: self.folder.clone(), texts: Arc::new(self.texts.clone()) }
    }

    fn content_path(&self, address: Address) -> PathBuf {
        content_path(&self.folder, address)
    }

    /// Whether a press of Undo in a view, or one of Redo, has something to do.
    pub fn can_undo(&self, view: View) -> bool {
        // A hand that moved something is recorded first, and then taken back.
        let drafted = self.state.draft.as_ref().is_some_and(|draft| draft.view == view && !drafted(draft).is_empty());
        drafted || find_view(&self.state.views, view).is_some_and(|shown| !undo_plan(&self.events, shown.newest).is_empty())
    }

    pub fn can_redo(&self, view: View) -> bool {
        find_view(&self.state.views, view).is_some_and(|shown| !redo_plan(&self.events, shown.newest).is_empty())
    }

    /// What the plain files of the project held when they were last written from the scene, with the version that they
    /// were written from, or `None` when that is not known or was not finished.
    pub fn copied(&self) -> Option<(Version, Vec<(Register, Value)>)> {
        let saved = fs::read(self.folder.join("copy")).ok()?;
        read_all(unframed(&saved)?.0)
    }

    /// Say that the plain files are about to be written, with `None`, or that they now hold this.
    pub fn set_copied(&self, copied: Option<&(Version, Vec<(Register, Value)>)>) -> Result<(), SceneError> {
        let path = self.folder.join("copy");
        let done = match copied {
            Some(copied) => framed(&bytes_of(copied)).and_then(|frame| put(&path, &frame, true)),
            None => match fs::remove_file(&path) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
                _ => File::open(&self.folder).and_then(|folder| folder.sync_all()),
            },
        };
        done.map_err(SceneError::NotRecorded)
    }

    /// Answers one ask. `contents` are the files and pictures that its values name and the scene may not have yet, and
    /// `name` is what people are to call the view that it starts.
    ///
    /// The answer is given when what it says is on disk. After an error the scene is as it was before the ask.
    pub fn ask(
        &mut self,
        who: Who,
        ask: Ask<Register, Value>,
        contents: Vec<Vec<u8>>,
        name: Option<String>,
        fresh: Fresh,
    ) -> Result<Reply, SceneError> {
        let sound = match &ask {
            Ask::Propose { writes, .. } => writes.iter().all(|(register, value)| register.takes(value.as_ref())),
            Ask::Hold { registers, .. } => registers.iter().all(|register| register.takes(None)),
            Ask::Move { register, value, .. } => register.takes(value.as_ref()),
            _ => true,
        };
        if !sound {
            return Ok(Reply { answer: Answer::Refused(Refusal::Malformed), touched: Vec::new() });
        }
        let Outcome { state, answer, touched, record } =
            step(&self.state, who, ask, fresh, &self.events, &event_address);

        let mut brought = self.texts.clone();
        brought.extend(contents.into_iter().map(|bytes| (address_of(&bytes), bytes)));
        let mut lasting = Vec::new();
        for (_, event) in &record.events {
            if let Body::Change { writes, .. } = &event.body {
                lasting.extend(writes.iter().filter_map(|(_, value)| contents_of(value.as_ref())));
            }
        }
        let drafted = state.draft.iter().flat_map(|draft| &draft.now);
        let drafted: Vec<Address> = drafted.filter_map(|(_, value)| contents_of(value.as_ref())).collect();
        let there = |address: &Address| brought.contains_key(address) || self.content_path(*address).exists();
        if !lasting.iter().chain(&drafted).all(there) {
            // A value that names what nobody has.
            return Ok(Reply { answer: Answer::Refused(Refusal::Malformed), touched });
        }

        if !record.is_empty() {
            let name = name.filter(|_| record.started.is_some());
            let entered = Entered::Record { record, name };
            self.keep(&lasting, &brought).and_then(|()| self.append(&entered)).map_err(SceneError::NotRecorded)?;
            if let Entered::Record { record, name } = entered {
                if let Some((started, name)) = record.started.zip(name) {
                    self.views.insert(started.name, name);
                }
                for (address, event) in record.events {
                    self.events.insert(address, event);
                }
            }
        }
        brought.retain(|address, _| drafted.contains(address) && !self.content_path(*address).exists());
        self.texts = brought;
        let moved = state.front != self.state.front || state.draft != self.state.draft;
        self.state = state;
        if moved {
            self.save_sitting();
        }
        Ok(Reply { answer, touched })
    }

    /// Writes the contents that a record names, before the record itself.
    fn keep(&self, named: &[Address], brought: &HashMap<Address, Vec<u8>>) -> std::io::Result<()> {
        let mut new = false;
        for address in named {
            let path = self.content_path(*address);
            if let Some(bytes) = brought.get(address).filter(|_| !path.exists()) {
                put(&path, bytes, true)?;
                new = true;
            }
        }
        // The names themselves have to be on disk as well.
        if new { File::open(self.folder.join("contents"))?.sync_all() } else { Ok(()) }
    }

    /// Cuts the log back to its last whole record.
    fn mend(&mut self) -> std::io::Result<()> {
        if self.torn {
            self.log.set_len(self.end)?;
            self.log.sync_all()?;
            self.torn = false;
        }
        Ok(())
    }

    fn append(&mut self, entered: &Entered) -> std::io::Result<()> {
        let frame = framed(&bytes_of(entered))?;
        // Nothing ever follows half a record.
        self.mend()?;
        self.torn = true;
        let written = self
            .log
            .seek(SeekFrom::Start(self.end))
            .and_then(|_| self.log.write_all(&frame))
            .and_then(|()| self.log.sync_data());
        if written.is_ok() {
            self.end += frame.len() as u64;
            self.torn = false;
        } else {
            // When this fails too, the next record tries it again before anything else.
            let _ = self.mend();
        }
        written
    }

    /// Saved while a finger moves, so it does not wait for the disk. When it cannot be written, an app that is stopped
    /// in the middle of a drag loses that drag, and nothing else.
    fn save_sitting(&self) {
        let (front, draft) = (self.state.front, self.state.draft.clone());
        let sitting = Sitting { front, draft, texts: self.texts.values().cloned().collect() };
        let _ = framed(&bytes_of(&sitting)).and_then(|frame| put(&self.folder.join("sitting"), &frame, false));
    }
}
