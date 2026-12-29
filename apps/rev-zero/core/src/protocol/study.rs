//! Which part of a study has to be worked out again, and when that may run.
//!
//! Everything here compares names. A name stands for what it was made of, so two things with one name are the same thing.
//! `N` is such a name: 16 bytes of a hash in the app, and a small number in the proofs.

/// How something measured compares with what was asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum StudyMet {
    Yes,
    No,
    /// The limit lies within what the answer can be off by.
    TooClose,
}

/// Everything a study and its model say, each thing under its name. Only [`study_prepared`] and [`study_pulls`] decide what a solve
/// gets to see of it, so nothing can change an answer that is not in the name of that answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StudyAsked<N> {
    /// The code that works it out. A new version of the app trusts no older answer.
    pub engine: N,
    /// The shape itself, without its place in the model.
    pub shape: N,
    pub grid: N,
    /// The physics, and where and how the part is held.
    pub held: N,
    /// What the material adds to the matrix when its overall size is left out: Poisson's ratio, or how several materials
    /// compare.
    pub ratio: N,
    /// The overall size of the material's values: stiffness, or how well it conducts.
    pub size: N,
    /// Whether that size can be taken out ([`study_size_divides`]).
    pub divides: bool,
    /// What is imposed where the part is held, such as a temperature. `None` when all of it is zero.
    pub imposed: Option<N>,
    /// Each load as if it were 1: what it is, where, and which way.
    pub loads: Vec<N>,
    /// How large each is, in which mixes, and how good the answer has to be.
    pub mix: N,
    /// The material's strength, the limits and the pictures that are wanted.
    pub limits: N,
    /// Names, colours and the other parts. No solve reads it.
    pub rest: N,
}

/// The part on its grid, held and ready: what every load of a study has in common, and the dear half of a solve.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct StudyPrepared<N> {
    pub engine: N,
    pub shape: N,
    pub grid: N,
    pub held: N,
    pub ratio: N,
    /// `None` when it was taken out, and one answer serves every stiffness.
    pub size: Option<N>,
}

/// One thing that is solved: something prepared, and what pulls at it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct StudyCase<N> {
    pub prepared: StudyPrepared<N>,
    pub pull: StudyPull<N>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StudyPull<N> {
    /// What is imposed where it is held, without any load.
    Imposed(N),
    /// One load of size 1, with nothing imposed.
    Load(N),
}

/// Whether the overall size of the material's values only divides the answer. Then the solve is done for a size of 1.
///
/// Air at a surface takes heat away at a pace of its own. A material that conducts twice as well does not change that,
/// so there the size has to stay in the matrix.
pub fn study_size_divides(is_linear: bool, has_film: bool) -> bool {
    is_linear && !has_film
}

pub fn study_prepared<N: Copy>(asked: &StudyAsked<N>) -> StudyPrepared<N> {
    StudyPrepared {
        engine: asked.engine,
        shape: asked.shape,
        grid: asked.grid,
        held: asked.held,
        ratio: asked.ratio,
        size: if asked.divides { None } else { Some(asked.size) },
    }
}

pub fn study_pulls<N: Copy>(asked: &StudyAsked<N>) -> impl Iterator<Item = StudyCase<N>> + '_ {
    let prepared = study_prepared(asked);
    let imposed = asked.imposed.map(StudyPull::Imposed);
    imposed.into_iter().chain(asked.loads.iter().map(|load| StudyPull::Load(*load))).map(move |pull| StudyCase { prepared, pull })
}

/// What a study costs now, from the least to the most.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum StudyWork {
    /// The result on screen stands.
    Nothing,
    /// The numbers stand, and are compared with other limits.
    Judge,
    /// Answers that are kept are multiplied and added.
    Add,
    /// At least one solve, on a part that is prepared.
    Solve,
    /// The grid and all that follows from it.
    Prepare,
}

/// What has to run. `shown` is what the result on screen was made from. `is_ready` and `is_kept` say what is still there.
pub fn study_work<N: Copy + PartialEq>(
    asked: &StudyAsked<N>,
    shown: Option<&StudyAsked<N>>,
    is_ready: impl Fn(&StudyPrepared<N>) -> bool,
    is_kept: impl Fn(&StudyCase<N>) -> bool,
) -> StudyWork {
    if let Some(shown) = shown.filter(|shown| gives_same_numbers(asked, shown)) {
        return if asked.limits == shown.limits { StudyWork::Nothing } else { StudyWork::Judge };
    }
    if study_pulls(asked).all(|case| is_kept(&case)) {
        StudyWork::Add
    } else if is_ready(&study_prepared(asked)) {
        StudyWork::Solve
    } else {
        StudyWork::Prepare
    }
}

