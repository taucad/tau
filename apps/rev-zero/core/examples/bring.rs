//! A project and other people work on one repository, on its main branch and on the project's own, and take in each
//! other's branches. The project sends its changes the way the app does (`App/Git/GitHubProjects.swift`), loses answers and
//! stops in between. Git is stock Git and lets no branch go back, so each change that is sent must contain all that was
//! there. After each bringing, what others changed must be shown, and what the project changed be shown or asked about.
//!
//! cargo run --release --example bring -- <empty folder> [rounds] [seed]

use std::collections::{BTreeMap, HashMap};
use std::error::Error;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use rev_zero_core::*;

type Failure = Box<dyn Error>;
/// A line of the model, or a value set over it.
type Cells = BTreeMap<String, u64>;

const LINES: usize = 5;
const FOLDER: &str = "models/pot";
const VALUES: &str = ".tau/parameters/main.scad.json";

fn git(at: &Path, arguments: &[&str], input: &[u8]) -> Result<Vec<u8>, Failure> {
    let mut child = Command::new("git")
        .current_dir(at)
        .args(["-c", "user.name=Bo", "-c", "user.email=bo@example.com", "-c", "commit.gpgsign=false"])
        .args(arguments)
        .env("GIT_PROTOCOL", if arguments[0] == "upload-pack" { "version=2" } else { "" })
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    child.stdin.take().ok_or("No input")?.write_all(input)?;
    let out = child.wait_with_output()?;
    if out.status.success() { Ok(out.stdout) } else { Err(format!("git {arguments:?}: {}", String::from_utf8_lossy(&out.stderr)).into()) }
}

