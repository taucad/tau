//! Takes in a push: finds the facts that the proved rules ask for, and says what they decided.
//!
//! The rules are in `tau-git-rules`, generated from Lean. Here is only how each fact is found. A push is checked with
//! the objects it brings: each name in them must be another of them or in a listed pack. History is not walked for it.

use crate::contract::Grant;
use crate::graph::{self, has_header, text};
use crate::limits;
use crate::manifest::{ListedPack, Manifest, Ref, Refs, is_ref_name, random_hex};
use crate::repository::{Snapshot, StoredPack, stored_limits};
use crate::wire::{Bands, FLUSH, Line, Lines, line, trim};
use bytes::{Bytes, BytesMut};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use tau_git_engine::object::{Commit, Link, Mode, Tag};
use tau_git_engine::pack::{Ingest, Pack};
use tau_git_engine::{Error, Kind, Limits, ObjectId, Objects, Overlay, Result, Sha1, tree};
use tau_git_rules::{RefFacts, SizeFacts, SizeVerdict, Verdict, admit_next, admit_ref, admit_size};

/// Where a device may push. `refs/tau/seals/` holds each device's signatures over history.
const PUSHABLE: [&str; 7] = [
    "refs/heads/",
    "refs/tags/",
    "refs/tau/chats/",
    "refs/tau/evidence/",
    "refs/tau/artifacts/",
    "refs/tau/ops/",
    "refs/tau/seals/",
];
/// Files here may only grow.
const LOGS: [&str; 2] = ["refs/tau/chats/", "refs/tau/ops/"];
const CONFLICTS: &str = "refs/heads/conflicts";

/// One branch the push wants to move.
pub struct Command {
    pub old: Option<ObjectId>,
    pub new: Option<ObjectId>,
    pub name: String,
}

#[derive(Default)]
pub struct Commands {
    pub list: Vec<Command>,
    bands: Option<Bands>,
    wants_report: bool,
    /// Where the pack starts in the request.
    pub pack_at: usize,
}

impl Commands {
    pub fn parse(body: &[u8]) -> std::result::Result<Self, &'static str> {
        let mut commands = Self::default();
        let mut lines = Lines { rest: &body[..body.len().min(limits::COMMAND_BYTES)] };
        loop {
            let content = match lines.next() {
                Some(Ok(Line::Text(content))) => content,
                Some(Ok(Line::Flush)) | None => break,
                Some(Err(message)) => return Err(message),
            };
            let (command, words) = match content.iter().position(|&byte| byte == 0) {
                Some(at) => (&content[..at], Some(text(trim(&content[at + 1..])))),
                None => (trim(content), None),
            };
            if let Some(words) = words {
                let words: Vec<&str> = words.split(' ').collect();
                commands.bands = Some(Bands::asked(&words));
                commands.wants_report = words.contains(&"report-status") || words.contains(&"report-status-v2");
            }
            // A client with only the newest history names its ends. What it lacks is asked of the listed packs anyway.
            if command.starts_with(b"shallow ") {
                continue;
            }
            let id = |hex: &[u8]| ObjectId::from_hex(hex).map(|id| (id.0 != [0; 20]).then_some(id));
            let parsed = (command.len() > 82 && command[40] == b' ' && command[81] == b' ')
                .then(|| Some((id(&command[..40])?, id(&command[41..81])?)))
                .flatten();
            let Some((old, new)) = parsed else { return Err("protocol error: expected old/new/ref") };
            commands.list.push(Command { old, new, name: text(&command[82..]).into_owned() });
        }
        commands.pack_at = body.len().min(limits::COMMAND_BYTES) - lines.rest.len();
        Ok(commands)
    }

    /// The answer in Git's own form: messages for the person first, then a line for each branch.
    pub fn report(&self, unpack: &str, refused: Option<&str>, messages: &str) -> Bytes {
        let bands = self.bands.unwrap_or(Bands::None);
        let mut out = BytesMut::new();
        bands.wrap(2, &Bytes::from(messages.to_owned()), |part| out.extend_from_slice(&part));
        if self.wants_report {
            let mut report = BytesMut::new();
            line(&mut report, format!("unpack {unpack}\n").as_bytes());
            for command in &self.list {
                let text = match refused {
                    None => format!("ok {}\n", command.name),
                    Some(reason) => format!("ng {} {reason}\n", command.name),
                };
                line(&mut report, text.as_bytes());
            }
            report.extend_from_slice(FLUSH);
            bands.wrap(1, &report.freeze(), |part| out.extend_from_slice(&part));
        }
        if bands != Bands::None {
            out.extend_from_slice(FLUSH);
        }
        out.freeze()
    }
}

