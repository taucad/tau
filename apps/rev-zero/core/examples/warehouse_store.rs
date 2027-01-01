//! Adds, updates, drops and puts back parts in a project, makes one the project's own, and brings two lines of work together, all as
//! the app does it. It needs no kernel but OpenSCAD's and no network. Without a library in the scene, nothing but the project itself is
//! asked.
//!
//! The library is the app's, with a pin header of its own if there is none yet, and with a spacer that OpenSCAD makes.
//!
//! `cargo run --release --example warehouse_store -- <empty folder>`

use std::collections::BTreeMap;
use std::error::Error;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use rev_zero_core::warehouse::pin::read_folder;
use rev_zero_core::warehouse::store::{Files, LOCK, Lock, PartsChoice, PartsPrim, PartsWhy, PartsWish, PartsWrong, index_of};
use rev_zero_core::{
    Meeting, PartsAnswer, PartsPlanned, ProjectFile, SceneAgent, SceneAnswer, SceneChange, SceneHost, SceneItemChange, SceneRight, SceneTest, SceneTrait,
    VersionAuthor, Versions, model_path, model_path_in, read_newest,
};

type Failure = Box<dyn Error>;

const PICO: &str = "rev0/raspberry-pi-pico";
const CHIP: &str = "rev0/cyw43439";
const HEADER: &str = "rev0/pin-header";
const SPACER: &str = "rev0/spacer";
const WASHER: &str = "rev0/iso-7089";
const SCREW: &str = "rev0/iso-4762";

/// Fails with these words, so that a check that fails says which.
fn check(holds: bool, what: &str) -> Result<(), Failure> {
    if holds { Ok(()) } else { Err(format!("Not so: {what}").into()) }
}

fn spacer(height: u32) -> [(String, Vec<u8>); 2] {
    let sheet = format!(
        r#"#usda 1.0
(
    defaultPrim = "Part"
    metersPerUnit = 0.001
    upAxis = "Z"
)

def Xform "Part" (
    kind = "component"
    payload = @./model.scad@
)
{{
    custom string tau:part:name = "Spacer"
    custom string tau:part:summary = "Round spacer, {height} mm high."
    custom token tau:part:category = "fasteners/spacers"
    custom token tau:part:made = "bought"
}}
"#
    );
    let model = format!("$fn = 32;\ndifference() {{ cylinder(d = 8, h = {height}); translate([0, 0, -1]) cylinder(d = 3, h = {}); }}\n", height + 2);
    [(format!("{SPACER}/part.usda"), sheet.into_bytes()), (format!("{SPACER}/model.scad"), model.into_bytes())]
}

/// The files of the library in one of its states, by `<library>/<part>/<file>`.
fn library_files(number: u32) -> Result<Files, Failure> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../content/parts");
    let mut files = Files::new();
    for entry in std::fs::read_dir(root)?.flatten().filter(|entry| entry.path().is_dir()) {
        let part = entry.file_name().to_string_lossy().into_owned();
        for file in read_folder(&entry.path())?.files {
            files.insert(format!("rev0/{part}/{}", file.name), std::fs::read(entry.path().join(&file.name))?);
        }
    }
    let of = |files: &Files, part: &str| -> Vec<(String, Vec<u8>)> {
        files.iter().filter_map(|(path, bytes)| Some((path.strip_prefix(part)?.strip_prefix('/')?.to_owned(), bytes.clone()))).collect()
    };
    if of(&files, HEADER).is_empty() {
        for (file, bytes) in of(&files, WASHER) {
            files.insert(format!("{HEADER}/{file}"), bytes);
        }
        let sheet = files.get_mut(&format!("{PICO}/part.usda")).ok_or("there is no Pico")?;
        let text = String::from_utf8(sheet.clone())?;
        let pins = "    def Xform \"Pins\" (\n        references = @../pin-header/part.usda@\n    )\n    {\n    }\n\n    def Xform \"Board\"";
        *sheet = text.replacen("    def Xform \"Board\"", pins, 1).into_bytes();
    }
    files.extend(spacer(number * 5));
    // A later state has another washer, screw and radio chip, and so another Pico.
    if number > 1 {
        for part in [WASHER, SCREW, CHIP] {
            let model = files.get_mut(&format!("{part}/model.ts")).ok_or("there is no model")?;
            model.extend(format!("// State {number}\n").bytes());
        }
    }
    Ok(files)
}

