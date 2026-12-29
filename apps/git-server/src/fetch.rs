//! Answers a fetch or clone: `git-upload-pack` over HTTP, where every request says all there is to know.
//!
//! What the client lacks is found by walking commits from both ends, and sent by copying the compressed bytes of the
//! stored packs. A client that wants everything gets the packs as they are.

use crate::graph::{self, Depth};
use crate::repack;
use crate::repository::Snapshot;
use crate::wire::{Bands, FLUSH, Line, Lines, line, trim};
use bytes::{Bytes, BytesMut};
use std::collections::HashSet;
use tau_git_engine::history::{self, Needed, Shallow};
use tau_git_engine::object::Link;
use tau_git_engine::pack::{self, Choice};
use tau_git_engine::{Error, ObjectId, Objects, Result};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Acks {
    /// Only the first one.
    One,
    Each,
    Detailed,
}

/// What a client asks for.
struct Request<'a> {
    wants: Vec<ObjectId>,
    ends_now: HashSet<ObjectId>,
    depth: Depth,
    acks: Acks,
    bands: Bands,
    no_done: bool,
    thin: bool,
    include_tags: bool,
    /// The branches it asks for by name, with what they are at. Nothing for one that is not there.
    named: Vec<(String, Option<ObjectId>)>,
    /// Whether the client's history ends at a commit that is not here.
    ends_elsewhere: bool,
    /// After the wants: what the client has.
    rest: Lines<'a>,
}

/// An answer: what is said first, and then the pack, if this is the time for it.
pub struct Answer {
    /// Whether an older manifest is as good for this answer as the newest: it sends what the client names, and versions do
    /// not change. Not if it refuses, or depends on where a branch is now.
    pub is_lasting: bool,
    pub head: Bytes,
    pub pack: Option<Sending>,
}

pub struct Sending {
    bands: Bands,
    what: What,
}

enum What {
    /// Every object of every listed pack.
    All,
    Only {
        needed: Vec<Needed>,
        /// What the client has for sure and deltas may refer to.
        bases: HashSet<ObjectId>,
    },
}

/// Ends the conversation with a message that Git shows.
fn refuse(message: &str) -> Answer {
    let mut head = BytesMut::new();
    line(&mut head, format!("ERR {message}").as_bytes());
    Answer { is_lasting: false, head: head.freeze(), pack: None }
}

/// Finds out what to say to one request. Reads history, so it is not for a thread that serves others.
pub fn answer(repository: &Snapshot, body: &[u8]) -> Result<Answer> {
    let request = match parse(repository, body)? {
        Ok(Some(request)) => request,
        Ok(None) => return Ok(Answer { is_lasting: true, head: Bytes::new(), pack: None }),
        Err(message) => return Ok(refuse(&message)),
    };
    if let Some(stranger) = first_stranger(repository, &request.wants)? {
        return Ok(refuse(&format!("upload-pack: not our ref {stranger}")));
    }
    let is_lasting = request.named.is_empty() && request.depth.not.is_empty() && !request.ends_elsewhere;
    let mut head = BytesMut::new();
    for (name, id) in request.named.iter().filter_map(|(name, id)| Some((name, (*id)?))) {
        line(&mut head, format!("{id} {name}\n").as_bytes());
    }
    if request.wants.is_empty() {
        // No branch that it asks for is there.
        head.extend_from_slice(FLUSH);
        return Ok(Answer { is_lasting, head: head.freeze(), pack: None });
    }
    let mut shallow = Shallow { new: request.ends_now.clone(), old: request.ends_now.clone() };
    if request.depth.is_set() {
        let found = match graph::boundary(repository, &request.wants, &request.ends_now, &request.depth) {
            Err(Error::Malformed(message)) if message.starts_with("no commits") => return Ok(refuse(message)),
            found => found?,
        };
        for id in &found.ends {
            line(&mut head, format!("shallow {id}").as_bytes());
        }
        for id in &found.no_longer {
            line(&mut head, format!("unshallow {id}").as_bytes());
            shallow.new.remove(id);
        }
        head.extend_from_slice(FLUSH);
        shallow.new.extend(found.ends);
        if request.rest.rest.is_empty() {
            // The client wants to know its new ends before it goes on.
            return Ok(Answer { is_lasting, head: head.freeze(), pack: None });
        }
    }
    let Some(haves) = negotiate(repository, &request, &mut head)? else {
        return Ok(Answer { is_lasting, head: head.freeze(), pack: None });
    };
    if !request.named.is_empty() && !request.depth.is_set() && request.wants.iter().all(|want| haves.contains(want)) {
        // It could not know that it has them all.
        head.extend_from_slice(FLUSH);
        return Ok(Answer { is_lasting, head: head.freeze(), pack: None });
    }
    let what = select(repository, &request, &haves, &shallow)?;
    Ok(Answer { is_lasting, head: head.freeze(), pack: Some(Sending { bands: request.bands, what }) })
}