/// Whether two studies have the same numbers for an answer, whatever they are compared with.
fn gives_same_numbers<N: Copy + PartialEq>(one: &StudyAsked<N>, other: &StudyAsked<N>) -> bool {
    study_prepared(one) == study_prepared(other)
        && one.size == other.size
        && one.imposed == other.imposed
        && one.loads == other.loads
        && one.mix == other.mix
}

/// What to do about one case when an answer to it is kept that is off by `kept`, and `good` is wanted. Both are in
/// millionths.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StudyNeed {
    Reuse,
    /// Go on from the kept answer until it is good enough.
    Improve,
    Solve,
}

pub fn study_need(kept: Option<u32>, good: u32) -> StudyNeed {
    match kept {
        Some(off) if off <= good => StudyNeed::Reuse,
        Some(_) => StudyNeed::Improve,
        None => StudyNeed::Solve,
    }
}

/// A study in the app: which result is held, and whether something runs.
///
/// The numbers are names: the first 8 bytes of what [`StudyAsked`] comes to without `rest`. So a colour is no change, and an
/// undo brings back the name whose result may still be there. A limit is a change, and [`study_work`] says that it only takes a
/// comparison, so a host can ask for it at once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct StudyRun {
    /// What the study asks of the model as it is now.
    pub now: u64,
    /// Somebody wants the answer. Nothing runs by itself, because it costs battery and heat.
    pub is_asked: bool,
    /// The model as it is now is on screen. It goes first.
    pub is_built: bool,
    /// A finger is on the screen.
    pub is_touched: bool,
    pub running: Option<u64>,
    /// The one that runs was told to stop. It says when it has.
    pub is_stopping: bool,
    pub result: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum StudyEvent {
    /// The person or the assistant wants the answer.
    Asked,
    /// Nobody wants it any more.
    Dropped,
    /// The study or the model became this.
    Changed { name: u64 },
    /// The model of this study is on screen.
    Built { name: u64 },
    Touched { is_down: bool },
    /// A run came to its end. `is_whole` when it was neither stopped nor failed.
    Finished { name: u64, is_whole: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct StudyStep {
    pub next: StudyRun,
    pub start: Option<u64>,
    /// Tell the one that runs to stop.
    pub stop: bool,
    /// Show the result that just came in.
    pub show: bool,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn study_run_initial(name: u64) -> StudyRun {
    StudyRun {
        now: name,
        is_asked: false,
        is_built: false,
        is_touched: false,
        running: None,
        is_stopping: false,
        result: None,
    }
}

/// Whether the result that is held answers the study as it is now. One that does not is shown as an older one, or not
/// at all.
#[cfg_attr(not(kani), uniffi::export)]
pub fn study_result_stands(state: StudyRun) -> bool {
    state.result == Some(state.now)
}

/// Whether a run waits between two steps. A finger goes first, and what was worked out so far is not lost.
#[cfg_attr(not(kani), uniffi::export)]
pub fn study_run_waits(state: StudyRun) -> bool {
    state.running.is_some() && state.is_touched
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn study_run_step(state: StudyRun, event: StudyEvent) -> StudyStep {
    let mut next = state;
    let mut show = false;
    match event {
        StudyEvent::Asked => next.is_asked = !study_result_stands(state),
        StudyEvent::Dropped => next.is_asked = false,
        StudyEvent::Changed { name } if name != state.now => {
            next.now = name;
            next.is_built = false;
            next.is_asked = false;
        }
        StudyEvent::Changed { .. } => {}
        StudyEvent::Built { name } => next.is_built |= name == state.now,
        StudyEvent::Touched { is_down } => next.is_touched = is_down,
        StudyEvent::Finished { name, is_whole } => {
            // Only the run in flight can finish.
            if state.running == Some(name) {
                next.running = None;
                next.is_stopping = false;
                if is_whole && name == state.now {
                    next.is_asked = false;
                    next.result = Some(name);
                    show = true;
                } else if !state.is_stopping {
                    // It failed. Trying again by itself would fail again.
                    next.is_asked = false;
                }
            }
        }
    }
    let is_unwanted = next.running.is_some_and(|running| running != next.now || !next.is_asked);
    let stop = is_unwanted && !next.is_stopping;
    next.is_stopping |= is_unwanted;
    let start = (next.is_asked && next.is_built && !next.is_touched && next.running.is_none()).then_some(next.now);
    if start.is_some() {
        next.running = start;
    }
    StudyStep { next, start, stop, show }
}