/// A library as the app has it: its folder, and the text of its index.
fn library(root: &Path, number: u32) -> Result<(String, PathBuf), Failure> {
    let (files, folder) = (library_files(number)?, root.join(format!("library-{number}")));
    for (path, bytes) in &files {
        let place = folder.join(path.strip_prefix("rev0/").ok_or("not of the library")?);
        std::fs::create_dir_all(place.parent().ok_or("no folder")?)?;
        std::fs::write(place, bytes)?;
    }
    let (index, wrong) = index_of("rev0", u64::from(number), files);
    check(wrong.is_empty(), &format!("the library is sound: {wrong:?}"))?;
    Ok((index.text(), folder))
}

fn change(files: &[(&str, Option<&str>)]) -> SceneChange {
    let files = files.iter().map(|(path, text)| ProjectFile { path: (*path).to_owned(), bytes: text.map(|text| text.as_bytes().to_vec()) });
    SceneChange { files: files.collect(), start: None, values: Vec::new(), items: Vec::new() }
}

/// An assembly with an instance of each of these.
fn assembly(parts: &[&str]) -> String {
    let mut text = "#usda 1.0\n(\n    defaultPrim = \"World\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\ndef Xform \"World\"\n{\n".to_owned();
    for (at, part) in parts.iter().enumerate() {
        text += &format!("    def Xform \"One_{at}\" (\n        references = @./parts/{part}/part.usda@\n    )\n    {{\n    }}\n");
    }
    text + "}\n"
}

struct Project {
    host: SceneHost,
    view: String,
}

impl Project {
    fn open(folder: &Path, plain: SceneChange) -> Result<Self, Failure> {
        std::fs::create_dir_all(folder)?;
        let seed = format!("{}{}", folder.display(), std::process::id()).into_bytes();
        let host = SceneHost::open(folder.to_string_lossy().into_owned(), None, 256 << 20, "store".to_owned(), seed, plain)?;
        let view = host.page().view;
        Ok(Self { host, view })
    }

    fn start(root: &Path, name: &str, parts: &[&str]) -> Result<Self, Failure> {
        let text = assembly(parts);
        Self::open(&root.join(name), SceneChange { start: Some("main.usda".to_owned()), ..change(&[("main.usda", Some(&text))]) })
    }

    fn give(&self, library: &(String, PathBuf)) -> Result<(), Failure> {
        Ok(self.host.set_library(library.0.clone(), library.1.to_string_lossy().into_owned())?)
    }

    fn files_in(&self, view: &str) -> Result<Files, Failure> {
        let page = self.host.page_in(view.to_owned()).ok_or("no such view")?;
        Ok(page.files.into_iter().filter_map(|file| Some((file.path, self.host.content(file.content)?))).collect())
    }

    fn files(&self) -> Result<Files, Failure> {
        self.files_in(&self.view)
    }

    fn wish_in(&self, view: &str, wish: PartsWish, with: SceneChange) -> Result<(), Failure> {
        match self.host.change_parts(view.to_owned(), wish.clone(), with)? {
            PartsAnswer::Asked { answer: SceneAnswer::Landed { .. } } => Ok(()),
            other => Err(format!("{wish:?} came to {other:?}").into()),
        }
    }

    fn wish(&self, wish: PartsWish) -> Result<(), Failure> {
        self.wish_in(&self.view, wish, change(&[]))
    }

    fn refused(&self, wish: PartsWish, why: PartsWhy) -> Result<String, Failure> {
        match self.host.change_parts(self.view.clone(), wish.clone(), change(&[]))? {
            PartsAnswer::Refused { refusal } if refusal.why == why => Ok(refusal.told),
            other => Err(format!("{wish:?} came to {other:?} and not to {why:?}").into()),
        }
    }

    fn change(&self, files: &[(&str, Option<&str>)]) -> Result<(), Failure> {
        landed(self.host.change(self.view.clone(), change(files))?)
    }

    fn undo(&self) -> Result<(), Failure> {
        landed(self.host.undo(self.view.clone(), None)?)
    }

    fn told(&self) -> Vec<String> {
        self.host.part_faults(None).into_iter().map(|fault| fault.told).collect()
    }

