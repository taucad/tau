//! What is said to a Git server and what it answers, as the bytes of HTTP requests, in Git's first protocol: Tau Cloud
//! speaks no other. A push is one request. It names the version it expects, so nothing has to be asked first, and a cloud
//! that has another one refuses it and changes nothing.

use std::sync::Mutex;

use tau_git_engine::pack::{Ingest, Item, build};
use tau_git_engine::{Kind, Level, Limits, ObjectId, Objects, Sha1, history};

use super::HistoryError;
use super::record::Versions;
use super::repository::BRANCH;

/// A pack with more objects than this is kept as it came.
const MANY: usize = 300;
const FLUSH: &str = "0000";

#[derive(Clone, Debug, uniffi::Record)]
pub struct Sending {
    /// The version that will be the cloud's newest.
    pub version: String,
    /// For `git-receive-pack`.
    pub body: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum SendAnswer {
    Done,
    /// The cloud has another newest version than this device knew, or does not take this one. The words are the server's.
    Refused { words: String },
}

#[uniffi::export]
impl Versions {
    /// A request that makes this device's newest version the cloud's. `None` when it is already.
    pub fn send(&self) -> Result<Option<Sending>, HistoryError> {
        let Some(head) = self.repository.head()? else { return Ok(None) };
        let cloud = self.repository.cloud()?;
        if cloud == Some(head) {
            return Ok(None);
        }
        self.request(head, cloud, &[], BRANCH).map(Some)
    }

    /// The cloud has this version now.
    pub fn sent(&self, version: &str) -> Result<(), HistoryError> {
        self.repository.set_cloud(id(version)?)
    }

    /// A request for the cloud's newest version and what this device lacks of it, for `git-upload-pack`. `newest` is from
    /// `read_newest`.
    pub fn ask(&self, newest: &str) -> Result<Vec<u8>, HistoryError> { self.asking(&format!("want {}", id(newest)?)) }

    /// The same without knowing which version is the newest, which saves the question. The answer is for `read_newest` and
    /// `take_in`. Only Tau's own server knows this request. Another one answers with an error, and the cloud is asked in
    /// Git's way.
    pub fn ask_newest(&self) -> Result<Vec<u8>, HistoryError> { self.asking(&format!("want-ref {BRANCH}")) }

    /// Check and keep what came, and remember it as the cloud's newest version. Nothing is kept of an answer that is not whole.
    pub fn take_in(&self, newest: &str, answer: &[u8]) -> Result<(), HistoryError> {
        let newest = id(newest)?;
        let pack = pack_in(answer)?;
        let came = Mutex::new(Vec::new());
        let ingest = Ingest { limits: Limits { object_bytes: 64 << 20, total_bytes: 1 << 30, ..Limits::default() }, sha1: Sha1::Checked, strict: true, bases: Some(&self.repository) };
        let is_large = tau_git_engine::pack::count(&pack)? as usize > MANY;
        let taken = ingest.run(&pack, |seen| {
            if !is_large {
                came.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push((seen.id, seen.kind, seen.data.to_vec()));
            }
            Ok(())
        })?;
        for link in &taken.outside {
            self.repository.need_kind(&link.id, link.kind)?;
        }
        if is_large {
            self.repository.add_pack(taken.pack.into_owned(), taken.index, taken.hash)?;
        } else {
            for (_, kind, data) in came.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner()) {
                self.repository.store(kind, &data)?;
            }
        }
        self.repository.need_kind(&newest, Kind::Commit)?;
        self.repository.set_cloud(newest)
    }

    /// Whether the cloud's newest version is all here.
    pub fn has(&self, version: &str) -> Result<bool, HistoryError> {
        Ok(self.repository.cloud()? == Some(id(version)?))
    }
}

impl Versions {
    fn asking(&self, what: &str) -> Result<Vec<u8>, HistoryError> {
        let mut body = line(&format!("{what} thin-pack side-band-64k no-progress ofs-delta agent=rev0"));
        body.extend_from_slice(FLUSH.as_bytes());
        for have in self.repository.cloud()?.into_iter().chain(self.repository.head()?) {
            body.extend(line(&format!("have {have}")));
        }
        body.extend(line("done"));
        Ok(body)
    }

