//! Changes a project's files at random, records versions, and has stock Git check every one. Then says how long a save takes.
//!
//! cargo run --release --example versions -- <empty folder> [rounds]

use std::collections::BTreeMap;
use std::error::Error;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use rev_zero_core::{VersionAuthor, Versions};

fn git(project: &Path, arguments: &[&str]) -> Result<String, Box<dyn Error>> {
    let out = Command::new("git").arg("-C").arg(project).args(arguments).output()?;
    if !out.status.success() {
        return Err(format!("git {arguments:?}: {}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)).into());
    }
    Ok(String::from_utf8(out.stdout)?)
}

/// A small generator, so that a run can be had again.
struct Dice(u64);

impl Dice {
    fn below(&mut self, limit: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % limit
    }
}

const PLACES: &[&str] = &["main.scad", "lib/a.scad", "lib/b.scad", "lib/deep/c.scad", "lib", "lib-x", "tau.json", ".tau/parameters/main.scad.json", "é ü.scad", "shared/materials.usda"];
/// What a version must not have.
const OWN: &[&str] = &[".rev0/project.json", ".context/x.txt", "thumbnail.png", ".tau/index/x", "project.json", "lib/.DS_Store"];

fn main() -> Result<(), Box<dyn Error>> {
    let place = std::env::args().nth(1).ok_or("Which folder?")?;
    let rounds: u32 = std::env::args().nth(2).map_or(Ok(200), |rounds| rounds.parse())?;
    let project = Path::new(&place).join("project");
    std::fs::create_dir_all(&project)?;
    let author = VersionAuthor { name: "Ada <Example>".into(), mail: "ada@example.com".into(), zone: -210 };
    let mut versions = Versions::open(&project.to_string_lossy())?;
    let mut dice = Dice(0x9e37_79b9_7f4a_7c15);
    let mut files: BTreeMap<String, String> = BTreeMap::new();
    let (mut recorded, mut same) = (0, 0);
    let (mut past, mut compared) = (Vec::new(), [0, 0]);
    for round in 0..rounds {
        for _ in 0..dice.below(4) {
            let path = PLACES[dice.below(PLACES.len() as u64) as usize];
            let inside = format!("{path}/");
            if dice.below(3) == 0 {
                files.remove(path);
            } else {
                // A name is a file or a folder.
                files.retain(|other, _| !other.starts_with(&inside) && !path.starts_with(&format!("{other}/")));
                files.insert(path.into(), format!("cube({});\n", dice.below(5)));
            }
        }
        for entry in std::fs::read_dir(&project)? {
            let entry = entry?;
            if entry.file_name() != ".git" {
                if entry.file_type()?.is_dir() { std::fs::remove_dir_all(entry.path())? } else { std::fs::remove_file(entry.path())? }
            }
        }
        for (path, text) in files.iter().map(|(path, text)| (path.as_str(), text.as_str())).chain(OWN.iter().filter(|_| !files.contains_key("lib")).map(|path| (*path, "own"))) {
            let file = project.join(path);
            std::fs::create_dir_all(file.parent().ok_or("No folder")?)?;
            std::fs::write(file, text)?;
        }
        // The app is closed now and then, and sometimes before the version it prepared is there.
        match dice.below(5) {
            0 => versions = Versions::open(&project.to_string_lossy())?,
            1 => drop(versions.prepare(&author, 5, None)?),
            _ => {}
        }
        // Whether a folder is as it was in some earlier version, with changes that no version has yet.
        if !past.is_empty() {
            let (name, then): &(String, BTreeMap<String, String>) = &past[dice.below(past.len() as u64) as usize];
            for folder in ["lib", "lib/deep", "shared", "nowhere"] {
                let within = format!("{folder}/");
                let of = |files: &BTreeMap<String, String>| files.iter().filter(|(path, _)| path.starts_with(&within)).map(|(path, text)| (path.clone(), text.clone())).collect::<Vec<_>>();
                let is_same = of(then) == of(&files);
                assert_eq!(versions.has_same(folder, name)?, is_same, "round {round}: {folder}");
                compared[usize::from(is_same)] += 1;
            }
        }
        let before = versions.newest()?;
        match versions.prepare(&author, 1_800_000_000 + u64::from(round), None)? {
            Some(prepared) => {
                versions.finish(&prepared.content)?;
                recorded += 1;
                assert!(versions.finish(&prepared.content).is_err(), "The same version was taken twice");
            }
            None => {
                assert_eq!(before, versions.newest()?);
                same += 1;
            }
        }
        // Stock Git has the files that are there, and nothing else.
        let listed: BTreeMap<String, String> = git(&project, &["-c", "core.quotePath=false", "ls-tree", "-r", "HEAD"])?
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .map(|(about, path)| Ok((path.to_owned(), git(&project, &["cat-file", "blob", about.rsplit(' ').next().unwrap_or_default()])?)))
            .collect::<Result<_, Box<dyn Error>>>()?;
        assert_eq!(listed, files, "round {round}");
        past.extend(versions.newest()?.map(|name| (name, files.clone())));
    }
    git(&project, &["fsck", "--strict", "--full"])?;
    let count = git(&project, &["rev-list", "--count", "HEAD"])?;
    println!("{rounds} rounds: {recorded} versions, {same} times nothing to record, {} in Git's own count with the start", count.trim());
    println!("folders compared with earlier versions: {} the same, {} not", compared[1], compared[0]);
    println!("{}", git(&project, &["log", "-1", "--format=%an | %ae | %ai | %s"])?.trim());
    println!("start: {}", git(&project, &["rev-list", "--max-parents=0", "HEAD"])?.trim());

    // One change in a project of a hundred files.
    let project = Path::new(&place).join("timed");
    std::fs::create_dir_all(project.join("parts"))?;
    for part in 0..100 {
        std::fs::write(project.join(format!("parts/{part}.scad")), format!("// {part}\n").repeat(600))?;
    }
    let versions = Versions::open(&project.to_string_lossy())?;
    let mut times: Vec<[Duration; 2]> = Vec::new();
    for save in 0..60 {
        std::fs::write(project.join("parts/7.scad"), format!("size = {save};\n").repeat(400))?;
        std::thread::sleep(Duration::from_millis(12));
        let began = Instant::now();
        let prepared = versions.prepare(&author, 1, None)?.ok_or("Nothing changed")?;
        let ready = began.elapsed();
        versions.finish(&prepared.content)?;
        times.push([ready, began.elapsed() - ready]);
    }
    println!("first version of 100 files: {:?} to prepare, {:?} to finish", times[0][0], times[0][1]);
    for (at, phase) in ["prepare", "finish"].iter().enumerate() {
        let mut sorted: Vec<_> = times[1..].iter().map(|time| time[at]).collect();
        sorted.sort();
        println!("{phase}: median {:?}, 95th {:?}", sorted[sorted.len() / 2], sorted[sorted.len() * 95 / 100]);
    }
    Ok(())
}