fn upload(server: &Path, body: &[u8]) -> Result<Vec<u8>, Failure> {
    git(server, &["upload-pack", "--stateless-rpc", "."], body)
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

fn cells(files: &[ProjectFile]) -> Result<Cells, Failure> {
    let number = |text: &str| text.chars().filter(char::is_ascii_digit).collect::<String>().parse::<u64>().unwrap_or(0);
    let mut cells = Cells::new();
    for file in files {
        let bytes = file.bytes.clone().unwrap_or_default();
        if file.path == VALUES {
            cells.extend(read_values(bytes).ok_or("No values")?.into_iter().map(|value| (value.name, number(&value.literal))));
        } else if file.path == "main.scad" {
            let text = String::from_utf8(bytes)?;
            cells.extend(text.lines().enumerate().map(|(at, line)| (format!("line {at}"), number(line.split('=').nth(1).unwrap_or_default()))));
        }
    }
    Ok(cells)
}

fn files(folder: &Path) -> Result<Vec<ProjectFile>, Failure> {
    let read = |path: &str| std::fs::read(folder.join(path)).ok().map(|bytes| ProjectFile { path: path.into(), bytes: Some(bytes) });
    Ok(["main.scad", "tau.json", VALUES].into_iter().filter_map(read).collect())
}

fn write(folder: &Path, cells: &Cells) -> Result<(), Failure> {
    let at = |name: String| cells.get(&name).copied().unwrap_or(0);
    let text: String = (0..LINES).map(|line| format!("size_{} = {};\n", ["a", "b", "c", "d", "e"][line], at(format!("line {line}")))).collect();
    std::fs::write(folder.join("main.scad"), text)?;
    let path = folder.join(VALUES);
    if let Some(bytes) = write_values(overrides(cells), std::fs::read(&path).ok()).file {
        std::fs::create_dir_all(path.parent().ok_or("No folder")?)?;
        std::fs::write(path, bytes)?;
    }
    Ok(())
}

fn overrides(cells: &Cells) -> Vec<ParameterOverride> {
    let values = cells.iter().filter(|(name, _)| !name.starts_with("line"));
    values.map(|(name, value)| ParameterOverride { name: name.clone(), literal: value.to_string() }).collect()
}

fn change(cells: &mut Cells, dice: &mut Dice, next: &mut u64) {
    *next += 1;
    let at = dice.below(LINES + 2);
    cells.insert(if at < LINES { format!("line {at}") } else { format!("wall_{at}") }, *next);
}

#[derive(Clone, Debug)]
struct Stand {
    name: String,
    version: String,
}

/// What the app keeps in `GitHubSource`.
#[derive(Clone, Debug)]
struct Source {
    ground: ChangeGround,
    entry: String,
    main: Stand,
    own: Option<Stand>,
    attempt: Option<Stand>,
}

impl Source {
    fn stand(&mut self, name: &str, version: &str) {
        let stand = Stand { name: name.into(), version: version.into() };
        if name == self.main.name { self.main = stand } else { self.own = Some(stand) }
        self.attempt = None;
    }
}

struct Round {
    server: PathBuf,
    /// Where the others work.
    others: PathBuf,
    project: PathBuf,
    versions: Versions,
    source: Source,
    author: VersionAuthor,
    dice: Dice,
    next: u64,
    count: HashMap<&'static str, usize>,
}

impl Round {
    fn note(&mut self, what: &'static str) {
        *self.count.entry(what).or_default() += 1;
    }

    fn read(&self, version: &str) -> Result<Found, Failure> {
        let reader = VersionReader::new(version.into(), FOLDER.into())?;
        while let Some(request) = reader.request() {
            reader.receive(upload(&self.server, &request)?)?;
        }
        Ok(Found { start: reader.start(None)?.entry.ok_or("No model")?, files: reader.files()? })
    }

    fn record(&mut self, answers: Option<String>) -> Result<(), Failure> {
        self.next += 1;
        if let Some(prepared) = self.versions.prepare(&self.author, 1_800_000_000 + self.next, answers)? {
            self.versions.finish(&prepared.content)?;
        }
        Ok(())
    }

    fn branch(&self, name: &str) -> Option<String> {
        let answer = git(&self.server, &["rev-parse", "--verify", "-q", &format!("refs/heads/{name}")], b"").ok()?;
        Some(String::from_utf8_lossy(&answer).trim().to_owned())
    }

    /// Somebody else changes a branch, or takes the project's own into the main one.
    fn others(&mut self) -> Result<(), Failure> {
        let own = self.source.own.clone().map(|own| own.name).filter(|name| self.branch(name).is_some());
        git(&self.others, &["fetch", "-q", "origin"], b"")?;
        let name = match &own {
            Some(own) if self.dice.below(2) == 0 => own.clone(),
            _ => "main".into(),
        };
        git(&self.others, &["checkout", "-q", "-f", "-B", "work", &format!("origin/{name}")], b"")?;
        match own {
            Some(own) if name == "main" && self.dice.below(2) == 0 => {
                let own = format!("origin/{own}");
                let is_squashed = self.dice.below(2) == 0;
                if git(&self.others, &["merge", "-q", "-X", "theirs", if is_squashed { "--squash" } else { "--no-edit" }, &own], b"").is_err() {
                    // One took a file away that the other changed, so whoever merges gives up for now.
                    git(&self.others, &["reset", "-q", "--hard"], b"")?;
                    self.note("own branch not merged");
                    return Ok(());
                }
                if !is_squashed {
                    self.note("own branch merged");
                } else {
                    git(&self.others, &["commit", "-q", "--allow-empty", "-m", "Squashed"], b"")?;
                    self.note("own branch squashed");
                }
            }
            _ => {
                let folder = self.others.join(FOLDER);
                let mut now = cells(&files(&folder)?)?;
                for _ in 0..=self.dice.below(2) {
                    change(&mut now, &mut self.dice, &mut self.next);
                }
                write(&folder, &now)?;
                std::fs::write(self.others.join("README.md"), format!("{}\n", self.next))?;
                git(&self.others, &["add", "-A"], b"")?;
                git(&self.others, &["commit", "-q", "-m", "Theirs"], b"")?;
                self.note("changed by others");
            }
        }
        git(&self.others, &["push", "-q", "origin", &format!("work:refs/heads/{name}")], b"")?;
        Ok(())
    }

    fn bring(&mut self, name: &str, tip: &str, stand: &str) -> Result<bool, Failure> {
        let sent = if self.source.ground.version == stand { None } else { Some(self.read(&self.source.ground.version)?) };
        let news = Elsewhere { before: self.read(stand)?, now: self.read(tip)?, sent };
        self.record(None)?;
        let mine = cells(&files(&self.project)?)?;
        // One in a few does not make a model that works, as the app would find.
        let whole = self.dice.below(6) == 0;
        self.next += 1;
        let mut asks = false;
        if let Meeting::Merge { content, clashes } = self.versions.meet_elsewhere(&news, whole, &self.author, 1_800_000_000 + self.next)? {
            asks = !clashes.is_empty();
            self.versions.note(Some(content))?;
            self.versions.land()?.ok_or("Nothing landed")?;
        }
        let (before, theirs, shown) = (cells(&news.before.files)?, cells(&news.now.files)?, cells(&files(&self.project)?)?);
        let sent = news.sent.as_ref().map(|sent| cells(&sent.files)).transpose()?;
        for name in before.keys().chain(theirs.keys()).chain(mine.keys()) {
            let [before, theirs, mine, shown] = [&before, &theirs, &mine, &shown].map(|cells| cells.get(name));
            let is_ours = sent.as_ref().is_some_and(|sent| sent.get(name) == theirs);
            if theirs != before && !is_ours && shown != theirs {
                return Err(format!("{name}: {theirs:?} of the others is not shown but {shown:?}").into());
            }
            if mine != before && mine != theirs && shown != mine && !asks {
                return Err(format!("{name}: {mine:?} of the project is gone without a word").into());
            }
            if shown != mine && shown != theirs {
                return Err(format!("{name}: nobody made {shown:?}").into());
            }
        }
        self.note(if asks { "brought in with a question" } else { "brought in" });
        // The app may stop here, and does all of it again.
        if self.dice.below(5) == 0 {
            self.note("stopped after bringing");
            return Ok(true);
        }
        self.source.ground = ground_after_bringing(self.source.ground.clone(), stand, tip.into());
        self.source.stand(name, tip);
        self.source.entry = news.now.start;
        Ok(asks)
    }

    fn send(&mut self, to_main: bool) -> Result<(), Failure> {
        for _ in 0..4 {
            let branches = read_branches(upload(&self.server, &branches_request(Some("main".into())))?)?;
            let names = branches.others.iter().map(|branch| branch.name.clone()).collect();
            let attempt = self.source.attempt.clone().filter(|attempt| (attempt.name == "main") == to_main);
            let known = if to_main { Some(self.source.main.clone()) } else { self.source.own.clone() };
            let name = known.as_ref().or(attempt.as_ref()).map_or_else(|| own_branch("Pot".into(), names), |stand| stand.name.clone());
            let tip = branches.others.iter().find(|branch| branch.name == name).map(|branch| branch.version.clone());
            let stands = |stand: &Option<Stand>| tip.is_some() && tip.as_ref() == stand.as_ref().map(|stand| &stand.version);
            let step = send_step(BranchFacts {
                is_there: tip.is_some(), is_shared: to_main, is_known: known.is_some(), is_unmoved: stands(&known), is_attempt: stands(&attempt),
            });
            match (step, &tip, &known) {
                (SendStep::Bring, Some(tip), Some(known)) => {
                    if self.bring(&name, tip, &known.version)? {
                        return Ok(());
                    }
                    continue;
                }
                (SendStep::Arrived, Some(tip), _) => {
                    self.source.ground = ChangeGround { version: tip.clone(), also: None };
                    self.source.stand(&name, tip);
                    self.note("arrived before");
                    continue;
                }
                (SendStep::Create | SendStep::Move, ..) => {}
                _ => return Err(format!("{step:?} for {name}").into()),
            }
            let ground = self.source.ground.clone();
            let maker = ChangeMaker::new(ground.version.clone(), FOLDER.into())?;
            while let Some(request) = maker.request() {
                maker.receive(upload(&self.server, &request)?)?;
            }
            let all = files(&self.project)?;
            let manifest = all.iter().find(|file| file.path == "tau.json").and_then(|file| read_manifest(file.bytes.clone()?)).ok_or("No manifest")?;
            let entry = manifest.start.ok_or("No start")?;
            let project = ChangedProject {
                name: manifest.name,
                overrides: overrides(&cells(&all)?).into_iter().map(|value| (value.name, value.literal)).collect(),
                files: all.into_iter().filter(|file| file.path == "main.scad").collect(),
                is_entry_new: entry != self.source.entry,
                entry: entry.clone(),
            };
            let shown = project.files.clone();
            self.next += 1;
            let author = ChangeAuthor { name: "Ada".into(), mail: "ada@example.com".into(), time: 1_800_000_000 + self.next, zone: 0 };
            let made = maker.make(project, ground.also.clone(), tip.clone(), author, "Change it\n".into())?;
            let made = made.map(|change| change.finish(change.content())).transpose()?;
            let version = made.as_ref().map_or(ground.version.clone(), |change| change.version.clone());
            if made.is_none() && tip.as_ref().is_none_or(|tip| *tip == version) {
                return Ok(());
            }
            self.source.attempt = Some(Stand { name: name.clone(), version: version.clone() });
            let is_new = made.is_some();
            let answer = git(&self.server, &["receive-pack", "--stateless-rpc", "."], &push_request(name.clone(), tip, version.clone(), made.map(|change| change.pack))?)?;
            match read_push(answer)? {
                PushAnswer::Moved => {}
                other => return Err(format!("{name} from {ground:?}: {other:?}").into()),
            }
            if cells(&self.read(&version)?.files)?.into_iter().any(|(name, value)| name.starts_with("line") && cells(&shown).is_ok_and(|shown| shown.get(&name) != Some(&value))) {
                return Err("What was sent is not what was shown".into());
            }
            self.note(if is_new { "sent" } else { "moved on" });
            if self.dice.below(6) == 0 {
                self.note("answer lost");
                return Ok(());
            }
            self.source.ground = ChangeGround { also: if is_new { None } else { ground.also }, version: version.clone() };
            self.source.stand(&name, &version);
            self.source.entry = entry;
            return Ok(());
        }
        self.note("gave up");
        Ok(())
    }

    fn answer(&mut self) -> Result<(), Failure> {
        self.record(None)?;
        let Some(question) = self.versions.question()? else { return Ok(()) };
        if self.dice.below(2) == 0 {
            for file in &question.files {
                let place = self.project.join(&file.path);
                match &file.bytes {
                    Some(bytes) => {
                        std::fs::create_dir_all(place.parent().ok_or("No folder")?)?;
                        std::fs::write(place, bytes)?;
                    }
                    None => std::fs::remove_file(place)?,
                }
            }
        }
        self.note("answered");
        self.record(Some(question.version))
    }
}

fn round(root: &Path, seed: u64, is_described: bool) -> Result<HashMap<&'static str, usize>, Failure> {
    let (server, others, project) = (root.join("server.git"), root.join("others"), root.join("project"));
    std::fs::create_dir_all(&project)?;
    git(root, &["init", "-q", "--bare", "-b", "main", "server.git"], b"")?;
    for setting in ["uploadpack.allowFilter", "uploadpack.allowAnySHA1InWant", "receive.denyNonFastForwards", "receive.fsckObjects"] {
        git(&server, &["config", setting, "true"], b"")?;
    }
    git(root, &["clone", "-q", "server.git", "others"], b"")?;
    let folder = others.join(FOLDER);
    std::fs::create_dir_all(&folder)?;
    write(&folder, &(0..LINES).map(|line| (format!("line {line}"), 1)).collect())?;
    if is_described {
        std::fs::write(folder.join("tau.json"), write_manifest("Pot".into(), "main.scad".into(), None))?;
    }
    git(&others, &["checkout", "-q", "-B", "work"], b"")?;
    git(&others, &["add", "-A"], b"")?;
    git(&others, &["commit", "-q", "-m", "First"], b"")?;
    git(&others, &["push", "-q", "origin", "work:refs/heads/main"], b"")?;
    let main = String::from_utf8(git(&server, &["rev-parse", "main"], b"")?)?.trim().to_owned();

    let mut round = Round {
        versions: Versions::open(&project.to_string_lossy())?,
        source: Source {
            ground: ChangeGround { version: main.clone(), also: None },
            entry: "main.scad".into(),
            main: Stand { name: "main".into(), version: main.clone() },
            own: None,
            attempt: None,
        },
        author: VersionAuthor { name: "Ada".into(), mail: "ada@example.com".into(), zone: 0 },
        dice: Dice(seed),
        next: 1,
        count: HashMap::new(),
        server, others, project,
    };
    let opened = round.read(&main)?;
    write(&round.project, &cells(&opened.files)?)?;
    std::fs::write(round.project.join("tau.json"), write_manifest("Pot".into(), opened.start, None))?;
    for _ in 0..40 {
        match round.dice.below(8) {
            0..=2 => {
                let mut now = cells(&files(&round.project)?)?;
                change(&mut now, &mut round.dice, &mut round.next);
                write(&round.project, &now)?;
                if round.dice.below(2) == 0 {
                    round.record(None)?;
                }
            }
            3 | 4 => round.others()?,
            5 | 6 => {
                let to_main = round.dice.below(2) == 0;
                round.send(to_main)?;
            }
            _ => round.answer()?,
        }
    }
    git(&round.server, &["fsck", "--strict"], b"")?;
    // The history of the project itself is one that any Git can read.
    git(&round.project, &["fsck", "--strict"], b"")?;
    Ok(round.count)
}

fn main() -> Result<(), Failure> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let root = PathBuf::from(arguments.first().ok_or("name an empty folder")?);
    let rounds: u64 = arguments.get(1).map_or(Ok(20), |text| text.parse())?;
    let seed: u64 = arguments.get(2).map_or(Ok(1), |text| text.parse())?;
    let mut total: BTreeMap<&str, usize> = BTreeMap::new();
    for number in 0..rounds {
        let place = root.join(format!("{number}"));
        std::fs::create_dir_all(&place)?;
        let count = round(&place, (seed + number).wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1, number % 2 == 0).map_err(|error| format!("round {number}: {error}"))?;
        count.into_iter().for_each(|(what, times)| *total.entry(what).or_default() += times);
        std::fs::remove_dir_all(&place)?;
    }
    println!("{rounds} rounds: {total:?}");
    Ok(())
}
