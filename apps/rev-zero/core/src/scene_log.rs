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
/// What a log begins with, whatever its version. The last byte says which.
const LOG: &[u8] = MAGIC.split_at(7).0;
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

/// Whether a whole record is somewhere behind the first byte. Half a record has none, so then more than that was lost.
fn holds_more(bytes: &[u8]) -> bool {
    (1..bytes.len()).any(|at| unframed(&bytes[at..]).is_some_and(|(inside, _)| !inside.is_empty()))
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

/// What the plain files of a project were written from.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Copied {
    /// The version that they were last written from in full, and what they held then. `None` when they never were.
    pub done: Option<(Version, Vec<(Register, Value)>)>,
    /// The versions that they were being written from since then, when that was not finished.
    pub begun: Vec<Version>,
}

/// What the disk had no room for when the project was opened. It is written before anything else is.
#[derive(Default)]
struct Owed {
    /// The end that the log could not be read past.
    cut: Vec<u8>,
    contents: Vec<Address>,
    frames: Vec<u8>,
    /// What the plain files hold.
    copied: Option<Copied>,
}

/// A project's scene. There is one for a project at a time, and it answers one ask after the other.
pub struct SceneLog {
    folder: PathBuf,
    /// `None` while the disk has no room to begin one.
    log: Option<File>,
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
    owed: Owed,
    /// Whether records that were answered for could not be read when the project was opened.
    lost: bool,
    /// The hand has lifted, and what it did could not be recorded yet.
    lifted: bool,
}

impl SceneLog {
    /// Opens the scene in a folder, or starts one there. What the person had under their hand when the app was stopped is
    /// taken up by [`SceneLog::sit_down`], which is asked for once.
    pub fn open(folder: PathBuf) -> Result<SceneLog, SceneError> {
        let path = folder.join("log");
        let bytes = match fs::read(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            read => read.map_err(SceneError::Unreadable)?,
        };
        let mut rest = match bytes.split_first_chunk::<8>() {
            // A later version of the app wrote it. Any other beginning than ours is damage, and the records say so themselves.
            Some((magic, rest)) if magic != MAGIC && magic.starts_with(LOG) && magic[7].is_ascii_digit() => {
                if unframed(rest).and_then(|(first, _)| read_all::<Entered>(first)).is_none() {
                    return Err(SceneError::Unknown);
                }
                // The records are ours, so it is the mark that is damaged.
                rest
            }
            Some((_, rest)) => rest,
            None => &bytes,
        };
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
        // Most often half a record that the app was stopped in. It is kept, in case it is more than that.
        let owed = Owed { cut: rest.to_vec(), ..Owed::default() };
        let (end, torn, lost) = ((bytes.len() - rest.len()) as u64, !rest.is_empty(), holds_more(rest));
        let texts = HashMap::new();
        let mut scene =
            SceneLog { folder, log: None, end, torn, events, state, views, actors, texts, owed, lost, lifted: false };
        // The project opens on a full disk as well. The next record tries all of this again before anything else.
        let _ = scene.mend();
        Ok(scene)
    }

    /// Takes up what the person was doing when the app was stopped: the view in front, and the draft as one change.
    /// `fresh` is the name of a step for it.
    pub fn sit_down(&mut self, fresh: Step) -> Result<(), SceneError> {
        let saved = fs::read(self.folder.join("sitting")).ok();
        let sitting = saved.as_deref().and_then(unframed).and_then(|(sitting, _)| read_all::<Sitting>(sitting));
        let Some(Sitting { front, draft, texts }) = sitting else { return Ok(()) };
        if find_view(&self.state.views, front).is_some() {
            self.state.front = front;
        }
        let was_there = draft.is_some();
        let Some(draft) = draft.filter(|draft| keeps_draft(&self.state, &self.events, draft)) else {
            if was_there {
                // Otherwise it would be judged again at the next start, when its registers can read as they did.
                self.save_sitting();
            }
            return Ok(());
        };
        let who = Who { actor: Actor::PERSON, request: draft.request, task: None };
        let view = draft.view;
        self.state.draft = Some(draft);
        self.texts.extend(texts.into_iter().map(|bytes| (address_of(&bytes), bytes)));
        // The project opens on a full disk as well. Then the change is written before the next record, and until it is the
        // draft stays on the disk as it was saved.
        let fresh = Fresh { draft: fresh, step: fresh, view: View::MAIN };
        self.answer(who, Ask::Lift { view }, Vec::new(), None, fresh, true).map(|_| ())
    }

