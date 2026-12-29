//! Compares every part of this crate with the `git` on the PATH, on a real repository. Reads the repository and writes
//! only below `--scratch`.
//!
//! `cargo run --release --example against_git -- <repository> --scratch <empty folder> [--commits <n>]`

use rayon::prelude::*;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Instant;
use tau_git_engine::history::Shallow;
use tau_git_engine::object::{Commit, Link};
use tau_git_engine::pack::{self, Choice, Index, Ingest, Item, Pack, Packs};
use tau_git_engine::tree::{self, Side};
use tau_git_engine::{Kind, Level, Limits, MemoryObjects, ObjectId, Objects, Sha1, history, loose};

type Any<T> = Result<T, Box<dyn std::error::Error>>;

fn git(folder: &Path, args: &[&str], input: Option<&[u8]>) -> Any<Vec<u8>> {
    let mut command = Command::new("git");
    command.arg("-C").arg(folder).args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    // A partial clone must not fetch what it lacks.
    command.env("GIT_NO_LAZY_FETCH", "1").stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() });
    let mut child = command.spawn()?;
    let mut pipe = child.stdin.take();
    let output = std::thread::scope(|scope| {
        if let (Some(input), Some(mut pipe)) = (input, pipe.take()) {
            // Git may stop reading early. Its exit code says so.
            scope.spawn(move || drop(pipe.write_all(input)));
        }
        child.wait_with_output()
    })?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    Err(format!("git {}: {}", args.join(" "), String::from_utf8_lossy(&output.stderr)).into())
}

fn id(text: &[u8]) -> Any<ObjectId> {
    ObjectId::from_hex(text).ok_or_else(|| format!("not a name: {}", String::from_utf8_lossy(text)).into())
}

fn ids(text: &[u8]) -> Any<Vec<ObjectId>> {
    text.split(|&byte| byte == b'\n').filter(|line| !line.is_empty()).map(|line| id(&line[..40])).collect()
}

fn ensure(is_so: bool, what: impl FnOnce() -> String) -> Any<()> {
    if is_so { Ok(()) } else { Err(what().into()) }
}

/// A new repository that borrows the objects of another, or none.
fn empty(at: &Path, borrows: Option<&Path>) -> Any<PathBuf> {
    std::fs::create_dir_all(at)?;
    git(at, &["init", "-q", "--bare"], None)?;
    if let Some(from) = borrows {
        std::fs::write(at.join("objects/info/alternates"), format!("{}\n", from.join("objects").display()))?;
    }
    Ok(at.to_path_buf())
}

struct Report(Instant);

impl Report {
    fn line(&mut self, what: &str, detail: String) {
        println!("ok  {:>7.2} s  {what}: {detail}", self.0.elapsed().as_secs_f64());
        self.0 = Instant::now();
    }
}

