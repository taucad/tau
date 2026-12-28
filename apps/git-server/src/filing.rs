//! Gives a pack that a manifest carries a file of its own, while the push it came with is already answered. Until the
//! file is known to be stored, every manifest carries the pack.

use crate::log;
use crate::manifest::ListedPack;
use crate::repository::{Recent, index_key, index_of, lock};
use crate::storage::{Sort, Storage};
use bytes::Bytes;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_util::task::TaskTracker;

/// How many packs are remembered. For one that is forgotten the file is written again, which changes nothing.
const REMEMBERED: u64 = 100_000;
const TRIES: u32 = 6;

#[derive(Clone)]
pub struct Filing {
    storage: Storage,
    /// Whether a pack's file is stored. Not yet, if it is being written.
    stored: Arc<Mutex<Recent<bool>>>,
    /// The server waits for these before it ends.
    pub tasks: TaskTracker,
}

impl Filing {
    pub fn new(storage: Storage, tasks: TaskTracker) -> Self {
        Self { storage, stored: Arc::new(Mutex::new(Recent::new(REMEMBERED))), tasks }
    }

    pub fn is_stored(&self, folder: &str, key: &str) -> bool {
        lock(&self.stored).get(&format!("{folder}{key}")).unwrap_or(false)
    }

    pub fn mark_stored(&self, folder: &str, key: &str) {
        lock(&self.stored).put(&format!("{folder}{key}"), true, 1);
    }

    /// Starts to write the files of a carried pack, unless that is done or under way.
    pub fn begin(&self, folder: &str, key: &str, pack: Bytes, index: Option<Bytes>) {
        let name = format!("{folder}{key}");
        {
            let mut stored = lock(&self.stored);
            if stored.get(&name).is_some() {
                return;
            }
            stored.put(&name, false, 1);
        }
        let (filing, folder, key) = (self.clone(), folder.to_owned(), key.to_owned());
        self.tasks.spawn(async move {
            for tried in 1..=TRIES {
                match filing.write(&folder, &key, pack.clone(), index.clone()).await {
                    Ok(()) => return,
                    Err(cause) => {
                        log::warn(
                            "A carried pack got no file yet",
                            &[("cause", cause.into()), ("tried", tried.into())],
                        );
                    }
                }
                tokio::time::sleep(Duration::from_millis(100 << tried)).await;
            }
            // The next request for the repository tries again.
            lock(&filing.stored).remove(&name);
        });
    }

    async fn write(&self, folder: &str, key: &str, pack: Bytes, index: Option<Bytes>) -> Result<(), String> {
        let index = match index {
            Some(index) => index,
            None => {
                let pack = pack.clone();
                let made = tokio::task::spawn_blocking(move || index_of(&pack)).await;
                made.map_err(|error| error.to_string())?.map_err(|error| error.to_string())?
            }
        };
        let index_key = index_key(key);
        tokio::try_join!(
            self.storage.put(folder, key, pack, Sort::Plain),
            self.storage.put(folder, &index_key, index, Sort::Plain),
        )
        .map_err(|error| error.to_string())?;
        self.mark_stored(folder, key);
        Ok(())
    }

    /// Writes the files of every carried pack, and comes back when all are stored.
    pub async fn finish(&self, folder: &str, packs: &[ListedPack]) -> Result<(), String> {
        for listed in packs {
            if let Some(pack) = &listed.carried
                && !self.is_stored(folder, &listed.key)
            {
                self.write(folder, &listed.key, pack.clone(), None).await?;
            }
        }
        Ok(())
    }
}
