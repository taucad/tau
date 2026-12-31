//! What adding, updating, putting back, dropping or making one's own changes in a project (docs/decisions/warehouse.md, D706, D707
//! and D732).
//!
//! The app carries out a plan as one change of the scene, whole or absent, so none is ever half done. A plan leaves a closed lock
//! file: whatever a line needs has a line too, at the pin that is needed.

use super::{PartFiles, PartLine, PartLock, PartMarks, PartNeed};

/// How many files one change may copy. A link to a version on GitHub opens no more.
pub const PART_FILES_MOST: usize = 200;

/// What the person or the assistant wants.
#[derive(Clone, Copy, Debug)]
pub enum PartAsk<'a, N, P, F> {
    /// To hold these as the library has them now. For what the project lacks this is adding, and for the rest updating.
    ///
    /// What they need comes along, and so does what a part of the project's own needs and the project lacks. So a change that
    /// writes such a need gives the lock file with that part's new line and may ask for nothing.
    Take(&'a [N]),
    /// To have the files of a pin again. The history of the scene has them, or a saved version has.
    PutBack { name: &'a N, history: bool, saved: bool },
    /// To hold it no more.
    Drop(&'a N),
    /// To have an own copy of it. `own` has the copy's line, with what its datasheet refers to. The part itself stays, because others
    /// may need it. A copy that somebody changed is taken as it is.
    MakeYours { name: &'a N, own: PartLock<'a, N, P, F> },
}

/// What becomes of the project. The new lock file is what is kept of the one there is, and what is taken from what is new. No
/// package is in both.
#[derive(Clone, Debug)]
pub struct PartPlan<'a, N = String, P = super::PartPin, F = Vec<super::PartFile>> {
    pub held: PartLock<'a, N, P, F>,
    /// Of each line that is held, whether it stays as it is.
    pub kept: PartMarks,
    pub new: PartLock<'a, N, P, F>,
    /// Of each new line, whether it is taken.
    pub taken: PartMarks,
    /// The one folder to change. Nothing if the library's files of every line that is taken are to be written.
    pub step: Option<PartStep<'a, N, P, F>>,
}

/// One folder of `parts/`.
#[derive(Debug, PartialEq, Eq)]
pub enum PartStep<'a, N, P, F> {
    /// It gets exactly the files of this line. What else a package may have, and is there, goes.
    Write {
        line: &'a PartLine<N, P, F>,
        from: PartSource,
    },
    /// `to` gets what is in `name`.
    Copy {
        name: &'a N,
        to: &'a N,
    },
    Remove(&'a N),
}

impl<N, P, F> Clone for PartStep<'_, N, P, F> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<N, P, F> Copy for PartStep<'_, N, P, F> {}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartSource {
    History,
    Saved,
    Library,
}

/// Why nothing changes. Each names a package.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartRefused<'a, N> {
    /// The library does not have it.
    NotThere(&'a N),
    /// The project does not hold it.
    NotHeld(&'a N),
    /// There is one of this name among the project's own parts, or it is one.
    Own(&'a N),
    /// It would have to change too, and nobody asked for that.
    Moves(&'a N),
    /// The project has a newer one: the app here is older than the one that added it.
    Older(&'a N),
    /// The library says it is the state that the project has, and it is not.
    Differs(&'a N),
    /// `name` needs this, and it would not be held at the pin needed.
    Open {
        name: &'a N,
        need: &'a N,
    },
    /// It would need itself, straight or through others.
    Circle(&'a N),
    /// With this one there would be more files than one change may copy.
    TooMany(&'a N),
    Needed {
        name: &'a N,
        by: &'a N,
    },
    /// Something in the scene is made of it.
    Used(&'a N),
    /// Nobody has its files any more. It can be updated, or made one's own.
    Lost(&'a N),
}

/// What the project has to do for a request, or why it cannot be.
///
/// `held` is the lock file, `offered` what the library has, and `used` what the scene and the project's files have placed.
pub fn part_plan<'a, N: PartialEq, P: Copy + PartialEq, F: PartFiles>(
    held: PartLock<'a, N, P, F>,
    offered: PartLock<'a, N, P, F>,
    used: &[N],
    ask: PartAsk<'a, N, P, F>,
) -> Result<PartPlan<'a, N, P, F>, PartRefused<'a, N>> {
    match ask {
        PartAsk::Take(asked) => take(held, offered, asked),
        PartAsk::PutBack { name, history, saved } => put_back(held, offered, name, history, saved),
        PartAsk::Drop(name) => drop_one(held, used, name),
        PartAsk::MakeYours { name, own } => make_yours(held, name, own),
    }
}

/// Whether one of so many places is like this. The rules of a lock file go through its places by number, because an iterator costs
/// the prover more than what it is asked for.
pub fn part_some(count: usize, like: impl Fn(usize) -> bool) -> bool {
    part_first(count, like).is_some()
}

/// The first of so many places that is like this.
pub fn part_first(count: usize, like: impl Fn(usize) -> bool) -> Option<usize> {
    let (mut found, mut at) = (None, 0);
    while at < count {
        if found.is_none() && like(at) {
            found = Some(at);
        }
        at += 1;
    }
    found
}

fn place<N: PartialEq, P, F>(lock: PartLock<N, P, F>, name: &N) -> Option<usize> {
    part_first(lock.lines.len(), |at| lock.lines[at].name == *name)
}

fn take<'a, N: PartialEq, P: Copy + PartialEq, F: PartFiles>(
    held: PartLock<'a, N, P, F>,
    offered: PartLock<'a, N, P, F>,
    asked: &'a [N],
) -> Result<PartPlan<'a, N, P, F>, PartRefused<'a, N>> {
    if let Some(at) = part_first(asked.len(), |at| place(offered, &asked[at]).is_none()) {
        return Err(PartRefused::NotThere(&asked[at]));
    }
    let taken = taken(held, offered, asked);
    if let Some(refused) = refusal(held, offered, asked, &taken) {
        return Err(refused);
    }
    if let Some(at) = too_many(offered, &taken) {
        return Err(PartRefused::TooMany(&offered.lines[at].name));
    }
    let (mut kept, mut at) = (PartMarks::new(), 0);
    while at < held.lines.len() {
        kept.push(!part_some(offered.lines.len(), |new| taken[new] && offered.lines[new].name == held.lines[at].name));
        at += 1;
    }
    PartPlan { held, kept, new: offered, taken, step: None }.sound()
}

/// Which of the lines offered are taken, for what is asked: those the project does not have like that, and what they need.
fn taken<N: PartialEq, P: Copy + PartialEq, F>(held: PartLock<N, P, F>, offered: PartLock<N, P, F>, asked: &[N]) -> PartMarks {
    let lines = offered.lines;
    let (mut lacks, mut taken, mut at) = (PartMarks::new(), PartMarks::new(), 0);
    while at < lines.len() {
        let same = |has: &PartLine<N, P, F>| has.name == lines[at].name && has.added.is_some() && has.pin() == lines[at].pin();
        let lack = !part_some(held.lines.len(), |has| same(&held.lines[has]));
        lacks.push(lack);
        taken.push(lack && part_some(asked.len(), |ask| asked[ask] == lines[at].name));
        at += 1;
    }
    let bring = |need: &PartNeed<N, P>, wants: bool, taken: &mut PartMarks| {
        let wants = wants && !part_some(held.lines.len(), |has| need.is_met_by(&held.lines[has]));
        let mut at = 0;
        while at < lines.len() {
            taken[at] |= wants && lacks[at] && lines[at].name == need.name;
            at += 1;
        }
    };
    // A line with a pin has had its needs met since it was added. An own part's can be new.
    let mut at = 0;
    while at < held.needs.len() {
        bring(&held.needs[at], held.needs[at].pin.is_none(), &mut taken);
        at += 1;
    }
    // What was taken needs things in its turn, and each round finds at least one more or is the last.
    let mut round = 0;
    while round < lines.len() {
        let mut at = 0;
        while at < offered.needs.len() {
            let need = &offered.needs[at];
            bring(need, part_some(lines.len(), |by| taken[by] && lines[by].name == need.by), &mut taken);
            at += 1;
        }
        round += 1;
    }
    taken
}

/// The line with which more files are taken than one change may copy.
fn too_many<N, P, F: PartFiles>(offered: PartLock<N, P, F>, taken: &PartMarks) -> Option<usize> {
    let (mut files, mut at) = (0_usize, 0);
    while at < offered.lines.len() {
        let line = offered.lines[at].added.as_ref().map_or(0, |added| added.files.count());
        files = files.saturating_add(if taken[at] { line } else { 0 });
        if files > PART_FILES_MOST {
            return Some(at);
        }
        at += 1;
    }
    None
}

/// Why what is taken may not be written over what the project has.
fn refusal<'a, N: PartialEq, P, F>(
    held: PartLock<N, P, F>,
    offered: PartLock<'a, N, P, F>,
    asked: &[N],
    taken: &PartMarks,
) -> Option<PartRefused<'a, N>> {
    let (mut refused, mut at) = (None, 0);
    while at < offered.lines.len() {
        let line = &offered.lines[at];
        let asked = part_some(asked.len(), |at| asked[at] == line.name);
        let mut old = 0;
        while old < held.lines.len() {
            if refused.is_none() && taken[at] && held.lines[old].name == line.name {
                refused = over(&held.lines[old], line, asked);
            }
            old += 1;
        }
        if refused.is_none() && taken[at] && line.added.is_none() {
            refused = Some(PartRefused::Own(&line.name));
        }
        at += 1;
    }
    refused
}

fn over<'a, N, P, F>(held: &PartLine<N, P, F>, offer: &'a PartLine<N, P, F>, asked: bool) -> Option<PartRefused<'a, N>> {
    let name = &offer.name;
    match (&held.added, &offer.added) {
        (Some(old), Some(new)) if new.number < old.number => Some(PartRefused::Older(name)),
        (Some(old), Some(new)) if new.number == old.number => Some(PartRefused::Differs(name)),
        (Some(_), Some(_)) if asked => None,
        (Some(_), Some(_)) => Some(PartRefused::Moves(name)),
        _ => Some(PartRefused::Own(name)),
    }
}

fn put_back<'a, N: PartialEq, P: Copy + PartialEq, F>(
    held: PartLock<'a, N, P, F>,
    offered: PartLock<'a, N, P, F>,
    name: &'a N,
    history: bool,
    saved: bool,
) -> Result<PartPlan<'a, N, P, F>, PartRefused<'a, N>> {
    let line = &held.lines[place(held, name).ok_or(PartRefused::NotHeld(name))?];
    let pin = line.pin().ok_or(PartRefused::Own(name))?;
    let from = if history {
        PartSource::History
    } else if saved {
        PartSource::Saved
    } else if part_some(offered.lines.len(), |at| offered.lines[at].name == *name && offered.lines[at].pin() == Some(pin)) {
        PartSource::Library
    } else {
        return Err(PartRefused::Lost(name));
    };
    Ok(PartPlan::one(held, |_| true, PartStep::Write { line, from }))
}

fn drop_one<'a, N: PartialEq, P: Copy + PartialEq, F>(
    held: PartLock<'a, N, P, F>,
    used: &[N],
    name: &'a N,
) -> Result<PartPlan<'a, N, P, F>, PartRefused<'a, N>> {
    if place(held, name).is_none() {
        return Err(PartRefused::NotHeld(name));
    }
    if part_some(used.len(), |at| used[at] == *name) {
        return Err(PartRefused::Used(name));
    }
    match part_first(held.needs.len(), |at| held.needs[at].name == *name && held.needs[at].by != *name) {
        Some(at) => Err(PartRefused::Needed { name, by: &held.needs[at].by }),
        None => Ok(PartPlan::one(held, |line| line.name != *name, PartStep::Remove(name))),
    }
}

fn make_yours<'a, N: PartialEq, P: Copy + PartialEq, F>(
    held: PartLock<'a, N, P, F>,
    name: &'a N,
    own: PartLock<'a, N, P, F>,
) -> Result<PartPlan<'a, N, P, F>, PartRefused<'a, N>> {
    let at = place(held, name).ok_or(PartRefused::NotHeld(name))?;
    let [copy] = own.lines else { return Err(PartRefused::Own(name)) };
    if held.lines[at].added.is_none() {
        return Err(PartRefused::Own(name));
    }
    if copy.added.is_some() || place(held, &copy.name).is_some() {
        return Err(PartRefused::Own(&copy.name));
    }
    let mut plan = PartPlan::one(held, |_| true, PartStep::Copy { name, to: &copy.name });
    plan.new = own;
    plan.taken.push(true);
    plan.sound()
}

impl<'a, N: PartialEq, P: Copy + PartialEq, F> PartPlan<'a, N, P, F> {
    /// The lines of the new lock file.
    pub fn lines(&self) -> impl Iterator<Item = &'a PartLine<N, P, F>> + '_ {
        let kept = self.held.lines.iter().enumerate().filter(|(at, _)| self.kept[*at]);
        kept.chain(self.new.lines.iter().enumerate().filter(|(at, _)| self.taken[*at])).map(|(_, line)| line)
    }

    /// What they need.
    pub fn needs(&self) -> impl Iterator<Item = &'a PartNeed<N, P>> + '_ {
        let kept = self.held.needs.iter().filter(|need| self.keeps(&need.by));
        kept.chain(self.new.needs.iter().filter(|need| self.takes(&need.by)))
    }

    /// What to do to the folders.
    pub fn steps(&self) -> Vec<PartStep<'a, N, P, F>> {
        match self.step {
            Some(step) => vec![step],
            None => {
                let taken = self.new.lines.iter().enumerate().filter(|(at, _)| self.taken[*at]);
                taken.map(|(_, line)| PartStep::Write { line, from: PartSource::Library }).collect()
            }
        }
    }

    /// Nothing new, and one step.
    fn one(held: PartLock<'a, N, P, F>, keeps: impl Fn(&PartLine<N, P, F>) -> bool, step: PartStep<'a, N, P, F>) -> Self {
        let (mut kept, mut at) = (PartMarks::new(), 0);
        while at < held.lines.len() {
            kept.push(keeps(&held.lines[at]));
            at += 1;
        }
        Self { held, kept, new: PartLock { lines: &[], needs: &[] }, taken: PartMarks::new(), step: Some(step) }
    }

    fn keeps(&self, name: &N) -> bool {
        is_marked(self.held, &self.kept, name)
    }

    fn takes(&self, name: &N) -> bool {
        is_marked(self.new, &self.taken, name)
    }

    /// Whether there will be what is needed.
    fn meets(&self, need: &PartNeed<N, P>) -> bool {
        part_some(self.held.lines.len(), |at| self.kept[at] && need.is_met_by(&self.held.lines[at]))
            || part_some(self.new.lines.len(), |at| self.taken[at] && need.is_met_by(&self.new.lines[at]))
    }

    /// The plan, if its lock file is closed and nothing in it needs itself.
    fn sound(self) -> Result<Self, PartRefused<'a, N>> {
        let (held, new) = (self.held.needs, self.new.needs);
        let open = |need: &'a PartNeed<N, P>| PartRefused::Open { name: &need.by, need: &need.name };
        if let Some(at) = part_first(held.len(), |at| self.keeps(&held[at].by) && !self.meets(&held[at])) {
            return Err(open(&held[at]));
        }
        if let Some(at) = part_first(new.len(), |at| self.takes(&new[at].by) && !self.meets(&new[at])) {
            return Err(open(&new[at]));
        }
        match part_circle(self.held, &self.kept, self.new, &self.taken) {
            Some(name) => Err(PartRefused::Circle(name)),
            None => Ok(self),
        }
    }
}

