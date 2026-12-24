//! The project's files, what each plan read of them, and the plans that can be used again.
//!
//! Nothing here knows a file format. A plan that asks for another plan, as an assembly does for
//! each part, takes on everything that one read. So a change to a file at any depth runs again
//! exactly the plans that read it, and an app that watches files needs no other list of what
//! depends on what.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use sha2::{Digest as _, Sha256};

use crate::engine::EngineError;
use crate::kernel::{Input, Kernel, Plan, Stop};
use crate::reuse;
use crate::source::ParameterOverride;

/// SHA-256 of a file's bytes.
pub(crate) type Digest = [u8; 32];

/// Plans kept after the build that last used them, so undo and scrubbing back skip the script.
const RECENT_PLANS: usize = 8;

/// The only files a model can reach, by path from the project's root with `/` between names.
pub(crate) trait Files: Send + Sync {
    fn read(&self, path: &str) -> Option<Arc<[u8]>>;
    /// Identifies what `read` would answer. `None` when there is no such file.
    fn digest(&self, path: &str) -> Option<Digest>;
}

/// The files of the open project. Each is digested once, when it is set.
#[derive(Clone, Default)]
pub(crate) struct ProjectFiles(BTreeMap<String, (Digest, Arc<[u8]>)>);

impl ProjectFiles {
    pub fn set(&mut self, path: &str, bytes: &[u8]) {
        let digest = Sha256::digest(bytes).into();
        if self.0.get(path).is_none_or(|(held, _)| *held != digest) {
            self.0.insert(path.to_owned(), (digest, bytes.into()));
        }
    }

    pub fn remove(&mut self, path: &str) {
        self.0.remove(path);
    }
}

impl Files for ProjectFiles {
    fn read(&self, path: &str) -> Option<Arc<[u8]>> {
        self.0.get(path).map(|(_, bytes)| Arc::clone(bytes))
    }

    fn digest(&self, path: &str) -> Option<Digest> {
        self.0.get(path).map(|(digest, _)| *digest)
    }
}

/// Every file a plan asked for and what it was, `None` for one that was not there.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ReadSet(Vec<(String, Option<Digest>)>);

impl ReadSet {
    /// Whether the plan that read these would come out the same from `files`.
    pub fn is_current(&self, files: &dyn Files) -> bool {
        reuse::unchanged(&self.0, |path| files.digest(path))
    }

    pub fn paths(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|(path, _)| path.as_str())
    }

    #[expect(dead_code, reason = "the saved last build writes these to disk")]
    pub fn entries(&self) -> &[(String, Option<Digest>)] {
        &self.0
    }

    #[expect(dead_code, reason = "the saved last build reads them back")]
    pub fn from_entries(entries: Vec<(String, Option<Digest>)>) -> Self {
        Self(entries)
    }
}

/// Passes questions on to the project and writes down the answers.
pub(crate) struct Recorder<'a> {
    files: &'a dyn Files,
    asked: Mutex<Vec<(String, Option<Digest>)>>,
}

impl<'a> Recorder<'a> {
    pub fn new(files: &'a dyn Files) -> Self {
        Self { files, asked: Mutex::default() }
    }

    fn note(&self, path: &str, digest: Option<Digest>) {
        reuse::note(&mut lock(&self.asked), path.to_owned(), digest);
    }

    /// Take on what a plan inside this one read.
    #[expect(dead_code, reason = "assemblies plan their parts")]
    fn include(&self, reads: &ReadSet) {
        for (path, digest) in &reads.0 {
            self.note(path, *digest);
        }
    }
}

impl Files for Recorder<'_> {
    fn read(&self, path: &str) -> Option<Arc<[u8]>> {
        self.note(path, self.files.digest(path));
        self.files.read(path)
    }

    fn digest(&self, path: &str) -> Option<Digest> {
        let digest = self.files.digest(path);
        self.note(path, digest);
        digest
    }
}

fn lock<T: Default>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(|poisoned: PoisonError<_>| {
        let mut inner = poisoned.into_inner();
        *inner = T::default();
        value.clear_poison();
        inner
    })
}