/// A push's pack, read once and ready to be stored.
pub struct Incoming {
    /// Nothing when it had no objects.
    pub pack: Option<Arc<StoredPack>>,
    pub index: Bytes,
    /// Every name in it that is not the name of one of its own objects.
    outside: Vec<Link>,
    commits: HashMap<ObjectId, CommitFacts>,
    blobs: HashMap<ObjectId, u64>,
}

struct CommitFacts {
    first_parent: Option<ObjectId>,
    tree: ObjectId,
    /// It holds a conflict that nobody has decided yet.
    is_undecided: bool,
    is_anonymous: bool,
}

impl CommitFacts {
    fn of(commit: &Commit<'_>) -> Self {
        Self {
            first_parent: commit.parents().next(),
            tree: commit.tree,
            is_undecided: has_header(commit, b"jj:trees"),
            is_anonymous: commit.author.windows(6).any(|part| part == b"<anon:"),
        }
    }
}

impl Incoming {
    pub fn none() -> Self {
        Self { pack: None, index: Bytes::new(), outside: Vec::new(), commits: HashMap::new(), blobs: HashMap::new() }
    }

    /// Names and checks every object. The pack may leave out bases that the repository has.
    pub fn read(bytes: Bytes, repository: &Snapshot) -> Result<Self> {
        if tau_git_engine::pack::count(&bytes)? == 0 {
            return Ok(Self::none());
        }
        #[derive(Default)]
        struct Seen {
            commits: HashMap<ObjectId, CommitFacts>,
            blobs: HashMap<ObjectId, u64>,
            pointers: BTreeSet<String>,
        }
        let seen = Mutex::new(Seen::default());
        let ingest = Ingest {
            limits: Limits {
                object_bytes: limits::FILE_BYTES,
                total_bytes: limits::UNPACKED_BYTES,
                kept_bytes: 64 << 20,
                ..Limits::default()
            },
            sha1: Sha1::Checked,
            strict: true,
            bases: Some(repository),
        };
        let done = ingest.run(&bytes, |object| {
            match object.kind {
                Kind::Commit => {
                    let facts = CommitFacts::of(&Commit::parse(object.data)?);
                    crate::repository::lock(&seen).commits.insert(object.id, facts);
                }
                Kind::Blob => {
                    let pointer = crate::derive::pointer(object.data);
                    let mut seen = crate::repository::lock(&seen);
                    seen.blobs.insert(object.id, object.data.len() as u64);
                    seen.pointers.extend(pointer.map(|(oid, _)| oid));
                }
                Kind::Tree | Kind::Tag => {}
            }
            Ok(())
        })?;
        let seen = seen.into_inner().unwrap_or_else(|poison| poison.into_inner());
        let index = Bytes::from(done.index);
        let pack = match done.pack {
            Cow::Owned(whole) => whole.into(),
            Cow::Borrowed(_) => bytes.clone(),
        };
        let hash: String = done.hash.iter().map(|byte| format!("{byte:02x}")).collect();
        let listed = ListedPack {
            // Two pushes of the same pack are two files, so that a sweep of one never takes the other's.
            key: format!("packs/pack-{hash}-{}.pack", random_hex::<8>()),
            bytes: pack.len() as u64,
            index_stored: true,
            pointers: Some(seen.pointers.len() as u32),
            carried: None,
        };
        let pointers = OnceLock::from(Arc::new(seen.pointers.into_iter().collect()));
        let bytes = pack.clone();
        let pack = Pack::open(pack, index.clone(), stored_limits())?;
        Ok(Self {
            pack: Some(Arc::new(StoredPack { listed, bytes, pack, pointers })),
            index,
            outside: done.outside,
            commits: seen.commits,
            blobs: seen.blobs,
        })
    }
}

/// Why a push is refused, in the order clients expect the reasons: they keep the first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Code {
    ConflictOffLine,
    ConflictRefInvalid,
    FileTooLarge,
    RecordRewritten,
    RefDeletion,
    RefNotPushable,
    VersionMoved,
    VersionTagInvalid,
    Ceiling,
    Quota,
    NotFastForward,
    VersionNumberTaken,
    CheckFailed,
}

