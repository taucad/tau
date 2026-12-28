//! Makes a change durable: first every file, then the manifest that names them, and only if that manifest is still the
//! one the change was decided on. The proved `writer_step` says what comes next after each event; this carries it out.

use crate::derive::pointers_key;
use crate::manifest::{Manifest, Next};
use crate::refusal::Refusal;
use crate::repository::{Known, Repositories, StoredPack, index_key};
use crate::storage::{Read, Sort, Write};
use crate::{clock, limits};
use bytes::Bytes;
use futures_util::StreamExt;
use futures_util::future::BoxFuture;
use futures_util::stream::FuturesUnordered;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tau_git_rules::{Phase, Writer, WriterEffect, WriterEvent, writer_step};

pub enum Outcome {
    Done(Arc<Known>),
    /// Another change came first. The caller decides again on the manifest that is there now.
    Lost,
}

/// Who changes a manifest, for the numbers.
#[derive(Clone, Copy)]
pub enum Kind {
    Push,
    Join,
    Tombstone,
}

impl Kind {
    const fn text(self) -> &'static str {
        match self {
            Self::Push => "push",
            Self::Join => "compaction",
            Self::Tombstone => "fence",
        }
    }
}

/// Files to be stored before a manifest may name them.
pub type Files = Vec<(String, Bytes, Sort)>;

/// The files of a pack.
pub fn pack_files(held: &StoredPack, index: Bytes) -> Files {
    let key = &held.listed.key;
    let pack = held.bytes.clone();
    let mut files = vec![(key.clone(), pack, Sort::Plain), (index_key(key), index, Sort::Plain)];
    if let Some(pointers) = held.pointers.get().filter(|pointers| !pointers.is_empty()) {
        files.push((pointers_key(key), pointers.join("\n").into(), Sort::Plain));
    }
    files
}

/// Stores `files`, then puts `next` in the place of `base`.
///
/// `started` is when the first file of this change was stored, also if that was for an attempt that lost. A sweep takes
/// a file that nothing lists once it is a day old, so a change that has been going on for too long is given up.
pub async fn commit(
    repositories: &Repositories,
    folder: &str,
    base: Option<&Known>,
    next: Next,
    mut files: Files,
    started: u64,
    kind: Kind,
) -> Result<Outcome, Refusal> {
    let begun = Instant::now();
    let phase = |name: &str, since: Instant| {
        let seconds = since.elapsed().as_secs_f64();
        repositories.metrics.commit_seconds.with_label_values(&[name, kind.text()]).observe(seconds);
    };
    let attempt = |outcome: &str| {
        phase("total", begun);
        repositories.metrics.commit_attempts.with_label_values(&[outcome, kind.text()]).inc();
    };
    if let Some((key, bytes)) = next.log {
        files.push((key, bytes.into(), Sort::Json));
    }
    let manifest = next.manifest;
    let bytes = manifest.encode();
    let known = |etag: String| Arc::new(Known::new(manifest.clone(), &bytes, etag));
    // Time that earlier attempts took is no longer there.
    let deadline = limits::COMMIT_DEADLINE_MS.saturating_sub(clock::now_ms().saturating_sub(started));
    let idle = Writer { phase: Phase::Idle, left: 0, started: 0 };
    let mut step = writer_step(idle, WriterEvent::Admitted, files.len() as u64, clock::now_ms(), deadline);
    let mut puts: FuturesUnordered<BoxFuture<'_, Result<(), object_store::Error>>> = FuturesUnordered::new();
    for (key, bytes, sort) in files {
        puts.push(Box::pin(async move { repositories.storage.put(folder, &key, bytes, sort).await }));
    }
    let mut etag = String::new();
    loop {
        let event = match step.effect {
            WriterEffect::Confirm => {
                let known = known(etag);
                repositories.remember(folder, &known);
                attempt("committed");
                repositories.metrics.repository_bytes.with_label_values(&[""; 0]).observe(manifest.pack_bytes() as f64);
                return Ok(Outcome::Done(known));
            }
            WriterEffect::TryLater => {
                attempt("lost_race");
                repositories.metrics.conflicts.inc();
                return Ok(Outcome::Lost);
            }
            WriterEffect::Nothing => match puts.next().await {
                Some(Ok(())) => WriterEvent::Stored,
                Some(Err(error)) => {
                    attempt("error");
                    return Err(error.into());
                }
                None => return Err(Refusal::failed("the writer waits for a file that was not to be stored")),
            },
            WriterEffect::WriteManifest => {
                phase("object_puts", begun);
                let asked = Instant::now();
                let replaces = base.map(|base| base.etag.as_str());
                let answer = repositories.storage.write_manifest(folder, bytes.clone(), replaces).await;
                phase("manifest_write", asked);
                match answer {
                    Write::Won { etag: new } => {
                        etag = new;
                        WriterEvent::Won
                    }
                    Write::Lost => WriterEvent::Lost,
                    Write::NoAnswer(cause) => {
                        crate::log::warn("A manifest was written without an answer", &[("cause", cause.into())]);
                        WriterEvent::NoAnswer
                    }
                }
            }
            WriterEffect::ReadManifest => match read_again(repositories, folder).await? {
                Some((found, tag)) if found == bytes => {
                    etag = tag;
                    WriterEvent::SawOurs
                }
                _ => WriterEvent::SawAnother,
            },
        };
        step = writer_step(step.next, event, 0, clock::now_ms(), deadline);
    }
}

/// Reads the manifest, with patience: until it is read, nobody can say whether the change landed.
async fn read_again(repositories: &Repositories, folder: &str) -> Result<Option<(Bytes, String)>, Refusal> {
    let mut wait = Duration::from_millis(200);
    loop {
        match repositories.storage.read_manifest(folder, None).await {
            Ok(Read::Found { bytes, etag }) => return Ok(Some((bytes, etag))),
            Ok(Read::Absent | Read::Same) => return Ok(None),
            Err(error) if wait > Duration::from_secs(4) => return Err(error.into()),
            Err(_) => tokio::time::sleep(wait).await,
        }
        wait *= 2;
    }
}

/// Marks the project as deleted. From then on nothing is written to it, and the purge removes it later.
pub async fn tombstone(repositories: &Repositories, folder: &str, by: &str) -> Result<Arc<Known>, Refusal> {
    for _ in 0..3 {
        let base = repositories.current(folder).await?;
        if let Some(base) = &base
            && base.manifest.tombstone.is_some()
        {
            return Ok(base.clone());
        }
        let now = clock::now_ms();
        let next = Manifest::tombstone(base.as_ref().map(|base| &base.manifest), by, now);
        if let Outcome::Done(known) =
            commit(repositories, folder, base.as_deref(), next, Vec::new(), now, Kind::Tombstone).await?
        {
            return Ok(known);
        }
    }
    Err(Refusal::raced())
}
