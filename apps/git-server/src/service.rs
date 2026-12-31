//! What the server does for each kind of request, once the grant is good.

use crate::commit::{self, Added, Kind, Outcome, commit};
use crate::contract::{Grant, MovedRef, ReceiptFacts, ReceiptKind};
use crate::derive::{self, BlobFacts, listing_key, pointers_key};
use crate::fetch;
use crate::log;
use crate::manifest::{Draft, Manifest, Refs, moved, random_hex};
use crate::push::{self, Admission, Commands, Incoming, Push};
use crate::receipts::Receipts;
use crate::refusal::Refusal;
use crate::repository::{Known, Recent, Repositories, Snapshot, lock};
use crate::storage::Sort;
use crate::version::{self, VersionAsked, VersionNameAsked};
use crate::{clock, limits, tidy};
use bytes::Bytes;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tau_git_engine::names256::Names;
use tau_git_engine::{Error, ObjectId, ObjectId256};
use tokio::sync::{Semaphore, mpsc};
use tokio_util::task::TaskTracker;

pub struct Service {
    pub repositories: Repositories,
    pub receipts: Receipts,
    /// Work that goes on after its answer, and changes that must not stop when a client goes away.
    pub tasks: TaskTracker,
    pub is_stopping: AtomicBool,
    fetches_from_memory: bool,
    /// Pushes that are unpacked at once. Each may take a lot of memory.
    unpacking: Semaphore,
    /// Repositories that are being tidied, and whether another push came meanwhile.
    tidying: Mutex<HashMap<String, bool>>,
    /// The files at the newest branch tip of a few repositories, so that the next list reads only what changed.
    listed: Mutex<Recent<HashMap<ObjectId, BlobFacts>>>,
    /// The SHA-256 names of a few repositories' objects.
    named: Mutex<Recent<Names>>,
    /// Repositories that a caller reads at one generation over several requests.
    readings: Mutex<HashMap<String, (Arc<Snapshot>, Instant)>>,
}

pub struct Fetched {
    pub receipt: Option<String>,
    pub head: Bytes,
    pub pack: Option<mpsc::Receiver<Bytes>>,
}

pub struct Pushed {
    pub receipt: Option<String>,
    pub report: Bytes,
    pub had_history: bool,
}

/// A request to read files, as tau-api sends it.
#[derive(serde::Deserialize)]
#[serde(untagged)]
pub enum Reading {
    Run { args: Vec<String>, stdin: Option<String>, generation: u64, session: Option<String> },
    End { session: String, end: bool },
}

pub const RACES: u32 = 5;
const READINGS: Duration = Duration::from_secs(15);
/// What the lists' facts may take in memory, and what those of one file do.
const LISTED_BYTES: u64 = 32 << 20;
const LISTED_FILE_BYTES: u64 = 96;

/// What the names may take in memory, and what one does.
const NAMED_BYTES: u64 = 64 << 20;
const NAME_BYTES: u64 = 64;

impl Service {
    pub fn new(repositories: Repositories, receipts: Receipts, fetches_from_memory: bool) -> Self {
        let cores = std::thread::available_parallelism().map_or(1, usize::from);
        Self {
            tasks: repositories.filing.tasks.clone(),
            repositories,
            receipts,
            is_stopping: AtomicBool::new(false),
            fetches_from_memory,
            unpacking: Semaphore::new(cores.clamp(2, 8)),
            tidying: Mutex::default(),
            listed: Mutex::new(Recent::new(LISTED_BYTES)),
            named: Mutex::new(Recent::new(NAMED_BYTES)),
            readings: Mutex::default(),
        }
    }

    /// Refuses what this server must not serve now.
    pub fn check_route(&self, grant: &Grant) -> Result<(), Refusal> {
        let is_frozen = grant.route.frozen_until.is_some_and(|until| until * 1000.0 > clock::now_ms() as f64);
        if grant.route.store != "r2" || is_frozen {
            return Err(Refusal::frozen());
        }
        if grant.account.is_some() {
            return Err(Refusal::restarting("This project’s storage account is not served here yet; retry shortly."));
        }
        Ok(())
    }

