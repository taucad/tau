//! Seals: now and then this device signs its newest version, and with it all before it, in a way that also holds against
//! quantum computers. A seal is a commit on a branch of its own, `refs/tau/seals/<device>`, so files and versions stay as
//! they are.

use tau_git_engine::object::Commit;
use tau_git_engine::{Kind, ObjectId, Objects};
use tau_git_rules::seal_due;
use tau_git_signing::seal::{LONGEST_SECONDS, QUIET_SECONDS};

use super::HistoryError;
use super::merge::Files;
use super::record::Versions;
use super::wire::Sending;

/// What a seal says, in the forms `DeviceKeys.seal` takes.
#[derive(Clone, Debug, uniffi::Record)]
pub struct Unsealed {
    pub version: Vec<u8>,
    /// The version's name in SHA-256.
    pub covers: Vec<u8>,
    /// The seal before it.
    pub before: Option<Vec<u8>>,
}

/// Whether it is time to seal, by when the first version without one and the newest were made, in seconds ago.
#[uniffi::export]
pub fn is_seal_due(first: u64, newest: u64, is_closing: bool) -> bool {
    seal_due(true, false, is_closing, false, newest, QUIET_SECONDS, first, LONGEST_SECONDS)
}

/// How long nothing has to change until a seal is due.
#[uniffi::export]
pub fn seal_pause() -> u64 {
    QUIET_SECONDS
}

#[uniffi::export]
impl Versions {
    /// The newest version, if this device has put no seal on it. The first time every version is read.
    pub fn unsealed(&self, device: &str) -> Result<Option<Unsealed>, HistoryError> {
        let place = place(device)?;
        let Some(head) = self.repository.head()? else { return Ok(None) };
        if self.newest()?.is_none() {
            return Ok(None);
        }
        let before = self.repository.reference(&place)?;
        if let Some(seal) = before {
            let data = self.repository.need_kind(&seal, Kind::Commit)?;
            if Commit::parse(&data)?.parents().last() == Some(head) {
                return Ok(None);
            }
        }
        let covers = self.names.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).name(&self.repository, head)?;
        Ok(Some(Unsealed { version: head.0.to_vec(), covers: covers.0.to_vec(), before: before.map(|id| id.0.to_vec()) }))
    }

    /// What a link calls the newest version: its name in SHA-256. `None` until the cloud has it, because nobody could open
    /// the link before.
    pub fn link_name(&self) -> Result<Option<String>, HistoryError> {
        let Some(head) = self.shared_head()? else { return Ok(None) };
        let name = self.names.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).name(&self.repository, head)?;
        Ok(Some(name.to_string()))
    }

    /// The newest version as the cloud's own store of artifacts knows it. `None` until the cloud has it.
    pub fn cloud_version(&self) -> Result<Option<String>, HistoryError> {
        Ok(self.shared_head()?.map(|head| head.to_string()))
    }

    /// Whether a folder of the project has the same files as in a version. An error when the version is not on this device.
    /// The files on the disk count, because the newest version may not have the last change yet.
    pub fn has_same(&self, folder: &str, version: &str) -> Result<bool, HistoryError> {
        let version = self.files_of(super::wire::id(version)?)?;
        let (mut state, mut there) = (self.state(), Files::new());
        self.catch_up(&mut state)?;
        let place = self.project.join(folder);
        if place.is_dir() {
            self.look(&place, &mut folder.as_bytes().to_vec(), &mut state, &mut there)?;
        }
        let within = format!("{folder}/").into_bytes();
        let before = version.iter().filter(|(path, _)| path.starts_with(&within)).map(|(path, side)| (path, side.id));
        Ok(before.eq(there.iter().map(|(path, side)| (path, side.id))))
    }

    /// Keep a signed seal as the device's newest.
    pub fn seal(&self, device: &str, seal: &[u8]) -> Result<(), HistoryError> {
        let place = place(device)?;
        let (content, _) = tau_git_engine::commit::signature(seal);
        let parents: Vec<ObjectId> = Commit::parse(&content)?.parents().collect();
        // Its branch only goes forwards.
        if self.repository.reference(&place)?.is_some_and(|before| parents.first() != Some(&before)) {
            return Err(HistoryError::Stale);
        }
        self.repository.store(Kind::Tree, &[])?;
        let id = self.repository.store(Kind::Commit, seal)?;
        self.repository.set(&place, id)
    }

    /// A request that sends this device's seals, once the cloud has the versions they are on.
    pub fn send_seal(&self, device: &str) -> Result<Option<Sending>, HistoryError> {
        let place = place(device)?;
        let (Some(seal), Some(cloud)) = (self.repository.reference(&place)?, self.repository.cloud()?) else { return Ok(None) };
        let there = self.repository.reference(&format!("{THERE}{device}"))?;
        if there == Some(seal) {
            return Ok(None);
        }
        let data = self.repository.need_kind(&seal, Kind::Commit)?;
        let covered = Commit::parse(&data)?.parents().last();
        if !covered.map_or(Ok(false), |version| tau_git_engine::history::contains(&self.repository, cloud, version))? {
            return Ok(None);
        }
        self.request(seal, there, &[cloud], &place).map(Some)
    }

    /// The cloud has this seal now.
    pub fn seal_sent(&self, device: &str, seal: &str) -> Result<(), HistoryError> {
        place(device)?;
        self.repository.set(&format!("{THERE}{device}"), super::wire::id(seal)?)
    }

    /// Learn from the cloud's list of branches (`info/refs?service=git-upload-pack`) which of this device's seals it has.
    /// It may have taken one whose answer was lost, and then refuses the next until that one names it. Returns whether
    /// this device knew of another one, or none.
    pub fn seal_found(&self, device: &str, answer: &[u8]) -> Result<bool, HistoryError> {
        let there = format!("{THERE}{device}");
        let Some(seal) = super::wire::listed(answer, &place(device)?)? else { return Ok(false) };
        // Only one that was made here has the next ones after it.
        if self.repository.reference(&there)? == Some(seal) || self.repository.read(&seal)?.is_none() {
            return Ok(false);
        }
        self.repository.set(&there, seal)?;
        Ok(true)
    }
}

impl Versions {
    /// The newest version, if the cloud has exactly that.
    fn shared_head(&self) -> Result<Option<ObjectId>, HistoryError> {
        let (head, cloud) = (self.repository.head()?, self.repository.cloud()?);
        Ok(head.filter(|_| head == cloud))
    }
}

/// The newest seals that the cloud has.
const THERE: &str = "refs/remotes/cloud/seals/";

/// `device` becomes the name of a file.
fn place(device: &str) -> Result<String, HistoryError> {
    if device.is_empty() || !device.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(HistoryError::Damaged("a device without a name".into()));
    }
    Ok(format!("refs/tau/seals/{device}"))
}