    /// A push of `new` in place of `old`, to a server that has all of `there` too.
    pub(super) fn request(&self, new: ObjectId, old: Option<ObjectId>, there: &[ObjectId], branch: &str) -> Result<Sending, HistoryError> {
        let haves: Vec<ObjectId> = old.iter().chain(there).copied().collect();
        let needed = history::missing(&self.repository, &[new], &haves, &history::Shallow::default())?;
        let read = |id: &ObjectId| self.repository.read(id)?.ok_or(tau_git_engine::Error::Missing(*id));
        let objects = needed.iter().map(|needed| read(&needed.link.id)).collect::<Result<Vec<_>, _>>()?;
        let bases = needed.iter().map(|needed| needed.like.map(|like| Ok((like, read(&like)?))).transpose()).collect::<Result<Vec<_>, tau_git_engine::Error>>()?;
        let items: Vec<Item<'_>> = needed
            .iter()
            .zip(&objects)
            .zip(&bases)
            .map(|((needed, object), base)| Item { id: needed.link.id, kind: object.kind, data: &object.data, like: base.as_ref().map(|(id, base)| (*id, base.data.as_slice())) })
            .collect();
        let before = old.unwrap_or(ObjectId([0; 20]));
        let mut body = line(&format!("{before} {new} {branch}\0report-status agent=rev0"));
        body.extend_from_slice(FLUSH.as_bytes());
        body.extend(build(&items, true, Level::Fast)?.pack);
        Ok(Sending { version: new.to_string(), body })
    }
}

/// The cloud's newest version, from its list of branches (`info/refs?service=git-upload-pack`). `None` when there is none yet.
#[uniffi::export]
pub fn read_newest(answer: &[u8]) -> Result<Option<String>, HistoryError> {
    Ok(listed(answer, BRANCH)?.map(|version| version.to_string()))
}

/// Where a list of branches has this one.
pub(super) fn listed(answer: &[u8], wanted: &str) -> Result<Option<ObjectId>, HistoryError> {
    for line in lines(answer) {
        let line = text(line?)?;
        if let Some(words) = line.strip_prefix("ERR ") {
            return Err(HistoryError::Damaged(words.to_owned()));
        }
        // What the server can do is after the first branch.
        if let Some((name, branch)) = line.split('\0').next().and_then(|line| line.split_once(' '))
            && branch == wanted
        {
            return Ok(Some(id(name)?));
        }
    }
    Ok(None)
}

#[uniffi::export]
pub fn read_sent(answer: &[u8]) -> Result<SendAnswer, HistoryError> {
    let mut words = "The answer says nothing about it.".to_owned();
    for line in lines(answer) {
        let line = text(line?)?;
        // Every request is about one branch.
        if line.starts_with("ok ") {
            return Ok(SendAnswer::Done);
        }
        if let Some(reason) = line.strip_prefix("ng ").or_else(|| line.strip_prefix("unpack ").filter(|state| *state != "ok")).or_else(|| line.strip_prefix("ERR ")) {
            words = reason.to_owned();
        }
    }
    Ok(SendAnswer::Refused { words })
}

/// One line as Git sends it: its length in four hexadecimal digits, and the text.
fn line(text: &str) -> Vec<u8> {
    format!("{:04x}{text}\n", text.len() + 5).into_bytes()
}

/// The lines of an answer. What only parts them is an empty one.
fn lines(answer: &[u8]) -> impl Iterator<Item = Result<&[u8], HistoryError>> {
    let mut rest = answer;
    std::iter::from_fn(move || {
        if rest.is_empty() {
            return None;
        }
        let length = rest.get(..4).and_then(|head| std::str::from_utf8(head).ok()).and_then(|head| usize::from_str_radix(head, 16).ok());
        let line = match length {
            Some(length @ 0..=3) => Some((&rest[4..4], length)),
            Some(length) => rest.get(4..length).map(|line| (line, length)),
            None => None,
        };
        let Some((line, length)) = line else {
            rest = &[];
            return Some(Err(broken()));
        };
        rest = &rest[length.max(4)..];
        Some(Ok(line))
    })
}

fn pack_in(answer: &[u8]) -> Result<Vec<u8>, HistoryError> {
    let mut pack = Vec::new();
    for line in lines(answer) {
        let line = line?;
        match line.split_first() {
            Some((1, part)) => pack.extend_from_slice(part),
            // How far the server is.
            Some((2, _)) | None => {}
            Some((3, words)) => return Err(HistoryError::Damaged(String::from_utf8_lossy(words).into_owned())),
            // Before the pack: which version both have, if any.
            _ => match text(line)? {
                words if words == "NAK" || words.starts_with("ACK ") => {}
                // The branch that was asked for by its name.
                words if words.split_once(' ').is_some_and(|(_, branch)| branch == BRANCH) => {}
                words => return Err(HistoryError::Damaged(words.to_owned())),
            },
        }
    }
    if pack.is_empty() { Err(broken()) } else { Ok(pack) }
}

fn text(line: &[u8]) -> Result<&str, HistoryError> {
    std::str::from_utf8(line.strip_suffix(b"\n").unwrap_or(line)).map_err(|_| broken())
}

pub(super) fn id(name: &str) -> Result<ObjectId, HistoryError> {
    ObjectId::from_hex(name.as_bytes()).ok_or_else(broken)
}

fn broken() -> HistoryError {
    HistoryError::Damaged("the answer is no answer of Git's".into())
}
