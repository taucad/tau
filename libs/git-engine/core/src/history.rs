//! Questions about history, answered from as few commits as possible.

use crate::object::{Commit, Link, Mode};
use crate::{Error, Kind, ObjectId, Objects, Result, tree};
use std::collections::{BinaryHeap, HashMap, HashSet};

/// Reached from the first commit asked about.
const NEW: u8 = 1;
/// Reached from the second.
const OLD: u8 = 2;

struct Known {
    marks: u8,
    /// Whether its parents have been reached.
    is_done: bool,
    tree: ObjectId,
    parents: Vec<ObjectId>,
}

struct Walk<'a> {
    objects: &'a dyn Objects,
    shallow: &'a Shallow,
    known: HashMap<ObjectId, Known>,
    /// Newest first. Only a wish: a wrong clock costs time, never the answer.
    queue: BinaryHeap<(i64, ObjectId)>,
    /// How many commits in the queue are reached from the first only.
    open: usize,
    visited: Vec<ObjectId>,
}

/// Where history is cut off, by the commits whose parents are left out.
#[derive(Clone, Debug, Default)]
pub struct Shallow {
    /// In what is asked for now.
    pub new: HashSet<ObjectId>,
    /// In what the other side has.
    pub old: HashSet<ObjectId>,
}

impl Shallow {
    /// Which of a commit's marks its parents get.
    fn pass(&self, id: &ObjectId, marks: u8) -> u8 {
        let cut = |ends: &HashSet<ObjectId>, mark| if ends.contains(id) { mark } else { 0 };
        marks & !cut(&self.new, NEW) & !cut(&self.old, OLD)
    }
}

impl<'a> Walk<'a> {
    fn new(objects: &'a dyn Objects, shallow: &'a Shallow) -> Self {
        Self { objects, shallow, known: HashMap::new(), queue: BinaryHeap::new(), open: 0, visited: Vec::new() }
    }

    /// Marks a commit, and everything already known to be behind it.
    fn reach(&mut self, id: ObjectId, mark: u8) -> Result<()> {
        let mut next = vec![id];
        while let Some(id) = next.pop() {
            match self.known.get_mut(&id) {
                Some(known) if known.marks | mark == known.marks => {}
                Some(known) => {
                    self.open -= usize::from(!known.is_done && known.marks == NEW);
                    known.marks |= mark;
                    let pass = self.shallow.pass(&id, mark);
                    if known.is_done && pass != 0 {
                        // Every commit on this stack gets the same marks, so a cut one goes its own way.
                        if pass == mark {
                            next.extend_from_slice(&known.parents);
                        } else {
                            for parent in known.parents.clone() {
                                self.reach(parent, pass)?;
                            }
                        }
                    }
                }
                None => {
                    let data = self.objects.need_kind(&id, Kind::Commit)?;
                    let commit = Commit::parse(&data)?;
                    let parents = commit.parents().collect();
                    self.queue.push((commit.time(), id));
                    self.known.insert(id, Known { marks: mark, is_done: false, tree: commit.tree, parents });
                    self.open += usize::from(mark == NEW);
                }
            }
        }
        Ok(())
    }

    /// Visits the newest commit left. Returns false once every commit left is also behind the second.
    fn step(&mut self) -> Result<bool> {
        // Behind a cut, the other side lacks what is behind what it has. Then only the whole walk tells.
        if self.open == 0 && self.shallow.old.is_empty() {
            return Ok(false);
        }
        let Some((_, id)) = self.queue.pop() else { return Ok(false) };
        let Some(known) = self.known.get_mut(&id) else { return Ok(false) };
        known.is_done = true;
        self.visited.push(id);
        let marks = known.marks;
        self.open -= usize::from(marks == NEW);
        let pass = self.shallow.pass(&id, marks);
        if pass != 0 {
            for parent in known.parents.clone() {
                self.reach(parent, pass)?;
            }
        }
        Ok(true)
    }
}

