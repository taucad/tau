//! Looks through the catalogue as a person does: finds parts by their words and sizes, sets one, adds it to a project, and reads
//! what the app says of a part that is refused, of one that can be updated, and of one that two lines of work changed. It needs no
//! kernel. What is printed is what is read on the screen.
//!
//! `cargo run --example warehouse_page -- <empty folder>`

use std::error::Error;
use std::path::Path;
use std::time::Instant;

use rev_zero_core::warehouse::page::{PartsPage, PartsSheet, PartsTile, parts_place};
use rev_zero_core::warehouse::pin::{pin_of, read_folder};
use rev_zero_core::warehouse::store::{Files, PartUse, PartsQuestion, PartsWish, index_of};
use rev_zero_core::{
    ParameterControl, PartRemedy, PartsPlanned, ProjectFile, SceneAnswer, SceneChange, SceneHost, SceneItemChange, SceneTest, SceneTrait, SceneValue,
};

type Failure = Box<dyn Error>;

const SCREW: &str = "rev0/iso-4762";
const WASHER: &str = "rev0/iso-7089";

fn check(holds: bool, what: &str) -> Result<(), Failure> {
    if holds { Ok(()) } else { Err(format!("Not so: {what}").into()) }
}

/// Whether a person may read this: no file, no name of a value, no word of code.
fn is_plain(text: &str) -> bool {
    let is_code = |word: &str| {
        let word = word.trim_matches(|sign: char| !sign.is_alphanumeric() && sign != '_');
        word.contains('_') || word.contains("::") || [".usda", ".ts", ".json", ".scad", "tau:", "@"].iter().any(|mark| word.contains(mark))
    };
    !text.is_empty() && !text.starts_with("https://") && !text.split_whitespace().any(is_code)
}

fn read(sheet: &PartsSheet) -> Vec<String> {
    let mut texts = vec![sheet.title.clone()];
    texts.extend(sheet.designation.clone().into_iter().chain(sheet.refused.clone()).chain(Some(sheet.summary.clone()).filter(|text| !text.is_empty())));
    for control in &sheet.controls {
        texts.push(control.title.clone().unwrap_or_default());
        texts.extend(control.summary.clone());
        if let ParameterControl::Choice { options } = &control.control {
            texts.extend(options.iter().map(|option| option.label.clone()));
        }
    }
    texts.extend(sheet.facts.iter().flat_map(|fact| [fact.title.clone(), fact.value.clone()]));
    texts
}

fn nothing() -> SceneChange {
    SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() }
}

struct Project {
    host: SceneHost,
    view: String,
    cameras: std::cell::Cell<u32>,
}

impl Project {
    fn run(&self) {
        while let Some(job) = self.host.next_job() {
            job.run();
            self.host.finish(job);
        }
    }

    fn test(&self, change: &SceneChange) -> Result<SceneTest, Failure> {
        let version = self.host.page_in(self.view.clone()).ok_or("no view")?.version;
        let open = |laid: SceneChange| -> Result<u32, Failure> {
            self.cameras.set(self.cameras.get() + 1);
            check(self.host.open_camera(self.cameras.get(), version.clone(), laid), "the change can be tried")?;
            self.run();
            Ok(self.cameras.get())
        };
        Ok(SceneTest { after: Some(open(change.clone())?), before: Some(open(nothing())?) })
    }

    /// As the app does it: worked out, tried, and only then landed.
    fn take(&self, parts: &[&str], with: SceneChange) -> Result<(), Failure> {
        let version = self.host.page_in(self.view.clone()).ok_or("no view")?.version;
        let wish = PartsWish::Take { parts: parts.iter().map(|part| (*part).to_owned()).collect() };
        let (change, read) = match self.host.parts_change_at(version.clone(), wish, with).ok_or("nothing was planned")? {
            PartsPlanned::Change { change, read } => (change, read),
            PartsPlanned::Refused { refusal } => return Err(self.host.part_refusal_said(refusal).into()),
        };
        let tested = self.test(&change)?;
        if let Some(words) = self.host.part_change_breaks(self.view.clone(), change.clone(), tested) {
            return Err(words.into());
        }
        self.land(self.host.propose(None, self.view.clone(), version, read, change, tested)?)
    }

    fn land(&self, answer: SceneAnswer) -> Result<(), Failure> {
        self.run();
        self.host.draw(0);
        match answer {
            SceneAnswer::Landed { .. } => Ok(()),
            other => Err(format!("It came to {other:?}").into()),
        }
    }

    fn placed(&self, name: &str, part: &str, values: &[(&str, &str)]) -> (String, SceneChange) {
        let item = self.host.new_item();
        let value = |(name, literal): &(&str, &str)| SceneTrait::Value { value: SceneValue { name: (*name).to_owned(), literal: Some((*literal).to_owned()) } };
        let named = [SceneTrait::There { is: true }, SceneTrait::Model { path: Some(parts_place(part.to_owned())) }, SceneTrait::Name { name: Some(name.to_owned()) }];
        let items = named.into_iter().chain(values.iter().map(value)).map(|change| SceneItemChange { item: item.clone(), change }).collect();
        (item, SceneChange { items, ..nothing() })
    }
}

