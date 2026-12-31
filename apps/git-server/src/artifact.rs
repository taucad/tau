//! Artifacts: a file or folder of one version, with a title, that can be shown to people outside the project.
//!
//! They are part of the manifest. A change is therefore a conditional write as a push is, and deleting the project ends
//! its links with the same write. Whom one is shown to is decided by `show_artifact`, what may be published by
//! `admit_artifact`, and what becomes of a link's key by `change_key`: all proved, together with this, in
//! `ArtifactProofs.lean`. No answer to somebody from outside names the version, its author or anything else there is.

use crate::commit::{Added, Kind as Change, Outcome, commit};
use crate::contract::{Grant, ReceiptFacts, ReceiptKind};
use crate::derive::pointer;
use crate::graph;
use crate::manifest::{Draft, Manifest, random_hex};
use crate::refusal::Refusal;
use crate::repository::Snapshot;
use crate::service::{RACES, Service};
use crate::{clock, limits};
use bytes::Bytes;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::sync::Arc;
use tau_git_engine::object::{Commit, Mode, entries};
use tau_git_engine::{Kind, ObjectId, Objects};
use tau_git_rules::{ArtifactFacts, ArtifactVerdict, KeyChange, admit_artifact, change_key, show_artifact};

/// As the manifest has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub id: String,
    pub title: String,
    /// The file or folder, from the top of the project.
    pub path: String,
    /// The version it is of, in hex.
    pub commit: String,
    /// How often it was published.
    pub number: u64,
    pub published_at: String,
    /// Whoever has it sees the artifact. Only there while it is shared.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