impl Code {
    const fn text(self) -> &'static str {
        match self {
            Self::ConflictOffLine => "GIT_PUSH_CONFLICT_OFF_LINE",
            Self::ConflictRefInvalid => "GIT_PUSH_CONFLICT_REF_INVALID",
            Self::FileTooLarge => "GIT_PUSH_FILE_TOO_LARGE",
            Self::RecordRewritten => "GIT_PUSH_RECORD_REWRITTEN",
            Self::RefDeletion => "GIT_PUSH_REF_DELETION",
            Self::RefNotPushable => "GIT_PUSH_REF_NOT_PUSHABLE",
            Self::VersionMoved => "GIT_PUSH_VERSION_MOVED",
            Self::VersionTagInvalid => "GIT_PUSH_VERSION_TAG_INVALID",
            Self::Ceiling => "GIT_PUSH_CEILING",
            Self::Quota => "GIT_PUSH_QUOTA",
            Self::NotFastForward => "GIT_PUSH_NOT_FAST_FORWARD",
            Self::VersionNumberTaken => "GIT_PUSH_VERSION_NUMBER_TAKEN",
            Self::CheckFailed => "GIT_PUSH_CHECK_FAILED",
        }
    }
}

/// What the rules decided about a push, against one manifest.
pub enum Admission {
    /// The branches as they will be. Nothing if the push changes nothing: they already are where it wants them.
    Accepted { refs: Option<Refs>, is_anonymous: bool },
    /// The reason for each branch, and the messages that explain it.
    Refused { reason: &'static str, messages: String },
}

const DECLINED: &str = "pre-receive hook declined";

#[derive(Default)]
struct Refusals {
    codes: BTreeMap<Code, u32>,
    sentences: Vec<String>,
}

impl Refusals {
    fn add(&mut self, code: Code, sentence: String) {
        *self.codes.entry(code).or_default() += 1;
        self.sentences.push(sentence);
    }

    fn finish(self) -> Admission {
        let mut messages = String::new();
        for (code, count) in self.codes {
            messages.push_str(&format!("Tau-Code: {} {count}\n", code.text()));
        }
        for sentence in self.sentences {
            messages.push_str(&sentence);
            messages.push('\n');
        }
        messages.push_str("Tau: nothing was written.\n");
        Admission::Refused { reason: DECLINED, messages }
    }
}

/// A check that could not finish refuses the push as one that may be tried again.
pub fn check_failed() -> Admission {
    let mut refusals = Refusals::default();
    refusals.add(Code::CheckFailed, "Tau: a check could not finish. Try again.".into());
    refusals.finish()
}

/// The push had more bytes than fit, or a pack Git would not take. Returns what `unpack` answers, and the message.
pub fn unpack_failure(error: Error) -> (String, String) {
    (error.to_string(), format!("fatal: {error}\n"))
}

pub const TOO_MUCH: &str = "pack exceeds maximum allowed size";

/// A push against the repository at one manifest.
pub struct Push<'a> {
    pub commands: &'a Commands,
    pub incoming: &'a Incoming,
    pub grant: &'a Grant,
}

