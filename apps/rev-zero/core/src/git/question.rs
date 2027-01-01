//! What two devices changed and only one of them shows. The version that brought both together names it, so every device
//! finds the same question in the history, and a version that names that one answers it everywhere.

use std::collections::{BTreeSet, HashSet, VecDeque};

use tau_git_engine::object::Commit;
use tau_git_engine::{Kind, ObjectId, Objects};

use super::HistoryError;
use super::bring::ASIDE;
use super::merge::{Files, Leave};
use super::parts::without_copies;
use super::record::{ANSWERS, Versions, is_own};
use crate::warehouse::store::PartsQuestion;

/// The project as it would be with the other device's changes in the places where both had changed something.
#[derive(Clone, Debug, uniffi::Record)]
pub struct OtherVersion {
    /// The version that asks. An answer names it.
    pub version: String,
    /// The files that are not as the newest version has them.
    pub files: Vec<OtherFile>,
    /// The parts that it is about, group by group. Taking this answer takes `mine` of each: the parts that the device had that
    /// brought both together.
    pub parts: Vec<PartsQuestion>,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct OtherFile {
    pub path: String,
    /// `None` when there is no such file then.
    pub bytes: Option<Vec<u8>>,
}

#[uniffi::export]
impl Versions {
    /// The latest question that nobody answered. One where both have become the same is none.
    pub fn question(&self) -> Result<Option<OtherVersion>, HistoryError> {
        let mut state = self.state();
        let head = self.catch_up(&mut state)?;
        for asking in self.open_questions(head)? {
            let (shown, other, parts) = self.sides(asking)?;
            // What was changed since stays, except where the other one is asked for.
            let wanted = self.together(&shown, &other, &state.files, Leave::Cloud)?.files;
            let files = self.differences(&wanted, &state.files)?;
            if !files.is_empty() {
                return Ok(Some(OtherVersion { version: asking.to_string(), files, parts }));
            }
        }
        Ok(None)
    }

    /// The files that a version from `meet` has otherwise than the newest one here, to try it before it is taken.
    pub fn would_change(&self, content: &[u8]) -> Result<Vec<OtherFile>, HistoryError> {
        let mut state = self.state();
        self.catch_up(&mut state)?;
        let mut wanted = Files::new();
        self.list(Commit::parse(content)?.tree, &mut Vec::new(), &mut wanted)?;
        self.differences(&wanted, &state.files)
    }
}

impl Versions {
    /// The versions that ask something and that no other names, the nearest first.
    // ponytail: reads every version, which takes a moment only after some thousands. Then note here where it stopped.
    fn open_questions(&self, head: ObjectId) -> Result<Vec<ObjectId>, HistoryError> {
        let (mut seen, mut next) = (HashSet::from([head]), VecDeque::from([head]));
        let (mut asking, mut answered) = (Vec::new(), HashSet::new());
        while let Some(id) = next.pop_front() {
            let data = self.repository.need_kind(&id, Kind::Commit)?;
            let commit = Commit::parse(&data)?;
            let message = String::from_utf8_lossy(commit.message);
            answered.extend(message.lines().filter_map(|line| line.strip_prefix(ANSWERS)).map(str::to_owned));
            if commit.parents().len() == 2 && message.lines().any(|line| line.starts_with(ASIDE)) {
                asking.push(id);
            }
            next.extend(commit.parents().filter(|parent| seen.insert(*parent)));
        }
        asking.retain(|id| !answered.contains(&id.to_string()));
        Ok(asking)
    }

    fn differences(&self, wanted: &Files, now: &Files) -> Result<Vec<OtherFile>, HistoryError> {
        let paths: BTreeSet<&Vec<u8>> = wanted.keys().chain(now.keys()).filter(|path| !is_own(path)).collect();
        let mut files = Vec::new();
        for path in paths.into_iter().filter(|path| wanted.get(*path) != now.get(*path)) {
            let bytes = wanted.get(path).map(|side| self.repository.need_kind(&side.id, Kind::Blob)).transpose()?;
            files.push(OtherFile { path: String::from_utf8_lossy(path).into_owned(), bytes });
        }
        Ok(files)
    }

    /// What a version that asks shows, and what it would show had the other device come first.
    fn sides(&self, asking: ObjectId) -> Result<(Files, Files, Vec<PartsQuestion>), HistoryError> {
        let data = self.repository.need_kind(&asking, Kind::Commit)?;
        let parents: Vec<ObjectId> = Commit::parse(&data)?.parents().collect();
        let [cloud, mine] = parents[..] else { return Err(HistoryError::Damaged("a question without two sides".into())) };
        let (shown, theirs, ours) = (self.files_of(asking)?, self.files_of(cloud)?, self.files_of(mine)?);
        let base = self.shared(self.bases(mine, cloud)?)?;
        let together = self.together(&base, &theirs, &ours, Leave::Cloud)?;
        // Both together did not make a model that works, so the one side was taken as it is. So is the other.
        // Which parts are kept can hang on what stands beside the model on one device, so they say nothing about that.
        if without_copies(&together.files) != without_copies(&shown) {
            return Ok((shown, ours, Vec::new()));
        }
        Ok((shown, self.together(&base, &ours, &theirs, Leave::Cloud)?.files, together.questions))
    }
}
