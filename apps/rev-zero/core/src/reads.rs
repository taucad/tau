//! The project's files, what each plan read of them, and the plans that can be used again.
//!
//! Nothing here knows a file format. A plan that asks for another plan, as an assembly does for
//! each part, takes on everything that one read. So a change to a file at any depth runs again
//! exactly the plans that read it, and an app that watches files needs no other list of what
//! depends on what.

use std::collections::BTreeMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use sha2::{Digest as _, Sha256};

use crate::engine::{EngineError, on_deep_stack, panicked};
use crate::contact::Contacts;
use crate::common::{Common, Shared};
use crate::protocol::{found_share, made_share};
use crate::kernel::{Input, Kernel, LEFT, Plan, Stop};
use crate::protocol::{FileOwner, StartKind, file_owner, names_model_file, part_may_write, start_kind};
use crate::reuse;
use crate::source::ParameterOverride;
use crate::warehouse::store::keeps_out;

/// SHA-256 of a file's bytes.
pub(crate) type Digest = [u8; 32];

/// Plans kept after the build that last used them, so undo and scrubbing back skip the script.
const RECENT_PLANS: usize = 8;

/// The only files a model can reach, by path from the project's root with `/` between names.
pub(crate) trait Files: Send + Sync {
    fn read(&self, path: &str) -> Option<Arc<[u8]>>;
    /// Identifies what `read` would answer. `None` when there is no such file.
    fn digest(&self, path: &str) -> Option<Digest>;
    /// Whether `read` gave the bytes that `digest` names each time so far. A plan made without some of them is not kept.
    fn is_whole(&self) -> bool {
        true
    }
}

/// The path that `path` names when a file in the folder `from` says it. `None` when it leaves the
/// project.
pub(crate) fn resolve(path: &str, from: &str) -> Option<String> {
    let mut names: Vec<&str> = Vec::new();
    for name in from.split('/').chain(path.split('/')) {
        match name {
            "" | "." => {}
            ".." => {
                names.pop()?;
            }
            name => names.push(name),
        }
    }
    Some(names.join("/"))
}

/// The path of a model file the assistant names, such as `shared/sizes.scad` for
/// `./shared/sizes.scad`. `None` for one it may not write.
#[uniffi::export]
pub fn model_path(path: String) -> Option<String> {
    resolve(&path, "").filter(|path| names_model_file(path.as_bytes()))
}

/// The same for a project whose files lie in `folder`, where a link could lead into a copied part or out of the project.
/// Nothing is written through one.
#[uniffi::export]
pub fn model_path_in(path: String, folder: String) -> Option<String> {
    let path = model_path(path)?;
    let steps: Vec<&str> = path.split('/').collect();
    let is_link = |count: usize| {
        let place = std::path::Path::new(&folder).join(steps[..count].join("/"));
        std::fs::symlink_metadata(place).is_ok_and(|about| about.is_symlink())
    };
    part_may_write(path.as_bytes(), is_link).then_some(path)
}

/// Whether the model reads a file of a project's folder. All others are the app's, Tau's or somebody else's.
#[uniffi::export]
pub fn is_model_file(path: String) -> bool {
    file_owner(path.as_bytes()) == FileOwner::Model
}

/// What a model that starts in this file is. `None` when none can.
#[uniffi::export]
pub fn model_kind(path: String) -> Option<StartKind> {
    start_kind(path.as_bytes())
}

/// The folder a file is in.
pub(crate) fn folder(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// Materials and their pictures, what exact models are helped with, and the parts of circuits. Every project has them unless it
/// has a file of the same name. The materials are the table in `materials`, and `scripts/surfaces.py` makes the pictures.
pub(crate) fn surface(path: &str) -> Option<&'static [u8]> {
    match path {
        "surfaces/materials.usda" => Some(crate::materials::usd::library()),
        "surfaces/oak.jpg" => Some(include_bytes!("../surfaces/oak.jpg")),
        "surfaces/carbon.jpg" => Some(include_bytes!("../surfaces/carbon.jpg")),
        "surfaces/terrazzo.jpg" => Some(include_bytes!("../surfaces/terrazzo.jpg")),
        "workshop/sheet-metal.ts" => Some(include_bytes!("../workshop/sheet-metal.ts")),
        "workshop/hardware.ts" => Some(include_bytes!("../workshop/hardware.ts")),
        "workshop/timber.ts" => Some(crate::wood::script()),
        "workshop/materials.ts" => Some(crate::materials::workshop::script()),
        _ => crate::electronics::library::file(path),
    }
}

/// The text of a file that every project has without holding it, for whoever wants to read how to use it. `None` when there
/// is none at that path, or when it is a picture.
#[uniffi::export]
pub fn library_file(path: String) -> Option<String> {
    let path = resolve(&path, "")?;
    std::str::from_utf8(surface(&path)?).ok().map(str::to_owned)
}