    /// What the screen says is wrong, once everything is built.
    fn troubles(&self) -> Result<Vec<String>, Failure> {
        self.host.open_surface(1);
        self.run();
        let drawing = self.host.draw(1);
        self.host.close_surface(1);
        self.run();
        check(drawing.settled, "the picture is finished")?;
        // A part that is not built takes nothing else off the screen, so an assembly says it beside its picture.
        let build = drawing.build.into_iter().flat_map(|build| build.warnings.into_iter().chain(build.degradations));
        Ok(drawing.troubles.into_iter().chain(build).collect())
    }

    fn run(&self) {
        while let Some(job) = self.host.next_job() {
            job.run();
            self.host.finish(job);
        }
    }
}

fn landed(answer: SceneAnswer) -> Result<(), Failure> {
    match answer {
        SceneAnswer::Landed { .. } => Ok(()),
        other => Err(format!("It came to {other:?}").into()),
    }
}

fn take(parts: &[&str]) -> PartsWish {
    PartsWish::Take { parts: parts.iter().map(|part| (*part).to_owned()).collect() }
}

fn drop_it(part: &str) -> PartsWish {
    PartsWish::Drop { part: part.to_owned() }
}

fn put_back(part: &str, saved: Vec<ProjectFile>) -> PartsWish {
    PartsWish::PutBack { part: part.to_owned(), saved }
}

fn lock(files: &Files) -> Result<Lock, Failure> {
    Ok(files.get(LOCK).map_or(Ok(Lock::default()), |bytes| Lock::read(bytes)).map_err(|name| format!("the lock file cannot be read at {name}"))?)
}

fn held(files: &Files) -> Result<Vec<String>, Failure> {
    Ok(lock(files)?.lines.into_iter().map(|line| line.name).collect())
}

fn pins(files: &Files) -> Result<BTreeMap<String, String>, Failure> {
    Ok(lock(files)?.lines.into_iter().map(|line| (line.name.clone(), format!("{:?}", line.added.map(|added| added.pin)))).collect())
}

fn adding(root: &Path, old: &(String, PathBuf), new: &(String, PathBuf)) -> Result<(), Failure> {
    let project = Project::start(root, "adding", &[])?;
    project.refused(take(&[PICO]), PartsWhy::NotThere)?;
    project.give(old)?;
    let (before, steps) = (project.files()?, project.host.steps(project.view.clone()).len());
    project.wish(take(&[PICO]))?;
    let files = project.files()?;
    check(held(&files)? == [CHIP, HEADER, PICO], "the Pico comes with its radio chip and its pins")?;
    check(project.told().is_empty(), "the lock file is closed and true")?;
    check(project.host.steps(project.view.clone()).len() == steps + 1, "it is one change")?;
    project.undo()?;
    check(project.files()? == before, "undo takes all of it back")?;
    landed(project.host.redo(project.view.clone(), None)?)?;
    check(project.files()? == files, "and redo brings it again")?;

    // The search knows the library, and which of it is here.
    let found = project.host.find_parts("pico".to_owned(), None, None, None);
    check(found.first().is_some_and(|found| found.part == PICO && found.is_held), "the search finds it")?;

    // An older pin of the chip stays until both are updated.
    project.give(new)?;
    check(project.host.part_updates().iter().any(|group| group.iter().any(|part| part == PICO)), "an update is offered")?;
    check(project.refused(take(&[CHIP]), PartsWhy::Open).or_else(|_| project.refused(take(&[CHIP]), PartsWhy::Moves)).is_ok(), "the chip alone cannot be updated")?;
    let group = project.host.part_updates().into_iter().find(|group| group[0] == CHIP).ok_or("the chip has an update")?;
    project.wish(PartsWish::Take { parts: group })?;
    check(pins(&project.files()?)? != pins(&files)? && project.told().is_empty(), "together they can")?;
    check(!project.host.part_updates().iter().any(|group| group.iter().any(|part| part == CHIP)), "and then there is no more to update")?;

    // What is used or needed stays, and what goes takes nothing else with it.
    project.refused(drop_it(CHIP), PartsWhy::Needed)?;
    project.wish_in(&project.view, take(&[]), change(&[("main.usda", Some(&assembly(&[WASHER, PICO])))]))?;
    check(held(&project.files()?)?.iter().any(|part| part == WASHER), "what a change places is added with it")?;
    println!("  {}", project.refused(drop_it(WASHER), PartsWhy::Used)?);
    project.wish_in(&project.view, drop_it(WASHER), change(&[("main.usda", Some(&assembly(&[PICO])))]))?;
    check(!project.files()?.keys().any(|path| path.contains(WASHER)), "the files go too")
}