    pub fn check_running(&self, message: &str) -> Result<(), Refusal> {
        if self.is_stopping.load(Relaxed) { Err(Refusal::restarting(message)) } else { Ok(()) }
    }

    /// The manifest as the bucket has it now, without its packs. Refuses a project that was deleted.
    pub async fn manifest(&self, grant: &Grant) -> Result<Option<Arc<Known>>, Refusal> {
        let known = self.repositories.current(&grant.folder()).await?;
        if known.as_ref().is_some_and(|known| known.manifest.tombstone.is_some()) {
            return Err(Refusal::deleted());
        }
        Ok(known)
    }

    pub async fn open(&self, grant: &Grant) -> Result<Snapshot, Refusal> {
        let folder = grant.folder();
        let known = self.repositories.current(&folder).await?;
        self.repositories.open(&folder, known).await
    }

    /// The repository without asking the bucket, if this machine holds it. Says whether it did, and so may be old.
    pub async fn open_held(&self, grant: &Grant) -> Result<(Snapshot, bool), Refusal> {
        let folder = grant.folder();
        if let Some(held) = self.repositories.held(&folder, grant.recorded_generation)
            && let Ok(open) = self.repositories.open(&folder, Some(held)).await
        {
            return Ok((open, true));
        }
        Ok((self.open(grant).await?, false))
    }

    /// The repository for a fetch: what the bucket has now, unless this server is set to answer from memory.
    pub async fn open_to_read(&self, grant: &Grant) -> Result<(Snapshot, bool), Refusal> {
        if self.fetches_from_memory { self.open_held(grant).await } else { Ok((self.open(grant).await?, false)) }
    }

    /// Answers a fetch. `is_held` says that `open` may be old: it then only gives an answer that the newest would give
    /// too, and everything else is asked again of what the bucket has.
    pub async fn fetch(
        self: &Arc<Self>,
        grant: &Grant,
        body: Bytes,
        (open, is_held): (Snapshot, bool),
    ) -> Result<Fetched, Refusal> {
        let ask = |open: &Arc<Snapshot>| {
            let (open, body) = (open.clone(), body.clone());
            tokio::task::spawn_blocking(move || fetch::answer(&open, &body))
        };
        let mut open = Arc::new(open);
        let mut answer = ask(&open).await?;
        if is_held && !answer.as_ref().is_ok_and(|answer| answer.is_lasting) {
            open = Arc::new(self.open(grant).await?);
            answer = ask(&open).await?;
        }
        let answer = answer?;
        let receipt = self.repair(grant, &open).await;
        let Some(sending) = answer.pack else { return Ok(Fetched { receipt, head: answer.head, pack: None }) };
        // Few parts wait for a slow client. The rest stays where it is, on disk.
        let (send, receive) = mpsc::channel(16);
        let project = grant.project.clone();
        self.tasks.spawn_blocking(move || {
            if let Err(error) = sending.write(&open, |part| send.blocking_send(part).is_ok()) {
                log::error(
                    "A pack could not be put together",
                    &[("projectId", project.into()), ("cause", error.to_string().into())],
                );
                sending.fail(|part| send.blocking_send(part).is_ok());
            }
        });
        Ok(Fetched { receipt, head: answer.head, pack: Some(receive) })
    }

    /// Takes in a push. `is_over` says that it had more bytes than were read, and `is_held` that `base` may be old.
    ///
    /// An old base can only cost time. A push that is accepted on it cannot replace the newer manifest, and one that is
    /// not accepted is decided again on what the bucket has.
    pub async fn push(
        self: &Arc<Self>,
        grant: Grant,
        body: Bytes,
        is_over: bool,
        (base, is_held): (Snapshot, bool),
    ) -> Result<Pushed, Refusal> {
        if is_held {
            let (pushed, is_landed) = self.push_on(grant.clone(), body.clone(), is_over, base).await?;
            if is_landed {
                return Ok(pushed);
            }
            let base = self.open(&grant).await?;
            return Ok(self.push_on(grant, body, is_over, base).await?.0);
        }
        Ok(self.push_on(grant, body, is_over, base).await?.0)
    }