type Parsed<'a> = std::result::Result<Option<Request<'a>>, String>;

fn parse<'a>(repository: &Snapshot, body: &'a [u8]) -> Result<Parsed<'a>> {
    let mut lines = Lines { rest: body };
    let mut request: Option<Request<'a>> = None;
    let mut ends_now = HashSet::new();
    let mut ends_elsewhere = false;
    let mut depth = Depth::default();
    let mut asked = HashSet::new();
    for next in lines.by_ref() {
        let text = match next {
            Ok(Line::Flush) => break,
            Ok(Line::Text(text)) => String::from_utf8_lossy(trim(text)),
            Err(message) => return Ok(Err(message.into())),
        };
        let (word, value) = text.split_once(' ').unwrap_or((&text, ""));
        let number = || value.parse::<i64>().ok().filter(|number| *number > 0);
        let is_understood = match word {
            "want" | "want-ref" => {
                let (id, words) = value.split_once(' ').unwrap_or((value, ""));
                // A branch by its name, which saves the client the question where it is. Not Git's: its second protocol
                // has this line too, and says the same with it.
                let refs = repository.manifest().map(|manifest| &manifest.refs);
                let is_named = word == "want-ref" && id.starts_with("refs/heads/");
                let name = id;
                let id = match is_named {
                    true => refs.and_then(|refs| refs.get(name)).map(|held| held.oid),
                    false => ObjectId::from_hex(id.as_bytes()),
                };
                if id.is_none() && !is_named {
                    return Ok(Err(format!("upload-pack: protocol error, expected to get object ID, not '{text}'")));
                }
                let request = request.get_or_insert_with(|| {
                    let words: Vec<&str> = words.split(' ').collect();
                    depth.is_relative = words.contains(&"deepen-relative");
                    Request {
                        wants: Vec::new(),
                        ends_now: HashSet::new(),
                        ends_elsewhere: false,
                        depth: Depth::default(),
                        acks: if words.contains(&"multi_ack_detailed") {
                            Acks::Detailed
                        } else if words.contains(&"multi_ack") {
                            Acks::Each
                        } else {
                            Acks::One
                        },
                        bands: Bands::asked(&words),
                        no_done: words.contains(&"no-done"),
                        thin: words.contains(&"thin-pack"),
                        include_tags: words.contains(&"include-tag"),
                        named: Vec::new(),
                        rest: Lines { rest: &[] },
                    }
                });
                if is_named {
                    request.named.push((name.to_owned(), id));
                }
                request.wants.extend(id.filter(|id| asked.insert(*id)));
                true
            }
            "shallow" => match ObjectId::from_hex(value.as_bytes()) {
                Some(id) => {
                    // One that this side does not know changes nothing here.
                    if repository.has(&Link { kind: tau_git_engine::Kind::Commit, id })? {
                        ends_now.insert(id);
                    } else {
                        ends_elsewhere = true;
                    }
                    true
                }
                None => false,
            },
            "deepen" => {
                depth.commits = number().and_then(|number| u32::try_from(number).ok());
                depth.commits.is_some()
            }
            "deepen-since" => {
                depth.since = number();
                depth.since.is_some()
            }
            "deepen-not" => {
                let refs = repository.manifest().map(|manifest| &manifest.refs);
                let names = ["", "refs/", "refs/tags/", "refs/heads/"].map(|before| format!("{before}{value}"));
                match names.iter().find_map(|name| refs?.get(name)) {
                    Some(found) => depth.not.push(found.oid),
                    None => return Ok(Err(format!("upload-pack: ambiguous deepen-not: {value}"))),
                }
                true
            }
            // Partial clones are not advertised.
            _ => false,
        };
        if !is_understood {
            return Ok(Err(format!("upload-pack: protocol error, unexpected line '{text}'")));
        }
    }
    if depth.commits.is_some() && (depth.since.is_some() || !depth.not.is_empty()) {
        return Ok(Err("upload-pack: deepen and deepen-since (or deepen-not) cannot be used together".into()));
    }
    Ok(Ok(request.map(|request| Request { ends_now, ends_elsewhere, depth, rest: lines, ..request })))
}

