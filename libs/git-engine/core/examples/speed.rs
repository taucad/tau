//! Times each part of this crate next to the `git` on the PATH that does the same. Medians, in milliseconds.
//!
//! `cargo run --release --example speed -- <repository or .pack file> [--runs <n>] [--back <n>] [--new-only]`

use std::hint::black_box;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;
use tau_git_engine::history::Shallow;
use tau_git_engine::object::Commit;
use tau_git_engine::pack::{self, Choice, Ingest, Item, Pack, Packs, find_many};
use tau_git_engine::tree::{self, Side};
use tau_git_engine::{Kind, Level, Limits, MemoryObjects, ObjectId, Objects, Sha1, history};

type Any<T> = Result<T, Box<dyn std::error::Error>>;

fn git(folder: &Path, args: &[&str], input: &[u8]) -> Any<Vec<u8>> {
    let mut command = Command::new("git");
    command.arg("-C").arg(folder).args(args);
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut pipe = child.stdin.take().ok_or("no input")?;
    let output = std::thread::scope(|scope| {
        scope.spawn(move || std::io::Write::write_all(&mut pipe, input));
        child.wait_with_output()
    })?;
    if output.status.success() { Ok(output.stdout) } else { Err(format!("git {} failed", args.join(" ")).into()) }
}

