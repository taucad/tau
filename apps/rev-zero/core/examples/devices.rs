//! Several devices save one project to a stock Git server. They edit at random, lose answers, stop in the middle of writing
//! files and come back from a backup. What to do next is up to the proved rules. Afterwards all must have the same, and
//! every edit must be shown, have been replaced by someone who saw it, or be one the person is asked about. Then every
//! question is answered on some device, and all must agree again.
//!
//! cargo run --release --example devices -- <empty folder> [rounds] [seed]

use std::collections::{BTreeMap, HashSet};
use std::error::Error;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use rev_zero_core::{Meeting, SendAnswer, VersionAuthor, Versions, Work, WorkEvent, WorkStep, read_newest, read_sent};
use tau_git_signing::seal::{Seal, write as write_seal};

type Failure = Box<dyn Error>;

fn git(repository: &Path, arguments: &[&str], input: &[u8]) -> Result<Vec<u8>, Failure> {
    let mut child = Command::new("git")
        .current_dir(repository)
        .args(arguments)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    child.stdin.take().ok_or("No input")?.write_all(input)?;
    let out = child.wait_with_output()?;
    if !out.status.success() {
        return Err(format!("git {arguments:?}: {}", String::from_utf8_lossy(&out.stderr)).into());
    }
    Ok(out.stdout)
}

fn copy_folder(from: &Path, to: &Path) -> Result<(), Failure> {
    if Command::new("cp").arg("-R").args([from, to]).status()?.success() { Ok(()) } else { Err("Not copied".into()) }
}

struct Dice(u64);

impl Dice {
    fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % limit as u64) as usize
    }
}

/// The project as a person sees it. A cell is a value, a line of the model, or a file.
type Cells = BTreeMap<String, u64>;
const LINES: usize = 6;
const VALUES: usize = 4;
const PARTS: usize = 3;

fn read(folder: &Path) -> Result<Cells, Failure> {
    let mut cells = Cells::new();
    let number = |text: &str| text.chars().filter(char::is_ascii_digit).collect::<String>().parse::<u64>().unwrap_or(0);
    for (at, line) in std::fs::read_to_string(folder.join("main.scad")).unwrap_or_default().lines().enumerate() {
        cells.insert(format!("line {at}"), number(line.split('=').nth(1).unwrap_or_default()));
    }
    if let Ok(bytes) = std::fs::read(folder.join(".tau/parameters/main.scad.json")) {
        for value in rev_zero_core::read_values(bytes).ok_or("No values")? {
            cells.insert(format!("value {}", value.name), number(&value.literal));
        }
    }
    for part in 0..PARTS {
        if let Ok(text) = std::fs::read_to_string(folder.join(format!("parts/{part}.scad"))) {
            cells.insert(format!("part {part}"), number(&text));
        }
    }
    Ok(cells)
}

fn write(folder: &Path, cells: &Cells) -> Result<(), Failure> {
    std::fs::create_dir_all(folder.join("parts"))?;
    let at = |name: String| cells.get(&name).copied().unwrap_or(0);
    std::fs::write(folder.join("main.scad"), (0..LINES).map(|line| format!("size_{} = {};\n", ["a", "b", "c", "d", "e", "f"][line], at(format!("line {line}")))).collect::<String>())?;
    let values = cells.iter().filter_map(|(name, value)| Some(rev_zero_core::ParameterOverride { name: name.strip_prefix("value ")?.into(), literal: value.to_string() })).collect();
    let path = folder.join(".tau/parameters/main.scad.json");
    match rev_zero_core::write_values(values, std::fs::read(&path).ok()).file {
        Some(file) => {
            std::fs::create_dir_all(path.parent().ok_or("No folder")?)?;
            std::fs::write(path, file)?;
        }
        None => _ = std::fs::remove_file(path),
    }
    for part in 0..PARTS {
        let path = folder.join(format!("parts/{part}.scad"));
        match cells.get(&format!("part {part}")) {
            Some(value) => std::fs::write(path, format!("cube({value});"))?,
            None => _ = std::fs::remove_file(path),
        }
    }
    Ok(())
}

struct Device {
    folder: PathBuf,
    author: VersionAuthor,
    versions: Versions,
    work: Work,
}

