//! What this machine holds of the repositories it serves. All of it is a copy: the bucket is the truth, and every
//! request asks it whether the manifest is still the same.

use crate::derive::Pointers;
use crate::filing::Filing;
use crate::manifest::{ListedPack, Manifest};
use crate::metrics::Metrics;
use crate::refusal::Refusal;
use crate::spool::{IN_MEMORY, Spool};
use crate::storage::{Read, Storage};
use bytes::Bytes;
use futures_util::TryStreamExt;
use futures_util::future::try_join_all;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use tau_git_engine::pack::{Ingest, Pack};
use tau_git_engine::{Limits, Object, ObjectId, Objects, Sha1};
use tokio_util::task::TaskTracker;

/// A manifest as it was read or written.
pub struct Known {
    pub manifest: Manifest,
    pub etag: String,
    /// SHA-256 of its bytes, in hex.
    pub digest: String,
    length: usize,
}

impl Known {
    pub fn new(manifest: Manifest, bytes: &[u8], etag: String) -> Self {
        let digest = Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect();
        Self { manifest, etag, digest, length: bytes.len() }
    }
}

pub struct StoredPack {
    pub listed: ListedPack,
    /// The pack's bytes, shared with `pack`.
    pub bytes: Bytes,
    pub pack: Pack<Bytes>,
    /// The large files its objects point to, once known.
    pub pointers: OnceLock<Pointers>,
}

/// A repository at one manifest. Newer pushes do not change it.
pub struct Snapshot {
    pub known: Option<Arc<Known>>,
    /// Newest first: that is where a small fetch and the next push look.
    pub packs: Vec<Arc<StoredPack>>,
}

impl Snapshot {
    pub fn manifest(&self) -> Option<&Manifest> {
        self.known.as_ref().map(|known| &known.manifest)
    }

    pub fn packs(&self) -> Vec<&Pack<Bytes>> {
        self.packs.iter().map(|held| &held.pack).collect()
    }

    /// Whether it has an object of this name and kind, from the packs' indexes and headers alone.
    pub fn has(&self, link: &tau_git_engine::object::Link) -> tau_git_engine::Result<bool> {
        for held in &self.packs {
            if let Some(row) = held.pack.index().find(&link.id) {
                return Ok(held.pack.kind(row)? == link.kind);
            }
        }
        Ok(false)
    }

    /// How long an object is, without unpacking it.
    pub fn size(&self, id: &ObjectId) -> tau_git_engine::Result<u64> {
        let found = self.packs.iter().find_map(|held| Some((held, held.pack.index().find(id)?)));
        found.map_or(Err(tau_git_engine::Error::Missing(*id)), |(held, row)| held.pack.size(row))
    }
}

impl Drop for Snapshot {
    /// The packs stay in memory for the next request. What was unpacked from them does not, or a thousand packs that
    /// were each read once would fill the machine.
    fn drop(&mut self) {
        for held in &self.packs {
            held.pack.rest();
        }
    }
}

impl Objects for Snapshot {
    fn read(&self, id: &ObjectId) -> tau_git_engine::Result<Option<Object>> {
        self.packs.iter().find_map(|held| held.pack.read(id).transpose()).transpose()
    }

    fn contains(&self, id: &ObjectId) -> tau_git_engine::Result<bool> {
        Ok(self.packs.iter().any(|held| held.pack.index().find(id).is_some()))
    }
}

/// What a stored pack may cost to read. It was held to stricter limits when it came in.
pub fn stored_limits() -> Limits {
    Limits { object_bytes: 512 << 20, kept_bytes: 64 << 20, ..Limits::default() }
}

/// Values by name, the least recently used of which go first.
pub struct Recent<T> {
    held: HashMap<String, (T, u64, u64)>,
    size: u64,
    limit: u64,
    clock: u64,
}

impl<T> Recent<T> {
    pub fn new(limit: u64) -> Self {
        Self { held: HashMap::new(), size: 0, limit, clock: 0 }
    }

    pub fn get(&mut self, key: &str) -> Option<T>
    where
        T: Clone,
    {
        self.clock += 1;
        let (value, _, used) = self.held.get_mut(key)?;
        *used = self.clock;
        Some(value.clone())
    }