/// A package that needs itself, straight or through others, among the lines of two lists that are marked.
///
/// Pins cannot make a circle, but the parts of a project's own can.
pub fn part_circle<'a, N: PartialEq, P, F>(
    held: PartLock<'a, N, P, F>,
    kept: &PartMarks,
    new: PartLock<'a, N, P, F>,
    taken: &PartMarks,
) -> Option<&'a N> {
    // What needs only what is done is done. So what is still open in the end leads into a circle, and never out of it again.
    let (mut open_held, mut open_new, mut round) = (kept.clone(), taken.clone(), 0);
    while round < held.lines.len() + new.lines.len() {
        let is_open = |name: &N| is_marked(held, &open_held, name) || is_marked(new, &open_new, name);
        let left = (waiting(held, &open_held, is_open), waiting(new, &open_new, is_open));
        (open_held, open_new) = left;
        round += 1;
    }
    let is_open = |name: &N| is_marked(held, &open_held, name) || is_marked(new, &open_new, name);
    let start = |lock: PartLock<'a, N, P, F>, open: &PartMarks| {
        part_first(lock.lines.len(), |at| open[at]).map(|at| &lock.lines[at].name)
    };
    let mut name = start(held, &open_held).or(start(new, &open_new))?;
    while round > 0 {
        let next = |lock: PartLock<'a, N, P, F>, open: &PartMarks| {
            let leads = |need: &PartNeed<N, P>| need.by == *name && is_marked(lock, open, name) && is_open(&need.name);
            part_first(lock.needs.len(), |at| leads(&lock.needs[at])).map(|at| &lock.needs[at].name)
        };
        name = next(held, &open_held).or(next(new, &open_new))?;
        round -= 1;
    }
    Some(name)
}

fn is_marked<N: PartialEq, P, F>(lock: PartLock<N, P, F>, marks: &PartMarks, name: &N) -> bool {
    part_some(lock.lines.len(), |at| marks[at] && lock.lines[at].name == *name)
}

/// Of each open line, whether something it needs is open.
fn waiting<N: PartialEq, P, F>(lock: PartLock<N, P, F>, open: &PartMarks, is_open: impl Fn(&N) -> bool) -> PartMarks {
    let (mut waits, mut at) = (PartMarks::new(), 0);
    while at < lock.lines.len() {
        waits.push(false);
        at += 1;
    }
    let mut need = 0;
    while need < lock.needs.len() {
        let leads = is_open(&lock.needs[need].name);
        let mut at = 0;
        while at < lock.lines.len() {
            waits[at] |= leads && open[at] && lock.lines[at].name == lock.needs[need].by;
            at += 1;
        }
        need += 1;
    }
    waits
}