/// The first wanted object that no branch leads to. What a branch once had and has no more stays private.
fn first_stranger(repository: &Snapshot, wants: &[ObjectId]) -> Result<Option<ObjectId>> {
    let Some(manifest) = repository.manifest() else { return Ok(wants.first().copied()) };
    let tips: HashSet<ObjectId> =
        manifest.refs.values().flat_map(|held| [Some(held.oid), held.peeled]).flatten().collect();
    for want in wants.iter().filter(|want| !tips.contains(want)) {
        // A branch can move on between the list of branches and this request; its older commit is still behind it.
        let is_commit = repository.read(want)?.is_some_and(|object| object.kind == tau_git_engine::Kind::Commit);
        let commits = || tips.iter().filter_map(|tip| graph::peel_to_commit(repository, *tip).transpose());
        if !is_commit || !graph::reaches(repository, commits().collect::<Result<Vec<_>>>()?, &HashSet::from([*want]))? {
            return Ok(Some(*want));
        }
    }
    Ok(None)
}

/// Answers what the client says it has. Returns what both have once the pack is to follow, and nothing if the client is
/// to say more.
fn negotiate(repository: &Snapshot, request: &Request<'_>, head: &mut BytesMut) -> Result<Option<Vec<ObjectId>>> {
    let mut common: Vec<ObjectId> = Vec::new();
    let (mut got_common, mut got_other, mut said_ready) = (false, false, false);
    let mut say = |text: String| line(head, text.as_bytes());
    let mut enough = Enough { repository, wants: &request.wants, last: None };
    for next in (Lines { rest: request.rest.rest }) {
        let text = match next {
            Ok(Line::Text(text)) => trim(text),
            // A bad line ends it like the end of the request does.
            Err(_) => break,
            Ok(Line::Flush) => {
                if request.acks == Acks::Detailed && got_common && !got_other && enough.is_it(&common)? {
                    said_ready = true;
                    say(format!("ACK {} ready\n", common[common.len() - 1]));
                }
                if common.is_empty() || request.acks != Acks::One {
                    say("NAK\n".into());
                }
                if request.no_done && said_ready {
                    say(format!("ACK {}\n", common[common.len() - 1]));
                    return Ok(Some(common));
                }
                (got_common, got_other) = (false, false);
                continue;
            }
        };
        if text == b"done" {
            match common.last() {
                Some(last) if request.acks != Acks::One => say(format!("ACK {last}\n")),
                Some(_) => {}
                None => say("NAK\n".into()),
            }
            return Ok(Some(common));
        }
        let Some(id) = text.strip_prefix(b"have ").and_then(ObjectId::from_hex) else { break };
        if repository.contains(&id)? {
            got_common = true;
            common.push(id);
            match request.acks {
                Acks::Detailed => say(format!("ACK {id} common\n")),
                Acks::Each => say(format!("ACK {id} continue\n")),
                Acks::One if common.len() == 1 => say(format!("ACK {id}\n")),
                Acks::One => {}
            }
        } else {
            got_other = true;
            if request.acks != Acks::One && enough.is_it(&common)? {
                said_ready |= request.acks == Acks::Detailed;
                let word = if request.acks == Acks::Detailed { "ready" } else { "continue" };
                say(format!("ACK {id} {word}\n"));
            }
        }
    }
    Ok(None)
}

/// Whether everything wanted meets something both have, so that asking for more would not make the pack smaller.
struct Enough<'a> {
    repository: &'a Snapshot,
    wants: &'a [ObjectId],
    /// The answer for this many common objects.
    last: Option<(usize, bool)>,
}

impl Enough<'_> {
    fn is_it(&mut self, common: &[ObjectId]) -> Result<bool> {
        if let Some((count, answer)) = self.last
            && (count == common.len() || answer)
        {
            return Ok(answer);
        }
        let set: HashSet<ObjectId> = common.iter().copied().collect();
        let mut answer = !set.is_empty();
        for want in self.wants {
            answer = answer
                && match graph::peel_to_commit(self.repository, *want)? {
                    Some(commit) => graph::reaches(self.repository, [commit], &set)?,
                    None => false,
                };
        }
        self.last = Some((common.len(), answer));
        Ok(answer)
    }
}