/// How often what happened.
#[derive(Default, Debug)]
struct Counts {
    recorded: u32,
    sent: u32,
    refused: u32,
    lost: u32,
    taken: u32,
    merged: u32,
    asked: usize,
    answered: u32,
    stopped: u32,
    restored: u32,
}

impl Device {
    fn open(folder: PathBuf, name: &str) -> Result<Self, Failure> {
        std::fs::create_dir_all(&folder)?;
        let versions = Versions::open(&folder.to_string_lossy())?;
        let author = VersionAuthor { name: name.into(), mail: "a@example.com".into(), zone: 0 };
        let has_changes = !versions.is_landing()? && versions.prepare(&author, 0, None)?.is_some();
        let work = Work::new(versions.is_landing()?, versions.is_ahead()?, has_changes);
        _ = work.after(WorkEvent::Resumed);
        Ok(Self { folder, author, versions, work })
    }

    fn again(&mut self) -> Result<(), Failure> {
        *self = Self::open(self.folder.clone(), &self.author.name.clone())?;
        Ok(())
    }

    /// Do one thing the rules ask for. Returns whether there was one.
    fn step(&mut self, cloud: &Path, now: u64, luck: &mut Dice, trouble: bool, counts: &mut Counts) -> Result<bool, Failure> {
        match self.work.now() {
            WorkStep::Nothing => return Ok(false),
            WorkStep::Record => {
                if let Some(prepared) = self.versions.prepare(&self.author, now, None)? {
                    self.versions.finish(&prepared.content)?;
                    counts.recorded += 1;
                }
                self.work.after(WorkEvent::Recorded);
            }
            WorkStep::Send => {
                self.work.after(WorkEvent::SendStarted);
                let Some(sending) = self.versions.send()? else {
                    self.work.after(WorkEvent::SendDone);
                    return Ok(true);
                };
                let way = if trouble { luck.below(8) } else { 9 };
                if way == 0 {
                    // It never arrived.
                    counts.lost += 1;
                    self.work.after(WorkEvent::SendLost);
                    return Ok(true);
                }
                let answer = git(cloud, &["receive-pack", "--stateless-rpc", "."], &sending.body)?;
                if way == 1 {
                    counts.lost += 1;
                    self.work.after(WorkEvent::SendLost);
                } else if read_sent(&answer)? == SendAnswer::Done {
                    counts.sent += 1;
                    self.versions.sent(&sending.version)?;
                    self.work.after(WorkEvent::SendDone);
                } else {
                    counts.refused += 1;
                    self.work.after(WorkEvent::SendRefused);
                }
            }
            WorkStep::Fetch => {
                self.work.after(WorkEvent::FetchStarted);
                let newest = read_newest(&git(cloud, &["upload-pack", "--stateless-rpc", "--advertise-refs", "."], &[])?)?;
                if let Some(newest) = newest {
                    if !self.versions.has(&newest)? {
                        let answer = git(cloud, &["upload-pack", "--stateless-rpc", "."], &self.versions.ask(&newest)?)?;
                        if trouble && luck.below(6) == 0 {
                            // Half of it came.
                            assert!(self.versions.take_in(&newest, &answer[..answer.len() / 2]).is_err());
                            self.work.after(WorkEvent::FetchFailed);
                            return Ok(true);
                        }
                        self.versions.take_in(&newest, &answer)?;
                    }
                }
                self.work.after(if self.versions.is_behind()? { WorkEvent::FetchedNewer } else { WorkEvent::FetchedNothing });
            }
            WorkStep::NoteTarget => {
                match self.versions.meet(false, &self.author, now)? {
                    Meeting::Nothing => return Err("Nothing to bring in".into()),
                    Meeting::Take => {
                        counts.taken += 1;
                        self.versions.note(None)?;
                    }
                    Meeting::Merge { content, clashes } => {
                        counts.merged += 1;
                        counts.asked += clashes.len();
                        self.versions.note(Some(content))?;
                    }
                }
                self.work.after(WorkEvent::TargetNoted);
            }
            WorkStep::WriteFiles => {
                if trouble && luck.below(4) == 0 {
                    // The app stops with some of the files written.
                    counts.stopped += 1;
                    let target = String::from_utf8(git(&self.folder, &["show", "-s", "--format=%H", std::fs::read_to_string(self.folder.join(".git/rev0-target"))?.trim()], &[])?)?;
                    for path in ["main.scad", ".tau/parameters/main.scad.json", "parts/0.scad", "parts/1.scad"] {
                        if luck.below(2) == 0 {
                            match git(&self.folder, &["show", &format!("{}:{path}", target.trim())], &[]) {
                                Ok(data) => {
                                    std::fs::create_dir_all(self.folder.join(path).parent().ok_or("No folder")?)?;
                                    std::fs::write(self.folder.join(path), data)?;
                                }
                                Err(_) => _ = std::fs::remove_file(self.folder.join(path)),
                            }
                        }
                    }
                    self.again()?;
                    assert_eq!(self.work.now(), WorkStep::WriteFiles);
                    assert!(!self.work.may_save());
                }
                let landed = self.versions.land()?.ok_or("Nothing was noted")?;
                self.work.after(if landed.is_merge { WorkEvent::LandedMerge } else { WorkEvent::Landed });
            }
        }
        Ok(true)
    }
}