fn time(what: &str, runs: usize, mut work: impl FnMut() -> Any<usize>) -> Any<()> {
    let mut times = Vec::new();
    let mut size = 0;
    for _ in 0..runs {
        let start = Instant::now();
        size = black_box(work()?);
        times.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    times.sort_by(f64::total_cmp);
    let late = times[(times.len() * 95 / 100).min(times.len() - 1)];
    println!("| {what} | {:.3} | {late:.3} | {size} |", times[times.len() / 2]);
    Ok(())
}

fn main() -> Any<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let number = |name: &str, usual: usize| {
        args.iter().position(|arg| arg == name).and_then(|at| args.get(at + 1)?.parse().ok()).unwrap_or(usual)
    };
    let (runs, back) = (number("--runs", 15), number("--back", 1));
    let folder = PathBuf::from(args.first().ok_or("which repository?")?).canonicalize()?;
    let folder = PathBuf::from(String::from_utf8(git(&folder, &["rev-parse", "--absolute-git-dir"], b"")?)?.trim());
    let limits = Limits { object_bytes: 2 << 30, ..Limits::default() };
    let mut packs = Vec::new();
    println!("| What | Median ms | 95th | Size |\n| --- | --- | --- | --- |");
    let mut names: Vec<PathBuf> =
        std::fs::read_dir(folder.join("objects/pack"))?.map(|entry| Ok(entry?.path())).collect::<Any<_>>()?;
    names.retain(|name| name.extension().is_some_and(|end| end == "pack"));
    for name in names {
        let (data, index) = (std::fs::read(&name)?, std::fs::read(name.with_extension("idx"))?);
        // Whole packs can take minutes; `--new-only` leaves them out.
        if args.iter().any(|arg| arg == "--new-only") {
            packs.push(Pack::open(data, index, limits)?);
            continue;
        }
        for (how, sha1) in [("fast SHA-1", Sha1::Fast), ("checked SHA-1", Sha1::Checked)] {
            time(&format!("take in a whole pack, {how}"), runs.min(5), || {
                Ok(Ingest { limits, sha1, strict: true, bases: None }
                    .run(&data, |_| Ok(()))
                    .map(|taken| taken.objects)
                    .or_else(|_| {
                        Ingest { limits, sha1, strict: false, bases: None }.run(&data, |_| Ok(())).map(|t| t.objects)
                    })?)
            })?;
        }
        let out = std::env::temp_dir().join(format!("speed-{}.idx", std::process::id()));
        time("  git index-pack", runs.min(5), || {
            git(&folder, &["index-pack", "-o", &out.to_string_lossy(), &name.to_string_lossy()], b"")?;
            Ok(0)
        })?;
        std::fs::remove_file(&out)?;
        packs.push(Pack::open(data, index, limits)?);
    }
    let packs = Packs(packs);
    let head = |name: String| -> Any<ObjectId> {
        let text = git(&folder, &["rev-parse", &name], b"")?;
        Ok(ObjectId::from_hex(text.trim_ascii()).ok_or("no such version")?)
    };
    let (new, old) = (head("HEAD".into())?, head(format!("HEAD~{back}"))?);

    let mut all: Vec<ObjectId> = packs.0.iter().flat_map(|pack| pack.index().ids()).collect();
    all.sort();
    let some: Vec<ObjectId> = all.iter().copied().step_by(all.len().div_ceil(1000)).collect();
    time("look up 1,000 names at once", runs, || {
        Ok(find_many(packs.0.iter().map(|pack| pack.index()), &some).iter().flatten().count())
    })?;
    time("read the newest commit", runs, || Ok(packs.need(&new)?.data.len()))?;
    time("does the new version contain the old", runs, || Ok(usize::from(history::contains(&packs, new, old)?)))?;
    let (new_text, old_text) = (new.to_string(), old.to_string());
    time("  git merge-base --is-ancestor", runs, || {
        git(&folder, &["merge-base", "--is-ancestor", &old_text, &new_text], b"").map(|_| 1)
    })?;
    time(&format!("what is missing, {back} behind"), runs, || {
        Ok(history::missing(&packs, &[new], &[old], &Shallow::default())?.len())
    })?;

    let needed = history::missing(&packs, &[new], &[old], &Shallow::default())?;
    let mut bodies = Vec::new();
    for needed in &needed {
        let like = needed.like.map(|like| packs.need(&like).map(|object| (like, object.data))).transpose()?;
        bodies.push((packs.need(&needed.link.id)?, like));
    }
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
    let thin = pack::build(&items, true, Level::Fast)?.pack;
    time("pack it, fast", runs, || Ok(pack::build(&items, true, Level::Fast)?.pack.len()))?;
    time("pack it, small", runs, || Ok(pack::build(&items, true, Level::Small)?.pack.len()))?;
    let stored: Vec<&Pack<Vec<u8>>> = packs.0.iter().collect();
    let list: Vec<ObjectId> = needed.iter().map(|needed| needed.link.id).collect();
    time("or copy it out of the stored packs", runs, || {
        let mut out = Vec::new();
        let other_side_has = |id: &ObjectId| !list.contains(id);
        pack::join(&stored, &Choice::Only { ids: &list, other_side_has: &other_side_has }, |part| {
            out.extend_from_slice(part)
        })?;
        Ok(out.len())
    })?;
    let range = format!("{new}\n^{old}\n");
    time("  git pack-objects --thin, with what is missing", runs, || {
        let args = ["pack-objects", "--revs", "--stdout", "--thin", "--delta-base-offset", "-q"];
        Ok(git(&folder, &args, range.as_bytes())?.len())
    })?;
    time("take in that pack, checked and strict", runs, || {
        Ok(Ingest { limits, sha1: Sha1::Checked, strict: true, bases: Some(&packs) }.run(&thin, |_| Ok(()))?.objects)
    })?;

    // One save: the largest text file of the project changes in one place.
    let tree = Commit::parse(&packs.need(&new)?.data)?.tree;
    let mut files: Vec<(Vec<u8>, Side)> = Vec::new();
    tree::changes(&packs, None, Some(tree), &mut |path, _, new| {
        files.extend(new.filter(|new| new.mode.kind() == Some(Kind::Blob)).map(|new| (path.to_vec(), new)));
        Ok(path.iter().filter(|&&byte| byte == b'/').count() < 2)
    })?;
    let mut best = None;
    for (path, side) in files.iter().take(500) {
        let data = packs.need(&side.id)?.data;
        if data.len() < 200_000
            && !data.contains(&0)
            && best.as_ref().is_none_or(|(_, _, other): &(_, _, Vec<u8>)| other.len() < data.len())
        {
            best = Some((path, side, data));
        }
    }
    let Some((path, side, before)) = best else { return Ok(()) };
    let mut after = before.clone();
    let middle = after.len() / 2;
    after.splice(middle..middle, *b"\nradius = 12;\n");
    println!("\nA save that changes one line of a file of {} KB, {} objects:", before.len() / 1024, all.len());
    println!("| What | Median ms | 95th | Size |\n| --- | --- | --- | --- |");
    time("from the new content to a finished pack", runs, || {
        let mut made = MemoryObjects::default();
        let blob = made.insert(Kind::Blob, after.clone());
        let (root, replaced) =
            tree::edit(&packs, &mut made, Some(tree), [(path.clone(), Some(Side { mode: side.mode, id: blob }))])?;
        let person =
            tau_git_engine::commit::Person { name: "Speed", mail: "speed@example.com", time: 1_800_000_000, zone: 0 };
        let draft = tau_git_engine::commit::Draft {
            tree: root,
            parents: &[new],
            author: person,
            committer: person,
            message: "Save\n",
        };
        made.insert(Kind::Commit, draft.write()?);
        let mut olds = vec![(blob, side.id, before.clone())];
        for (new, old) in replaced {
            olds.push((new, old, packs.need(&old)?.data));
        }
        let items: Vec<Item<'_>> = made
            .iter()
            .map(|(id, object)| Item {
                id: *id,
                kind: object.kind,
                data: &object.data,
                like: olds.iter().find(|(new, ..)| new == id).map(|(_, old, data)| (*old, &data[..])),
            })
            .collect();
        Ok(pack::build(&items, true, Level::Fast)?.pack.len())
    })?;
    Ok(())
}