fn main() -> Result<(), Failure> {
    let root = std::env::args().nth(1).ok_or("name an empty folder")?;
    let parts = Path::new(env!("CARGO_MANIFEST_DIR")).join("../content/parts");
    // The library as it is, with a block in OpenSCAD in the place of each model, because a device that reads none builds none.
    let copies = Path::new(&root).join("library");
    let mut shelf = Files::new();
    for entry in std::fs::read_dir(&parts)?.flatten().filter(|entry| entry.path().is_dir()) {
        let part = entry.file_name().to_string_lossy().into_owned();
        std::fs::create_dir_all(copies.join(&part))?;
        for file in read_folder(&entry.path())?.files {
            let (name, bytes) = match file.name.as_str() {
                "model.ts" => ("model.scad", b"cube([4, 4, 2]);\n".to_vec()),
                name => (name, std::fs::read_to_string(entry.path().join(name))?.replace("@./model.ts@", "@./model.scad@").into_bytes()),
            };
            std::fs::write(copies.join(&part).join(name), &bytes)?;
            shelf.insert(format!("rev0/{part}/{name}"), bytes);
        }
    }
    let (index, wrong) = index_of("rev0", 1, shelf);
    check(wrong.is_empty(), &wrong.join(", "))?;
    let folder = copies.to_string_lossy().into_owned();
    let began = Instant::now();
    let page = PartsPage::open(index.text(), std::fs::read_to_string(parts.join("categories.json"))?, folder.clone())?;
    println!("Opened in {} ms", began.elapsed().as_millis());

    let mut all: Vec<PartsTile> = Vec::new();
    for kind in page.kinds() {
        check(is_plain(&kind.title), &kind.title)?;
        println!("{}", kind.title);
        for variety in kind.varieties {
            check(is_plain(&variety.title), &variety.title)?;
            println!("  {}: {}", variety.title, variety.parts.iter().map(|part| part.title.as_str()).collect::<Vec<_>>().join(", "));
            all.extend(variety.parts);
        }
    }
    let began = Instant::now();
    let mut odd = Vec::new();
    for tile in &all {
        let sheet = page.sheet(tile.part.clone(), Vec::new()).ok_or_else(|| format!("{} cannot be read", tile.part))?;
        odd.extend(read(&sheet).into_iter().chain([tile.title.clone(), tile.detail.clone()]).filter(|text| !is_plain(text)).map(|text| format!("{}: {text:?}", tile.part)));
    }
    println!("{} parts, their sheets read in {} ms", all.len(), began.elapsed().as_millis());
    check(odd.is_empty(), &format!("a person can read every word of them:\n{}", odd.join("\n")))?;

    for words in ["M3 screw 12", "M3x12", "m3 x 12 screw", "M3 washer", "608 bearing", "nema 17", "pi pico", "2020 profile", "O-ring", "M4 nut", "screw", "40x40 fan", "8 mm shaft 100", "6mm rod 200"] {
        let began = Instant::now();
        let found = page.find(words.to_owned());
        println!("“{words}” in {} ms: {}", began.elapsed().as_millis(), found.iter().take(3).map(|tile| format!("{} ({})", tile.title, tile.detail)).collect::<Vec<_>>().join("; "));
        check(!found.is_empty(), "something is found")?;
    }
    let screw = page.find("M3 screw 12".to_owned()).into_iter().find(|tile| tile.part == SCREW).ok_or("the socket head screw is not among them")?;
    let has = |values: &[rev_zero_core::ParameterOverride], name: &str, literal: &str| values.iter().any(|value| value.name == name && value.literal == literal);
    check(screw.part == SCREW && has(&screw.values, "thread", "\"M3\"") && has(&screw.values, "length", "12"), &format!("the words choose the screw and its size: {screw:?}"))?;

    let sheet = page.choose(SCREW.to_owned(), screw.values.clone(), "length".to_owned(), "13".to_owned()).ok_or("no sheet")?;
    println!("13 mm: {}", sheet.refused.clone().unwrap_or_default());
    check(sheet.refused.as_deref().is_some_and(is_plain) && has(&sheet.values, "length", "12"), "a length that nobody makes is refused, and the one before stays")?;
    let sheet = page.choose(SCREW.to_owned(), screw.values.clone(), "thread".to_owned(), "\"M8\"".to_owned()).ok_or("no sheet")?;
    println!("M8: {}", sheet.designation.clone().unwrap_or_default());
    check(sheet.refused.is_none() && has(&sheet.values, "thread", "\"M8\""), "another thread is taken")?;

    // A project with a block, a screw that nobody makes, and a washer from before the library was last changed.
    std::fs::create_dir_all(&root)?;
    let block = ProjectFile { path: "block.scad".to_owned(), bytes: Some(b"cube([20, 20, 8]);".to_vec()) };
    let plain = SceneChange { files: vec![block], start: Some("block.scad".to_owned()), ..nothing() };
    let host = SceneHost::open(root.clone(), None, 64 << 20, "page".to_owned(), root.clone().into_bytes(), plain)?;
    let project = Project { view: host.page().view, host, cameras: std::cell::Cell::new(10) };
    let began = Instant::now();
    project.host.set_library(index.text(), folder)?;
    println!("A project has the library in {} ms", began.elapsed().as_millis());
    project.host.open_surface(0);
    project.run();
    project.host.draw(0);
    check(project.host.part_troubles(0).is_empty() && project.host.part_offers().is_empty(), "nothing is wrong with a project without parts")?;

    let (_, mut washer) = project.placed("Washer", WASHER, &[("thread", "\"M3\"")]);
    let older = Path::new(&root).join("older");
    std::fs::create_dir_all(&older)?;
    for file in read_folder(&copies.join("iso-7089"))?.files {
        let text = std::fs::read_to_string(copies.join("iso-7089").join(&file.name))?;
        std::fs::write(older.join(&file.name), text.replacen("Flat washer", "Washer", 1))?;
    }
    let listed = read_folder(&older)?.files;
    let hex = |hash: [u8; 32]| hash.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    let names: Vec<String> = listed.iter().map(|file| format!("\"{}\": \"{}\"", file.name, hex(file.hash.0))).collect();
    let lock = format!("{{\"schema\": 1, \"libraries\": {{}}, \"parts\": {{\"{WASHER}\": {{\"pin\": \"sha256:{}\", \"at\": 0, \"files\": {{{}}}, \"needs\": {{}}}}}}}}\n", hex(pin_of(&listed, &[]).0.0), names.join(", "));
    for file in &listed {
        washer.files.push(ProjectFile { path: format!("parts/{WASHER}/{}", file.name), bytes: Some(std::fs::read(older.join(&file.name))?) });
    }
    washer.files.push(ProjectFile { path: "parts/lock.json".to_owned(), bytes: Some(lock.into_bytes()) });
    let answer = project.host.change(project.view.clone(), washer)?;
    project.land(answer)?;
    println!("Troubles with an older washer: {:?}", project.host.part_troubles(0));
    let offers = project.host.part_offers();
    println!("Offered: {offers:?}");
    check(offers.len() == 1 && offers[0].parts == [WASHER] && is_plain(&offers[0].title), "the washer can be updated")?;

    let (bad, change) = project.placed("Screw", SCREW, &[("thread", "\"M3\""), ("length", "13")]);
    project.take(&[SCREW], change)?;
    check(project.host.part_offers().len() == 1, "the washer stays as it was when the screw comes")?;
    let troubles = project.host.part_troubles(0);
    for trouble in &troubles {
        println!("{}: {:?} {:?} of {:?}, and it is {bad:?}", trouble.name, trouble.words, trouble.remedies, trouble.things);
    }
    check(troubles.len() == 1 && troubles[0].things == [bad.clone()] && troubles[0].words.iter().all(|words| is_plain(words)), "the screw says what is wrong with it")?;
    check(troubles[0].remedies == [PartRemedy::Set, PartRemedy::TakeAway], "and what can be done")?;

    project.take(&[WASHER], nothing())?;
    check(project.host.part_offers().is_empty(), "the update is taken")?;
    let answer = project.host.undo(project.view.clone(), None)?;
    project.land(answer)?;
    check(project.host.part_offers().len() == 1, "and taken back")?;

    // Somebody writes in the copy of the screw outside the app.
    let mut spoilt = nothing();
    spoilt.files.push(ProjectFile { path: format!("parts/{SCREW}/model.scad"), bytes: Some(b"// Nothing\n".to_vec()) });
    let answer = project.host.change(project.view.clone(), spoilt)?;
    println!("A copy that is written by hand: {answer:?}");
    project.run();
    project.host.draw(0);
    for trouble in project.host.part_troubles(0) {
        println!("{}: {:?} {:?} of {:?}, and it is {bad:?}", trouble.name, trouble.words, trouble.remedies, trouble.things);
        check(trouble.words.iter().all(|words| is_plain(words)), "it is said in plain words")?;
    }

    let by = |by: &str| PartUse { part: WASHER.to_owned(), by: by.to_owned() };
    let question = PartsQuestion { parts: vec![WASHER.to_owned(), SCREW.to_owned()], without_mine: vec![by("Lid_screw"), by("main.usda")], without_theirs: Vec::new() };
    for asked in project.host.part_questions_asked(vec![question]) {
        println!("{}: {}", asked.title, asked.mine.clone().unwrap_or_default());
        check(is_plain(&asked.title) && asked.mine.as_deref().is_some_and(is_plain) && asked.theirs.is_none(), "the question is in plain words")?;
    }
    println!("All of it holds.");
    Ok(())
}