fn is_hex(text: &str, length: usize) -> bool {
    text.len() == length && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Below the top, and without a hidden part, such as the folders where Tau and Git keep their own things.
fn is_path(path: &str) -> bool {
    path.len() <= limits::ARTIFACT_PATH && path.split('/').all(|part| !part.is_empty() && !part.starts_with('.'))
}

impl Artifact {
    pub fn is_well_formed(&self) -> bool {
        is_hex(&self.id, 32)
            && is_hex(&self.commit, 40)
            && is_path(&self.path)
            && self.number > 0
            && clock::is_time(&self.published_at)
            && self.key.as_ref().is_none_or(|key| is_hex(key, 32))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Publish {
    /// Chosen by the client, so that one that got no answer can ask again.
    id: String,
    title: String,
    path: String,
    commit: String,
    /// The number it replaces. Absent for a new one.
    replaces: Option<u64>,
}

#[derive(Deserialize)]
struct Share {
    id: String,
    share: bool,
}

#[derive(Deserialize)]
struct Ask {
    id: String,
    #[serde(default)]
    key: String,
    /// Of one file, as the list of files has it.
    #[serde(default)]
    path: String,
}

pub struct File {
    pub kind: &'static str,
    pub id: ObjectId,
    pub bytes: Bytes,
}

/// A file of an artifact, by its path within it.
struct Shown {
    path: String,
    id: ObjectId,
    bytes: u64,
}

fn read<T: DeserializeOwned>(body: &[u8]) -> Result<T, Refusal> {
    serde_json::from_slice(body)
        .map_err(|_| Refusal::new(400, "ARTIFACT_REQUEST_INVALID", "This is not a request for an artifact."))
}

/// The same whether there is none, it is not shared, or the key is an old one.
fn not_found() -> Refusal {
    Refusal::new(404, "ARTIFACT_NOT_FOUND", "There is no such artifact, or it is no longer shared.")
}

/// Hashed first, so that the time it takes says nothing about how much of a key was right.
fn is_key(held: Option<&String>, given: &str) -> bool {
    held.is_some_and(|held| Sha256::digest(held.as_bytes()) == Sha256::digest(given.as_bytes()))
}

/// What a browser may take a file for. Everything else is only offered to be saved.
fn kind(path: &str) -> &'static str {
    let ending = path.rsplit_once('.').map(|(_, ending)| ending.to_ascii_lowercase());
    match ending.as_deref() {
        Some("md") => "text/markdown; charset=utf-8",
        Some("txt") => "text/plain; charset=utf-8",
        Some("csv") => "text/csv; charset=utf-8",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("pdf") => "application/pdf",
        Some("stl") => "model/stl",
        Some("step" | "stp") => "model/step",
        Some("3mf") => "model/3mf",
        Some("glb") => "model/gltf-binary",
        Some("usdz") => "model/vnd.usdz+zip",
        _ => "application/octet-stream",
    }
}

/// The files at a path of a version. Hidden ones, links and other repositories are left out. Nothing if the version
/// or the path is not there.
fn shown(open: &Snapshot, commit: ObjectId, path: &str) -> Result<Vec<Shown>, Refusal> {
    let is_commit = open.read(&commit)?.is_some_and(|object| object.kind == Kind::Commit);
    if !is_commit {
        return Ok(Vec::new());
    }
    let data = open.need_kind(&commit, Kind::Commit)?;
    let mut at = (Mode::Tree, Commit::parse(&data)?.tree);
    let mut name = "";
    for part in path.split('/') {
        if at.0 != Mode::Tree {
            return Ok(Vec::new());
        }
        let folder = open.need_kind(&at.1, Kind::Tree)?;
        let below = entries(&folder).find(|entry| entry.as_ref().map_or(true, |entry| entry.name == part.as_bytes()));
        match below.transpose()? {
            Some(entry) => at = (entry.mode, entry.id),
            None => return Ok(Vec::new()),
        }
        name = part;
    }
    let mut found = Vec::new();
    match at {
        (Mode::Tree, tree) => gather(open, tree, "", &mut found)?,
        (Mode::File | Mode::GroupFile | Mode::Program, id) if !name.starts_with('.') => {
            found.push((name.to_owned(), id));
        }
        _ => {}
    }
    found.into_iter().map(|(path, id)| Ok(Shown { bytes: open.size(&id)?, path, id })).collect()
}

/// The files below a folder, in Git's order. Does not look into hidden folders, and stops one file past what an artifact
/// may hold, which is enough to refuse it.
fn gather(open: &Snapshot, tree: ObjectId, below: &str, found: &mut Vec<(String, ObjectId)>) -> Result<(), Refusal> {
    if below.len() > 64 << 10 {
        return Err(tau_git_engine::Error::TooLarge("path").into());
    }
    let folder = open.need_kind(&tree, Kind::Tree)?;
    for entry in entries(&folder) {
        if found.len() as u64 > limits::ARTIFACT_FILES {
            break;
        }
        let entry = entry?;
        let Ok(name) = std::str::from_utf8(entry.name) else { continue };
        if name.starts_with('.') {
            continue;
        }
        let path = if below.is_empty() { name.to_owned() } else { format!("{below}/{name}") };
        match entry.mode {
            Mode::Tree => gather(open, entry.id, &path, found)?,
            Mode::File | Mode::GroupFile | Mode::Program => found.push((path, entry.id)),
            _ => {}
        }
    }
    Ok(())
}

/// Whether a branch or tag that nobody can remove leads to it. Only lines of conflicts are ever removed.
fn is_lasting(open: &Snapshot, commit: ObjectId) -> Result<bool, Refusal> {
    let mut tips = Vec::new();
    for (name, held) in open.manifest().iter().flat_map(|manifest| &manifest.refs) {
        let is_branch = name.starts_with("refs/heads/") && !name.starts_with("refs/heads/conflicts/");
        if is_branch || name.starts_with("refs/tags/") {
            tips.extend(graph::peel_to_commit(open, held.oid)?);
        }
    }
    Ok(graph::reaches(open, tips, &HashSet::from([commit]))?)
}

/// All artifacts after this one is published.
fn publish(open: &Snapshot, asked: &Publish) -> Result<Option<Vec<Artifact>>, Refusal> {
    let mut artifacts = open.manifest().map_or_else(Vec::new, |manifest| manifest.artifacts.clone());
    let held = artifacts.iter_mut().find(|held| held.id == asked.id);
    let is_same = |held: &Artifact| {
        (&held.title, &held.path, &held.commit) == (&asked.title, &asked.path, &asked.commit)
            && held.number == asked.replaces.unwrap_or(0) + 1
    };
    if held.as_deref().is_some_and(is_same) {
        // It was published, and only the answer got lost.
        return Ok(None);
    }
    let commit = ObjectId::from_hex(asked.commit.as_bytes()).ok_or_else(|| verdict(ArtifactVerdict::Unsaved))?;
    let is_there = open.contains(&commit)?;
    let files = if is_there { shown(open, commit, &asked.path)? } else { Vec::new() };
    let mut elsewhere = false;
    // A pointer to a large file is a small file.
    for file in files.iter().filter(|file| file.bytes <= 1024) {
        elsewhere = elsewhere || pointer(&open.need_kind(&file.id, Kind::Blob)?).is_some();
    }
    let number = held.as_deref().map(|held| held.number);
    let admitted = admit_artifact(ArtifactFacts {
        expected: number == asked.replaces,
        lasting: is_there && is_lasting(open, commit)?,
        is_new: number.is_none(),
        held: open.manifest().map_or(0, |manifest| manifest.artifacts.len() as u64),
        held_limit: limits::ARTIFACTS,
        files: files.len() as u64,
        file_limit: limits::ARTIFACT_FILES,
        bytes: files.iter().map(|file| file.bytes).sum(),
        byte_limit: limits::ARTIFACT_BYTES,
        elsewhere,
    });
    if admitted != ArtifactVerdict::Accept {
        return Err(verdict(admitted));
    }
    let next = Artifact {
        id: asked.id.clone(),
        title: asked.title.clone(),
        path: asked.path.clone(),
        commit: asked.commit.clone(),
        number: number.unwrap_or(0) + 1,
        published_at: clock::text(clock::now_ms()),
        key: held.as_deref().and_then(|held| held.key.clone()),
    };
    match held {
        Some(held) => *held = next,
        None => artifacts.push(next),
    }
    Ok(Some(artifacts))
}

fn verdict(verdict: ArtifactVerdict) -> Refusal {
    let (status, code, message) = match verdict {
        ArtifactVerdict::Accept => (500, "ARTIFACT_REFUSED", "This artifact was not published."),
        ArtifactVerdict::Stale => (409, "ARTIFACT_MOVED", "Somebody else has published this artifact since."),
        ArtifactVerdict::Unsaved => (409, "ARTIFACT_VERSION_NOT_SAVED", "Tau does not have this version yet."),
        ArtifactVerdict::Empty => (422, "ARTIFACT_EMPTY", "This version has no files there."),
        ArtifactVerdict::TooMany => (413, "ARTIFACT_TOO_MANY_FILES", "An artifact holds at most 200 files."),
        ArtifactVerdict::TooLarge => (413, "ARTIFACT_TOO_LARGE", "An artifact holds at most 50 MB."),
        ArtifactVerdict::Elsewhere => (422, "ARTIFACT_FILE_ELSEWHERE", "One of the files is too large to be shown."),
        ArtifactVerdict::Full => (409, "ARTIFACT_LIMIT", "A project holds at most 100 artifacts."),
    };
    Refusal::new(status, code, message)
}

/// As a member sees it.
fn member_view(held: &Artifact) -> serde_json::Value {
    serde_json::to_value(held).expect("an artifact is plain data")
}

impl Service {
    /// Makes one change to a project's artifacts, decided on what the bucket has. `decide` gives all of them as they are
    /// to be, or nothing if they are that already. Answers with the one that was asked about.
    async fn change_artifacts(
        self: &Arc<Self>,
        grant: Grant,
        id: String,
        decide: impl Fn(&Snapshot) -> Result<Option<Vec<Artifact>>, Refusal> + Send + Sync + 'static,
    ) -> Result<serde_json::Value, Refusal> {
        self.check_running("This server is restarting; retry shortly.")?;
        let (service, decide) = (self.clone(), Arc::new(decide));
        // From here on the client may go away: a change that has begun is finished.
        let done = self.tasks.spawn(async move {
            let folder = grant.folder();
            let _writer = service.repositories.writer(&folder).await;
            let view = |artifacts: &[Artifact]| artifacts.iter().find(|held| held.id == id).map(member_view);
            let started = clock::now_ms();
            for _ in 0..RACES {
                let base = Arc::new(service.open(&grant).await?);
                if base.manifest().is_some_and(Manifest::is_fence) && !grant.route.authoritative {
                    return Err(Refusal::frozen());
                }
                let decided = tokio::task::spawn_blocking({
                    let (base, decide) = (base.clone(), decide.clone());
                    move || decide(&base)
                });
                let Some(manifest) = base.manifest() else { return Err(not_found()) };
                let Some(artifacts) = decided.await?? else { return Ok(view(&manifest.artifacts)) };
                let draft = Draft {
                    refs: manifest.refs.clone(),
                    packs: manifest.packs.clone(),
                    committed_by: grant.committed_by.clone(),
                    via_device: grant.via_device.clone(),
                    anonymous: false,
                    tombstone: None,
                };
                let mut next = Manifest::after(Some(manifest), draft, clock::now_ms());
                next.manifest.artifacts = artifacts;
                let (repositories, known) = (&service.repositories, base.known.as_deref());
                let done = commit(repositories, &folder, known, next, Added::default(), started, Change::Push).await?;
                if let Outcome::Done(known) = done {
                    let answer = view(&known.manifest.artifacts);
                    let now = Snapshot { known: Some(known.clone()), packs: base.packs.clone() };
                    let facts = service.facts(&grant, &now, &known, ReceiptKind::Commit, Vec::new()).await;
                    if let Some(facts) = facts {
                        let service = service.clone();
                        service.tasks.clone().spawn(async move {
                            service.receipts.post(&ReceiptFacts { rid: random_hex::<16>(), ..facts }).await;
                        });
                    }
                    return Ok(answer);
                }
            }
            Err(Refusal::raced())
        });
        Ok(done.await??.unwrap_or_default())
    }

    pub async fn publish_artifact(self: &Arc<Self>, grant: Grant, body: &[u8]) -> Result<serde_json::Value, Refusal> {
        let asked: Publish = read(body)?;
        let is_title = !asked.title.trim().is_empty()
            && asked.title.len() <= limits::ARTIFACT_TITLE
            && !asked.title.chars().any(char::is_control);
        if !is_title || !is_hex(&asked.id, 32) || !is_path(&asked.path) {
            let message = "An artifact has a title, an id of its own and a path that is not hidden.";
            return Err(Refusal::new(400, "ARTIFACT_REQUEST_INVALID", message));
        }
        self.change_artifacts(grant, asked.id.clone(), move |open| publish(open, &asked)).await
    }

    pub async fn share_artifact(self: &Arc<Self>, grant: Grant, body: &[u8]) -> Result<serde_json::Value, Refusal> {
        let asked: Share = read(body)?;
        let id = asked.id.clone();
        let change = move |open: &Snapshot| {
            let mut artifacts = open.manifest().map_or_else(Vec::new, |manifest| manifest.artifacts.clone());
            let held = artifacts.iter_mut().find(|held| held.id == asked.id).ok_or_else(not_found)?;
            match change_key(asked.share, held.key.is_some()) {
                KeyChange::Make => held.key = Some(random_hex::<16>()),
                KeyChange::Drop if held.key.is_some() => held.key = None,
                KeyChange::Keep | KeyChange::Drop => return Ok(None),
            }
            Ok(Some(artifacts))
        };
        self.change_artifacts(grant, id, change).await
    }

    /// Takes it off the list, and its link with it. The files stay in the project.
    pub async fn remove_artifact(self: &Arc<Self>, grant: Grant, body: &[u8]) -> Result<serde_json::Value, Refusal> {
        let asked: Ask = read(body)?;
        let id = asked.id.clone();
        let change = move |open: &Snapshot| {
            let mut artifacts = open.manifest().map_or_else(Vec::new, |manifest| manifest.artifacts.clone());
            let before = artifacts.len();
            artifacts.retain(|held| held.id != asked.id);
            Ok((artifacts.len() < before).then_some(artifacts))
        };
        self.change_artifacts(grant, id, change).await
    }

    pub async fn artifacts(&self, grant: &Grant) -> Result<serde_json::Value, Refusal> {
        let open = self.manifest(grant).await?;
        let artifacts = open.iter().flat_map(|known| &known.manifest.artifacts);
        // Newest first.
        let mut all: Vec<&Artifact> = artifacts.collect();
        all.sort_by(|one, other| other.published_at.cmp(&one.published_at));
        Ok(serde_json::json!({ "artifacts": all.into_iter().map(member_view).collect::<Vec<_>>() }))
    }

    /// The artifact and its files, if whoever asks may see it. Always asks the bucket, so that a link that was taken
    /// back is closed on every server at once, and looks into the project only after that.
    async fn see(
        &self,
        grant: &Grant,
        asked: &Ask,
        is_member: bool,
    ) -> Result<(Artifact, Snapshot, Vec<Shown>), Refusal> {
        let known = self.manifest(grant).await?.ok_or_else(not_found)?;
        let held = known.manifest.artifacts.iter().find(|held| held.id == asked.id).ok_or_else(not_found)?.clone();
        if !show_artifact(is_member, held.key.is_some(), is_key(held.key.as_ref(), &asked.key)) {
            return Err(not_found());
        }
        let open = self.repositories.open(&grant.folder(), Some(known)).await?;
        let commit = ObjectId::from_hex(held.commit.as_bytes()).ok_or_else(not_found)?;
        tokio::task::spawn_blocking(move || {
            let files = shown(&open, commit, &held.path)?;
            if files.is_empty() { Err(not_found()) } else { Ok((held, open, files)) }
        })
        .await?
    }

    pub async fn open_artifact(
        &self,
        grant: &Grant,
        body: &[u8],
        is_member: bool,
    ) -> Result<serde_json::Value, Refusal> {
        let (held, _, files) = self.see(grant, &read(body)?, is_member).await?;
        let mut view = if is_member {
            member_view(&held)
        } else {
            serde_json::json!({ "title": held.title, "number": held.number, "publishedAt": held.published_at })
        };
        let files = files.iter().map(|file| serde_json::json!({ "path": file.path, "bytes": file.bytes }));
        view["files"] = files.collect();
        Ok(view)
    }

    pub async fn artifact_file(&self, grant: &Grant, body: &[u8], is_member: bool) -> Result<File, Refusal> {
        let asked: Ask = read(body)?;
        let (_, open, files) = self.see(grant, &asked, is_member).await?;
        let file = files.into_iter().find(|file| file.path == asked.path).ok_or_else(not_found)?;
        let bytes = tokio::task::spawn_blocking(move || open.need_kind(&file.id, Kind::Blob)).await??;
        Ok(File { kind: kind(&file.path), id: file.id, bytes: Bytes::from(bytes) })
    }
}