struct Edit {
    cell: String,
    value: u64,
    is_replaced: bool,
}

/// Everyone stops, and hears of what the others sent.
fn agree(devices: &mut [Device], cloud: &Path, luck: &mut Dice, counts: &mut Counts) -> Result<(), Failure> {
    for _ in 0..10 {
        let mut is_quiet = true;
        for device in &mut *devices {
            device.work.after(WorkEvent::News);
            let before = device.versions.newest()?;
            while device.step(cloud, 100, luck, false, counts)? {}
            is_quiet &= before == device.versions.newest()? && !device.versions.is_ahead()?;
        }
        let newest = devices.iter().map(|device| device.versions.newest()).collect::<Result<HashSet<_>, _>>()?;
        if is_quiet && newest.len() == 1 {
            return Ok(());
        }
    }
    Err("They never agree".into())
}

/// Answer every question, each on some device. Returns the numbers that were offered.
fn answer(devices: &mut [Device], cloud: &Path, luck: &mut Dice, counts: &mut Counts) -> Result<HashSet<u64>, Failure> {
    let mut offered = HashSet::new();
    let mut answered = HashSet::new();
    loop {
        let questions = devices.iter().map(|device| device.versions.question()).collect::<Result<Vec<_>, _>>()?;
        let names: HashSet<Option<&String>> = questions.iter().map(|question| question.as_ref().map(|question| &question.version)).collect();
        assert_eq!(names.len(), 1, "The same question everywhere");
        let at = luck.below(devices.len());
        let Some(question) = &questions[at] else { return Ok(offered) };
        assert!(answered.insert(question.version.clone()), "Asked twice");
        for file in &question.files {
            let text = String::from_utf8_lossy(file.bytes.as_deref().unwrap_or_default()).into_owned();
            offered.extend(text.split(|letter: char| !letter.is_ascii_digit()).filter_map(|number| number.parse::<u64>().ok()));
        }
        let device = &mut devices[at];
        let takes_other = luck.below(2) == 0;
        if takes_other {
            for file in &question.files {
                let path = device.folder.join(&file.path);
                match &file.bytes {
                    Some(bytes) => {
                        std::fs::create_dir_all(path.parent().ok_or("No folder")?)?;
                        std::fs::write(path, bytes)?;
                    }
                    None => std::fs::remove_file(path)?,
                }
            }
        }
        let prepared = device.versions.prepare(&device.author, 100, Some(question.version.clone()))?.ok_or("An answer is a version")?;
        assert_eq!(prepared.changes.is_empty(), !takes_other);
        device.versions.finish(&prepared.content)?;
        device.again()?;
        counts.answered += 1;
        agree(devices, cloud, luck, counts)?;
    }
}

