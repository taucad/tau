//! `.git`: objects in files of their own or many in a pack, and one branch.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{PoisonError, RwLock};

use tau_git_engine::pack::{Pack, Packs};
use tau_git_engine::{Kind, Level, Limits, Object, ObjectId, Objects, loose};

use super::HistoryError;
use super::disk::hand_over;
use super::record::START;

pub(super) const BRANCH: &str = "refs/heads/main";
/// What the cloud's branch was when it was last heard of. Everything it holds is stored here.
const CLOUD: &str = "refs/remotes/cloud/main";
/// The version whose files are being written.
const TARGET: &str = "rev0-target";
/// As `git init` writes it. Names keep their case, whatever the disk makes of them.
const CONFIG: &str = "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n";

pub(super) struct Repository {
    folder: PathBuf,
    // ponytail: in memory as a whole, which is fine for models. A repository with large files wants them mapped.
    packs: RwLock<Packs<Vec<u8>>>,
}

impl Repository {
    /// Open the one in a project's folder, or make it.
    pub fn open(project: &Path) -> Result<Self, HistoryError> {
        let folder = project.join(".git");
        if !folder.join("HEAD").is_file() {
            fs::create_dir_all(folder.join("objects"))?;
            fs::create_dir_all(folder.join("refs/heads"))?;
            write_whole(&folder.join("config"), CONFIG.as_bytes())?;
            // Last: with it, this is a repository.
            write_whole(&folder.join("HEAD"), format!("ref: {BRANCH}\n").as_bytes())?;
        }
        let repository = Self { packs: RwLock::new(Packs(packs(&folder)?)), folder };
        // Whoever has a repository has a newest version in it.
        if repository.reference(BRANCH)?.is_none() {
            repository.store(Kind::Tree, &[])?;
            let start = repository.store(Kind::Commit, &START.write()?)?;
            repository.set_head(start)?;
        }
        Ok(repository)
    }

    /// The newest version. There is always one, if only the start, so nobody has to say what follows from none.
    pub fn head(&self) -> Result<ObjectId, HistoryError> {
        self.reference(BRANCH)?.ok_or_else(|| HistoryError::Damaged("the newest version has no name any more".into()))
    }

    pub fn cloud(&self) -> Result<Option<ObjectId>, HistoryError> {
        self.reference(CLOUD)
    }

    pub fn target(&self) -> Result<Option<ObjectId>, HistoryError> {
        self.reference(TARGET)
    }

    pub fn reference(&self, file: &str) -> Result<Option<ObjectId>, HistoryError> {
        match fs::read(self.folder.join(file)) {
            Ok(text) => ObjectId::from_hex(text.trim_ascii_end())
                .map(Some)
                .ok_or_else(|| HistoryError::Damaged(format!("{file} names no version"))),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// Everything the version refers to must be stored. Apple's drives may write what they were given in any order until
    /// they are told to finish it, which takes milliseconds. Once is enough: before the branch gets its new name.
    pub fn set_head(&self, id: ObjectId) -> Result<(), HistoryError> {
        self.set(BRANCH, id)
    }

    /// The same goes for this one.
    pub fn set_cloud(&self, id: ObjectId) -> Result<(), HistoryError> {
        self.set(CLOUD, id)
    }

    /// Once this is written the files can be, and until it is gone they may be of two versions.
    pub fn set_target(&self, id: Option<ObjectId>) -> Result<(), HistoryError> {
        match id {
            Some(id) => self.set(TARGET, id),
            None => self.unset(TARGET),
        }
    }

    pub fn unset_cloud(&self) -> Result<(), HistoryError> {
        self.unset(CLOUD)?;
        match fs::remove_dir_all(self.folder.join("refs/remotes/cloud")) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        }
    }

    fn unset(&self, file: &str) -> Result<(), HistoryError> {
        match fs::remove_file(self.folder.join(file)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        }
    }

    pub fn set(&self, file: &str, id: ObjectId) -> Result<(), HistoryError> {
        Ok(write_whole(&self.folder.join(file), format!("{id}\n").as_bytes())?)
    }

    /// Keep many objects as they came.
    pub fn add_pack(&self, pack: Vec<u8>, index: Vec<u8>, hash: [u8; 20]) -> Result<(), HistoryError> {
        let place = self.folder.join("objects/pack").join(format!("pack-{}", ObjectId(hash)));
        write_new(&place.with_extension("pack"), &pack)?;
        // Last: a pack without its index is not looked at.
        write_new(&place.with_extension("idx"), &index)?;
        self.packs.write().unwrap_or_else(PoisonError::into_inner).0.push(Pack::open(pack, index, Limits::default())?);
        Ok(())
    }

    fn place(&self, id: &ObjectId) -> PathBuf {
        let name = id.to_string();
        self.folder.join("objects").join(&name[..2]).join(&name[2..])
    }

    pub fn store(&self, kind: Kind, data: &[u8]) -> Result<ObjectId, HistoryError> {
        let id = ObjectId::of(kind, data);
        let place = self.place(&id);
        if !self.contains(&id)? {
            write_new(&place, &loose::encode(kind, data, Level::Fast).1)?;
        }
        Ok(id)
    }
}

impl Objects for Repository {
    fn read(&self, id: &ObjectId) -> tau_git_engine::Result<Option<Object>> {
        // A file that cannot be read is as good as none: whoever needs it says that it is missing.
        match fs::read(self.place(id)) {
            Ok(file) => loose::decode(id, &file, &Limits::default()).map(Some),
            Err(_) => self.packs.read().unwrap_or_else(PoisonError::into_inner).read(id),
        }
    }

    fn contains(&self, id: &ObjectId) -> tau_git_engine::Result<bool> {
        Ok(self.place(id).is_file() || self.packs.read().unwrap_or_else(PoisonError::into_inner).contains(id)?)
    }
}

fn packs(folder: &Path) -> Result<Vec<Pack<Vec<u8>>>, HistoryError> {
    let mut packs = Vec::new();
    for entry in fs::read_dir(folder.join("objects/pack")).into_iter().flatten() {
        let index = entry?.path();
        if index.extension().is_some_and(|kind| kind == "idx") {
            packs.push(Pack::open(fs::read(index.with_extension("pack"))?, fs::read(&index)?, Limits::default())?);
        }
    }
    Ok(packs)
}

/// The next version noted or finished has it on the disk for good.
pub(super) fn write_new(place: &Path, bytes: &[u8]) -> std::io::Result<()> {
    write(place, bytes, hand_over)
}

/// This and all that was written before is on the disk for good, before the file has its name.
fn write_whole(place: &Path, bytes: &[u8]) -> std::io::Result<()> {
    write(place, bytes, File::sync_all)
}

/// Written beside its place, and then renamed into it.
fn write(place: &Path, bytes: &[u8], sync: impl Fn(&File) -> std::io::Result<()>) -> std::io::Result<()> {
    if let Some(folder) = place.parent() {
        fs::create_dir_all(folder)?;
    }
    // An index and its pack differ in nothing but the ending.
    let mut unfinished = place.as_os_str().to_owned();
    unfinished.push(".part");
    let unfinished = PathBuf::from(unfinished);
    let mut file = File::create(&unfinished)?;
    file.write_all(bytes)?;
    sync(&file)?;
    fs::rename(&unfinished, place)
}