    pub fn put(&mut self, key: &str, value: T, size: u64) {
        self.clock += 1;
        if let Some((_, before, _)) = self.held.insert(key.into(), (value, size, self.clock)) {
            self.size -= before;
        }
        self.size += size;
        if self.size <= self.limit {
            return;
        }
        let mut oldest: Vec<(u64, String)> = self.held.iter().map(|(key, held)| (held.2, key.clone())).collect();
        oldest.sort_unstable();
        // The one just added stays, or a repository larger than the limit could not be served at all.
        for (used, key) in oldest {
            // Some room to spare, so that the next one does not sort everything again.
            if self.size <= self.limit / 8 * 7 || used == self.clock {
                break;
            }
            self.remove(&key);
        }
    }

    pub fn remove(&mut self, key: &str) -> Option<T> {
        let (value, size, _) = self.held.remove(key)?;
        self.size -= size;
        Some(value)
    }
}

/// One lock for each name, for as long as someone uses it.
#[derive(Default)]
struct Locks(Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>);

impl Locks {
    async fn take(&self, key: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let lock = {
            let mut held = lock(&self.0);
            match held.get(key).and_then(Weak::upgrade) {
                Some(lock) => lock,
                None => {
                    if held.len() > 1000 {
                        held.retain(|_, lock| lock.strong_count() > 0);
                    }
                    let lock = Arc::new(tokio::sync::Mutex::new(()));
                    held.insert(key.into(), Arc::downgrade(&lock));
                    lock
                }
            }
        };
        lock.lock_owned().await
    }
}

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

pub struct Repositories {
    pub storage: Storage,
    pub filing: Filing,
    pub metrics: Arc<Metrics>,
    manifests: Mutex<Recent<Arc<Known>>>,
    /// Packs in memory, and packs in files.
    small: Mutex<Recent<Arc<StoredPack>>>,
    large: Mutex<Recent<Arc<StoredPack>>>,
    writers: Locks,
    loaders: Locks,
}

impl Repositories {
    pub fn new(
        storage: Storage,
        metrics: Arc<Metrics>,
        tasks: TaskTracker,
        memory_bytes: u64,
        disk_bytes: u64,
    ) -> Self {
        Self {
            filing: Filing::new(storage.clone(), tasks),
            storage,
            metrics,
            manifests: Mutex::new(Recent::new(memory_bytes / 4)),
            small: Mutex::new(Recent::new(memory_bytes)),
            large: Mutex::new(Recent::new(disk_bytes)),
            writers: Locks::default(),
            loaders: Locks::default(),
        }
    }

    /// Writers of one repository on this machine go one after another. Between machines the bucket decides.
    pub async fn writer(&self, folder: &str) -> tokio::sync::OwnedMutexGuard<()> {
        self.writers.take(folder).await
    }

    /// The manifest as it is now.
    pub async fn current(&self, folder: &str) -> Result<Option<Arc<Known>>, Refusal> {
        let held = lock(&self.manifests).get(folder);
        match self.storage.read_manifest(folder, held.as_ref().map(|held| held.etag.as_str())).await? {
            Read::Same if held.is_some() => Ok(held),
            Read::Found { bytes, etag } => {
                let manifest = Manifest::decode(&bytes).map_err(Refusal::damaged)?;
                let known = Arc::new(Known::new(manifest, &bytes, etag));
                self.remember(folder, &known);
                Ok(Some(known))
            }
            Read::Absent | Read::Same => {
                lock(&self.manifests).remove(folder);
                Ok(None)
            }
        }
    }

    /// The manifest as this machine last saw it. Nothing if the API has seen a newer one.
    ///
    /// A push may start from it: if it is no longer the newest, the push cannot replace it and starts again. A fetch may
    /// be answered from it if everything it names is there: versions do not change, so they are the same in the newest.
    pub fn held(&self, folder: &str, recorded_generation: u64) -> Option<Arc<Known>> {
        lock(&self.manifests).get(folder).filter(|held| {
            let manifest = &held.manifest;
            manifest.generation >= recorded_generation && manifest.tombstone.is_none() && !manifest.is_fence()
        })
    }

    /// The newer of what was read and what another request of this machine has seen since.
    pub fn newest(&self, folder: &str, read: Option<Arc<Known>>) -> Option<Arc<Known>> {
        let held = lock(&self.manifests).get(folder);
        match (&read, held) {
            (Some(read), Some(held))
                if held.manifest.incarnation == read.manifest.incarnation
                    && held.manifest.generation > read.manifest.generation =>
            {
                Some(held)
            }
            (None, Some(held)) => Some(held),
            _ => read,
        }
    }