/// Seal the newest version on this device as often as asked, each time over a new one, and send the seals.
fn seal(versions: &Versions, cloud: &Path, times: u32) -> Result<(), Failure> {
    const DEVICE: &str = "0a1b";
    let author = VersionAuthor { name: "Device".into(), mail: "a@example.com".into(), zone: 0 };
    for time in 0..times {
        let unsealed = versions.unsealed(DEVICE)?.ok_or("Sealed already")?;
        let seal = Seal {
            before: unsealed.before.map(|name| name.try_into().map_err(|_| "No name")).transpose()?,
            version: unsealed.version.try_into().map_err(|_| "No name")?,
            covers: unsealed.covers.try_into().map_err(|_| "No name")?,
        };
        let content = write_seal(&seal, "Device <a@example.com>", time).map_err(|_| "Not written")?;
        versions.seal(DEVICE, &content)?;
        assert!(versions.unsealed(DEVICE)?.is_none());
        let mut sending = versions.send_seal(DEVICE)?.ok_or("Nothing to send")?;
        let mut answer = git(cloud, &["receive-pack", "--stateless-rpc", "."], &sending.body)?;
        let branches = git(cloud, &["upload-pack", "--stateless-rpc", "--advertise-refs", "."], &[])?;
        // The one before was taken and this device does not know it.
        if time % 3 == 2 {
            assert!(matches!(read_sent(&answer)?, SendAnswer::Refused { .. }));
            assert!(versions.seal_found(DEVICE, &branches)?);
            sending = versions.send_seal(DEVICE)?.ok_or("Nothing to send")?;
            answer = git(cloud, &["receive-pack", "--stateless-rpc", "."], &sending.body)?;
        }
        assert_eq!(read_sent(&answer)?, SendAnswer::Done);
        // Every third answer is lost on its way, and another version is sealed before the device asks again.
        if time % 3 != 1 {
            versions.seal_sent(DEVICE, &sending.version)?;
            assert!(versions.send_seal(DEVICE)?.is_none());
        }
        // One more version, for the next seal. It changes nothing.
        if time + 1 < times {
            let next = versions.prepare(&author, 100, Some("nothing".into()))?.ok_or("No version")?;
            versions.finish(&next.content)?;
            // Its seal has to wait until the cloud has it.
            let sending = versions.send()?.ok_or("Nothing to send")?;
            assert_eq!(read_sent(&git(cloud, &["receive-pack", "--stateless-rpc", "."], &sending.body)?)?, SendAnswer::Done);
            versions.sent(&sending.version)?;
        }
    }
    git(cloud, &["fsck", "--strict", "--full"], &[])?;
    let seals = String::from_utf8(git(cloud, &["rev-list", "--count", "--first-parent", &format!("refs/tau/seals/{DEVICE}"), "^main"], &[])?)?;
    assert_eq!(seals.trim(), times.to_string());
    Ok(())
}