/// A plan with everything it was made from.
#[derive(Clone)]
pub(crate) struct Planned {
    pub plan: Arc<Plan>,
    pub reads: Arc<ReadSet>,
}

struct Kept {
    path: String,
    overrides: Vec<ParameterOverride>,
    planned: Planned,
    last_used: u64,
}

#[derive(Default)]
struct Memo {
    kept: Vec<Kept>,
    build: u64,
    planned: u32,
}

/// Every kernel, and the plans they made lately.
pub(crate) struct Planner {
    kernels: Vec<Box<dyn Kernel>>,
    memo: Mutex<Memo>,
}

impl Planner {
    pub fn new(kernels: Vec<Box<dyn Kernel>>) -> Self {
        Self { kernels, memo: Mutex::default() }
    }

    pub fn kernels(&self) -> impl Iterator<Item = &dyn Kernel> {
        self.kernels.iter().map(AsRef::as_ref)
    }

    /// The kernel that reads this file, chosen by its ending.
    pub fn kernel(&self, path: &str) -> Result<&dyn Kernel, EngineError> {
        let ending = path.rsplit_once('.').map_or("", |(_, ending)| ending);
        self.kernels()
            .find(|kernel| kernel.extensions().contains(&ending))
            .ok_or_else(|| EngineError::Geometry { reason: format!("Nothing here can open “{path}”") })
    }

    /// The plan for the model that starts in `path`, from memory when nothing it read has changed.
    pub fn plan(
        &self,
        path: &str,
        overrides: &[ParameterOverride],
        files: &dyn Files,
        stop: &Stop,
    ) -> Result<Planned, EngineError> {
        stop.check()?;
        {
            let mut memo = lock(&self.memo);
            let build = memo.build;
            let current = |kept: &&mut Kept| {
                kept.path == path && kept.overrides == overrides && kept.planned.reads.is_current(files)
            };
            if let Some(kept) = memo.kept.iter_mut().find(current) {
                kept.last_used = build;
                return Ok(kept.planned.clone());
            }
        }
        // Not locked while a kernel runs: an assembly asks for its parts from inside its own plan.
        let recorder = Recorder::new(files);
        let input = Input { path, files: &recorder, overrides, planner: self };
        let plan = self.kernel(path)?.plan(&input, stop)?;
        let reads = ReadSet(std::mem::take(&mut *lock(&recorder.asked)));
        let planned = Planned { plan: Arc::new(plan), reads: Arc::new(reads) };
        let mut memo = lock(&self.memo);
        memo.planned += 1;
        let last_used = memo.build;
        memo.kept.push(Kept {
            path: path.to_owned(),
            overrides: overrides.to_vec(),
            planned: planned.clone(),
            last_used,
        });
        Ok(planned)
    }

    /// Plan a part of the model being planned. What the part reads, this plan has read too.
    #[expect(dead_code, reason = "assemblies plan their parts")]
    pub fn plan_within(
        &self,
        path: &str,
        overrides: &[ParameterOverride],
        within: &Recorder<'_>,
        stop: &Stop,
    ) -> Result<Planned, EngineError> {
        let planned = self.plan(path, overrides, within.files, stop)?;
        within.include(&planned.reads);
        Ok(planned)
    }

    /// Forget all but the plans of this build and a few before it. Returns how many programs ran
    /// since the last call.
    pub fn end_build(&self) -> u32 {
        let mut memo = lock(&self.memo);
        let build = memo.build;
        memo.kept.sort_by_key(|kept| std::cmp::Reverse(kept.last_used));
        let mut older = 0;
        memo.kept.retain(|kept| {
            older += usize::from(kept.last_used < build);
            older <= RECENT_PLANS
        });
        memo.build += 1;
        std::mem::take(&mut memo.planned)
    }

    /// Hold what each kernel keeps of its own to `bytes`.
    pub fn trim(&self, bytes: usize) {
        for kernel in self.kernels() {
            kernel.trim(bytes);
        }
    }

    pub fn clear(&self) {
        *lock(&self.memo) = Memo::default();
        for kernel in self.kernels() {
            kernel.clear();
        }
    }
}
