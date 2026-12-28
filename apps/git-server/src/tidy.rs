//! Keeps the number of packs small, and deletes what no manifest needs any more. Runs after the answer to a push.

use crate::commit::{Kind, Outcome, commit, pack_files};
use crate::manifest::{Draft, JOINER, ListedPack, Manifest, random_hex};
use crate::refusal::Refusal;
use crate::repository::{Known, Repositories, Snapshot, StoredPack, stored_limits};
use crate::storage::Sort;
use crate::{clock, limits, repack};
use bytes::Bytes;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Write;
use std::sync::{Arc, OnceLock};
use tau_git_engine::history::{self, Needed, Shallow};
use tau_git_engine::object::{Commit, Link};
use tau_git_engine::pack::{self, Built, Choice, Pack};
use tau_git_engine::{Error, ObjectId, Objects};
use tau_git_rules::{join_pack, may_delete};

/// Joins the newest packs into one, as the rule says, if there are too many. The branches stay as they are, and every
/// object stays: what is joined holds all that its parts held, so nothing can refer to an object that is gone.
pub async fn join(repositories: &Repositories, folder: &str) -> Result<Option<Snapshot>, Refusal> {
    let known = repositories.current(folder).await?;
    let Some(manifest) = known.as_ref().map(|known| &known.manifest) else { return Ok(None) };
    if manifest.packs.len() <= limits::PACKS || manifest.tombstone.is_some() || manifest.is_fence() {
        return Ok(None);
    }
    let snapshot = repositories.open(folder, known.clone()).await?;
    let mut size = 0;
    let mut count = 0;
    for held in &snapshot.packs {
        if count > 0 && !join_pack(size, held.listed.bytes) {
            break;
        }
        size += held.listed.bytes;
        count += 1;
    }
    if count < 2 {
        return Ok(None);
    }
    let parts: Vec<Arc<StoredPack>> = snapshot.packs[..count].to_vec();
    // Known now, so that the joined pack need not be read for them.
    crate::derive::large_files(repositories, folder, &snapshot).await?;
    let (joined, index) = tokio::task::spawn_blocking({
        let (parts, snapshot) = (parts.clone(), Snapshot { known: None, packs: snapshot.packs });
        move || join_parts(&snapshot, &parts)
    })
    .await??;
    let joined = Arc::new(joined);
    let started = clock::now_ms();
    let gone: HashSet<&str> = parts.iter().map(|part| part.listed.key.as_str()).collect();
    // How long a pack is still kept counts from this mark, so it comes before the manifest that drops the pack.
    let mut files = pack_files(&joined, index);
    for key in &gone {
        let name = key.strip_prefix("packs/").unwrap_or(key);
        files.push((format!("retired/{started}-{name}"), Bytes::new(), Sort::Plain));
    }
    for (key, bytes, sort) in files {
        repositories.storage.put(folder, &key, bytes, sort).await?;
    }
    let _writer = repositories.writer(folder).await;
    let base = repositories.newest(folder, repositories.current(folder).await?);
    let Some(base) = base else { return Ok(None) };
    let is_same = base.manifest.tombstone.is_none()
        && !base.manifest.is_fence()
        && known.is_some_and(|known| known.manifest.incarnation == base.manifest.incarnation)
        && gone.iter().all(|key| base.manifest.packs.iter().any(|pack| pack.key == **key));
    if !is_same {
        return Ok(None);
    }
    // In the place of its parts, so that packs stay in the order they came.
    let mut packs = Vec::new();
    for listed in &base.manifest.packs {
        if !gone.contains(listed.key.as_str()) {
            packs.push(listed.clone());
        } else if !packs.contains(&joined.listed) {
            packs.push(joined.listed.clone());
        }
    }
    let draft = Draft {
        refs: base.manifest.refs.clone(),
        packs,
        committed_by: JOINER.into(),
        via_device: None,
        anonymous: false,
        tombstone: None,
    };
    let next = Manifest::after(Some(&base.manifest), draft, clock::now_ms());
    match commit(repositories, folder, Some(&base), next, Vec::new(), started, Kind::Join).await? {
        Outcome::Done(known) => {
            repositories.keep_pack(folder, &joined);
            repositories.open(folder, Some(known)).await.map(Some)
        }
        Outcome::Lost => Ok(None),
    }
}