/// The paths of those files.
#[uniffi::export]
pub fn library_files() -> Vec<String> {
    LIBRARY.map(str::to_owned).to_vec()
}

const LIBRARY: [&str; 11] = [
    "surfaces/materials.usda",
    "workshop/sheet-metal.ts",
    "workshop/hardware.ts",
    "workshop/materials.ts",
    "workshop/timber.ts",
    "electronics/breadboard-830.usda",
    "electronics/pico-wh.usda",
    "electronics/sg90.usda",
    "electronics/jumper.usda",
    "electronics/usb-host.usda",
    "electronics/supply-5v.usda",
];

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
        self.0.get(path).map(|(_, bytes)| Arc::clone(bytes)).or_else(|| surface(path).map(Arc::from))
    }

    fn digest(&self, path: &str) -> Option<Digest> {
        self.0.get(path).map(|(digest, _)| *digest).or_else(|| surface(path).map(|bytes| Sha256::digest(bytes).into()))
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

    pub fn entries(&self) -> &[(String, Option<Digest>)] {
        &self.0
    }

    pub fn from_entries(entries: Vec<(String, Option<Digest>)>) -> Self {
        Self(entries)
    }
}

/// Passes questions on to the project and writes down the answers. Clones write in one book.
#[derive(Clone)]
pub(crate) struct Recorder {
    files: Arc<dyn Files>,
    asked: Arc<Mutex<Vec<(String, Option<Digest>)>>>,
}

impl Recorder {
    pub fn new(files: &Arc<dyn Files>) -> Self {
        Self { files: Arc::clone(files), asked: Arc::default() }
    }

    fn note(&self, path: &str, digest: Option<Digest>) {
        reuse::note(&mut lock(&self.asked), path.to_owned(), digest);
    }

    pub fn reads(&self) -> ReadSet {
        ReadSet(lock(&self.asked).clone())
    }
}

impl Files for Recorder {
    fn read(&self, path: &str) -> Option<Arc<[u8]>> {
        self.note(path, self.files.digest(path));
        self.files.read(path)
    }

    fn digest(&self, path: &str) -> Option<Digest> {
        let digest = self.files.digest(path);
        self.note(path, digest);
        digest
    }

    fn is_whole(&self) -> bool {
        self.files.is_whole()
    }
}