    /// The answer, and whether the push changed the repository.
    async fn push_on(
        self: &Arc<Self>,
        grant: Grant,
        body: Bytes,
        is_over: bool,
        base: Snapshot,
    ) -> Result<(Pushed, bool), Refusal> {
        let had_history = base.manifest().is_some_and(|manifest| {
            manifest.refs.keys().any(|name| name.starts_with("refs/heads/") || name.starts_with("refs/tags/"))
        });
        let commands = Commands::parse(&body).map_err(|cause| Refusal {
            cause: Some(cause.into()),
            ..Refusal::new(422, "GIT_PUSH_NOT_COMMITTABLE", "This is not a push.")
        })?;
        if commands.list.is_empty() {
            // `git push` first sends an empty one, to find out whether it may.
            let receipt = self.repair(&grant, &base).await;
            return Ok((Pushed { receipt, report: Bytes::new(), had_history }, false));
        }
        let refuse = |report| Ok((Pushed { receipt: None, report, had_history }, false));
        let used = base.manifest().map_or(0, Manifest::pack_bytes);
        let room = grant.remaining_bytes.min(limits::REPOSITORY_BYTES.saturating_sub(used)) + limits::OVERRUN_BYTES;
        if is_over || body.len() as u64 > room {
            let message = format!("fatal: {}\n", push::TOO_MUCH);
            return refuse(commands.report(push::TOO_MUCH, Some("unpacker error"), &message));
        }
        let commands = Arc::new(commands);
        let pack = body.slice(commands.pack_at..);
        let base = Arc::new(base);
        let incoming = if pack.is_empty() {
            Ok(Incoming::none())
        } else {
            let _turn = self.unpacking.acquire().await.map_err(Refusal::failed)?;
            let base = base.clone();
            tokio::task::spawn_blocking(move || Incoming::read(pack, &base)).await?
        };
        let incoming = match incoming {
            Ok(incoming) => Arc::new(incoming),
            Err(Error::TooLarge("object size")) => {
                return refuse(refused(&commands, push::refuse_large_file()));
            }
            Err(error) => {
                let (unpack, message) = push::unpack_failure(error);
                return refuse(commands.report(&unpack, Some("unpacker error"), &message));
            }
        };
        self.check_running("This server is restarting; retry the push.")?;
        // From here on the client may go away: a change that has begun is finished.
        let service = self.clone();
        let landed = self.tasks.spawn(async move {
            let landed = service.land(&grant, &commands, &incoming, base).await?;
            let receipt = match &landed {
                Landed::Yes { before, now } => service.committed(&grant, before, now).await,
                Landed::Already(open) => service.repair(&grant, open).await,
                Landed::No(_) => None,
            };
            let is_landed = matches!(landed, Landed::Yes { .. });
            let report = match landed {
                Landed::No(admission) => refused(&commands, admission),
                _ => commands.report("ok", None, ""),
            };
            Ok::<_, Refusal>((receipt, report, is_landed))
        });
        let (receipt, report, is_landed) = landed.await??;
        Ok((Pushed { receipt, report, had_history }, is_landed))
    }

