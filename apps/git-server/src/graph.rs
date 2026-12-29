//! Questions about history that a server gets and `tau_git_engine::history` does not answer: about many branches at
//! once, and about clients that have only the newest part.

use std::borrow::Cow;
use std::collections::{BinaryHeap, HashMap, HashSet, VecDeque};
use tau_git_engine::object::{Commit, Tag};
use tau_git_engine::{Error, Kind, ObjectId, Objects, Result};

pub struct Node {
    pub parents: Vec<ObjectId>,
    pub time: i64,
}

pub fn node(objects: &dyn Objects, id: &ObjectId) -> Result<Node> {
    let data = objects.need_kind(id, Kind::Commit)?;
    let commit = Commit::parse(&data)?;
    Ok(Node { parents: commit.parents().collect(), time: commit.time() })
}

/// The object a tag finally stands for, and its kind. An object that is no tag stands for itself.
pub fn peel(objects: &dyn Objects, mut id: ObjectId) -> Result<(ObjectId, Kind)> {
    // A tag names an object that existed before it, so this ends; the bound is for a damaged store.
    for _ in 0..64 {
        let object = objects.need(&id)?;
        if object.kind != Kind::Tag {
            return Ok((id, object.kind));
        }
        id = Tag::parse(&object.data)?.target;
    }
    Err(Error::TooLarge("tags of tags"))
}

/// Nothing if it stands for a tree or a blob.
pub fn peel_to_commit(objects: &dyn Objects, id: ObjectId) -> Result<Option<ObjectId>> {
    peel(objects, id).map(|(id, kind)| (kind == Kind::Commit).then_some(id))
}

/// Whether the history of any of `from` contains any of `to`. Newest commits first, so that a near one is found soon.
pub fn reaches(
    objects: &dyn Objects,
    from: impl IntoIterator<Item = ObjectId>,
    to: &HashSet<ObjectId>,
) -> Result<bool> {
    let mut seen = HashSet::new();
    let mut queue = BinaryHeap::new();
    let mut next: Vec<ObjectId> = from.into_iter().collect();
    loop {
        for id in next.drain(..) {
            if to.contains(&id) {
                return Ok(true);
            }
            if seen.insert(id) {
                let node = node(objects, &id)?;
                queue.push((node.time, id, node.parents));
            }
        }
        match queue.pop() {
            Some((_, _, parents)) => next = parents,
            None => return Ok(false),
        }
    }
}

/// How much history a client asks for.
#[derive(Clone, Debug, Default)]
pub struct Depth {
    /// This many commits from each wanted one, or from where the client's history ends now.
    pub commits: Option<u32>,
    pub is_relative: bool,
    /// Seconds since 1970.
    pub since: Option<i64>,
    /// Not what these branches have.
    pub not: Vec<ObjectId>,
}

/// More than any history has: `git fetch --unshallow` sends it.
const ALL: u32 = 0x7fff_ffff;

impl Depth {
    pub fn is_set(&self) -> bool {
        self.commits.is_some() || self.since.is_some() || !self.not.is_empty()
    }
}

/// Where the client's history will end, and where it no longer does.
#[derive(Debug, Default)]
pub struct Boundary {
    pub ends: Vec<ObjectId>,
    pub no_longer: Vec<ObjectId>,
}