fn keeping(root: &Path, old: &(String, PathBuf)) -> Result<(), Failure> {
    let (place, model) = (root.join("keeping"), format!("parts/{SPACER}/model.scad"));
    let first = Project::start(root, "keeping", &[SPACER])?;
    first.give(old)?;
    check(first.host.part_faults(None).iter().any(|fault| fault.wrong == PartsWrong::Missing && fault.by == ["One_0"]), "what is placed and not there is missing")?;
    first.wish(take(&[]))?;
    check(first.troubles()?.is_empty(), "the spacer is built")?;
    let whole = first.files()?;
    drop(first);

    // From here on there is no library and no network. The scene is opened again, so only its history is there.
    let project = Project::open(&place, SceneChange { start: Some("main.usda".to_owned()), ..plain(&whole) })?;
    check(project.files()? == whole, "it opens as it was left")?;
    let mut changed = whole[&model].clone();
    changed[1] ^= 1;
    project.change(&[(&model, Some(&String::from_utf8(changed)?))])?;
    let told = project.told();
    check(told == [format!("changed {SPACER}: model.scad")], &format!("one byte is found: {told:?}"))?;
    println!("  {}", told[0]);
    let troubles = project.troubles()?;
    check(troubles.iter().any(|trouble| trouble.contains("not as it was added")), &format!("and not built: {troubles:?}"))?;
    println!("  {}", troubles[0]);
    project.wish(put_back(SPACER, Vec::new()))?;
    check(project.files()? == whole && project.troubles()?.is_empty(), "put back from the scene's history")?;

    // A device that never had the part whole asks the saved versions, and one that has nothing says so.
    let mut spoiled = whole.clone();
    spoiled.insert(model.clone(), b"cube(1);\n".to_vec());
    let other = Project::open(&root.join("keeping-other"), SceneChange { start: Some("main.usda".to_owned()), ..plain(&spoiled) })?;
    println!("  {}", other.refused(put_back(SPACER, Vec::new()), PartsWhy::Lost)?);
    let device = Device::open(&root.join("keeping-saved"))?;
    device.write(&whole)?;
    device.save()?;
    device.write(&spoiled)?;
    device.save()?;
    other.wish(put_back(SPACER, device.versions.copies_of(SPACER.to_owned())?))?;
    check(other.files()? == whole, "put back from a saved version")?;

    // The project's own copy, with one instance made of it.
    let two = assembly(&[SPACER, SPACER]);
    project.change(&[("main.usda", Some(&two))])?;
    let prims = vec![PartsPrim { file: "main.usda".to_owned(), prim: "/World/One_1".to_owned() }];
    project.wish(PartsWish::MakeYours { part: SPACER.to_owned(), things: Vec::new(), prims })?;
    let files = project.files()?;
    let text = String::from_utf8(files["main.usda"].clone())?;
    check(text.contains("@./parts/rev0/spacer/part.usda@") && text.contains("@./parts/own/spacer/part.usda@"), "one is made of the copy")?;
    check(String::from_utf8_lossy(&files["parts/own/spacer/part.usda"]).contains("tau:part:origin = \"rev0/spacer@sha256:"), "the copy says what it was")?;
    check(held(&files)? == ["own/spacer", SPACER] && project.told().is_empty() && project.troubles()?.is_empty(), "both are held and built")?;
    // A thing of the scene goes over to the copy in the same way.
    let item = project.host.new_item();
    let says = |change| SceneItemChange { item: item.clone(), change };
    let placed = vec![says(SceneTrait::There { is: true }), says(SceneTrait::Model { path: Some(format!("parts/{SPACER}/part.usda")) })];
    project.undo()?;
    landed(project.host.change(project.view.clone(), SceneChange { items: placed, ..change(&[]) })?)?;
    project.wish(PartsWish::MakeYours { part: SPACER.to_owned(), things: vec![item.clone()], prims: Vec::new() })?;
    let shows = project.host.page().items.into_iter().find(|there| there.item == item).map(|there| there.model);
    check(shows.as_deref() == Some("parts/own/spacer/part.usda"), "a thing shows the copy")?;

    // The copy is the project's to change, and its line follows what its file needs.
    project.change(&[("parts/own/spacer/model.scad", Some("cube([4, 4, 9]);\n"))])?;
    check(project.told().is_empty() && project.troubles()?.is_empty(), "the copy may be changed")?;
    let needs = "#usda 1.0\n(\n    defaultPrim = \"Part\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\ndef Xform \"Part\"\n{\n    def Xform \"Inner\" (\n        references = @../../rev0/spacer/part.usda@\n    )\n    {\n    }\n}\n";
    let steps = project.host.steps(project.view.clone()).len();
    project.change(&[("parts/own/spacer/part.usda", Some(needs))])?;
    let needs = lock(&project.files()?)?.needs;
    check(needs.len() == 1 && needs[0].by == "own/spacer" && needs[0].name == SPACER, "its line is written again from its files")?;
    check(project.host.steps(project.view.clone()).len() == steps + 1, "in the same change")
}