    /// Decides on the push and makes it durable. If another change comes first, decides again on what that one left.
    async fn land(
        self: &Arc<Self>,
        grant: &Grant,
        commands: &Arc<Commands>,
        incoming: &Arc<Incoming>,
        mut base: Arc<Snapshot>,
    ) -> Result<Landed, Refusal> {
        let folder = grant.folder();
        // Changes of one repository wait for each other here, where it costs nothing, and not at the bucket.
        let _writer = self.repositories.writer(&folder).await;
        let started = clock::now_ms();
        for race in 0..RACES {
            let read = if race == 0 { base.known.clone() } else { self.repositories.current(&folder).await? };
            let newest = self.repositories.newest(&folder, read);
            if newest.as_ref().map(|known| &known.etag) != base.known.as_ref().map(|known| &known.etag) {
                base = Arc::new(self.repositories.open(&folder, newest).await?);
            }
            if base.manifest().is_some_and(Manifest::is_fence) && !grant.route.authoritative {
                return Err(Refusal::frozen());
            }
            let admission = tokio::task::spawn_blocking({
                let (commands, incoming, base, grant) =
                    (commands.clone(), incoming.clone(), base.clone(), grant.clone());
                move || Push { commands: &commands, incoming: &incoming, grant: &grant }.admit(&base)
            })
            .await?;
            let admission = admission.unwrap_or_else(|error| {
                log::warn(
                    "A push could not be checked",
                    &[("projectId", grant.project.clone().into()), ("cause", error.to_string().into())],
                );
                push::check_failed()
            });
            let (refs, is_anonymous) = match admission {
                Admission::Refused { .. } => return Ok(Landed::No(admission)),
                Admission::Accepted { refs: None, .. } => return Ok(Landed::Already(base)),
                Admission::Accepted { refs: Some(refs), is_anonymous } => (refs, is_anonymous),
            };
            let (mut packs, files) = with_pointers(&base);
            if let Some(held) = &incoming.pack {
                packs.push(held.listed.clone());
            }
            if race == 0 {
                self.list_files(&folder, &base, incoming, &refs);
            }
            let draft = Draft {
                refs,
                packs,
                committed_by: grant.committed_by.clone(),
                via_device: grant.via_device.clone(),
                anonymous: is_anonymous,
                tombstone: None,
            };
            let next = Manifest::after(base.manifest(), draft, clock::now_ms());
            let pack = incoming.pack.as_deref().map(|held| (held, &incoming.index));
            let base_known = base.known.as_deref();
            let done =
                commit(&self.repositories, &folder, base_known, next, Added { files, pack }, started, Kind::Push)
                    .await?;
            if let Outcome::Done(known) = done {
                let mut packs = base.packs.clone();
                if let Some(held) = &incoming.pack {
                    self.repositories.keep_pack(&folder, held);
                    packs.insert(0, held.clone());
                }
                let now = Snapshot { known: Some(known), packs };
                return Ok(Landed::Yes { before: base, now: Arc::new(now) });
            }
        }
        Err(Refusal::raced())
    }

    /// After a change: the receipt for it, and the work that can wait.
    async fn committed(self: &Arc<Self>, grant: &Grant, before: &Snapshot, now: &Arc<Snapshot>) -> Option<String> {
        let none = Refs::new();
        let (Some(known), old) = (&now.known, before.manifest().map_or(&none, |manifest| &manifest.refs)) else {
            return None;
        };
        let moved = moved(old, &known.manifest.refs)
            .into_iter()
            .map(|moved| MovedRef {
                name: moved.name,
                before: moved.before.map(|id| id.to_string()),
                after: moved.after.map(|id| id.to_string()),
            })
            .collect();
        self.mark_old_lists(grant.folder(), old.clone(), known.manifest.refs.clone());
        let facts = self.facts(grant, now, known, ReceiptKind::Commit, moved).await;
        self.tidy(grant.clone(), known.manifest.packs.len());
        facts.map(|facts| self.receipts.keys.sign_receipt(&facts))
    }

    /// The receipt that brings the API up to date, if it is behind.
    pub async fn repair(&self, grant: &Grant, open: &Snapshot) -> Option<String> {
        let known = open.known.as_ref().filter(|known| known.manifest.generation > grant.recorded_generation)?;
        let all = known.manifest.refs.iter().map(|(name, held)| MovedRef {
            name: name.clone(),
            before: None,
            after: Some(held.oid.to_string()),
        });
        let facts = self.facts(grant, open, known, ReceiptKind::Repair, all.collect()).await;
        facts.map(|facts| self.receipts.keys.sign_receipt(&facts))
    }

    /// Without the list of large files there is no receipt. The next request makes up for it.
    pub async fn facts(
        &self,
        grant: &Grant,
        open: &Snapshot,
        known: &Known,
        kind: ReceiptKind,
        moved_refs: Vec<MovedRef>,
    ) -> Option<ReceiptFacts> {
        let large = match derive::large_files(&self.repositories, &grant.folder(), open).await {
            Ok(large) => large,
            Err(refusal) => {
                log::warn(
                    "The large files of a project could not be listed",
                    &[("projectId", grant.project.clone().into()), ("cause", refusal.cause.into())],
                );
                return None;
            }
        };
        Some(ReceiptFacts {
            rid: grant.rid.clone(),
            kind,
            owner: grant.owner.clone(),
            project: grant.project.clone(),
            generation: known.manifest.generation,
            incarnation: known.manifest.incarnation.clone(),
            manifest_sha256: known.digest.clone(),
            moved_refs,
            materialized_tags: [],
            reachable_lfs_oids: large,
            retained_bytes: None,
        })
    }

