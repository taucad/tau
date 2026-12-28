//! Compares SHA-256 names with the ones stock Git gives the same objects, in two ways: Git's own conversion
//! (`extensions.compatObjectFormat`, Git 2.45 or later) for unusual commits and tags, and a whole history that Git
//! writes again as a SHA-256 repository.
//!
//! `cargo run --release --example names256 -- <repository with unusual commits> <small unsigned repository> <empty folder> <git>`

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use tau_git_engine::names256::Names;
use tau_git_engine::object::{Commit, Tag};
use tau_git_engine::pack::{Pack, Packs};
use tau_git_engine::{Kind, Limits, MemoryObjects, ObjectId};

type Any<T> = Result<T, Box<dyn std::error::Error>>;

fn run(git: &str, folder: &Path, args: &[&str], input: &[u8]) -> Any<Vec<u8>> {
    let mut command = Command::new(git);
    command.arg("-C").arg(folder).args(args).stdin(Stdio::piped()).stdout(Stdio::piped());
    let mut child = command.spawn()?;
    let mut pipe = child.stdin.take().ok_or("no input")?;
    let output = std::thread::scope(|scope| {
        scope.spawn(move || pipe.write_all(input));
        child.wait_with_output()
    })?;
    if output.status.success() { Ok(output.stdout) } else { Err(format!("git {} failed", args.join(" ")).into()) }
}

fn open(git: &str, repository: &Path) -> Any<Packs<Vec<u8>>> {
    let folder = String::from_utf8(run(git, repository, &["rev-parse", "--absolute-git-dir"], b"")?)?;
    let mut packs = Vec::new();
    for entry in std::fs::read_dir(Path::new(folder.trim()).join("objects/pack"))? {
        let path = entry?.path();
        if path.extension().is_some_and(|end| end == "pack") {
            packs.push(Pack::open(
                std::fs::read(&path)?,
                std::fs::read(path.with_extension("idx"))?,
                Limits::default(),
            )?);
        }
    }
    Ok(Packs(packs))
}

fn main() -> Any<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [unusual, small, scratch, git] = &args[..] else { return Err("four arguments".into()) };
    let (scratch, git) = (Path::new(scratch), git.as_str());

    // Real commits and tags, with their names replaced by ones that exist in the new repository.
    let work = scratch.join("compat");
    std::fs::create_dir_all(&work)?;
    run(git, &work, &["init", "-q", "--bare", "--object-format=sha1"], b"")?;
    run(git, &work, &["config", "core.repositoryformatversion", "1"], b"")?;
    run(git, &work, &["config", "extensions.compatObjectFormat", "sha256"], b"")?;
    let mut made = MemoryObjects::default();
    let mut order = Vec::new();
    let mut put = |made: &mut MemoryObjects, kind: Kind, data: Vec<u8>| -> Any<ObjectId> {
        run(git, &work, &["hash-object", "-w", "--literally", "--stdin", "-t", kind.name()], &data)?;
        let id = made.insert(kind, data);
        order.push(id);
        Ok(id)
    };
    let blob = put(&mut made, Kind::Blob, b"cube(1);\n".to_vec())?;
    let tree = put(&mut made, Kind::Tree, [b"100644 a.scad\0", &blob.0[..]].concat())?;
    let root = put(
        &mut made,
        Kind::Commit,
        format!("tree {tree}\nauthor a <a@x> 1 +0000\ncommitter a <a@x> 1 +0000\n\nx\n").into_bytes(),
    )?;
    let source = open(git, Path::new(unusual))?;
    let (mut merges, mut signed, mut encoded, mut tags) = (0, 0, 0, 0);
    let replace = |text: &[u8], from: &ObjectId, to: &ObjectId| -> Vec<u8> {
        let (from, to) = (from.to_string().into_bytes(), to.to_string().into_bytes());
        let mut out = text.to_vec();
        let mut at = 0;
        while let Some(next) = out[at..].windows(40).position(|part| part == from) {
            out[at + next..at + next + 40].copy_from_slice(&to);
            at += next + 40;
        }
        out
    };
    for pack in &source.0 {
        for row in 0..pack.index().len() {
            match pack.kind(row)? {
                Kind::Commit => {
                    let data = pack.read_row(row)?.data;
                    let commit = Commit::parse(&data)?;
                    let has = |what: &[u8]| commit.headers.windows(what.len()).any(|part| part == what);
                    let slot = if has(b"mergetag ") {
                        &mut merges
                    } else if has(b"gpgsig ") {
                        &mut signed
                    } else if has(b"encoding ") {
                        &mut encoded
                    } else {
                        continue;
                    };
                    if *slot >= 300 {
                        continue;
                    }
                    *slot += 1;
                    let mut text = replace(&data, &commit.tree, &tree);
                    for parent in commit.parents() {
                        text = replace(&text, &parent, &root);
                    }
                    put(&mut made, Kind::Commit, text)?;
                }
                Kind::Tag if tags < 300 => {
                    let data = pack.read_row(row)?.data;
                    let tag = Tag::parse(&data)?;
                    let to = match tag.kind {
                        Kind::Commit => root,
                        Kind::Tree => tree,
                        Kind::Blob => blob,
                        Kind::Tag => continue,
                    };
                    tags += 1;
                    put(&mut made, Kind::Tag, replace(&data, &tag.target, &to))?;
                }
                _ => {}
            }
        }
    }
    let list: Vec<String> = order.iter().map(ObjectId::to_string).collect();
    let mut question = vec!["rev-parse", "--output-object-format=sha256"];
    question.extend(list.iter().map(String::as_str));
    let answer = String::from_utf8(run(git, &work, &question, b"")?)?;
    let mut names = Names::default();
    let mut wrong = 0;
    for (id, gits) in order.iter().zip(answer.lines()) {
        let ours = names.name(&made, *id)?;
        if ours.to_string() != gits {
            wrong += 1;
            println!("{id}: {ours}, git {gits}");
        }
    }
    println!("{merges} with a merged tag, {signed} signed, {encoded} with an encoding, {tags} tags: {wrong} differ");
    if wrong > 0 || answer.lines().count() != order.len() {
        return Err("names differ".into());
    }

    let again = scratch.join("again");
    std::fs::create_dir_all(&again)?;
    run(git, &again, &["init", "-q", "--bare", "--object-format=sha256"], b"")?;
    let text = run(git, Path::new(small), &["fast-export", "HEAD", "--reencode=no"], b"")?;
    run(git, &again, &["fast-import", "--quiet"], &text)?;
    let branch = String::from_utf8(run(git, Path::new(small), &["symbolic-ref", "HEAD"], b"")?)?;
    let gits = String::from_utf8(run(git, &again, &["rev-parse", branch.trim()], b"")?)?;
    let head = run(git, Path::new(small), &["rev-parse", "HEAD"], b"")?;
    let head = ObjectId::from_hex(head.trim_ascii()).ok_or("no HEAD")?;
    let start = std::time::Instant::now();
    let mut names = Names::default();
    let ours = names.name(&open(git, Path::new(small))?, head)?;
    println!("whole history: {ours}, {} objects in {:?}", names.iter().count(), start.elapsed());
    if ours.to_string() != gits.trim() { Err(format!("git has {gits}").into()) } else { Ok(()) }
}