fn plain(files: &Files) -> SceneChange {
    let files = files.iter().map(|(path, bytes)| ProjectFile { path: path.clone(), bytes: Some(bytes.clone()) });
    SceneChange { files: files.collect(), start: None, values: Vec::new(), items: Vec::new() }
}

fn guarding(root: &Path, old: &(String, PathBuf)) -> Result<(), Failure> {
    for (path, may) in [("parts/rev0/x/model.ts", false), ("a/../Parts/rev0/x.ts", false), ("parts/own/x/model.ts", true), ("parts.ts", true)] {
        check(model_path(path.to_owned()).is_some() == may, path)?;
    }
    #[cfg(unix)]
    {
        let folder = root.join("links");
        std::fs::create_dir_all(folder.join("parts/rev0/x"))?;
        std::os::unix::fs::symlink(folder.join("parts/rev0"), folder.join("way"))?;
        let there = |path: &str| model_path_in(path.to_owned(), folder.to_string_lossy().into_owned());
        check(there("way/x/model.ts").is_none() && there("other/model.ts").is_some(), "nothing is written through a link")?;
    }

    let project = Project::start(root, "guarding", &[SPACER])?;
    project.give(old)?;
    let agent = project.host.admit("Assistant".to_owned())?;
    project.host.grant(agent.clone(), SceneRight::Write, None)?;
    let agent = SceneAgent { agent, request: project.host.new_request() };
    let mut cameras = 10;
    let mut propose = |change: SceneChange, read| -> Result<SceneAnswer, Failure> {
        let version = project.host.page().version;
        cameras += 2;
        check(project.host.open_camera(cameras, version.clone(), change.clone()), "it can be tried")?;
        check(project.host.open_camera(cameras + 1, version.clone(), self::change(&[])), "and what is there")?;
        project.run();
        let tested = SceneTest { after: Some(cameras), before: Some(cameras + 1) };
        let answer = project.host.propose(Some(agent.clone()), project.view.clone(), version, read, change, tested)?;
        project.host.close_camera(cameras);
        project.host.close_camera(cameras + 1);
        Ok(answer)
    };
    let version = project.host.page().version;
    let Some(PartsPlanned::Change { change: adds, read }) = project.host.parts_change_at(version, take(&[]), change(&[])) else {
        return Err("nothing is planned".into());
    };
    landed(propose(adds, read)?)?;
    check(project.told().is_empty() && project.troubles()?.is_empty(), "an assistant adds a part")?;
    let by_hand = change(&[(&format!("parts/{SPACER}/model.scad"), Some("$fn = 8;\ncylinder(d = 8, h = 5);\n"))]);
    let answer = propose(by_hand, Vec::new())?;
    check(matches!(answer, SceneAnswer::Refused | SceneAnswer::Worse { .. }), &format!("and cannot write in it: {answer:?}"))?;
    let unused = change(&[(&format!("parts/{WASHER}/model.scad"), Some("cube(3);\n"))]);
    check(propose(unused, Vec::new())? == SceneAnswer::Refused, "nor beside it")
}