    /// Lists the files at the branches a push moves, for whoever shows them. Does not hold up the push: a list that is
    /// not there yet, or that belongs to a push that lost, is only a list less or more.
    fn list_files(self: &Arc<Self>, folder: &str, base: &Arc<Snapshot>, incoming: &Arc<Incoming>, refs: &Refs) {
        const MOST: usize = 8;
        let none = Refs::new();
        let mut moved = moved(base.manifest().map_or(&none, |manifest| &manifest.refs), refs);
        moved.retain(|moved| moved.name.starts_with("refs/heads/"));
        moved.sort_by_key(|moved| !matches!(moved.name.as_str(), "refs/heads/main" | "refs/heads/master"));
        let mut commits: Vec<ObjectId> = Vec::new();
        for id in moved.iter().filter_map(|moved| moved.after) {
            if !commits.contains(&id) && commits.len() < MOST {
                commits.push(id);
            }
        }
        if commits.is_empty() {
            return;
        }
        let mut packs = base.packs.clone();
        packs.splice(0..0, incoming.pack.clone());
        let (service, folder) = (self.clone(), folder.to_owned());
        self.tasks.spawn(async move {
            let mut known = lock(&service.listed).remove(&folder).unwrap_or_default();
            let lists = tokio::task::spawn_blocking(move || {
                let open = Snapshot { known: None, packs };
                let lists = commits.into_iter().map(|id| (id, derive::listing(&open, id, &mut known)));
                let lists: Vec<_> = lists.collect();
                (lists, known)
            });
            let Ok((lists, known)) = lists.await else { return };
            let size = known.len() as u64 * LISTED_FILE_BYTES;
            lock(&service.listed).put(&folder, known, size);
            for (id, list) in lists {
                let written = match list {
                    Ok(Some(bytes)) => {
                        let storage = &service.repositories.storage;
                        storage
                            .create(&folder, &listing_key(&id), bytes, Sort::Plain)
                            .await
                            .map(|_| ())
                            .err()
                            .map(|error| error.to_string())
                    }
                    Ok(None) => Some("it is too long".into()),
                    Err(error) => Some(error.to_string()),
                };
                if let Some(cause) = written {
                    log::warn("A list of files was not written", &[("cause", cause.into())]);
                }
            }
        });
    }

    /// Notes when a list stopped being the newest one, so that it is kept for its time from then on.
    fn mark_old_lists(self: &Arc<Self>, folder: String, before: Refs, after: Refs) {
        let live: HashSet<ObjectId> = after.values().map(|held| held.oid).collect();
        let old: HashSet<ObjectId> = before
            .into_iter()
            .filter(|(name, held)| name.starts_with("refs/heads/") && !live.contains(&held.oid))
            .map(|(_, held)| held.oid)
            .collect();
        let service = self.clone();
        let at = clock::now_ms();
        self.tasks.spawn(async move {
            for id in old {
                let key = format!("retired-listings/{at}-{id}");
                if let Err(error) = service.repositories.storage.put(&folder, &key, Bytes::new(), Sort::Plain).await {
                    log::warn("An old list of files was not marked", &[("cause", error.to_string().into())]);
                }
            }
        });
    }