/// `ends_now` is where the client's history ends before this fetch.
pub fn boundary(
    objects: &dyn Objects,
    wants: &[ObjectId],
    ends_now: &HashSet<ObjectId>,
    depth: &Depth,
) -> Result<Boundary> {
    let commits = |ids: &[ObjectId]| -> Result<Vec<ObjectId>> {
        ids.iter().filter_map(|id| peel_to_commit(objects, *id).transpose()).collect()
    };
    let wants = commits(wants)?;
    let mut nodes = Nodes { objects, held: HashMap::new() };
    // The commits the client is to have, and those of them that become an end.
    let (mut inside, mut ends) = (HashSet::new(), Vec::new());
    if let Some(count) = depth.commits {
        let (starts, count) = match depth.is_relative {
            // Only the ends of what is asked for. No more is sent, so the client's other ends stay where they are.
            true => (nodes.found_behind(wants, ends_now)?, count.saturating_add(1)),
            false => (wants, count),
        };
        let mut queue: VecDeque<(ObjectId, u32)> = starts.into_iter().map(|id| (id, 1)).collect();
        let mut seen: HashSet<ObjectId> = queue.iter().map(|(id, _)| *id).collect();
        while let Some((id, at)) = queue.pop_front() {
            if count < ALL && at >= count {
                ends.push(id);
                continue;
            }
            inside.insert(id);
            for parent in nodes.get(&id)?.parents.clone() {
                if seen.insert(parent) {
                    queue.push_back((parent, at + 1));
                }
            }
        }
    } else {
        let hidden = nodes.behind(commits(&depth.not)?)?;
        let since = depth.since.unwrap_or(i64::MIN);
        let mut queue = wants;
        let mut chosen = Vec::new();
        while let Some(id) = queue.pop() {
            if hidden.contains(&id) || nodes.get(&id)?.time < since || !inside.insert(id) {
                continue;
            }
            chosen.push(id);
            queue.extend(&nodes.get(&id)?.parents);
        }
        if chosen.is_empty() {
            return Err(Error::Malformed("no commits selected for shallow requests"));
        }
        for id in chosen {
            if nodes.get(&id)?.parents.iter().any(|parent| !inside.contains(parent)) {
                inside.remove(&id);
                ends.push(id);
            }
        }
    }
    ends.retain(|id| !ends_now.contains(id));
    let mut no_longer: Vec<ObjectId> = ends_now.iter().filter(|id| inside.contains(id)).copied().collect();
    no_longer.sort_unstable();
    Ok(Boundary { ends, no_longer })
}

struct Nodes<'a> {
    objects: &'a dyn Objects,
    held: HashMap<ObjectId, Node>,
}

impl Nodes<'_> {
    fn get(&mut self, id: &ObjectId) -> Result<&Node> {
        if !self.held.contains_key(id) {
            self.held.insert(*id, node(self.objects, id)?);
        }
        Ok(&self.held[id])
    }

    /// Those of `sought` that are in the history of any of `from`. Newest commits first and no further than the last of
    /// them, so that one more commit of a long history is a short walk.
    fn found_behind(&mut self, from: Vec<ObjectId>, sought: &HashSet<ObjectId>) -> Result<Vec<ObjectId>> {
        let (mut found, mut seen, mut queue) = (Vec::new(), HashSet::new(), BinaryHeap::new());
        let mut next = from;
        while found.len() < sought.len() {
            for id in next.drain(..) {
                if seen.insert(id) {
                    if sought.contains(&id) {
                        found.push(id);
                    }
                    queue.push((self.get(&id)?.time, id));
                }
            }
            let Some((_, id)) = queue.pop() else { break };
            next.extend(&self.get(&id)?.parents);
        }
        Ok(found)
    }

    fn behind(&mut self, mut open: Vec<ObjectId>) -> Result<HashSet<ObjectId>> {
        let mut seen = HashSet::new();
        while let Some(id) = open.pop() {
            if seen.insert(id) {
                open.extend(&self.get(&id)?.parents);
            }
        }
        Ok(seen)
    }
}

/// A header's value in a commit, such as `jj:trees`.
pub fn has_header(commit: &Commit<'_>, name: &[u8]) -> bool {
    commit
        .headers
        .split(|&byte| byte == b'\n')
        .any(|line| line.strip_prefix(name).is_some_and(|rest| rest.starts_with(b" ")))
}

/// The bytes as text, for names and messages that people wrote.
pub fn text(bytes: &[u8]) -> Cow<'_, str> {
    String::from_utf8_lossy(bytes)
}
