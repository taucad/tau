//! Answers the three Git commands with which tau-api reads files, in the bytes that `git` prints.

use crate::derive::walk;
use crate::graph;
use crate::repository::Snapshot;
use tau_git_engine::object::{Commit, Mode, Tag, entries};
use tau_git_engine::{Error, Kind, ObjectId, Objects, Result};

/// Nothing if it is not one of the three.
pub fn run(repository: &Snapshot, args: &[String], input: &str) -> Option<Result<Vec<u8>>> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["rev-parse", ref names @ ..] if !names.is_empty() && !names.iter().any(|name| name.starts_with('-')) => {
            let mut out = String::new();
            let all = names.iter().try_for_each(|name| {
                out.push_str(&format!("{}\n", find(repository, name)?.ok_or(Error::Malformed("revision"))?));
                Ok(())
            });
            Some(all.map(|()| out.into_bytes()))
        }
        ["ls-tree", "-r", "-l", "-z", "--full-tree", name] if !name.starts_with('-') => Some(list(repository, name)),
        ["cat-file", "--batch"] => Some(batch(repository, input)),
        _ => None,
    }
}

/// `<hex or refs/…>`, then any of `^{commit}`, `^{tree}`, `^{}` and at the end `:<path>`.
fn find(repository: &Snapshot, name: &str) -> Result<Option<ObjectId>> {
    let (name, path) = name.split_once(':').map_or((name, None), |(name, path)| (name, Some(path)));
    let (start, steps) = name.split_at(name.find('^').unwrap_or(name.len()));
    let held = repository.manifest().and_then(|manifest| manifest.refs.get(start)).map(|held| held.oid);
    let Some(mut id) = ObjectId::from_hex(start.as_bytes()).or(held) else { return Ok(None) };
    let mut rest = steps;
    while !rest.is_empty() {
        let Some((step, after)) = rest.strip_prefix("^{").and_then(|rest| rest.split_once('}')) else {
            return Ok(None);
        };
        let Some(next) = step_to(repository, id, step)? else { return Ok(None) };
        (id, rest) = (next, after);
    }
    let Some(path) = path else { return Ok(Some(id)) };
    let Some(mut at) = step_to(repository, id, "tree")? else { return Ok(None) };
    for part in path.split('/').filter(|part| !part.is_empty()) {
        let Some(folder) = repository.read(&at)?.filter(|object| object.kind == Kind::Tree) else { return Ok(None) };
        let found =
            entries(&folder.data).find(|entry| entry.as_ref().map_or(true, |entry| entry.name == part.as_bytes()));
        match found.transpose()? {
            Some(entry) => at = entry.id,
            None => return Ok(None),
        }
    }
    Ok(Some(at))
}

fn step_to(repository: &Snapshot, id: ObjectId, step: &str) -> Result<Option<ObjectId>> {
    if repository.read(&id)?.is_none() {
        return Ok(None);
    }
    let (target, kind) = graph::peel(repository, id)?;
    Ok(match (step, kind) {
        ("", _) | ("commit", Kind::Commit) | ("tree", Kind::Tree) | ("blob", Kind::Blob) => Some(target),
        ("tree", Kind::Commit) => Some(Commit::parse(&repository.need(&target)?.data)?.tree),
        ("tag", _) => Tag::parse(&repository.need(&id)?.data).is_ok().then_some(id),
        _ => None,
    })
}

/// `<mode> <kind> <name> <size, seven wide>\t<path>\0` for each file.
fn list(repository: &Snapshot, name: &str) -> Result<Vec<u8>> {
    let id = find(repository, name)?.ok_or(Error::Malformed("revision"))?;
    let tree = step_to(repository, id, "tree")?.ok_or(Error::Malformed("revision"))?;
    let mut files = Vec::new();
    walk(repository, tree, &mut Vec::new(), &mut |mode, id, path| files.push((mode, id, path.to_vec())))?;
    let mut out = Vec::new();
    for (mode, id, path) in files {
        let (kind, size) = match mode {
            Mode::Submodule => ("commit", "-".into()),
            _ => ("blob", repository.need(&id)?.data.len().to_string()),
        };
        out.extend_from_slice(mode.text());
        out.extend_from_slice(format!(" {kind} {id} {size:>7}\t").as_bytes());
        out.extend_from_slice(&path);
        out.push(0);
    }
    Ok(out)
}

fn batch(repository: &Snapshot, input: &str) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    for name in input.lines() {
        let object = match find(repository, name)? {
            Some(id) => repository.read(&id)?.map(|object| (id, object)),
            None => None,
        };
        match object {
            Some((id, object)) => {
                out.extend_from_slice(format!("{id} {} {}\n", object.kind.name(), object.data.len()).as_bytes());
                out.extend_from_slice(&object.data);
                out.push(b'\n');
            }
            None => out.extend_from_slice(format!("{name} missing\n").as_bytes()),
        }
    }
    Ok(out)
}