fn main() -> Any<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let value = |name: &str| args.iter().position(|arg| arg == name).and_then(|at| args.get(at + 1));
    let repository = PathBuf::from(args.first().ok_or("which repository?")?).canonicalize()?;
    let folder = String::from_utf8(git(&repository, &["rev-parse", "--absolute-git-dir"], None)?)?;
    let folder = PathBuf::from(folder.trim());
    let scratch = PathBuf::from(value("--scratch").ok_or("--scratch <empty folder>")?);
    let commits: usize = value("--commits").map_or(Ok(200), |text| text.parse())?;
    let mut report = Report(Instant::now());
    let limits = Limits { object_bytes: 2 << 30, ..Limits::default() };

    let mut packs = Vec::new();
    let mut names: Vec<PathBuf> =
        std::fs::read_dir(folder.join("objects/pack"))?.map(|entry| Ok(entry?.path())).collect::<Any<_>>()?;
    names.retain(|name| name.extension().is_some_and(|end| end == "pack"));
    names.sort();
    for name in &names {
        let (data, index) = (std::fs::read(name)?, std::fs::read(name.with_extension("idx"))?);
        report.0 = Instant::now();
        let taken = Ingest { limits, sha1: Sha1::Checked, strict: false, bases: None }.run(&data, |_| Ok(()))?;
        ensure(taken.index == index, || format!("the index of {} differs", name.display()))?;
        report.line("take in a pack", format!("{} objects, {} MB, index identical", taken.objects, data.len() >> 20));
        packs.push(Pack::open(data, index, limits)?);
    }
    let packs = Packs(packs);

    let read: usize = packs
        .0
        .iter()
        .map(|pack| {
            (0..pack.index().len()).into_par_iter().step_by(1 + pack.index().len() / 20_000).try_for_each(|row| {
                let object = pack.read_row(row)?;
                let (id, file) = loose::encode(object.kind, &object.data, Level::Fast);
                assert!(id == pack.index().id(row) && loose::decode(&id, &file, &limits)? == object);
                assert_eq!(pack.kind(row)?, object.kind);
                Ok::<_, tau_git_engine::Error>(())
            })?;
            Ok::<_, tau_git_engine::Error>(pack.index().len().min(20_000))
        })
        .sum::<Result<_, _>>()?;
    report.line("read objects, write and read them loose", format!("about {read}"));

    let mut lengths = 0;
    for pack in &packs.0 {
        for row in (0..pack.index().len()).step_by(7) {
            let (said, is) = (pack.size(row)?, pack.read_row(row)?.data.len() as u64);
            ensure(said == is, || format!("{}: {said} bytes are {is}", pack.index().id(row)))?;
            lengths += 1;
        }
    }
    report.line("lengths without unpacking", format!("{lengths} equal"));

    // Only commits whose content is all here: a partial clone has others.
    let listed = ids(&git(&folder, &["rev-list", &format!("-n{}", commits * 4), "HEAD"], None)?)?;
    let mut line = Vec::new();
    for commit in listed {
        if line.len() >= commits || !packs.contains(&commit)? {
            break;
        }
        line.push(commit);
    }
    let Some((&newest, _)) = line.split_first() else { return Err("no commits".into()) };
    let parents = |id: ObjectId| -> Any<(ObjectId, Vec<ObjectId>)> {
        let data = packs.need(&id)?.data;
        let commit = Commit::parse(&data)?;
        Ok((commit.tree, commit.parents().collect()))
    };

    check_changes(&folder, &packs, &line, &parents, &mut report)?;
    check_ancestry(&folder, &packs, &line, &mut report)?;

    // Packs for a push, thin and not, and answers made of stored packs. Stock Git judges them.
    let mut sizes = Vec::new();
    for back in [1, 2, 5, 20, 100, line.len() - 1] {
        let Some(&old) = line.get(back) else { continue };
        if !history::contains(&packs, newest, old)? {
            continue;
        }
        let range = format!("{old}..{newest}");
        let gits: BTreeSet<ObjectId> =
            ids(&git(&folder, &["rev-list", "--objects", &range], None)?)?.into_iter().collect();
        let needed = match history::missing(&packs, &[newest], &[old], &Shallow::default()) {
            Err(tau_git_engine::Error::Missing(_)) => continue,
            other => other?,
        };
        let ours: BTreeSet<ObjectId> = needed.iter().map(|needed| needed.link.id).collect();
        ensure(gits.is_subset(&ours), || format!("{range}: {} objects left out", gits.difference(&ours).count()))?;

        let bodies: Vec<_> = needed
            .par_iter()
            .map(|needed| {
                let like = needed.like.map(|like| Ok::<_, tau_git_engine::Error>((like, packs.need(&like)?.data)));
                Ok::<_, tau_git_engine::Error>((packs.need(&needed.link.id)?, like.transpose()?))
            })
            .collect::<Result<_, _>>()?;
        let items: Vec<Item<'_>> = needed
            .iter()
            .zip(&bodies)
            .map(|(needed, (object, like))| Item {
                id: needed.link.id,
                kind: object.kind,
                data: &object.data,
                like: like.as_ref().map(|(id, data)| (*id, &data[..])),
            })
            .collect();
        let thin = pack::build(&items, true, Level::Fast)?;
        let target = empty(&scratch.join(format!("thin-{back}")), Some(&folder))?;
        git(&target, &["index-pack", "--strict", "--stdin", "--fix-thin"], Some(&thin.pack))?;
        let taken =
            Ingest { limits, sha1: Sha1::Checked, strict: true, bases: Some(&packs) }.run(&thin.pack, |_| Ok(()))?;
        judge(&scratch.join(format!("fixed-{back}")), &taken.pack, &taken.index)?;
        let lost = taken.outside.iter().filter(|link| !packs.contains(&link.id).unwrap_or(false)).count();
        ensure(lost == 0, || format!("{range}: {lost} names lead nowhere"))?;
        let full = pack::build(&items, false, Level::Small)?;
        judge(&scratch.join(format!("full-{back}")), &full.pack, &full.index)?;

        // What Git itself would send.
        let gits_pack = git(
            &folder,
            &["pack-objects", "--revs", "--stdout", "--thin", "--delta-base-offset", "-q"],
            Some(format!("{newest}\n^{old}\n").as_bytes()),
        )?;
        let from_git =
            Ingest { limits, sha1: Sha1::Fast, strict: true, bases: Some(&packs) }.run(&gits_pack, |_| Ok(()))?;
        judge(&scratch.join(format!("gits-{back}")), &from_git.pack, &from_git.index)?;

        // The same objects, copied out of the stored packs.
        let list: Vec<ObjectId> = ours.iter().copied().collect();
        let stored: Vec<&Pack<Vec<u8>>> = packs.0.iter().collect();
        for has in [true, false] {
            let mut copied = Vec::new();
            let other_side_has = |id: &ObjectId| has && !ours.contains(id);
            let (index, _) =
                pack::join(&stored, &Choice::Only { ids: &list, other_side_has: &other_side_has }, |part| {
                    copied.extend_from_slice(part);
                })?;
            if has {
                // A base from anywhere in the store stands in for what the other side has.
                Ingest { limits, sha1: Sha1::Fast, strict: false, bases: Some(&packs) }.run(&copied, |_| Ok(()))?;
            } else {
                judge(&scratch.join(format!("copied-{back}")), &copied, &index)?;
            }
        }
        sizes.push(format!("{back} back: {} objects, {} bytes (git {})", ours.len(), thin.pack.len(), gits_pack.len()));

        // Two packs into one, with every object of the second also in the first.
        let small = Pack::open(taken.pack.into_owned(), taken.index, limits)?;
        let other = Pack::open(from_git.pack.into_owned(), from_git.index, limits)?;
        let mut joined = Vec::new();
        let (index, _) = pack::join(&[&small, &other], &Choice::All, |part| joined.extend_from_slice(part))?;
        judge(&scratch.join(format!("joined-{back}")), &joined, &index)?;
    }
    report.line("packs that Git accepts, and Git's packs", sizes.join("; "));

    check_shallow(&folder, &scratch, &packs, newest, &mut report)?;
    check_tidy(&scratch, &packs, &line, &mut report)?;
    check_damage(&scratch, &packs, newest, &mut report)?;
    Ok(())
}