impl Push<'_> {
    /// Asks the rules. Called again when another push came first, with the manifest that one left.
    pub fn admit(&self, repository: &Snapshot) -> Result<Admission> {
        let none = Refs::new();
        let held = repository.manifest().map_or(&none, |manifest| &manifest.refs);
        let empty = tau_git_engine::MemoryObjects::default();
        let new: &dyn Objects = self.incoming.pack.as_ref().map_or(&empty, |stored| &stored.pack);
        let check = Check { push: self, held, repository, objects: &Overlay(new, repository) };

        let mut is_whole = true;
        for link in &self.incoming.outside {
            is_whole = is_whole && repository.has(link)?;
        }
        let mut refs = held.clone();
        let mut refusals = Refusals::default();
        let mut decided = Verdict::Accept;
        let mut names = HashSet::new();
        for command in &self.commands.list {
            // Already where the push wants it, such as when the answer to the same push was lost.
            let is_done = command.new.is_some_and(|new| held.get(&command.name).is_some_and(|held| held.oid == new));
            if is_done && is_pushable(&command.name) && names.insert(&command.name) {
                continue;
            }
            let facts = check.facts(command, is_whole, !names.insert(&command.name))?;
            let verdict = admit_ref(facts);
            decided = admit_next(decided, verdict);
            if verdict != Verdict::Accept {
                check.explain(command, verdict, &mut refusals)?;
            } else if let Some(oid) = command.new {
                let (target, _) = graph::peel(check.objects, oid)?;
                refs.insert(command.name.clone(), Ref { oid, peeled: (target != oid).then_some(target) });
            }
        }
        if decided == Verdict::Missing {
            return Ok(Admission::Refused { reason: "missing necessary objects", messages: String::new() });
        }
        if decided != Verdict::Accept {
            let is_about_version =
                |code: &Code| matches!(code, Code::VersionTagInvalid | Code::VersionMoved | Code::VersionNumberTaken);
            if !refusals.codes.keys().all(is_about_version) {
                let names = PUSHABLE.map(|name| format!("{name}*")).join(", ");
                refusals.sentences.push(format!("Tau: pushable refs are {names}."));
            }
            return Ok(refusals.finish());
        }
        if refs == *held {
            return Ok(Admission::Accepted { refs: None, is_anonymous: false });
        }
        if !self.fits(repository.manifest(), check.objects, &mut refusals) {
            return Ok(refusals.finish());
        }
        let is_anonymous = |(id, commit): (&ObjectId, &CommitFacts)| {
            Ok::<bool, Error>(commit.is_anonymous && !repository.contains(id)?)
        };
        let mut anonymous = false;
        for commit in &self.incoming.commits {
            anonymous = anonymous || is_anonymous(commit)?;
        }
        Ok(Admission::Accepted { refs: Some(refs), is_anonymous: anonymous })
    }

    fn fits(&self, manifest: Option<&Manifest>, objects: &dyn Objects, refusals: &mut Refusals) -> bool {
        let index = self.incoming.index.len() as u64;
        let facts = SizeFacts {
            largest_file: self.incoming.blobs.values().copied().max().unwrap_or(0),
            file_limit: limits::FILE_BYTES,
            incoming: self.incoming.pack.as_ref().map_or(0, |held| held.listed.bytes + index),
            plan_left: self.grant.remaining_bytes,
            repository_left: limits::REPOSITORY_BYTES.saturating_sub(manifest.map_or(0, Manifest::pack_bytes)),
        };
        let sentence = match admit_size(facts) {
            SizeVerdict::Fits => return true,
            SizeVerdict::FileTooLarge => {
                refusals.add(Code::FileTooLarge, file_too_large());
                refusals.sentences.extend(self.largest_files(objects));
                return false;
            }
            SizeVerdict::OverPlan => {
                let short = facts.incoming - facts.plan_left;
                (
                    Code::Quota,
                    format!("Tau: storage quota exceeded — this push needs {short} bytes more than the plan allows."),
                )
            }
            SizeVerdict::OverRepository => {
                let short = facts.incoming - facts.repository_left;
                let sentence = format!(
                    "Tau: repository size limit exceeded — this push needs {short} bytes more than this repository may \
                     hold."
                );
                (Code::Ceiling, sentence)
            }
        };
        refusals.add(sentence.0, sentence.1);
        if sentence.0 == Code::Quota
            && let Some(advice) = &self.grant.quota_sentence
        {
            refusals.sentences.push(format!("Tau: {advice}"));
        }
        refusals.sentences.push("Tau: the largest files it adds are:".into());
        refusals.sentences.extend(self.largest_files(objects));
        false
    }

    /// The ten largest files the push adds, as lines to show. Best effort: they only help to decide what to remove.
    fn largest_files(&self, objects: &dyn Objects) -> Vec<String> {
        let mut files: BTreeMap<ObjectId, (u64, String)> = BTreeMap::new();
        for commit in self.incoming.commits.values() {
            let before = commit.first_parent.and_then(|id| Some(self.tree(objects, &id)?.0));
            let _ = tree::changes(objects, before, Some(commit.tree), &mut |path, _, now| {
                if let Some(now) = now
                    && let Some(size) = self.incoming.blobs.get(&now.id)
                {
                    files.entry(now.id).or_insert_with(|| (*size, text(path).into_owned()));
                }
                Ok(true)
            });
        }
        let mut files: Vec<(u64, String)> = files.into_values().collect();
        files.sort_unstable_by(|a, b| b.cmp(a));
        files.iter().take(10).map(|(size, path)| format!("Tau:   {path} ({size} bytes)")).collect()
    }

    fn tree(&self, objects: &dyn Objects, commit: &ObjectId) -> Option<(ObjectId, Option<ObjectId>)> {
        if let Some(known) = self.incoming.commits.get(commit) {
            return Some((known.tree, known.first_parent));
        }
        let data = objects.need_kind(commit, Kind::Commit).ok()?;
        let facts = CommitFacts::of(&Commit::parse(&data).ok()?);
        Some((facts.tree, facts.first_parent))
    }
}