/// Starts an idea from the project as it is.
fn idea(project: &Project, name: &str) -> Result<String, Failure> {
    match project.host.fork(None, project.view.clone(), name.to_owned(), None)? {
        SceneAnswer::Started { view } => Ok(view),
        other => Err(format!("An idea came to {other:?}").into()),
    }
}

fn ideas(root: &Path, old: &(String, PathBuf), new: &(String, PathBuf)) -> Result<(), Failure> {
    let project = Project::start(root, "ideas", &[PICO])?;
    project.give(old)?;
    project.wish(take(&[WASHER, SCREW]))?;

    // Each side updates another part.
    let first = idea(&project, "Another screw")?;
    project.give(new)?;
    project.wish_in(&first, take(&[SCREW]), change(&[]))?;
    let of_idea = pins(&project.files_in(&first)?)?;
    project.wish(take(&[WASHER]))?;
    let of_project = pins(&project.files()?)?;
    check(project.host.part_questions(first.clone()).is_empty(), "nothing is asked")?;
    landed(project.host.adopt(None, first, false)?)?;
    let both = pins(&project.files()?)?;
    check(both[SCREW] == of_idea[SCREW] && both[WASHER] == of_project[WASHER] && project.told().is_empty(), "both updates are there")?;

    // One drops the washer and the other places it.
    let second = idea(&project, "With a washer")?;
    let item = project.host.new_item();
    let of_item = |change| SceneItemChange { item: item.clone(), change };
    let placed = vec![of_item(SceneTrait::There { is: true }), of_item(SceneTrait::Model { path: Some(format!("parts/{WASHER}/part.usda")) })];
    landed(project.host.change(second.clone(), SceneChange { items: placed, ..change(&[]) })?)?;
    project.wish(drop_it(WASHER))?;
    landed(project.host.adopt(None, second, false)?)?;
    check(held(&project.files()?)?.iter().any(|part| part == WASHER) && project.told().is_empty(), "the washer is kept")?;

    // Both change one group: the project updates it, and the idea holds an own state of it.
    let third_library = library(root, 3)?;
    let third = idea(&project, "Another chip")?;
    let group = |view: &str| -> Result<(), Failure> { project.wish_in(view, take(&[CHIP, PICO]), change(&[])) };
    group(&third)?;
    project.give(&third_library)?;
    group(&project.view)?;
    let before = project.files()?;
    let questions = project.host.part_questions(third.clone());
    check(questions.len() == 1 && questions[0].parts.iter().any(|part| part == PICO), &format!("one question for the group: {questions:?}"))?;
    check(matches!(project.host.adopt(None, third.clone(), false)?, SceneAnswer::Conflict { .. }), "the idea waits for the answer")?;
    check(project.files()? == before, "and nothing has changed")?;
    let wanted = pins(&project.files_in(&third)?)?;
    let choices = vec![PartsChoice { part: PICO.to_owned(), is_mine: false }];
    landed(project.host.adopt_with(third, false, choices)?)?;
    let now = pins(&project.files()?)?;
    check(now[PICO] == wanted[PICO] && now[CHIP] == wanted[CHIP] && project.told().is_empty(), "the answer is taken for all of it")?;
    project.undo()?;
    check(project.files()? == before, "and it is one step of undo")
}

fn git(repository: &Path, arguments: &[&str], input: &[u8]) -> Result<Vec<u8>, Failure> {
    let mut child = Command::new("git").current_dir(repository).args(arguments).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    child.stdin.take().ok_or("no input")?.write_all(input)?;
    let out = child.wait_with_output()?;
    if out.status.success() { Ok(out.stdout) } else { Err(format!("git {arguments:?} failed").into()) }
}

/// A clone of a project, which saves to and brings in from a stock Git repository.
struct Device {
    folder: PathBuf,
    author: VersionAuthor,
    versions: Versions,
}

impl Device {
    fn open(folder: &Path) -> Result<Self, Failure> {
        std::fs::create_dir_all(folder)?;
        let author = VersionAuthor { name: "Device".to_owned(), mail: "a@example.com".to_owned(), zone: 0 };
        Ok(Self { folder: folder.to_owned(), author, versions: Versions::open(&folder.to_string_lossy())? })
    }