    /// Joins packs and sweeps, once there are too many. One at a time for each repository.
    fn tidy(self: &Arc<Self>, grant: Grant, packs: usize) {
        let folder = grant.folder();
        if packs <= limits::PACKS || self.is_stopping.load(Relaxed) {
            return;
        }
        {
            let mut tidying = lock(&self.tidying);
            if let Some(again) = tidying.get_mut(&folder) {
                *again = true;
                return;
            }
            tidying.insert(folder.clone(), false);
        }
        let service = self.clone();
        self.tasks.spawn(async move {
            loop {
                let outcome = service.tidy_once(&grant, &folder).await;
                let metric = if outcome.is_ok() { "ok" } else { "error" };
                service.repositories.metrics.sweeps.with_label_values(&[metric]).inc();
                if let Err(refusal) = outcome {
                    let cause = refusal.cause.unwrap_or(refusal.message);
                    log::warn(
                        "Packs could not be joined or swept; the next push tries again",
                        &[("projectId", grant.project.clone().into()), ("cause", cause.into())],
                    );
                }
                let mut tidying = lock(&service.tidying);
                match tidying.get_mut(&folder) {
                    Some(again) if *again && !service.is_stopping.load(Relaxed) => *again = false,
                    _ => {
                        tidying.remove(&folder);
                        return;
                    }
                }
            }
        });
    }

    async fn tidy_once(&self, grant: &Grant, folder: &str) -> Result<(), Refusal> {
        let Some(joined) = tidy::join(&self.repositories, folder).await? else { return Ok(()) };
        if let Some(known) = &joined.known
            && let Some(facts) = self.facts(grant, &joined, known, ReceiptKind::Commit, Vec::new()).await
        {
            // The push's own receipt has used the grant's id.
            self.receipts.post(&ReceiptFacts { rid: random_hex::<16>(), ..facts }).await;
        }
        if let Some((known, kept)) = tidy::sweep(&self.repositories, folder).await? {
            let facts = ReceiptFacts {
                rid: grant.rid.clone(),
                kind: ReceiptKind::Retained,
                owner: grant.owner.clone(),
                project: grant.project.clone(),
                generation: known.manifest.generation,
                incarnation: known.manifest.incarnation.clone(),
                manifest_sha256: known.digest.clone(),
                moved_refs: Vec::new(),
                materialized_tags: [],
                reachable_lfs_oids: Vec::new(),
                retained_bytes: Some(kept),
            };
            self.receipts.post(&facts).await;
        }
        Ok(())
    }

    /// Removes the line of a conflict that is decided. Nothing else is ever removed.
    pub async fn remove_ref(self: &Arc<Self>, grant: Grant) -> Result<serde_json::Value, Refusal> {
        let name = grant.reference.clone().unwrap_or_default();
        let is_line = name.strip_prefix("refs/heads/conflicts/").is_some_and(|rest| !rest.is_empty());
        if !is_line || !crate::manifest::is_ref_name(&name) {
            let message = "Only a conflict line (refs/heads/conflicts/*) can be removed; a version is never removed.";
            return Err(Refusal::new(400, "GIT_REF_NOT_REMOVABLE", message));
        }
        self.check_running("This server is restarting; retry the removal.")?;
        let service = self.clone();
        let done = self.tasks.spawn(async move {
            let folder = grant.folder();
            let _writer = service.repositories.writer(&folder).await;
            let base = service.open(&grant).await?;
            let mut refs = base.manifest().map_or_else(Refs::new, |manifest| manifest.refs.clone());
            let Some(held) = refs.remove(&name) else {
                return Err(Refusal::new(404, "GIT_REF_NOT_FOUND", format!("This repository has no {name}.")));
            };
            let tip = held.oid.to_string();
            if grant.tip.as_ref().is_some_and(|expected| *expected != tip) {
                return Err(Refusal::raced());
            }
            if base.manifest().is_some_and(Manifest::is_fence) && !grant.route.authoritative {
                return Err(Refusal::frozen());
            }
            let (packs, files) = with_pointers(&base);
            let draft = Draft {
                refs,
                packs,
                committed_by: grant.committed_by.clone(),
                via_device: grant.via_device.clone(),
                anonymous: false,
                tombstone: None,
            };
            let now = clock::now_ms();
            let added = Added { files, pack: None };
            let next = Manifest::after(base.manifest(), draft, now);
            let repositories = &service.repositories;
            let done = commit(repositories, &folder, base.known.as_deref(), next, added, now, Kind::Push).await?;
            let Outcome::Done(known) = done else { return Err(Refusal::raced()) };
            let generation = known.manifest.generation;
            let now = Arc::new(Snapshot { known: Some(known), packs: base.packs.clone() });
            let receipt = service.committed(&grant, &base, &now).await;
            Ok(serde_json::json!({ "ref": name, "tip": tip, "generation": generation, "receipt": receipt }))
        });
        let mut answer = done.await??;
        if answer["receipt"].is_null() {
            answer.as_object_mut().map(|answer| answer.remove("receipt"));
        }
        Ok(answer)
    }