pub fn file_too_large() -> String {
    "Tau: refused commit history — individual project files must be 100 MiB or smaller.".into()
}

/// The refusal of a file so large that it was not unpacked.
pub fn refuse_large_file() -> Admission {
    let mut refusals = Refusals::default();
    refusals.add(Code::FileTooLarge, file_too_large());
    refusals.finish()
}

fn is_below(name: &str, folder: &str) -> bool {
    name.strip_prefix(folder).is_some_and(|rest| !rest.is_empty())
}

fn is_pushable(name: &str) -> bool {
    is_ref_name(name) && PUSHABLE.iter().any(|folder| is_below(name, folder))
}

/// `refs/heads/conflicts/<branch>/<device>`
fn is_conflict_name(name: &str) -> bool {
    let rest = name.strip_prefix(CONFLICTS).and_then(|rest| rest.strip_prefix('/'));
    rest.is_some_and(|rest| rest.split('/').count() >= 2)
}

fn is_in_conflict_space(name: &str) -> bool {
    name.strip_prefix(CONFLICTS).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// The number of `refs/tags/v<number>`, as it is written.
fn version_number(name: &str) -> Option<&str> {
    let digits = name.strip_prefix("refs/tags/v")?;
    let is_number = !digits.is_empty() && !digits.starts_with('0') && digits.bytes().all(|byte| byte.is_ascii_digit());
    is_number.then_some(digits)
}

/// What a version's tag says: the version's own id, and the object it is on.
struct Version {
    id: String,
    target: ObjectId,
}

struct Check<'a> {
    push: &'a Push<'a>,
    held: &'a Refs,
    repository: &'a Snapshot,
    /// The push's own objects and the repository's.
    objects: &'a Overlay<'a>,
}