fn select(repository: &Snapshot, request: &Request<'_>, haves: &[ObjectId], shallow: &Shallow) -> Result<What> {
    let Some(manifest) = repository.manifest() else {
        return Ok(What::Only { needed: Vec::new(), bases: HashSet::new() });
    };
    let wanted: HashSet<&ObjectId> = request.wants.iter().collect();
    let is_whole = shallow.new.is_empty() && shallow.old.is_empty() && haves.is_empty();
    let is_small = repository.packs.len() > 1 && manifest.pack_bytes() <= REPACKED_BYTES as u64 / 4;
    if is_whole && !is_small && manifest.refs.values().all(|held| wanted.contains(&held.oid)) {
        return Ok(What::All);
    }
    let mut needed = history::missing(repository, &request.wants, haves, shallow)?;
    let mut ids: HashSet<ObjectId> = needed.iter().map(|needed| needed.link.id).collect();
    if request.include_tags {
        // Tags on what is sent, so that the client need not ask again.
        for held in manifest.refs.values() {
            if held.peeled.is_some_and(|target| ids.contains(&target)) {
                add_tags(repository, held.oid, &mut ids, &mut needed)?;
            }
        }
    }
    // An older object at the same place is behind a wanted commit or one the client has. If it is not sent, the client
    // has it.
    let bases = match request.thin && !haves.is_empty() {
        true => needed.iter().filter_map(|needed| needed.like).filter(|id| !ids.contains(id)).collect(),
        false => HashSet::new(),
    };
    Ok(What::Only { needed, bases })
}

fn add_tags(
    repository: &Snapshot,
    mut id: ObjectId,
    ids: &mut HashSet<ObjectId>,
    needed: &mut Vec<Needed>,
) -> Result<()> {
    loop {
        let object = repository.need(&id)?;
        if object.kind != tau_git_engine::Kind::Tag || !ids.insert(id) {
            return Ok(());
        }
        needed.push(Needed { link: Link { kind: object.kind, id }, like: None });
        id = tau_git_engine::object::Tag::parse(&object.data)?.target;
    }
}

/// How much of the pack is put together before it is sent.
const PART: usize = 256 << 10;
/// Up to how much content an answer is compressed anew. That takes less time than sending the bytes it saves.
const REPACKED_BYTES: usize = 1 << 20;

impl Sending {
    /// Writes the pack. `send` waits while the client is slow, and says no once it is gone.
    pub fn write(&self, repository: &Snapshot, mut send: impl FnMut(Bytes) -> bool) -> Result<()> {
        let mut is_open = true;
        let mut give = |bytes: Bytes| self.bands.wrap(1, &bytes, |part| is_open = is_open && send(part));
        let packs = repository.packs();
        let ids: Vec<ObjectId>;
        let has: Box<dyn Fn(&ObjectId) -> bool + Sync>;
        let choice = match &self.what {
            // A pack that is wanted as it is needs no work at all.
            What::All if packs.len() == 1 => {
                give(repository.packs[0].bytes.clone());
                self.end(is_open, send);
                return Ok(());
            }
            What::All => Choice::All,
            What::Only { needed, bases } => {
                ids = needed.iter().map(|needed| needed.link.id).collect();
                has = Box::new(|id| bases.contains(id));
                let choice = Choice::Only { ids: &ids, other_side_has: &has };
                if let Some(built) = repack::build(repository, needed, bases, REPACKED_BYTES)? {
                    let mut copied = Vec::new();
                    pack::join(&packs, &choice, |bytes| copied.extend_from_slice(bytes))?;
                    // What the pusher made can be better still.
                    give(if built.pack.len() < copied.len() { built.pack } else { copied }.into());
                    self.end(is_open, send);
                    return Ok(());
                }
                choice
            }
        };
        let mut part = BytesMut::with_capacity(PART);
        pack::join(&packs, &choice, |bytes| {
            let mut rest = bytes;
            while !rest.is_empty() {
                let (now, later) = rest.split_at(rest.len().min(PART - part.len()));
                part.extend_from_slice(now);
                rest = later;
                if part.len() == PART {
                    give(std::mem::replace(&mut part, BytesMut::with_capacity(PART)).freeze());
                }
            }
        })?;
        if !part.is_empty() {
            give(part.freeze());
        }
        self.end(is_open, send);
        Ok(())
    }

    fn end(&self, is_open: bool, mut send: impl FnMut(Bytes) -> bool) {
        if is_open && self.bands != Bands::None {
            send(Bytes::from_static(FLUSH));
        }
    }

    /// Tells the client that no more will come. Without bands there is no way to.
    pub fn fail(&self, mut send: impl FnMut(Bytes) -> bool) {
        let message = Bytes::from_static(b"Tau: this project could not be read. Try again.\n");
        self.bands.wrap(3, &message, |part| _ = send(part));
    }
}