/// Stock Git checks a stored pack and its index.
fn judge(at: &Path, pack: &[u8], index: &[u8]) -> Any<()> {
    std::fs::create_dir_all(at)?;
    std::fs::write(at.join("a.pack"), pack)?;
    git(at, &["index-pack", "-o", "gits.idx", "a.pack"], None)?;
    ensure(std::fs::read(at.join("gits.idx"))? == index, || format!("{}: the index differs", at.display()))?;
    let count = Index::open(index)?.len();
    ensure(pack::count(pack)? as usize == count, || format!("{}: the count differs", at.display()))
}

type Changes = BTreeMap<Vec<u8>, (Option<Side>, Option<Side>)>;

/// Tree differences against `git diff-tree`, and the same differences written back into the older tree.
fn check_changes(
    folder: &Path,
    packs: &Packs<Vec<u8>>,
    line: &[ObjectId],
    parents: &dyn Fn(ObjectId) -> Any<(ObjectId, Vec<ObjectId>)>,
    report: &mut Report,
) -> Any<()> {
    let (mut compared, mut total) = (0, 0);
    for &commit in line {
        let (tree, before) = parents(commit)?;
        let Some(&before) = before.first() else { continue };
        if !packs.contains(&before)? {
            continue;
        }
        let (old, _) = parents(before)?;
        let mut ours = Changes::new();
        let mut files = Vec::new();
        tree::changes(packs, Some(old), Some(tree), &mut |path, old, new| {
            ours.insert(path.to_vec(), (old, new));
            let file = |side: Option<Side>| side.filter(|side| side.mode.kind() != Some(Kind::Tree));
            // A removal first, so that a file that became a folder is not removed after it was filled.
            if file(old).is_some() || file(new).is_some() {
                files.push((path.to_vec(), file(new)));
            }
            Ok(true)
        })?;
        let text =
            git(folder, &["diff-tree", "-r", "-t", "-z", "--no-renames", &old.to_string(), &tree.to_string()], None)?;
        let mut words = text.split(|&byte| byte == 0);
        let mut gits = BTreeSet::new();
        while let (Some(head), Some(path)) = (words.next(), words.next()) {
            let head: Vec<&[u8]> = head.split(|&byte| byte == b' ').collect();
            gits.insert((path.to_vec(), id(head[2])?, id(head[3])?));
        }
        let none = ObjectId([0; 20]);
        // Git lists a file that became a folder as two changes at one path. So does this crate.
        let mut mine = BTreeSet::new();
        tree::changes(packs, Some(old), Some(tree), &mut |path, old, new| {
            mine.insert((path.to_vec(), old.map_or(none, |side| side.id), new.map_or(none, |side| side.id)));
            Ok(true)
        })?;
        ensure(mine == gits, || format!("{commit}: {} changes, git has {}", mine.len(), gits.len()))?;
        let mut last: BTreeMap<Vec<u8>, Option<Side>> = BTreeMap::new();
        for (path, side) in files {
            let slot = last.entry(path).or_insert(side);
            *slot = slot.or(side);
        }
        let mut made = MemoryObjects::default();
        let (again, _) = tree::edit(packs, &mut made, Some(old), last)?;
        ensure(again == tree, || format!("{commit}: writing the changes gives {again}, not {tree}"))?;
        compared += 1;
        total += gits.len();
    }
    report.line("tree changes, and writing them back", format!("{compared} commits, {total} changes"));
    Ok(())
}