    /// Makes the files of the project these.
    fn write(&self, files: &Files) -> Result<(), Failure> {
        for path in self.files()?.keys().filter(|path| !files.contains_key(*path)) {
            std::fs::remove_file(self.folder.join(path))?;
        }
        for (path, bytes) in files {
            let place = self.folder.join(path);
            std::fs::create_dir_all(place.parent().ok_or("no folder")?)?;
            std::fs::write(place, bytes)?;
        }
        Ok(())
    }

    fn files(&self) -> Result<Files, Failure> {
        let (mut files, mut folders) = (Files::new(), vec![self.folder.clone()]);
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder)?.flatten().filter(|entry| entry.file_name() != ".git") {
                if entry.path().is_dir() {
                    folders.push(entry.path());
                } else {
                    let path = entry.path().strip_prefix(&self.folder)?.to_string_lossy().into_owned();
                    files.insert(path, std::fs::read(entry.path())?);
                }
            }
        }
        Ok(files)
    }

    fn save(&self) -> Result<(), Failure> {
        let prepared = self.versions.prepare(&self.author, 1, None)?.ok_or("nothing to save")?;
        self.versions.finish(&prepared.content)?;
        Ok(())
    }

    fn send(&self, cloud: &Path) -> Result<(), Failure> {
        let Some(sending) = self.versions.send()? else { return Ok(()) };
        git(cloud, &["receive-pack", "--stateless-rpc", "."], &sending.body)?;
        Ok(self.versions.sent(&sending.version)?)
    }

    /// Brings in what the cloud has. Returns the parts that it asks about.
    fn bring(&self, cloud: &Path) -> Result<Vec<Option<String>>, Failure> {
        let newest = read_newest(&git(cloud, &["upload-pack", "--stateless-rpc", "--advertise-refs", "."], &[])?)?.ok_or("the cloud is empty")?;
        if !self.versions.has(&newest)? {
            let answer = git(cloud, &["upload-pack", "--stateless-rpc", "."], &self.versions.ask(&newest)?)?;
            self.versions.take_in(&newest, &answer)?;
        }
        let asked = match self.versions.meet(false, &self.author, 2)? {
            Meeting::Nothing => return Ok(Vec::new()),
            Meeting::Take => {
                self.versions.note(None)?;
                Vec::new()
            }
            Meeting::Merge { content, clashes } => {
                self.versions.note(Some(content))?;
                check(clashes.iter().all(|clash| clash.path == LOCK), &format!("only parts are asked about: {clashes:?}"))?;
                clashes.into_iter().map(|clash| clash.value).collect()
            }
        };
        self.versions.land()?;
        Ok(asked)
    }
}

/// The files of a project after a wish, worked out by a scene of its own.
fn after(root: &Path, name: &str, files: &Files, library: &(String, PathBuf), wish: PartsWish, with: SceneChange) -> Result<Files, Failure> {
    let project = Project::open(&root.join(name), SceneChange { start: Some("main.usda".to_owned()), ..plain(files) })?;
    project.give(library)?;
    project.wish_in(&project.view, wish, with)?;
    project.files()
}