impl Check<'_> {
    fn facts(&self, command: &Command, is_whole: bool, is_repeated: bool) -> Result<RefFacts> {
        let name = &command.name;
        let held = self.held.get(name).map(|held| held.oid);
        let mut facts = RefFacts {
            pushable: is_pushable(name) && !self.clashes(name),
            removes: command.new.is_none(),
            is_new: held.is_none(),
            expected: held == command.old && !is_repeated,
            forward: false,
            present: false,
            log: LOGS.iter().any(|folder| is_below(name, folder)),
            grows: false,
            conflict_space: is_in_conflict_space(name),
            conflict_name: is_conflict_name(name),
            undecided: false,
            numbered: version_number(name).is_some(),
            number_free: false,
        };
        let Some(new) = command.new.filter(|_| facts.pushable && facts.expected) else { return Ok(facts) };
        // An object that is not in the push was complete when it was stored. One that is, is complete if all are.
        let is_here = self.push.incoming.pack.as_ref().is_some_and(|held| held.pack.index().find(&new).is_some());
        if !if is_here { is_whole } else { self.repository.contains(&new)? } {
            return Ok(facts);
        }
        let (target, kind) = graph::peel(self.objects, new)?;
        // Every branch and tag stands for a commit, and a branch for nothing but one.
        facts.present = kind == Kind::Commit && (target == new || !name.starts_with("refs/heads/"));
        if !facts.present {
            return Ok(facts);
        }
        if let Some(old) = held {
            let old = graph::peel_to_commit(self.objects, old)?;
            facts.forward = match old {
                Some(old) => tau_git_engine::history::contains(self.objects, target, old)?,
                None => false,
            };
            if facts.forward && facts.log {
                facts.grows = self.only_grows(old, target)?;
            }
        }
        if !facts.conflict_space {
            facts.undecided = self.brings_undecided(target)?;
        }
        if facts.numbered {
            facts.number_free = self.version_problem(command)?.is_none();
        }
        Ok(facts)
    }

    /// Whether one of the two names would be a folder of the other. Git's own files cannot hold both.
    fn clashes(&self, name: &str) -> bool {
        let is_folder_of =
            |folder: &str, name: &str| name.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/'));
        let below = format!("{name}/");
        let held_below = self.held.range(below.clone()..).next().is_some_and(|(held, _)| held.starts_with(&below));
        let above = name.match_indices('/').any(|(at, _)| self.held.contains_key(&name[..at]));
        let others = self.push.commands.list.iter().map(|command| &command.name);
        held_below || above || others.into_iter().any(|other| is_folder_of(other, name) || is_folder_of(name, other))
    }

    /// Whether every change under `events/` adds a plain file or adds to the end of one.
    fn only_grows(&self, old: Option<ObjectId>, new: ObjectId) -> Result<bool> {
        let tree =
            |id: ObjectId| -> Result<ObjectId> { Ok(Commit::parse(&self.objects.need_kind(&id, Kind::Commit)?)?.tree) };
        let mut grows = true;
        tree::changes(self.objects, old.map(tree).transpose()?, Some(tree(new)?), &mut |path, before, after| {
            let is_folder = |side: Option<tree::Side>| side.is_none_or(|side| side.mode == Mode::Tree);
            if path == b"events" {
                // Without the folder, every file in it is gone.
                grows = grows && (before.is_none_or(|side| side.mode != Mode::Tree) || after.is_some());
                return Ok(after.is_some_and(|side| side.mode == Mode::Tree));
            }
            if !path.starts_with(b"events/") {
                return Ok(false);
            }
            if after.is_some() && is_folder(before) && is_folder(after) {
                return Ok(true);
            }
            grows = grows
                && match (before, after) {
                    (None, Some(after)) => after.mode == Mode::File,
                    (Some(before), Some(after)) if before.mode == Mode::File && after.mode == Mode::File => {
                        let before = self.objects.need_kind(&before.id, Kind::Blob)?;
                        self.objects.need_kind(&after.id, Kind::Blob)?.starts_with(&before)
                    }
                    _ => false,
                };
            Ok(false)
        })?;
        Ok(grows)
    }

    /// Whether the tip, or a commit on its first-parent line that no other branch has, holds a conflict that nobody has
    /// decided. The merge that decides one has it as a later parent, so it passes.
    fn brings_undecided(&self, tip: ObjectId) -> Result<bool> {
        let decided = || self.held.iter().filter(|(name, _)| !is_in_conflict_space(name)).map(|(_, held)| held);
        let tips: HashSet<ObjectId> = decided().map(|held| held.peeled.unwrap_or(held.oid)).collect();
        let is_reached = |id: ObjectId| {
            let commits = tips.iter().filter(|tip| {
                // A tag on a tree or a blob leads to no commit.
                self.repository.has(&Link { kind: Kind::Commit, id: **tip }).unwrap_or(false)
            });
            graph::reaches(self.repository, commits.copied(), &HashSet::from([id]))
        };
        let mut next = Some(tip);
        let mut has_left_push = false;
        while let Some(id) = next {
            let (is_undecided, first_parent) = match self.push.incoming.commits.get(&id) {
                Some(commit) => (commit.is_undecided, commit.first_parent),
                None => {
                    // The first commit that is not the push's own: nearly always one that another branch has.
                    if !has_left_push && id != tip && (tips.contains(&id) || is_reached(id)?) {
                        return Ok(false);
                    }
                    has_left_push = id != tip;
                    let commit = self.objects.need_kind(&id, Kind::Commit)?;
                    let commit = CommitFacts::of(&Commit::parse(&commit)?);
                    (commit.is_undecided, commit.first_parent)
                }
            };
            if is_undecided && (id == tip || !is_reached(id)?) {
                return Ok(true);
            }
            next = first_parent;
        }
        Ok(false)
    }

    /// Nothing if the object is not a version's tag.
    fn version(&self, id: ObjectId) -> Result<Option<Version>> {
        #[derive(serde::Deserialize)]
        struct Record {
            version: f64,
            id: String,
            name: String,
        }
        let object = self.objects.need(&id)?;
        if object.kind != Kind::Tag {
            return Ok(None);
        }
        let message = object.data.windows(2).position(|pair| pair == b"\n\n").map_or(object.data.len(), |at| at + 2);
        let mut records =
            object.data[message..].split(|&byte| byte == b'\n').filter_map(|line| line.strip_prefix(b"Tau-Tag: "));
        let record = records.next_back().and_then(|record| serde_json::from_slice::<Record>(record).ok());
        let is_id = |id: &str| id.len() == 32 && id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
        let record = record.filter(|record| record.version == 2.0 && is_id(&record.id) && !record.name.is_empty());
        let target = Tag::parse(&object.data)?.target;
        Ok(record.map(|record| Version { id: record.id, target }))
    }

    /// What is wrong with the version that a push makes or renames. A number is one version's for good.
    fn version_problem(&self, command: &Command) -> Result<Option<Code>> {
        let (Some(number), Some(new)) = (version_number(&command.name), command.new) else { return Ok(None) };
        let Some(new) = self.version(new)? else { return Ok(Some(Code::VersionTagInvalid)) };
        // The first version is the project's start, which has no tag.
        if number == "1" {
            return Ok(Some(Code::VersionNumberTaken));
        }
        let Some(held) = self.held.get(&command.name) else { return Ok(None) };
        Ok(match self.version(held.oid)? {
            Some(old) if old.id != new.id => Some(Code::VersionNumberTaken),
            None => Some(Code::VersionNumberTaken),
            Some(old) if old.target != new.target => Some(Code::VersionMoved),
            Some(_) => None,
        })
    }

    /// Clients read these sentences: the first words of each must stay as they are.
    fn explain(&self, command: &Command, verdict: Verdict, refusals: &mut Refusals) -> Result<()> {
        let name = &command.name;
        let opening = format!("Tau: refused commit history on {name} —");
        let (code, sentence) = match verdict {
            Verdict::Accept | Verdict::Missing => return Ok(()),
            Verdict::NotPushable if is_pushable(name) => {
                (Code::RefNotPushable, format!("{opening} a ref cannot be both a ref and a folder of refs."))
            }
            Verdict::NotPushable => (Code::RefNotPushable, format!("{opening} host-local refs never leave a host.")),
            Verdict::Removal => {
                (Code::RefDeletion, format!("{opening} Tau never deletes a ref; retention is decided on the server."))
            }
            // The client has not seen what is there now. Fetching and merging is what it does next in both cases.
            Verdict::Stale | Verdict::NotForward => {
                if self.held.contains_key(name)
                    && command.old.is_none()
                    && let Some(number) = version_number(name)
                {
                    (Code::VersionNumberTaken, number_taken(name, number))
                } else {
                    let old = self.held.get(name).map(|held| held.oid).or(command.old);
                    let old = old.map_or("the present one".into(), |old| old.to_string());
                    let sentence =
                        format!("Tau: refused {name} — it does not fast-forward {old}; fetch and merge first.");
                    (Code::NotFastForward, sentence)
                }
            }
            Verdict::Rewritten => (Code::RecordRewritten, format!("{opening} it rewrites a log that only grows.")),
            Verdict::ConflictName => (
                Code::ConflictRefInvalid,
                format!(
                    "{opening} conflicts/ is kept for decisions that travel between devices, as \
                     refs/heads/conflicts/<branch>/<device>."
                ),
            ),
            Verdict::Undecided => (
                Code::ConflictOffLine,
                format!(
                    "{opening} it carries a revision that still needs your decision. Decide it in Tau; a conflict \
                     travels only on refs/heads/conflicts/."
                ),
            ),
            Verdict::NumberTaken => match self.version_problem(command)?.unwrap_or(Code::VersionNumberTaken) {
                Code::VersionTagInvalid => (
                    Code::VersionTagInvalid,
                    format!(
                        "{opening} a version tag must be an annotated tag with its Tau-Tag record. Only Tau writes \
                         version tags at refs/tags/v<number>."
                    ),
                ),
                Code::VersionMoved => (
                    Code::VersionMoved,
                    format!(
                        "{opening} a backed-up version always names the entry it was made on. Renaming it keeps that \
                         entry; make a new version for another entry."
                    ),
                ),
                _ => (Code::VersionNumberTaken, number_taken(name, version_number(name).unwrap_or(""))),
            },
        };
        refusals.add(code, sentence);
        Ok(())
    }
}

fn number_taken(name: &str, number: &str) -> String {
    format!(
        "Tau: version number taken — {name} names V{number}: another version already holds its number. Tau gives a \
         version that is not backed up yet the next free number and backs it up again."
    )
}