fn check_ancestry(folder: &Path, packs: &Packs<Vec<u8>>, line: &[ObjectId], report: &mut Report) -> Any<()> {
    let text = git(folder, &["rev-list", "--parents", "HEAD"], None)?;
    let mut behind: HashMap<ObjectId, Vec<ObjectId>> = HashMap::new();
    for row in text.split(|&byte| byte == b'\n').filter(|row| !row.is_empty()) {
        let row: Vec<ObjectId> = row.split(|&byte| byte == b' ').map(id).collect::<Any<_>>()?;
        behind.insert(row[0], row[1..].to_vec());
    }
    let all: Vec<ObjectId> = ids(&git(folder, &["rev-list", "HEAD"], None)?)?;
    let answers = Mutex::new((0, 0, 0));
    let picks: Vec<(ObjectId, ObjectId)> = (0..400usize)
        .map(|at| {
            let pick = |seed: usize| all[seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) % all.len().min(line.len() * 20)];
            (pick(at * 2 + 1), pick(at * 2 + 2))
        })
        .collect();
    picks.par_iter().try_for_each(|&(new, old)| {
        // The plain definition, over Git's own list of parents.
        let mut seen = BTreeSet::from([new]);
        let mut next = vec![new];
        while let Some(at) = next.pop() {
            next.extend(behind.get(&at).into_iter().flatten().copied().filter(|&parent| seen.insert(parent)));
        }
        let mut answers = answers.lock().map_err(|_| "poisoned".to_string())?;
        match history::contains(packs, new, old) {
            Ok(answer) if answer == seen.contains(&old) => {
                answers.0 += 1;
                answers.1 += usize::from(answer);
                Ok(())
            }
            // The edge of a shallow clone.
            Err(tau_git_engine::Error::Missing(_)) => {
                answers.2 += 1;
                Ok(())
            }
            other => Err(format!("does {new} contain {old}? {other:?}")),
        }
    })?;
    let (right, yes, edge) = *answers.lock().map_err(|_| "poisoned")?;
    report.line("does one version contain another", format!("{right} pairs, {yes} yes, {edge} beyond the clone"));
    Ok(())
}

