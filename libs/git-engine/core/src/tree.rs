//! What changed between two folders, and new folders from changes.

use crate::object::{Entry, Mode, order, split_entry};
use crate::{Error, Kind, MemoryObjects, ObjectId, Objects, Overlay, Result};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// One side of a change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Side {
    pub mode: Mode,
    pub id: ObjectId,
}

/// Gets a path, what was there and what is there now. Returns whether to look inside a folder that changed.
pub type See<'a> = dyn FnMut(&[u8], Option<Side>, Option<Side>) -> Result<bool> + 'a;

/// Calls `see` for every place where two trees differ. Folders are included, before what is in them. Equal
/// folders are not opened, so the cost follows the change and not the project.
pub fn changes(objects: &dyn Objects, old: Option<ObjectId>, new: Option<ObjectId>, see: &mut See<'_>) -> Result<()> {
    if old == new { Ok(()) } else { compare(objects, old, new, &mut Vec::new(), 0, see) }
}

/// Deeper folders than any file system takes. Stops a stranger's tree from using up the stack.
const DEEPEST: usize = 512;

fn compare(
    objects: &dyn Objects,
    old: Option<ObjectId>,
    new: Option<ObjectId>,
    path: &mut Vec<u8>,
    depth: usize,
    see: &mut See<'_>,
) -> Result<()> {
    if depth > DEEPEST {
        return Err(Error::TooLarge("folder depth"));
    }
    let read = |id: Option<ObjectId>| id.map_or(Ok(Vec::new()), |id| objects.need_kind(&id, Kind::Tree));
    let (old, new) = (read(old)?, read(new)?);
    let (mut old, mut new) = (&old[..], &new[..]);
    // Most entries of a changed folder are the same, and stand in the same place from both ends.
    let same = old.iter().zip(new).take_while(|(old, new)| old == new).count();
    let mut skipped = 0;
    while let Ok((_, rest)) = split_entry(&old[skipped..]) {
        let next = old.len() - rest.len();
        if next > same {
            break;
        }
        skipped = next;
    }
    (old, new) = (&old[skipped..], &new[skipped..]);
    loop {
        let (left, left_rest) = split(old)?;
        let (right, right_rest) = split(new)?;
        let folder = |entry: &Entry<'_>| entry.mode == Mode::Tree;
        let (left, right) = match (left, right) {
            (None, None) => return Ok(()),
            (Some(left), Some(right)) => match order((left.name, folder(&left)), (right.name, folder(&right))) {
                Ordering::Less => (Some(left), None),
                Ordering::Greater => (None, Some(right)),
                Ordering::Equal => (Some(left), Some(right)),
            },
            one => one,
        };
        if left.is_some() {
            old = left_rest;
        }
        if right.is_some() {
            new = right_rest;
        }
        let side = |entry: Option<Entry<'_>>| entry.map(|entry| Side { mode: entry.mode, id: entry.id });
        let (before, after) = (side(left), side(right));
        let Some(name) = left.or(right).map(|entry| entry.name) else { return Ok(()) };
        if before == after {
            continue;
        }
        let length = path.len();
        if length > 0 {
            path.push(b'/');
        }
        path.extend_from_slice(name);
        let tree = |side: Option<Side>| side.filter(|side| side.mode == Mode::Tree).map(|side| side.id);
        let is_open = see(path, before, after)?;
        if is_open && (tree(before).is_some() || tree(after).is_some()) {
            compare(objects, tree(before), tree(after), path, depth + 1, see)?;
        }
        path.truncate(length);
    }
}

fn split(data: &[u8]) -> Result<(Option<Entry<'_>>, &[u8])> {
    if data.is_empty() {
        return Ok((None, data));
    }
    split_entry(data).map(|(entry, rest)| (Some(entry), rest))
}

/// What a folder should become.
#[derive(Default)]
struct Plan {
    /// The new thing at a name, or its removal.
    files: BTreeMap<Vec<u8>, Option<Side>>,
    folders: BTreeMap<Vec<u8>, Plan>,
}