fn round(place: &Path, seed: u64, counts: &mut Counts) -> Result<(), Failure> {
    let mut luck = Dice(0x9e37_79b9_7f4a_7c15 ^ (seed + 1).wrapping_mul(0x2545_f491_4f6c_dd1d));
    let cloud = place.join("cloud.git");
    std::fs::create_dir_all(&cloud)?;
    git(&cloud, &["init", "-q", "--bare", "-b", "main"], &[])?;
    let mut devices = (0..3).map(|at| Device::open(place.join(format!("device {at}")), &format!("Device {at}"))).collect::<Result<Vec<_>, _>>()?;
    let first: Cells = (0..LINES).map(|line| (format!("line {line}"), 0)).collect();
    write(&devices[0].folder, &first)?;
    while devices[0].step(&cloud, 1, &mut luck, false, counts)? {}
    for device in &mut devices[1..] {
        while device.step(&cloud, 1, &mut luck, false, counts)? {}
    }
    let (mut edits, mut next, mut backup): (Vec<Edit>, u64, Option<PathBuf>) = (Vec::new(), 0, None);
    for now in 2..40 {
        let at = luck.below(devices.len());
        match luck.below(10) {
            0..4 if devices[at].work.may_save() => {
                let device = &mut devices[at];
                let mut cells = read(&device.folder)?;
                let cell = match luck.below(3) {
                    0 => format!("line {}", luck.below(LINES)),
                    1 => format!("value {}", ["a", "b", "c", "d"][luck.below(VALUES)]),
                    _ => format!("part {}", luck.below(PARTS)),
                };
                next += 1;
                let old = cells.insert(cell.clone(), next);
                edits.iter_mut().filter(|edit| edit.cell == cell && Some(edit.value) == old).for_each(|edit| edit.is_replaced = true);
                edits.push(Edit { cell, value: next, is_replaced: false });
                device.work.after(WorkEvent::Edited);
                write(&device.folder, &cells)?;
                device.work.after(WorkEvent::Saved);
            }
            4 => _ = devices[at].work.after(WorkEvent::News),
            5 if luck.below(3) == 0 => match backup.take() {
                // The first device is lost, and a new one is set up from its backup. What it had not sent since is gone.
                Some(copy) if devices[0].work.now() == WorkStep::Nothing && !devices[0].versions.is_ahead()? => {
                    std::fs::remove_dir_all(&devices[0].folder)?;
                    copy_folder(&copy, &devices[0].folder)?;
                    devices[0].again()?;
                    counts.restored += 1;
                }
                _ => {
                    let copy = place.join(format!("backup {now}"));
                    copy_folder(&devices[0].folder, &copy)?;
                    backup = Some(copy);
                }
            },
            _ => _ = devices[at].step(&cloud, now, &mut luck, true, counts)?,
        }
    }
    agree(&mut devices, &cloud, &mut luck, counts)?;
    git(&cloud, &["fsck", "--strict", "--full"], &[])?;
    let shown = read(&devices[0].folder)?;
    for device in &devices {
        assert_eq!(read(&device.folder)?, shown, "seed {seed}");
        assert_eq!(device.versions.newest()?, devices[0].versions.newest()?);
        git(&device.folder, &["fsck", "--strict", "--full"], &[])?;
        assert_eq!(git(&device.folder, &["-c", "core.fileMode=false", "status", "--porcelain", "--untracked-files=no"], &[]).map(|_| ())?, ());
    }
    // What the person is asked about, by the version that has it.
    let mut asked: HashSet<(String, u64)> = HashSet::new();
    let log = String::from_utf8(git(&cloud, &["log", "--format=%P|%B%x00", "main"], &[])?)?;
    for entry in log.split('\0') {
        let Some((parents, message)) = entry.trim_start().split_once('|') else { continue };
        for line in message.lines().filter_map(|line| line.strip_prefix("Set-aside: ")) {
            let (path, value): (String, Option<String>) = serde_json::from_str(line)?;
            let mine = parents.split(' ').nth(1).ok_or("No second parent")?;
            let text = String::from_utf8(git(&cloud, &["show", &format!("{mine}:{path}")], &[]).unwrap_or_default())?;
            let numbers = text.split(|letter: char| !letter.is_ascii_digit()).filter_map(|number| number.parse().ok());
            let prefix = if path == "main.scad" { "line".to_owned() } else { value.map_or("part".into(), |name| format!("value {name}")) };
            asked.extend(numbers.map(|number| (prefix.clone(), number)));
        }
    }
    for edit in edits.iter().filter(|edit| !edit.is_replaced && shown.get(&edit.cell) != Some(&edit.value)) {
        if !asked.iter().any(|(prefix, value)| *value == edit.value && edit.cell.starts_with(prefix.as_str())) {
            return Err(format!("seed {seed}: {} = {} is gone, and {:?} is shown", edit.cell, edit.value, shown.get(&edit.cell)).into());
        }
    }
    seal(&devices[luck.below(3)].versions, &cloud, 4)?;
    let offered = answer(&mut devices, &cloud, &mut luck, counts)?;
    for edit in edits.iter().filter(|edit| !edit.is_replaced && shown.get(&edit.cell) != Some(&edit.value)) {
        if !offered.contains(&edit.value) {
            return Err(format!("seed {seed}: {} = {} was never offered", edit.cell, edit.value).into());
        }
    }
    Ok(())
}

fn main() -> Result<(), Failure> {
    let place = PathBuf::from(std::env::args().nth(1).ok_or("Which folder?")?);
    let rounds: u64 = std::env::args().nth(2).map_or(Ok(30), |rounds| rounds.parse())?;
    let from: u64 = std::env::args().nth(3).map_or(Ok(0), |seed| seed.parse())?;
    let mut counts = Counts::default();
    for seed in from..from + rounds {
        let folder = place.join(format!("round {seed}"));
        std::fs::create_dir_all(&folder)?;
        round(&folder, seed, &mut counts)?;
        std::fs::remove_dir_all(&folder)?;
    }
    println!("{rounds} rounds with 3 devices: all agree, no edit is lost, and every question is answered once");
    println!("{counts:?}");
    Ok(())
}