/// Stores the last versions as a server does, one complete pack for each, then makes one pack of them.
fn check_tidy(scratch: &Path, packs: &Packs<Vec<u8>>, line: &[ObjectId], report: &mut Report) -> Any<()> {
    let limits = Limits { kept_bytes: 1 << 30, ..Limits::default() };
    let mut saves = Vec::new();
    let mut known = line[0];
    while saves.len() < 100 {
        let new = known;
        let data = packs.need(&new)?.data;
        // One version after the other, as saves are.
        let Some(old) = Commit::parse(&data)?.parents().next() else { break };
        let needed = match history::missing(packs, &[new], &[old], &Shallow::default()) {
            Err(tau_git_engine::Error::Missing(_)) => break,
            other => other?,
        };
        let bodies: Vec<_> = needed.iter().map(|needed| packs.need(&needed.link.id)).collect::<Result<_, _>>()?;
        let items: Vec<Item<'_>> = needed
            .iter()
            .zip(&bodies)
            .map(|(needed, object)| Item { id: needed.link.id, kind: object.kind, data: &object.data, like: None })
            .collect();
        let built = pack::build(&items, false, Level::Fast)?;
        saves.push(Pack::open(built.pack, built.index, limits)?);
        known = old;
    }
    let stored: Vec<&Pack<Vec<u8>>> = saves.iter().collect();
    let mut joined = Vec::new();
    let (index, _) = pack::join(&stored, &Choice::All, |part| joined.extend_from_slice(part))?;
    judge(&scratch.join("joined"), &joined, &index)?;
    let start = Instant::now();
    let tidy = pack::tidy(packs, &stored, &[line[0]], &[known], Level::Small, &limits)?;
    let time = start.elapsed().as_secs_f64() * 1000.0;
    judge(&scratch.join("tidy"), &tidy.pack, &tidy.index)?;
    let (before, after) = (Index::open(&index)?, Index::open(&tidy.index)?);
    ensure(before.ids().eq(after.ids()), || "tidying changed which objects there are".into())?;
    // Without any history to go by, nothing may be lost either.
    let blind = pack::tidy(packs, &stored, &[], &[], Level::Fast, &limits)?;
    ensure(before.ids().eq(Index::open(&blind.index)?.ids()), || "tidying lost objects".into())?;
    let sizes = format!("{} bytes joined, {} tidied in {time:.1} ms", joined.len(), tidy.pack.len());
    report.line("many packs into one", format!("{} packs, {} objects, {sizes}", saves.len(), after.len()));
    Ok(())
}

/// A shallow copy, then a deeper one, then the rest: after each, Git finds everything it should have.
fn check_shallow(
    folder: &Path,
    scratch: &Path,
    packs: &Packs<Vec<u8>>,
    newest: ObjectId,
    report: &mut Report,
) -> Any<()> {
    let target = empty(&scratch.join("shallow"), None)?;
    let mut shallow = Shallow::default();
    let mut haves: Vec<ObjectId> = Vec::new();
    let mut steps = Vec::new();
    for depth in [1, 3, 10] {
        shallow.new = history::cut(packs, &[newest], depth)?;
        let needed = match history::missing(packs, &[newest], &haves, &shallow) {
            // The edge of this clone.
            Err(tau_git_engine::Error::Missing(_)) => break,
            other => other?,
        };
        let bodies: Vec<_> = needed.iter().map(|needed| packs.need(&needed.link.id)).collect::<Result<_, _>>()?;
        let items: Vec<Item<'_>> = needed
            .iter()
            .zip(&bodies)
            .map(|(needed, object)| Item { id: needed.link.id, kind: object.kind, data: &object.data, like: None })
            .collect();
        let built = pack::build(&items, false, Level::Fast)?;
        git(&target, &["index-pack", "--stdin"], Some(&built.pack))?;
        let mut ends: Vec<String> = shallow.new.iter().map(|id| format!("{id}\n")).collect();
        ends.sort();
        std::fs::write(target.join("shallow"), ends.concat())?;
        git(&target, &["update-ref", "refs/heads/main", &newest.to_string()], None)?;
        git(&target, &["fsck", "--connectivity-only"], None)?;
        let counted = git(&target, &["rev-list", "--count", "main"], None)?;
        // `--depth` through Git's own transport, for the same number of commits. Git takes minutes over a large one.
        if packs.0.iter().map(|pack| pack.bytes().len()).sum::<usize>() < 200 << 20 {
            let other = scratch.join(format!("git-depth-{depth}"));
            let url = format!("file://{}", folder.display());
            git(scratch, &["init", "-q", "--bare", &other.to_string_lossy()], None)?;
            git(&other, &["fetch", "-q", &format!("--depth={depth}"), &url, "HEAD"], None)?;
            let gits = git(&other, &["rev-list", "--count", "FETCH_HEAD"], None)?;
            ensure(counted == gits, || format!("depth {depth}: another number of commits than git"))?;
        }
        steps.push(format!("depth {depth}: {} more objects", needed.len()));
        haves = vec![newest];
        shallow.old = std::mem::take(&mut shallow.new);
    }
    report.line("shallow copies that grow", steps.join("; "));
    Ok(())
}