/// Writes changes into a tree: each a path and its new file, or nothing to remove what is there. The content of a new
/// file is put in `made` by the caller. New folders are added to `made`; folders left empty disappear.
///
/// Returns the new tree, and for every new tree the one it replaces, which is the best base for its delta.
pub fn edit(
    objects: &dyn Objects,
    made: &mut MemoryObjects,
    root: Option<ObjectId>,
    edits: impl IntoIterator<Item = (Vec<u8>, Option<Side>)>,
) -> Result<(ObjectId, Vec<(ObjectId, ObjectId)>)> {
    let mut plan = Plan::default();
    for (path, side) in edits {
        let mut parts = path.split(|&byte| byte == b'/');
        let name = parts.next_back().unwrap_or_default();
        let mut folder = &mut plan;
        for (depth, part) in parts.enumerate() {
            if crate::object::is_unsafe_name(part) || depth >= DEEPEST {
                return Err(Error::Malformed("path"));
            }
            folder = folder.folders.entry(part.to_vec()).or_default();
        }
        if crate::object::is_unsafe_name(name) || name.contains(&0) {
            return Err(Error::Malformed("path"));
        }
        folder.files.insert(name.to_vec(), side);
    }
    let mut replaced = Vec::new();
    let id = match write(objects, made, root, plan, &mut replaced)? {
        Some(id) => id,
        None => made.insert(Kind::Tree, Vec::new()),
    };
    Ok((id, replaced))
}

fn write(
    objects: &dyn Objects,
    made: &mut MemoryObjects,
    old: Option<ObjectId>,
    mut plan: Plan,
    replaced: &mut Vec<(ObjectId, ObjectId)>,
) -> Result<Option<ObjectId>> {
    let before = match old {
        Some(id) => Overlay(made, objects).need_kind(&id, Kind::Tree)?,
        None => Vec::new(),
    };
    // Names are unique here even between files and folders, unlike in `order`.
    let mut names: BTreeMap<&[u8], Side> = BTreeMap::new();
    for entry in crate::object::entries(&before) {
        let entry = entry?;
        names.insert(entry.name, Side { mode: entry.mode, id: entry.id });
    }
    let files = std::mem::take(&mut plan.files);
    for (name, side) in &files {
        match side {
            Some(side) => names.insert(name, *side),
            None => names.remove(&name[..]),
        };
    }
    let mut folders = Vec::new();
    for (name, inside) in std::mem::take(&mut plan.folders) {
        // A folder takes the place of a file that was there.
        let old = names.get(&name[..]).filter(|side| side.mode == Mode::Tree).map(|side| side.id);
        let is_only_removal = old.is_none() && !inside.adds();
        if !is_only_removal {
            folders.push((name, write(objects, made, old, inside, replaced)?));
        }
    }
    for (name, id) in &folders {
        match id {
            Some(id) => names.insert(name, Side { mode: Mode::Tree, id: *id }),
            None => names.remove(&name[..]),
        };
    }
    if names.is_empty() {
        return Ok(None);
    }
    let mut sorted: Vec<(&[u8], Side)> = names.into_iter().collect();
    sorted.sort_unstable_by(|a, b| order((a.0, a.1.mode == Mode::Tree), (b.0, b.1.mode == Mode::Tree)));
    let mut data = Vec::with_capacity(before.len() + 64);
    for (name, side) in sorted {
        data.extend_from_slice(side.mode.text());
        data.push(b' ');
        data.extend_from_slice(name);
        data.push(0);
        data.extend_from_slice(&side.id.0);
    }
    if data == before {
        return Ok(old);
    }
    let id = made.insert(Kind::Tree, data);
    if let Some(old) = old {
        replaced.push((id, old));
    }
    Ok(Some(id))
}

impl Plan {
    fn adds(&self) -> bool {
        self.files.values().any(Option::is_some) || self.folders.values().any(Self::adds)
    }
}