    pub fn remember(&self, folder: &str, known: &Arc<Known>) {
        let mut manifests = lock(&self.manifests);
        // An answer that was slow must not hide a newer manifest.
        let is_older = manifests.get(folder).is_some_and(|held| {
            held.manifest.incarnation == known.manifest.incarnation
                && held.manifest.generation > known.manifest.generation
        });
        if !is_older {
            // Read into its parts, a manifest takes a few times its length.
            manifests.put(folder, known.clone(), known.length as u64 * 4);
        }
    }

    pub fn keep_pack(&self, folder: &str, pack: &Arc<StoredPack>) {
        let size = pack.bytes.len() + pack.pack.index().len() * 28;
        let cache = if size < IN_MEMORY { &self.small } else { &self.large };
        lock(cache).put(&format!("{folder}{}", pack.listed.key), pack.clone(), size as u64);
        let total = lock(&self.small).size + lock(&self.large).size;
        self.metrics.cache_bytes.set(i64::try_from(total).unwrap_or(i64::MAX));
    }

    fn kept_pack(&self, key: &str) -> Option<Arc<StoredPack>> {
        let small = lock(&self.small).get(key);
        small.or_else(|| lock(&self.large).get(key))
    }

    /// Everything the manifest lists. Refuses a repository that was deleted.
    pub async fn open(&self, folder: &str, known: Option<Arc<Known>>) -> Result<Snapshot, Refusal> {
        let Some(known) = known else { return Ok(Snapshot { known: None, packs: Vec::new() }) };
        if known.manifest.tombstone.is_some() {
            return Err(Refusal::deleted());
        }
        for listed in &known.manifest.packs {
            if let Some(pack) = &listed.carried {
                // Usually done long ago. Not if the server that took this push died.
                self.filing.begin(folder, &listed.key, pack.clone(), None);
            }
        }
        let mut packs = try_join_all(known.manifest.packs.iter().map(|listed| self.pack(folder, listed))).await?;
        packs.reverse();
        Ok(Snapshot { known: Some(known), packs })
    }

    async fn pack(&self, folder: &str, listed: &ListedPack) -> Result<Arc<StoredPack>, Refusal> {
        let key = format!("{folder}{}", listed.key);
        let find = || self.kept_pack(&key);
        if let Some(held) = find() {
            self.metrics.cache_lookups.with_label_values(&["hit"]).inc();
            return Ok(held);
        }
        // Two requests for the same repository fetch it once.
        let _loading = self.loaders.take(&key).await;
        if let Some(held) = find() {
            self.metrics.cache_lookups.with_label_values(&["hit"]).inc();
            return Ok(held);
        }
        self.metrics.cache_lookups.with_label_values(&["miss"]).inc();
        let index_key = index_key(&listed.key);
        let (pack, index) = match &listed.carried {
            Some(pack) => (pack.clone(), None),
            None => tokio::try_join!(self.file(folder, &listed.key), async {
                if listed.index_stored { self.file(folder, &index_key).await.map(Some) } else { Ok(None) }
            })?,
        };
        let open = {
            let listed = ListedPack { carried: None, ..listed.clone() };
            move || open_pack(listed, pack, index)
        };
        let held = Arc::new(tokio::task::spawn_blocking(open).await??);
        self.keep_pack(folder, &held);
        Ok(held)
    }

    async fn file(&self, folder: &str, key: &str) -> Result<Bytes, Refusal> {
        let Some(found) = self.storage.get(folder, key).await? else {
            return Err(Refusal::damaged(format!("{folder}{key} is listed and not stored")));
        };
        let mut spool = Spool::new(u64::MAX);
        let mut parts = found.into_stream();
        while let Some(part) = parts.try_next().await? {
            spool.write_all(&part)?;
        }
        Ok(spool.finish()?)
    }
}

pub fn index_key(pack_key: &str) -> String {
    format!("{}.idx", pack_key.strip_suffix(".pack").unwrap_or(pack_key))
}

pub fn index_of(pack: &Bytes) -> tau_git_engine::Result<Bytes> {
    let ingest = Ingest { limits: stored_limits(), sha1: Sha1::Fast, strict: false, bases: None };
    Ok(ingest.run(pack, |_| Ok(()))?.index.into())
}

fn open_pack(listed: ListedPack, pack: Bytes, index: Option<Bytes>) -> Result<StoredPack, Refusal> {
    let limits = stored_limits();
    let index = match index {
        Some(index) => index,
        None => index_of(&pack)?,
    };
    let bytes = pack.clone();
    let pack = Pack::open(pack, index, limits)?;
    // What came over the network once is checked once. Every object is checked again when it is read.
    pack.verify()?;
    Ok(StoredPack { listed, bytes, pack, pointers: OnceLock::new() })
}