    /// Leaves the repository as a server needs it that reads only files.
    pub async fn settle(self: &Arc<Self>, grant: Grant) -> Result<serde_json::Value, Refusal> {
        self.check_running("This server is restarting; retry shortly.")?;
        let service = self.clone();
        let done = self.tasks.spawn(async move { commit::settle(&service.repositories, &grant.folder()).await });
        Ok(serde_json::json!({ "generation": done.await?? }))
    }

    pub async fn tombstone(self: &Arc<Self>, grant: Grant) -> Result<serde_json::Value, Refusal> {
        self.check_running("This server is restarting; retry the deletion.")?;
        let service = self.clone();
        let done = self
            .tasks
            .spawn(async move { commit::tombstone(&service.repositories, &grant.folder(), &grant.committed_by).await });
        let known = done.await??;
        serde_json::to_value(&known.manifest.tombstone).map_err(Refusal::failed)
    }

    /// Stores the picture that catalogues show.
    pub async fn preview(&self, grant: &Grant, body: Bytes) -> Result<serde_json::Value, Refusal> {
        const KEY: &str = "catalog-preview.webp";
        let hash: String = Sha256::digest(&body).iter().map(|byte| format!("{byte:02x}")).collect();
        if grant.body_sha256.as_ref() != Some(&hash) {
            return Err(Refusal::new(400, "PROJECT_PREVIEW_INVALID", "The preview is not the one granted."));
        }
        let (storage, folder) = (&self.repositories.storage, grant.folder());
        let is_written = if grant.create_only == Some(true) {
            storage.create(&folder, KEY, body, Sort::Preview).await?
        } else {
            storage.put(&folder, KEY, body, Sort::Preview).await?;
            true
        };
        Ok(serde_json::json!({ "lost": !is_written }))
    }

    /// One version, or a folder of it, for whoever has its SHA-256 name.
    pub async fn version(&self, grant: &Grant, body: &[u8]) -> Result<Bytes, Refusal> {
        let asked: VersionAsked = serde_json::from_slice(body)
            .map_err(|_| Refusal::bad_read("A request for a version names it and a folder."))?;
        let Some(name) = ObjectId256::from_hex(asked.name.as_bytes()) else { return Err(Refusal::no_version()) };
        self.with_names(grant, move |open, names| version::pack(open, names, name, &asked.folder)).await
    }

    /// The SHA-256 name of a version.
    pub async fn version_name(&self, grant: &Grant, body: &[u8]) -> Result<serde_json::Value, Refusal> {
        let asked: VersionNameAsked = serde_json::from_slice(body)
            .map_err(|_| Refusal::bad_read("A request for a version's name names its commit."))?;
        let Some(commit) = ObjectId::from_hex(asked.commit.as_bytes()) else { return Err(Refusal::no_version()) };
        let name = self.with_names(grant, move |open, names| version::name(open, names, commit)).await?;
        Ok(serde_json::json!({ "name": name.to_string() }))
    }