    /// Whether the history had more in it than could be read. What the project's plain files have of it is not lost.
    pub fn has_lost(&self) -> bool {
        self.lost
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

    /// Whether the disk has the bytes that an address names.
    fn is_kept(&self, address: Address) -> bool {
        read_content(&self.folder, &HashMap::new(), address).is_some()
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

    /// What the plain files of the project were last written from, or `None` when that is not known.
    pub fn copied(&self) -> Option<Copied> {
        let saved = fs::read(self.folder.join("copy")).ok()?;
        let (done, begun) = read_all(unframed(&saved)?.0)?;
        Some(Copied { done, begun })
    }

    /// Say that the plain files are about to be written from a version.
    pub fn begin_copy(&mut self, version: Version) -> Result<(), SceneError> {
        let mut copied = self.copied().unwrap_or_default();
        if !copied.begun.contains(&version) {
            copied.begun.push(version);
        }
        self.set_copied(copied)
    }

    /// Say what the plain files hold now, and which version that is. One that was begun after it can still be under way.
    pub fn end_copy(&mut self, version: Version, held: Vec<(Register, Value)>) -> Result<(), SceneError> {
        let mut begun = self.copied().unwrap_or_default().begun;
        begun.drain(..begun.iter().position(|there| *there == version).map_or(begun.len(), |place| place + 1));
        self.set_copied(Copied { done: Some((version, held)), begun })
    }

    /// Says what the plain files hold, now or before the next record is written.
    pub fn owe_copied(&mut self, copied: Copied) {
        if self.set_copied(copied.clone()).is_err() {
            self.owed.copied = Some(copied);
        }
    }

    pub fn set_copied(&mut self, copied: Copied) -> Result<(), SceneError> {
        if !self.owed.frames.is_empty() {
            // It would name a version that the log does not have.
            self.write(Vec::new()).map_err(SceneError::NotRecorded)?;
        }
        self.owed.copied = None;
        self.put_copied(copied).map_err(SceneError::NotRecorded)
    }

    fn put_copied(&self, copied: Copied) -> std::io::Result<()> {
        put(&self.folder.join("copy"), &framed(&bytes_of(&(copied.done, copied.begun)))?, true)?;
        // The name has to be on disk before the files that it speaks of.
        File::open(&self.folder)?.sync_all()
    }

    /// Puts back a content that the scene names and does not have, or has damaged.
    pub fn mend_content(&self, bytes: &[u8]) {
        let address = address_of(bytes);
        if self.content(address).is_none() {
            // Without room for it the plain file has it still, and the next opening tries again.
            let _ = put(&self.content_path(address), bytes, true);
        }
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
        let is_lift = matches!(ask, Ask::Lift { .. });
        if let Some(draft) = self.state.draft.as_ref().filter(|_| self.lifted && !is_lift) {
            // No hand is on it any more. So nobody waits for it, and it is not in the way of the next one.
            let (view, who) = (draft.view, Who { actor: Actor::PERSON, request: draft.request, task: None });
            let done = self.answer(who, Ask::Lift { view }, Vec::new(), None, fresh, false);
            // An agent can be stopped on a full disk as well: the table of rights is not on it.
            if !matches!(ask, Ask::Allow(_) | Ask::End(_)) {
                done?;
            }
        }
        self.answer(who, ask, contents, name, fresh, false)
    }

    /// Takes in what the plain files hold. Without room on the disk it is recorded with the next ask, and until then the
    /// plain files have it.
    pub fn take_in(
        &mut self,
        who: Who,
        ask: Ask<Register, Value>,
        contents: Vec<Vec<u8>>,
        fresh: Fresh,
    ) -> Result<Reply, SceneError> {
        self.answer(who, ask, contents, None, fresh, true)
    }

    fn answer(
        &mut self,
        who: Who,
        ask: Ask<Register, Value>,
        contents: Vec<Vec<u8>>,
        name: Option<String>,
        fresh: Fresh,
        can_wait: bool,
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
        let there = |address: &Address| brought.contains_key(address) || self.is_kept(*address);
        if !lasting.iter().chain(&drafted).all(there) {
            // A value that names what nobody has.
            return Ok(Reply { answer: Answer::Refused(Refusal::Malformed), touched });
        }

        if !record.is_empty() {
            let name = name.filter(|_| record.started.is_some());
            let entered = Entered::Record { record, name };
            match self.keep(&lasting, &brought).and_then(|()| self.append(&entered)) {
                Err(_) if can_wait => {
                    self.owed.frames.extend(framed(&bytes_of(&entered)).map_err(SceneError::NotRecorded)?);
                    self.owed.contents.extend(lasting.iter().filter(|address| brought.contains_key(address)));
                }
                Ok(()) => {}
                Err(error) => {
                // Whatever records the draft comes when the hand has lifted, and the hand does not come back.
                let named = |draft: &Option<Draft<Register, Value>>| draft.as_ref().map(|draft| draft.request);
                self.lifted |= self.state.draft.is_some() && named(&state.draft) != named(&self.state.draft);
                    return Err(SceneError::NotRecorded(error));
                }
            }
            if let Entered::Record { record, name } = entered {
                if let Some((started, name)) = record.started.zip(name) {
                    self.views.insert(started.name, name);
                }
                for (address, event) in record.events {
                    self.events.insert(address, event);
                }
            }
        }
        brought.retain(|address, _| {
            self.owed.contents.contains(address) || drafted.contains(address) && !self.is_kept(*address)
        });
        self.texts = brought;
        let moved = state.front != self.state.front || state.draft != self.state.draft;
        self.state = state;
        self.lifted &= self.state.draft.is_some();
        // While a change waits for room the draft that it was may be all that the disk has of it.
        if moved && self.owed.frames.is_empty() {
            self.save_sitting();
        }
        Ok(Reply { answer, touched })
    }

    /// Writes the contents that a record names, before the record itself.
    fn keep(&self, named: &[Address], brought: &HashMap<Address, Vec<u8>>) -> std::io::Result<()> {
        let mut new = false;
        for address in named {
            // One that is there and damaged is written anew.
            if !self.is_kept(*address) {
                // A record never names what is nowhere.
                let bytes = brought.get(address).ok_or(std::io::ErrorKind::NotFound)?;
                put(&self.content_path(*address), bytes, true)?;
                new = true;
            }
        }
        // The names themselves have to be on disk as well.
        if new { File::open(self.folder.join("contents"))?.sync_all() } else { Ok(()) }
    }

    /// Makes the log what it is taken for: there, and with nothing behind its last whole record.
    fn mend(&mut self) -> std::io::Result<&mut File> {
        if self.log.is_none() {
            fs::create_dir_all(self.folder.join("contents"))?;
            let path = self.folder.join("log");
            if self.end == 0 && self.owed.cut.is_empty() {
                put(&path, MAGIC, true)?;
                self.end = MAGIC.len() as u64;
            }
            self.log = Some(File::options().write(true).open(&path)?);
        }
        if !self.owed.cut.is_empty() {
            // An end that was kept before is never written over.
            let free = (0..).map(|count| self.folder.join(format!("cut-{}-{count}", self.end)));
            let free = free.into_iter().find(|path| !path.exists());
            put(&free.ok_or(std::io::ErrorKind::AlreadyExists)?, &self.owed.cut, true)?;
            self.owed.cut = Vec::new();
        }
        let log = self.log.as_mut().ok_or(std::io::ErrorKind::NotFound)?;
        if self.torn {
            log.set_len(self.end)?;
            if self.end == 0 {
                // Not even its beginning was whole.
                log.seek(SeekFrom::Start(0))?;
                log.write_all(MAGIC)?;
            }
            log.sync_all()?;
            self.end = self.end.max(MAGIC.len() as u64);
            self.torn = false;
        }
        Ok(log)
    }

    fn append(&mut self, entered: &Entered) -> std::io::Result<()> {
        self.write(framed(&bytes_of(entered))?)
    }

    /// Writes what is owed and then this.
    fn write(&mut self, frame: Vec<u8>) -> std::io::Result<()> {
        // Nothing ever follows half a record.
        self.mend()?;
        if let Some(copied) = self.owed.copied.clone().filter(|_| !frame.is_empty()) {
            // The list goes between what it speaks of and what comes after it.
            if !self.owed.frames.is_empty() {
                self.write(Vec::new())?;
            }
            self.put_copied(copied)?;
            self.owed.copied = None;
        }
        self.keep(&self.owed.contents, &self.texts)?;
        // What was owed and this are one piece of writing, so there is no telling them apart when it fails.
        let frames = [&self.owed.frames[..], &frame].concat();
        let end = self.end;
        self.torn = true;
        let written = self.log.as_mut().ok_or(std::io::ErrorKind::NotFound.into()).and_then(|log| {
            log.seek(SeekFrom::Start(end))?;
            log.write_all(&frames)?;
            log.sync_data()
        });
        if written.is_ok() {
            self.end += frames.len() as u64;
            self.torn = false;
            let owed = std::mem::take(&mut self.owed);
            self.owed.copied = owed.copied;
            if !owed.frames.is_empty() {
                self.save_sitting();
            }
        } else {
            // When this fails too, the next record tries it again before anything else.
            let _ = self.mend();
        }
        written
    }

    /// Saved while a finger moves, so it does not wait for the disk. When it cannot be written, an app that is stopped
    /// in the middle of a drag loses that drag, and nothing else. An older one goes then, or a later start would take up a
    /// draft that was recorded or given up long ago.
    fn save_sitting(&self) {
        let (front, draft) = (self.state.front, self.state.draft.clone());
        let sitting = Sitting { front, draft, texts: self.texts.values().cloned().collect() };
        let path = self.folder.join("sitting");
        if framed(&bytes_of(&sitting)).and_then(|frame| put(&path, &frame, false)).is_err() {
            let _ = fs::remove_file(path);
        }
    }
}