/// Whether the history of `new` contains `old`: whether a branch may move from `old` to `new` without losing anything.
///
/// Reads commits only, and from both ends: a short distance reads a short way, also when the answer is no. The answer
/// is exact whatever the commits' dates are. `old` is contained only if a walk from `new` meets it, and once every
/// commit left to visit is also behind `old`, none of them can lead to `old`, because history has no circles.
pub fn contains(objects: &dyn Objects, new: ObjectId, old: ObjectId) -> Result<bool> {
    let shallow = Shallow::default();
    let mut walk = Walk::new(objects, &shallow);
    walk.reach(old, OLD)?;
    walk.reach(new, NEW)?;
    while walk.known.get(&old).is_some_and(|known| known.marks & NEW == 0) {
        if !walk.step()? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// An object to send, and the older one at the same place, which is a good base for its delta.
#[derive(Clone, Copy, Debug)]
pub struct Needed {
    pub link: Link,
    pub like: Option<ObjectId>,
}

/// Every object behind `wants` that someone who has everything behind `haves` may lack, commits first.
///
/// Never leaves out one that is lacking. Can name one that is not, such as a file that was moved. A have this side does
/// not know is ignored. For a whole copy, `shallow` is `Shallow::default()`.
pub fn missing(
    objects: &dyn Objects,
    wants: &[ObjectId],
    haves: &[ObjectId],
    shallow: &Shallow,
) -> Result<Vec<Needed>> {
    let mut needed = Vec::new();
    let mut walk = Walk::new(objects, shallow);
    let mut seen = HashSet::new();
    let mut trees = Vec::new();
    for &have in haves {
        if let Some(id) = peel(objects, have, &mut |_| {})? {
            match id {
                Link { kind: Kind::Commit, id } => walk.reach(id, OLD)?,
                Link { id, .. } => _ = seen.insert(id),
            }
        }
    }
    for &want in wants {
        let mut tags = Vec::new();
        let target = peel(objects, want, &mut |tag| tags.push(tag))?.ok_or(Error::Missing(want))?;
        for link in tags {
            if !haves.contains(&link.id) && seen.insert(link.id) {
                needed.push(Needed { link, like: None });
            }
        }
        match target {
            Link { kind: Kind::Commit, id } => walk.reach(id, NEW)?,
            Link { kind: Kind::Tree, id } => trees.push((None, id)),
            link => {
                if seen.insert(link.id) {
                    needed.push(Needed { link, like: None });
                }
            }
        }
    }
    while walk.step()? {}
    let mut commits: Vec<(&ObjectId, &Known)> = walk.known.iter().filter(|(_, known)| known.marks == NEW).collect();
    // Oldest first, so that a file's older version comes before the delta to it.
    let rank: HashMap<ObjectId, usize> = walk.visited.iter().enumerate().map(|(at, id)| (*id, at)).collect();
    commits.sort_unstable_by_key(|(id, _)| std::cmp::Reverse(rank.get(id).copied()));
    for (id, known) in after_parents(&commits) {
        needed.push(Needed { link: Link { kind: Kind::Commit, id: *id }, like: None });
        // The tree before is a help only if the other side has it or gets it.
        let parent = known.parents.first().filter(|_| !shallow.new.contains(id));
        let before = parent.and_then(|parent| walk.known.get(parent)).map(|parent| parent.tree);
        trees.push((before, known.tree));
    }
    for (before, after) in trees {
        if before == Some(after) || !seen.insert(after) {
            continue;
        }
        needed.push(Needed { link: Link { kind: Kind::Tree, id: after }, like: before });
        tree::changes(objects, before, Some(after), &mut |_, old, new| {
            let Some(new) = new else { return Ok(false) };
            let Some(kind) = new.mode.kind() else { return Ok(false) };
            if old.is_some_and(|old| old.id == new.id) || !seen.insert(new.id) {
                return Ok(false);
            }
            let like = old.filter(|old| (old.mode == Mode::Tree) == (kind == Kind::Tree) && old.mode.kind().is_some());
            needed.push(Needed { link: Link { kind, id: new.id }, like: like.map(|old| old.id) });
            Ok(kind == Kind::Tree)
        })?;
    }
    Ok(needed)
}

/// The same commits, each after its first parent. Dates alone do not give that: they can be equal, or wrong.
fn after_parents<'a>(commits: &[(&'a ObjectId, &'a Known)]) -> Vec<(&'a ObjectId, &'a Known)> {
    let mut left: HashMap<&ObjectId, &Known> = commits.iter().copied().collect();
    let mut ordered = Vec::with_capacity(commits.len());
    for (start, _) in commits {
        let first = ordered.len();
        let mut next = Some(*start);
        while let Some((id, known)) = next.and_then(|id| left.remove_entry(id)) {
            ordered.push((id, known));
            next = known.parents.first();
        }
        ordered[first..].reverse();
    }
    ordered
}

/// Where to cut so that every one of `wants` comes with `depth` commits of its history, itself included.
pub fn cut(objects: &dyn Objects, wants: &[ObjectId], depth: u32) -> Result<HashSet<ObjectId>> {
    let (mut ends, mut seen) = (HashSet::new(), HashSet::new());
    let mut level = Vec::new();
    for &want in wants {
        match peel(objects, want, &mut |_| {})?.ok_or(Error::Missing(want))? {
            Link { kind: Kind::Commit, id } if seen.insert(id) => level.push(id),
            _ => {}
        }
    }
    // By levels, so that each commit is met first at its shortest distance.
    for step in 1..=depth.max(1) {
        for id in std::mem::take(&mut level) {
            let data = objects.need_kind(&id, Kind::Commit)?;
            let commit = Commit::parse(&data)?;
            if step == depth.max(1) {
                if commit.parents().len() > 0 {
                    ends.insert(id);
                }
            } else {
                level.extend(commit.parents().filter(|parent| seen.insert(*parent)));
            }
        }
        if level.is_empty() {
            break;
        }
    }
    Ok(ends)
}

/// What a tag, or a tag of a tag, stands for. Nothing if the object is not here.
fn peel(objects: &dyn Objects, mut id: ObjectId, see: &mut dyn FnMut(Link)) -> Result<Option<Link>> {
    loop {
        let Some(object) = objects.read(&id)? else { return Ok(None) };
        if object.kind != Kind::Tag {
            return Ok(Some(Link { kind: object.kind, id }));
        }
        see(Link { kind: Kind::Tag, id });
        id = crate::object::Tag::parse(&object.data)?.target;
    }
}