fn join_parts(open: &Snapshot, parts: &[Arc<StoredPack>]) -> Result<(StoredPack, Bytes), Refusal> {
    let packs: Vec<&Pack<Bytes>> = parts.iter().map(|part| &part.pack).collect();
    let mut spool = crate::spool::Spool::new(u64::MAX);
    let mut failed = None;
    let (index, hash) = pack::join(&packs, &Choice::All, |bytes| {
        if let Err(error) = spool.write_all(bytes) {
            failed = Some(error);
        }
    })?;
    if let Some(error) = failed {
        return Err(error.into());
    }
    let copied = spool.finish()?;
    let anew = if copied.len() <= limits::REPACKED_BYTES { join_anew(open, &packs)? } else { None };
    let (bytes, index, hash) = match anew {
        Some(built) if built.pack.len() < copied.len() => (built.pack.into(), built.index, built.hash),
        _ => (copied, index, hash),
    };
    let index = Bytes::from(index);
    let hash: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
    let pointers: BTreeSet<String> =
        parts.iter().filter_map(|part| part.pointers.get()).flat_map(|names| names.iter().cloned()).collect();
    let listed = ListedPack {
        key: format!("packs/pack-{hash}-{}.pack", random_hex::<8>()),
        bytes: bytes.len() as u64,
        index_stored: true,
        pointers: Some(pointers.len() as u32),
    };
    let pack = Pack::open(bytes.clone(), index.clone(), stored_limits())?;
    let pointers = OnceLock::from(Arc::new(pointers.into_iter().collect()));
    Ok((StoredPack { listed, bytes, pack, pointers }, index))
}

/// The same objects with fresh differences, which history says where to look for. Nothing if there is too much of it.
fn join_anew(open: &Snapshot, packs: &[&Pack<Bytes>]) -> Result<Option<Built>, Error> {
    let mut commits = Vec::new();
    let mut left: HashSet<ObjectId> = HashSet::new();
    for pack in packs {
        for (row, id) in pack.index().ids().enumerate() {
            if left.insert(id) && pack.kind(row)? == tau_git_engine::Kind::Commit {
                commits.push(id);
            }
        }
    }
    let inside = |id: &ObjectId| packs.iter().any(|pack| pack.index().find(id).is_some());
    let mut outside = Vec::new();
    for id in &commits {
        let commit = open.need(id)?;
        outside.extend(Commit::parse(&commit.data)?.parents().filter(|parent| !inside(parent)));
    }
    let mut needed = history::missing(open, &commits, &outside, &Shallow::default())?;
    needed.retain(|needed| left.remove(&needed.link.id));
    // What no version leads to stays as well.
    for id in left {
        needed.push(Needed { link: Link { kind: open.need(&id)?.kind, id }, like: None });
    }
    repack::build(open, &needed, &HashSet::new(), limits::REPACKED_BYTES)
}

/// Deletes what the rule allows. Returns how many bytes of packs are kept that no manifest lists.
pub async fn sweep(repositories: &Repositories, folder: &str) -> Result<Option<(Arc<Known>, u64)>, Refusal> {
    // Ages count from here, however long the rest takes.
    let read_at = clock::now_ms();
    let Some(known) = repositories.current(folder).await? else { return Ok(None) };
    if known.manifest.tombstone.is_some() {
        return Ok(None);
    }
    let listed: HashSet<String> = known.manifest.packs.iter().map(|pack| stem(&pack.key).into()).collect();
    let live: HashSet<String> = known.manifest.refs.values().map(|held| held.oid.to_string()).collect();
    let mut kept = 0;
    let groups = [
        ("packs/", "retired/", &listed),
        ("pointers/", "retired/", &listed),
        ("listings/", "retired-listings/", &live),
    ];
    let mut marks: HashMap<&str, HashMap<String, u64>> = HashMap::new();
    for below in ["retired/", "retired-listings/"] {
        let mut newest: HashMap<String, u64> = HashMap::new();
        for stored in repositories.storage.list(folder, below).await? {
            let mark = stored.key.strip_prefix(below).and_then(|rest| rest.split_once('-'));
            let Some((at, name)) = mark.and_then(|(at, name)| Some((at.parse::<u64>().ok()?, stem(name)))) else {
                continue;
            };
            let held = newest.entry(name.into()).or_default();
            *held = at.max(*held);
            if read_at.saturating_sub(at) > limits::RETENTION_MS + limits::GRACE_MS {
                // A day after the pack itself could go.
                repositories.storage.delete(folder, &stored.key).await?;
            }
        }
        marks.insert(below, newest);
    }
    for (below, marked, needed) in groups {
        for stored in repositories.storage.list(folder, below).await? {
            let name = stem(&stored.key);
            let retired = marks[marked].get(name);
            let is_listed = needed.contains(name);
            let may_go = may_delete(
                is_listed,
                retired.is_some(),
                stored.modified_ms,
                retired.copied().unwrap_or(0),
                read_at,
                limits::GRACE_MS,
                limits::RETENTION_MS,
            );
            if may_go {
                repositories.storage.delete(folder, &stored.key).await?;
            } else if !is_listed && below == "packs/" {
                kept += stored.bytes;
            }
        }
    }
    Ok(Some((known, kept)))
}

/// A file's name without its folder and ending, which a pack, its index and its pointers share.
fn stem(key: &str) -> &str {
    let name = key.rsplit_once('/').map_or(key, |(_, name)| name);
    name.split_once('.').map_or(name, |(name, _)| name)
}