/// Whether a build may take this file, if it is one of a part that was copied into the project.
fn sound(path: &str, files: &Recorder) -> Result<(), EngineError> {
    let digest = |path: &str| files.digest(path).map(crate::protocol::PartHash);
    let read = |path: &str| files.read(path).map(|bytes| bytes.to_vec());
    match keeps_out(path, &digest, &read) {
        Some(reason) => Err(EngineError::Geometry { reason }),
        None => Ok(()),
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
pub(crate) struct Planned {
    pub plan: Arc<Plan>,
    pub reads: Arc<ReadSet>,
}

struct Kept {
    path: String,
    overrides: Vec<ParameterOverride>,
    planned: Planned,
    last_used: u64,
    /// [`LEFT`] when it was planned.
    left: u32,
}

#[derive(Default)]
struct Memo {
    kept: Vec<Kept>,
    build: u64,
    planned: u32,
}

/// A plan can be as deep as the model's program went, and it is let go as deep.
fn let_go(plans: Vec<Kept>) {
    if !plans.is_empty() {
        let _ = on_deep_stack(|| {
            drop(plans);
            Ok(())
        });
    }
}

impl Drop for Memo {
    fn drop(&mut self) {
        let_go(std::mem::take(&mut self.kept));
    }
}

/// Every kernel, found by the file endings it reads.
#[derive(Clone)]
pub(crate) struct Kernels(Arc<[Box<dyn Kernel>]>);

impl Kernels {
    pub fn iter(&self) -> impl Iterator<Item = &dyn Kernel> {
        self.0.iter().map(AsRef::as_ref)
    }

    pub fn reading(&self, path: &str) -> Option<&dyn Kernel> {
        let path = path.to_ascii_lowercase();
        let ends = |known: &&str| path.strip_suffix(*known).is_some_and(|rest| rest.ends_with('.'));
        self.iter().find(|kernel| kernel.extensions().iter().any(ends))
    }
}

/// Runs kernels, and keeps the plans they made lately.
pub(crate) struct Planner {
    pub kernels: Kernels,
    /// What checks found of shapes and pairs of them.
    pub contacts: Shared<Contacts>,
    memo: Mutex<Memo>,
}

impl Planner {
    pub fn new(kernels: Vec<Box<dyn Kernel>>) -> Self {
        static CONTACTS: Common<Contacts> = Common::new();
        Self { kernels: Kernels(kernels.into()), contacts: Shared::join(&CONTACTS), memo: Mutex::default() }
    }

    pub fn kernel(&self, path: &str) -> Result<&dyn Kernel, EngineError> {
        self.kernels
            .reading(path)
            .ok_or_else(|| EngineError::Geometry { reason: format!("Nothing here can open “{path}”") })
    }

    /// The plan for the model that starts in `path`, from memory when nothing it read has changed.
    pub fn plan(
        &self,
        path: &str,
        overrides: &[ParameterOverride],
        files: &Arc<dyn Files>,
        stop: &Stop,
    ) -> Result<Planned, EngineError> {
        let (plan, reads) = self.plan_or_fail(path, overrides, files, stop);
        plan.map(|plan| Planned { plan, reads })
    }

    /// Plan a part of the model being planned. What the part reads, this plan has read too, also
    /// when the part fails: mending the part must run this plan again.
    pub fn plan_within(
        &self,
        path: &str,
        overrides: &[ParameterOverride],
        within: &Recorder,
        stop: &Stop,
    ) -> Result<Arc<Plan>, EngineError> {
        let (plan, reads) = self.plan_or_fail(path, overrides, &within.files, stop);
        for (path, digest) in &reads.0 {
            within.note(path, *digest);
        }
        plan
    }

    /// The plan, or why there is none, and what was read for it either way.
    pub fn plan_or_fail(
        &self,
        path: &str,
        overrides: &[ParameterOverride],
        files: &Arc<dyn Files>,
        stop: &Stop,
    ) -> (Result<Arc<Plan>, EngineError>, Arc<ReadSet>) {
        let left = LEFT.load(Ordering::Acquire);
        {
            let mut memo = lock(&self.memo);
            let build = memo.build;
            let current = |kept: &&mut Kept| {
                kept.left == left && kept.path == path && kept.overrides == overrides && kept.planned.reads.is_current(&**files)
            };
            if let Some(kept) = memo.kept.iter_mut().find(current) {
                kept.last_used = build;
                return (Ok(Arc::clone(&kept.planned.plan)), Arc::clone(&kept.planned.reads));
            }
        }
        // Not locked while a kernel runs: an assembly asks for its parts from inside its own plan.
        let recorder = Recorder::new(files);
        let input = Input { path, files: &recorder, overrides, planner: self };
        // What was read for it is known also when a kernel panics, so mending one of those files is a change.
        let plan = catch_unwind(AssertUnwindSafe(|| {
            stop.check()?;
            sound(path, &recorder)?;
            self.kernel(path)?.plan(&input, stop)
        }));
        let mut plan = plan.unwrap_or_else(|panic| Err(panicked(panic.as_ref()))).map(Arc::new);
        // A script has what it imports in itself. An assembly has models of its own for its parts, and each is asked for alone.
        if !path.to_ascii_lowercase().ends_with(".usda") {
            let imported = recorder.reads();
            if let Err(error) = imported.paths().try_for_each(|path| sound(path, &recorder)) {
                plan = Err(error);
            }
        }
        let reads = Arc::new(recorder.reads());
        let mut memo = lock(&self.memo);
        memo.planned += 1;
        if let Some(plan) = plan.as_ref().ok().filter(|_| files.is_whole()) {
            let last_used = memo.build;
            memo.kept.push(Kept {
                path: path.to_owned(),
                overrides: overrides.to_vec(),
                planned: Planned { plan: Arc::clone(plan), reads: Arc::clone(&reads) },
                last_used,
                left,
            });
        }
        (plan, reads)
    }

    /// Forget all but the plans of this build and a few before it. Returns how many programs ran
    /// since the last call.
    pub fn end_build(&self) -> u32 {
        let mut memo = lock(&self.memo);
        let build = memo.build;
        memo.kept.sort_by_key(|kept| std::cmp::Reverse(kept.last_used));
        let mut older = 0;
        let end = memo.kept.iter().position(|kept| {
            older += usize::from(kept.last_used < build);
            older > RECENT_PLANS
        });
        let gone = end.map(|end| memo.kept.split_off(end)).unwrap_or_default();
        memo.build += 1;
        let planned = std::mem::take(&mut memo.planned);
        drop(memo);
        let_go(gone);
        planned
    }

    /// Hold what each kernel keeps of its own to `bytes`.
    pub fn trim(&self, bytes: usize) {
        let own = found_share(bytes);
        let bytes = made_share(bytes, self.contacts.trim(self.contacts.allow(own)));
        for kernel in self.kernels.iter() {
            kernel.trim(bytes);
        }
    }

    pub fn clear(&self) {
        self.contacts.clear();
        drop(std::mem::take(&mut *lock(&self.memo)));
        for kernel in self.kernels.iter() {
            kernel.clear();
        }
    }
}