/// Damaged packs must be refused, or give exactly the right objects. They must never crash or change content.
fn check_damage(scratch: &Path, packs: &Packs<Vec<u8>>, newest: ObjectId, report: &mut Report) -> Any<()> {
    let _ = scratch;
    let mut list = vec![Link { kind: Kind::Commit, id: newest }];
    let object = packs.need(&newest)?;
    tau_git_engine::object::links(object.kind, &object.data, |link| list.push(link))?;
    let bodies: Vec<_> = list.iter().map(|link| packs.need(&link.id)).collect::<Result<_, _>>()?;
    let mut items: Vec<Item<'_>> = Vec::new();
    for (at, (link, object)) in list.iter().zip(&bodies).enumerate() {
        let like = bodies[..at].iter().zip(&list).rfind(|(other, _)| other.kind == object.kind);
        let like = like.map(|(other, link)| (link.id, &other.data[..]));
        items.push(Item { id: link.id, kind: object.kind, data: &object.data, like });
    }
    let good = pack::build(&items, false, Level::Fast)?;
    let index = Index::open(&good.index)?;
    let known: BTreeSet<ObjectId> = index.ids().collect();
    let tries = 20_000usize;
    let refused = (0..tries)
        .into_par_iter()
        .map(|seed| {
            let mut noise = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
            let mut next = || {
                noise ^= noise << 13;
                noise ^= noise >> 7;
                noise ^= noise << 17;
                noise
            };
            let mut bad = good.pack.clone();
            for _ in 0..1 + next() % 3 {
                let at = next() % (bad.len() - 20);
                bad[at] = next() as u8;
            }
            if seed % 4 == 0 {
                bad.truncate(next() % bad.len());
            }
            // Half of them with a right hash at the end, as an attacker would send them.
            if seed % 2 == 0 && bad.len() > 32 {
                use sha1::Digest;
                let end = bad.len() - 20;
                let hash: [u8; 20] = sha1::Sha1::digest(&bad[..end]).into();
                bad[end..].copy_from_slice(&hash);
            }
            let limits = Limits { object_bytes: 1 << 24, ..Limits::default() };
            let taken = Ingest { limits, sha1: Sha1::Checked, strict: true, bases: None }.run(&bad, |_| Ok(()));
            let mut wrong = good.index.clone();
            let at = next() % wrong.len();
            wrong[at] ^= 1 << (next() % 8);
            if let Ok(pack) = Pack::open(&good.pack, &wrong, limits) {
                for id in &known {
                    // `read` compares the hash itself.
                    let _ = pack.read(id);
                }
            }
            if let Ok(pack) = Pack::open(&bad, &good.index, limits) {
                (0..pack.index().len()).for_each(|row| _ = pack.read_row(row));
            }
            usize::from(taken.is_err())
        })
        .sum::<usize>();
    report.line("damaged packs", format!("{tries} tried, {refused} refused, no crash"));
    Ok(())
}