fn devices(root: &Path, old: &(String, PathBuf), new: &(String, PathBuf)) -> Result<(), Failure> {
    let cloud = root.join("cloud");
    std::fs::create_dir_all(&cloud)?;
    git(&cloud, &["init", "--quiet", "--bare", "--initial-branch=main", "."], &[])?;
    let begin = Files::from([("main.usda".to_owned(), assembly(&[PICO]).into_bytes())]);
    let begin = after(root, "device-0", &begin, old, take(&[WASHER, SCREW]), change(&[]))?;
    let (one, two) = (Device::open(&root.join("one"))?, Device::open(&root.join("two"))?);
    one.write(&begin)?;
    one.save()?;
    one.send(&cloud)?;
    two.bring(&cloud)?;
    check(two.files()? == begin, "both have the same")?;
    let faults = |device: &Device, name: &str| -> Result<Vec<String>, Failure> {
        let plain = SceneChange { start: Some("main.usda".to_owned()), ..plain(&device.files()?) };
        Ok(Project::open(&root.join(name), plain)?.told())
    };

    // Each updates another part.
    one.write(&after(root, "device-1", &one.files()?, new, take(&[WASHER]), change(&[]))?)?;
    two.write(&after(root, "device-2", &two.files()?, new, take(&[SCREW]), change(&[]))?)?;
    let (first, second) = (pins(&one.files()?)?, pins(&two.files()?)?);
    one.save()?;
    one.send(&cloud)?;
    two.save()?;
    check(two.bring(&cloud)?.is_empty() && two.versions.question()?.is_none(), "two updates meet without a question")?;
    let both = pins(&two.files()?)?;
    check(both[WASHER] == first[WASHER] && both[SCREW] == second[SCREW] && faults(&two, "device-3")?.is_empty(), "and both are there")?;
    two.send(&cloud)?;
    one.bring(&cloud)?;

    // One drops the washer, the other places it.
    one.write(&after(root, "device-4", &one.files()?, new, drop_it(WASHER), change(&[]))?)?;
    one.save()?;
    one.send(&cloud)?;
    two.write(&after(root, "device-5", &two.files()?, new, take(&[SPACER]), change(&[("more.usda", Some(&assembly(&[WASHER])))]))?)?;
    two.save()?;
    check(two.bring(&cloud)?.is_empty() && held(&two.files()?)?.iter().any(|part| part == WASHER), "the washer is kept")?;
    check(faults(&two, "device-6")?.is_empty(), "with its files")?;
    two.send(&cloud)?;
    one.bring(&cloud)?;

    // Both change one group.
    let third = library(root, 4)?;
    one.write(&after(root, "device-7", &one.files()?, new, take(&[CHIP, PICO]), change(&[]))?)?;
    two.write(&after(root, "device-8", &two.files()?, &third, take(&[CHIP, PICO]), change(&[]))?)?;
    let (cloud_pins, own_pins) = (pins(&one.files()?)?, pins(&two.files()?)?);
    one.save()?;
    one.send(&cloud)?;
    two.save()?;
    let asked = two.bring(&cloud)?;
    check(asked.len() == 1, &format!("one question: {asked:?}"))?;
    check(pins(&two.files()?)?[PICO] == cloud_pins[PICO] && faults(&two, "device-9")?.is_empty(), "until it is answered the cloud's is there, whole")?;
    two.send(&cloud)?;
    one.bring(&cloud)?;
    // The other device finds the same question, and answers it with the other side.
    let question = one.versions.question()?.ok_or("the question is not found")?;
    check(question.parts.len() == 1 && question.parts[0].parts.iter().any(|part| part == PICO), "it says which parts it is about")?;
    let mut files = one.files()?;
    for file in question.files {
        match file.bytes {
            Some(bytes) => drop(files.insert(file.path, bytes)),
            None => drop(files.remove(&file.path)),
        }
    }
    one.write(&files)?;
    let prepared = one.versions.prepare(&one.author, 3, Some(question.version))?.ok_or("an answer is a version")?;
    one.versions.finish(&prepared.content)?;
    let now = pins(&one.files()?)?;
    check(now[PICO] == own_pins[PICO] && now[CHIP] == own_pins[CHIP] && faults(&one, "device-10")?.is_empty(), "the other side is taken whole")?;
    check(one.versions.question()?.is_none(), "and it is asked once")
}

fn main() -> Result<(), Failure> {
    let root = PathBuf::from(std::env::args().nth(1).ok_or("name an empty folder")?);
    std::fs::create_dir_all(&root)?;
    let (old, new) = (library(&root, 1)?, library(&root, 2)?);
    let checks: [(&str, &dyn Fn() -> Result<(), Failure>); 5] = [
        ("Adding, updating and dropping", &|| adding(&root, &old, &new)),
        ("Checking, putting back and making it one's own", &|| keeping(&root, &old)),
        ("Who may write", &|| guarding(&root, &old)),
        ("An idea is taken in", &|| ideas(&root, &old, &new)),
        ("Two devices meet", &|| devices(&root, &old, &new)),
    ];
    let mut failed = false;
    for (name, check) in checks {
        println!("{name}");
        if let Err(error) = check() {
            failed = true;
            println!("  FAILED. {error}");
        }
    }
    if failed { Err("Not all of it holds".into()) } else { Ok(println!("All of it holds")) }
}