    /// Brings the names of a repository's objects up to date and lets `work` use them. The stored names are a copy that
    /// can be lost at any time: they are then worked out again, which reads the whole history once.
    async fn with_names<T: Send + 'static>(
        &self,
        grant: &Grant,
        work: impl FnOnce(&Snapshot, &Names) -> Result<T, Refusal> + Send + 'static,
    ) -> Result<T, Refusal> {
        let folder = grant.folder();
        let open = self.open(grant).await?;
        let held = lock(&self.named).remove(&folder);
        let mut names = match held {
            Some(names) => names,
            None => match self.repositories.storage.get(&folder, version::NAMES_KEY).await? {
                Some(found) => version::read_names(&found.bytes().await?),
                None => Names::default(),
            },
        };
        let _turn = self.unpacking.acquire().await.map_err(Refusal::failed)?;
        let (names, file, answer) = tokio::task::spawn_blocking(move || {
            let before = names.iter().count();
            version::add_names(&open, &mut names)?;
            let is_new = names.iter().count() > before;
            let file = is_new.then(|| version::write_names(&names));
            let answer = work(&open, &names);
            Ok::<_, Refusal>((names, file, answer))
        })
        .await??;
        if let Some(file) = file
            && let Err(error) = self.repositories.storage.put(&folder, version::NAMES_KEY, file, Sort::Plain).await
        {
            log::warn("The names of versions were not written", &[("cause", error.to_string().into())]);
        }
        let size = names.iter().count() as u64 * NAME_BYTES;
        lock(&self.named).put(&folder, names, size);
        answer
    }

    pub async fn read(&self, grant: &Grant, body: &[u8]) -> Result<Bytes, Refusal> {
        const REFUSED: &str = "A git read names its arguments and generation.";
        let reading: Reading = serde_json::from_slice(body).map_err(|_| Refusal::bad_read(REFUSED))?;
        let key = |session: &str| format!("{}{session}", grant.folder());
        let (args, stdin, generation, session) = match reading {
            Reading::Run { args, stdin, generation, session } => (args, stdin.unwrap_or_default(), generation, session),
            Reading::End { session, end: true } => {
                lock(&self.readings).remove(&key(&session));
                return Ok(Bytes::new());
            }
            Reading::End { .. } => return Err(Refusal::bad_read(REFUSED)),
        };
        let held = session.as_ref().and_then(|session| {
            let mut readings = lock(&self.readings);
            readings.retain(|_, (_, used)| used.elapsed() < READINGS);
            let (open, used) = readings.get_mut(&key(session))?;
            *used = Instant::now();
            Some(open.clone())
        });
        let open = match held {
            Some(open) => open,
            None => {
                // A generation never changes, so the one asked for is as good from memory.
                let (open, is_held) = self.open_to_read(grant).await?;
                let is_it = open.manifest().is_some_and(|manifest| manifest.generation == generation);
                Arc::new(if is_held && !is_it { self.open(grant).await? } else { open })
            }
        };
        if open.manifest().map_or(0, |manifest| manifest.generation) != generation {
            let message = "The repository moved while it was being read; retry.";
            return Err(Refusal::new(409, "GIT_REVISION_MOVED", message));
        }
        if let Some(session) = &session {
            lock(&self.readings).insert(key(session), (open.clone(), Instant::now()));
        }
        match tokio::task::spawn_blocking(move || crate::read::run(&open, &args, &stdin)).await? {
            None => Err(Refusal::bad_read("Only read-only git commands are served.")),
            Some(Ok(out)) => Ok(out.into()),
            // Git fails as well when a name leads nowhere.
            Some(Err(error)) => Err(Refusal::failed(error)),
        }
    }
}

enum Landed {
    Yes {
        before: Arc<Snapshot>,
        now: Arc<Snapshot>,
    },
    /// Every branch was where the push wants it.
    Already(Arc<Snapshot>),
    No(Admission),
}

fn refused(commands: &Commands, admission: Admission) -> Bytes {
    match admission {
        Admission::Refused { reason, messages } => commands.report("ok", Some(reason), &messages),
        Admission::Accepted { .. } => commands.report("ok", None, ""),
    }
}

/// The listed packs, each with its number of large files where that has been found out since, and the files that then
/// have to be stored with it.
fn with_pointers(open: &Snapshot) -> (Vec<crate::manifest::ListedPack>, commit::Files) {
    let mut files = Vec::new();
    let mut packs = open.manifest().map_or_else(Vec::new, |manifest| manifest.packs.clone());
    for listed in packs.iter_mut().filter(|listed| listed.pointers.is_none()) {
        let held = open.packs.iter().find(|held| held.listed.key == listed.key);
        if let Some(names) = held.and_then(|held| held.pointers.get()) {
            listed.pointers = u32::try_from(names.len()).ok();
            if !names.is_empty() {
                files.push((pointers_key(&listed.key), names.join("\n").into(), Sort::Plain));
            }
        }
    }
    (packs, files)
}
