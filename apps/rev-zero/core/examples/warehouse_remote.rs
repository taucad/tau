//! Adds a part of one project to another, with the bolt that it needs: from the other project on this device, from a link to GitHub and
//! from a link to Tau, as the app does it. A stock Git stands in for both servers. It needs no kernel but OpenSCAD's and no network.
//!
//! `cargo run --release --example warehouse_remote -- <empty folder>`

use std::collections::BTreeMap;
use std::error::Error;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use rev_zero_core::warehouse::page::{PartsClash, PartsGoods, PartsLead, own_parts_said, parts_lead, parts_projects_said};
use rev_zero_core::warehouse::remote::{PartsSource, PartsTheirs, parts_folder};
use rev_zero_core::warehouse::store::{Files, LOCK, Lock, PartsPrim, PartsRefusal, PartsRemedy, PartsWhy, PartsWish, index_of};
use rev_zero_core::{
    PartGoods, PartTap, PartsAnswer, PartsPlanned, ProjectFile, SceneAnswer, SceneChange, SceneHost, SceneItemChange, SceneTrait, VersionAuthor, VersionHost, VersionLink, Versions, read_version_link,
    version_link_path,
};

type Failure = Box<dyn Error>;
type AppLibrary = (String, PathBuf);

const BOLT: &str = "rev0/bolt";
const BOARD: &str = "rev0/board";

/// Fails with these words, so that a check that fails says which.
fn check(holds: bool, what: &str) -> Result<(), Failure> {
    if holds { Ok(()) } else { Err(format!("Not so: {what}").into()) }
}

/// A part with these parts in it, and a model of its own.
fn part(name: &str, made: &str, parts: &[&str], model: &str) -> [(&'static str, Vec<u8>); 2] {
    let mut inside = String::new();
    for (at, part) in parts.iter().enumerate() {
        inside += &format!("\n    def Xform \"Inner_{at}\" (\n        references = @{part}/part.usda@\n    )\n    {{\n    }}\n");
    }
    let sheet = format!(
        "#usda 1.0\n(\n    defaultPrim = \"Part\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\ndef Xform \"Part\" (\n    kind = \"component\"\n    prepend \
         apiSchemas = [\"PhysicsMassAPI\"]\n)\n{{\n    custom string tau:part:name = \"{name}\"\n    custom string tau:part:summary = \"{name} of an \
         example.\"\n    custom token tau:part:category = \"fasteners/spacers\"\n    custom token tau:part:made = \"{made}\"\n    float physics:mass = \
         0.01\n\n    def Xform \"Body\" (\n        payload = @./model.scad@\n    )\n    {{\n    }}\n{inside}}}\n"
    );
    [("part.usda", sheet.into_bytes()), ("model.scad", model.as_bytes().to_vec())]
}

fn put(files: &mut Files, place: &str, part: [(&'static str, Vec<u8>); 2]) {
    files.extend(part.map(|(file, bytes)| (format!("{place}/{file}"), bytes)));
}

/// The app's library in one of its states: a bolt, and a board that needs it.
fn app_library(root: &Path, number: u32) -> Result<AppLibrary, Failure> {
    let mut files = Files::new();
    put(&mut files, BOLT, part("Bolt", "bought", &[], &format!("cylinder(d = 3, h = {});\n", 10 + number)));
    put(&mut files, BOARD, part("Board", "bought", &["../bolt"], "cube([20, 10, 1]);\n"));
    let folder = root.join(format!("library-{number}"));
    for (path, bytes) in &files {
        write(&folder.join(path.strip_prefix("rev0/").ok_or("not of the library")?), bytes)?;
    }
    let (index, wrong) = index_of("rev0", u64::from(number), files);
    check(wrong.is_empty(), &format!("the library is sound: {wrong:?}"))?;
    Ok((index.text(), folder))
}

fn write(place: &Path, bytes: &[u8]) -> Result<(), Failure> {
    std::fs::create_dir_all(place.parent().ok_or("no folder")?)?;
    Ok(std::fs::write(place, bytes)?)
}

/// The project that has parts of its own: a bracket made of a plate and a bolt, and two that nobody asks for.
fn own_parts(plate: u32) -> Files {
    let mut files = Files::from([("shared.scad".to_owned(), b"module shared() cube(1);\n".to_vec())]);
    put(&mut files, "parts/own/bracket", part("Bracket", "3d-printing", &["../plate", "../../rev0/bolt"], "cube([10, 4, 4]);\n"));
    put(&mut files, "parts/own/plate", part("Plate", "3d-printing", &[], &format!("cube([30, 30, {plate}]);\n")));
    put(&mut files, "parts/own/lonely", part("Lonely", "3d-printing", &[], "sphere(7);\n"));
    put(&mut files, "parts/own/stray", part("Stray", "3d-printing", &[], "use <../../../shared.scad>\nshared();\n"));
    files.insert("main.usda".to_owned(), assembly(&["parts/own/bracket"]).into_bytes());
    files
}

fn assembly(parts: &[&str]) -> String {
    let mut text = "#usda 1.0\n(\n    defaultPrim = \"World\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\ndef Xform \"World\"\n{\n".to_owned();
    for (at, part) in parts.iter().enumerate() {
        text += &format!("    def Xform \"One_{at}\" (\n        references = @./{part}/part.usda@\n    )\n    {{\n    }}\n");
    }
    text + "}\n"
}

fn change(files: &[(&str, &str)]) -> SceneChange {
    let files = files.iter().map(|(path, text)| ProjectFile { path: (*path).to_owned(), bytes: Some(text.as_bytes().to_vec()) });
    SceneChange { files: files.collect(), start: None, values: Vec::new(), items: Vec::new() }
}

fn names(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|part| (*part).to_owned()).collect()
}

/// A project as the app has it open.
struct Project {
    host: SceneHost,
    view: String,
}

impl Project {
    fn open(folder: &Path, files: &Files) -> Result<Self, Failure> {
        std::fs::create_dir_all(folder)?;
        let seed = format!("{}{}", folder.display(), std::process::id()).into_bytes();
        let files = files.iter().map(|(path, bytes)| ProjectFile { path: path.clone(), bytes: Some(bytes.clone()) }).collect();
        let plain = SceneChange { files, start: Some("main.usda".to_owned()), values: Vec::new(), items: Vec::new() };
        let host = SceneHost::open(folder.to_string_lossy().into_owned(), None, 256 << 20, "remote".to_owned(), seed, plain)?;
        let view = host.page().view;
        Ok(Self { host, view })
    }

    /// One with these parts placed, and those of the app's library held.
    fn with(folder: &Path, library: Option<&AppLibrary>, parts: &[&str]) -> Result<Self, Failure> {
        let project = Self::open(folder, &Files::from([("main.usda".to_owned(), assembly(parts).into_bytes())]))?;
        if let Some(library) = library {
            project.give(library)?;
            project.wish(PartsWish::Take { parts: Vec::new() })?;
        }
        Ok(project)
    }

    fn give(&self, library: &AppLibrary) -> Result<(), Failure> {
        Ok(self.host.set_library(library.0.clone(), library.1.to_string_lossy().into_owned())?)
    }

    fn wish(&self, wish: PartsWish) -> Result<(), Failure> {
        landed(self.host.change_parts(self.view.clone(), wish, change(&[]))?)
    }

    fn files(&self) -> Result<Files, Failure> {
        let page = self.host.page_in(self.view.clone()).ok_or("no such view")?;
        Ok(page.files.into_iter().filter_map(|file| Some((file.path, self.host.content(file.content)?))).collect())
    }

    fn lock(&self) -> Result<Lock, Failure> {
        Ok(self.files()?.get(LOCK).map_or(Ok(Lock::default()), |bytes| Lock::read(bytes))?)
    }

    fn pins(&self) -> Result<BTreeMap<String, String>, Failure> {
        Ok(self.lock()?.lines.into_iter().map(|line| (line.name.clone(), format!("{:?}", line.added.map(|added| added.pin)))).collect())
    }

    fn number(&self, part: &str) -> Result<u64, Failure> {
        let line = self.lock()?.lines.into_iter().find(|line| line.name == part);
        Ok(line.and_then(|line| line.added).ok_or("it is not held")?.number)
    }

    /// Adds these, placed beside what is there.
    fn bring(&self, source: &Arc<PartsSource>, parts: &[String], with: SceneChange) -> Result<(), Failure> {
        landed(self.host.bring_parts(self.view.clone(), Arc::clone(source), parts.to_vec(), with)?)
    }

    fn refused(&self, source: &Arc<PartsSource>, parts: &[String], why: PartsWhy) -> Result<PartsRefusal, Failure> {
        let before = self.files()?;
        match self.host.bring_parts(self.view.clone(), Arc::clone(source), parts.to_vec(), change(&[]))? {
            PartsAnswer::Refused { refusal } if refusal.why == why => {
                check(self.files()? == before, "a refusal changes nothing")?;
                println!("  {}", refusal.told);
                Ok(refusal)
            }
            other => Err(format!("{parts:?} came to {other:?} and not to {why:?}").into()),
        }
    }

    fn offer(&self, source: &Arc<PartsSource>, name: &str) -> Result<PartsTheirs, Failure> {
        let offers = self.host.parts_in(Arc::clone(source));
        Ok(offers.iter().find(|offer| offer.name == name).cloned().ok_or_else(|| format!("no {name} in {offers:?}"))?)
    }

    /// Nothing is wrong with a part, and everything is built.
    fn is_whole(&self) -> Result<(), Failure> {
        let told: Vec<String> = self.host.part_faults(None).into_iter().map(|fault| fault.told).collect();
        check(told.is_empty(), &format!("the parts are as they were added: {told:?}"))?;
        self.host.open_surface(1);
        self.run();
        let drawing = self.host.draw(1);
        self.host.close_surface(1);
        self.run();
        let build = drawing.build.iter().flat_map(|build| build.warnings.iter().chain(&build.degradations));
        let troubles: Vec<&String> = drawing.troubles.iter().chain(build).collect();
        check(drawing.settled && drawing.build.is_some() && troubles.is_empty(), &format!("it is built: {troubles:?}"))
    }

    fn run(&self) {
        while let Some(job) = self.host.next_job() {
            job.run();
            self.host.finish(job);
        }
    }
}

fn landed(answer: PartsAnswer) -> Result<(), Failure> {
    match answer {
        PartsAnswer::Asked { answer: SceneAnswer::Landed { .. } } => Ok(()),
        other => Err(format!("It came to {other:?}").into()),
    }
}

/// The other project on this device, with its saved versions.
struct Other {
    root: PathBuf,
    folder: PathBuf,
    versions: Versions,
}

const PROJECT: &str = "proj_a1a1a1a1a1a1a1a1a1a1b";

impl Other {
    /// `plate` is how thick the plate is, and the bolt is that of the library.
    fn new(root: &Path, name: &str, library: &AppLibrary, plate: u32) -> Result<Self, Failure> {
        let folder = root.join(name);
        std::fs::create_dir_all(&folder)?;
        let other = Self { root: root.to_owned(), versions: Versions::open(&folder.to_string_lossy())?, folder };
        other.save(library, plate)?;
        Ok(other)
    }

    /// Saves another version.
    fn save(&self, library: &AppLibrary, plate: u32) -> Result<String, Failure> {
        let scene = Project::open(&self.root.join(format!("scene-{}", self.time())), &own_parts(plate))?;
        scene.give(library)?;
        scene.wish(PartsWish::Take { parts: names(&[BOLT]) })?;
        self.save_files(&scene.files()?)
    }

    fn save_files(&self, files: &Files) -> Result<String, Failure> {
        for (path, bytes) in files {
            write(&self.folder.join(path), bytes)?;
        }
        let author = VersionAuthor { name: "Device".to_owned(), mail: "a@example.com".to_owned(), zone: 0 };
        let prepared = self.versions.prepare(&author, 1, None)?.ok_or("nothing to save")?;
        Ok(self.versions.finish(&prepared.content)?)
    }

    /// Something new for the name of each scene.
    fn time(&self) -> u128 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or_default()
    }

    fn source(&self) -> Result<Arc<PartsSource>, Failure> {
        Ok(self.versions.parts_source("Drone, light".to_owned(), PROJECT.to_owned())?)
    }
}

fn git(repository: &Path, arguments: &[&str], input: &[u8]) -> Result<Vec<u8>, Failure> {
    let mut command = Command::new("git");
    command.current_dir(repository).args(arguments).env("GIT_PROTOCOL", "version=2").stdin(Stdio::piped()).stdout(Stdio::piped());
    let mut child = command.spawn()?;
    child.stdin.take().ok_or("no input")?.write_all(input)?;
    let out = child.wait_with_output()?;
    if out.status.success() { Ok(out.stdout) } else { Err(format!("git {arguments:?} failed").into()) }
}

/// The names of the objects that a request asks for.
fn wants(request: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(request).into_owned();
    text.split("want ").skip(1).map(|rest| rest.chars().take(40).collect()).collect()
}

/// A part of one project goes to another with what it needs, and is a part like any other there.
fn adding(root: &Path, old: &AppLibrary) -> Result<(), Failure> {
    let other = Other::new(root, "adding-other", old, 2)?;
    let source = other.source()?;
    let project = Project::with(&root.join("adding"), None, &[])?;
    let bracket = project.offer(&source, "Bracket")?;
    check(!bracket.is_held && bracket.told.is_none() && bracket.category == "fasteners/spacers", "the bracket is offered")?;
    let (library, id) = bracket.part.split_once('/').ok_or("no library")?;
    check(library.starts_with("drone--light-") && library.len() == "drone--light-".len() + 8 && id == "bracket", library)?;

    // Placed in the same change, and one step of undo.
    let (before, asked) = (project.files()?, names(&[&bracket.part]));
    let places = assembly(&[&format!("parts/{}", bracket.part)]);
    project.bring(&source, &asked, change(&[("main.usda", &places)]))?;
    let (files, lock) = (project.files()?, project.lock()?);
    let plate = format!("{library}/plate");
    check(lock.lines.iter().map(|line| line.name.as_str()).collect::<Vec<_>>() == [&bracket.part, &plate, BOLT], "the plate and the bolt come along, and nothing else")?;
    check(lock.libraries == [(library.to_owned(), format!("git~tau-{PROJECT}")), ("rev0".to_owned(), "app".to_owned())], "the list says where they are from")?;
    check(project.number(&bracket.part)? == 2 && project.number(BOLT)? == 1, "the numbers are the versions of the project and the app's own")?;
    check(files[&format!("parts/{}/part.usda", bracket.part)] == own_parts(2)["parts/own/bracket/part.usda"], "the files are the same bytes")?;
    landed(PartsAnswer::Asked { answer: project.host.undo(project.view.clone(), None)? })?;
    check(project.files()? == before, "undo takes all of it back")?;
    landed(PartsAnswer::Asked { answer: project.host.redo(project.view.clone(), None)? })?;

    // There is no library here, and from now on no other project either.
    std::fs::rename(&other.folder, root.join("adding-gone"))?;
    project.is_whole()?;
    let again = Project::open(&root.join("adding-again"), &files)?;
    again.is_whole()?;
    check(project.offer(&source, "Bracket")?.is_held, "it is held now")?;

    let stray = project.offer(&source, "Stray")?.part;
    check(project.refused(&source, &[stray], PartsWhy::Unsound)?.told.contains("../../../shared.scad"), "a part that needs a file beside it stays")?;
    project.refused(&source, &[format!("{library}/nothing")], PartsWhy::NotThere)?;

    // An agent gets the same change to propose.
    let empty = Project::with(&root.join("adding-agent"), None, &[])?;
    match empty.host.bring_change_at(empty.host.page().version, source, asked, change(&[("main.usda", &places)])) {
        Some(PartsPlanned::Change { change, .. }) => {
            check(change.files.iter().all(|file| file.path == LOCK || files.get(&file.path) == file.bytes.as_ref()), "an agent's change is the same")
        }
        other => Err(format!("An agent got {other:?}").into()),
    }
}

/// The two projects hold two states of one part. Each way out is taken to its end.
fn clashing(root: &Path, old: &AppLibrary, new: &AppLibrary) -> Result<(), Failure> {
    let other = Other::new(root, "clashing-other", old, 2)?;
    let first = other.source()?;
    let project = Project::with(&root.join("clashing"), Some(new), &[&format!("parts/{BOLT}")])?;
    let bracket = names(&[&project.offer(&first, "Bracket")?.part]);
    let is_open = |refusal: &PartsRefusal, part: &str, need: &str| check(refusal.part == part && refusal.other.as_deref() == Some(need), "it says what needs what");

    // The bolt here is the later one: update it there, or keep both.
    let refusal = project.refused(&first, &bracket, PartsWhy::Open)?;
    is_open(&refusal, &bracket[0], BOLT)?;
    let (there, own) = (PartsRemedy::UpdateThere { part: BOLT.to_owned() }, PartsRemedy::MakeYours { part: BOLT.to_owned() });
    check(refusal.remedies == [there, own.clone()], "both ways out are offered")?;
    let keeps = Project::with(&root.join("clashing-own"), Some(new), &[&format!("parts/{BOLT}")])?;
    let prims = vec![PartsPrim { file: "main.usda".to_owned(), prim: "/World/One_0".to_owned() }];
    keeps.wish(PartsWish::MakeYours { part: BOLT.to_owned(), things: Vec::new(), prims })?;
    keeps.wish(PartsWish::Drop { part: BOLT.to_owned() })?;
    keeps.bring(&first, &bracket, change(&[]))?;
    keeps.is_whole()?;
    other.save(new, 2)?;
    let second = other.source()?;
    project.bring(&second, &bracket, change(&[]))?;
    project.is_whole()?;
    check(project.number(&bracket[0])? == 3, "a later version has a higher number")?;
    check(project.refused(&first, &bracket, PartsWhy::Older)?.remedies.is_empty(), "nothing goes back")?;

    // The bolt there is the later one: take both, or keep both.
    let behind = Project::with(&root.join("clashing-behind"), Some(old), &[&format!("parts/{BOLT}")])?;
    let refusal = behind.refused(&second, &bracket, PartsWhy::Open)?;
    is_open(&refusal, &bracket[0], BOLT)?;
    let [PartsRemedy::TakeTogether { parts }, other_way] = refusal.remedies.as_slice() else { return Err(format!("{:?}", refusal.remedies).into()) };
    check(*other_way == own, "and the other way out is there too")?;
    behind.bring(&second, parts, change(&[]))?;
    behind.is_whole()?;

    // A board here needs the bolt as it is, and only the app's library has another board.
    let board = Project::with(&root.join("clashing-board"), Some(old), &[&format!("parts/{BOARD}")])?;
    let refusal = board.refused(&second, &bracket, PartsWhy::Open)?;
    check(refusal.remedies == [PartsRemedy::UpdateHere { part: BOLT.to_owned() }], "what the board needs is updated here first")?;
    board.give(new)?;
    board.wish(PartsWish::Take { parts: names(&[BOLT, BOARD]) })?;
    board.bring(&second, &bracket, change(&[]))?;
    board.is_whole()?;

    // A part that comes along has changed in its own project.
    other.save(new, 5)?;
    let third = other.source()?;
    let refusal = project.refused(&third, &bracket, PartsWhy::Open)?;
    let plate = bracket[0].replace("bracket", "plate");
    is_open(&refusal, &bracket[0], &plate)?;
    let Some(PartsRemedy::TakeTogether { parts }) = refusal.remedies.first() else { return Err(format!("{:?}", refusal.remedies).into()) };
    let before = project.pins()?;
    project.bring(&third, parts, change(&[]))?;
    let after = project.pins()?;
    check(before[&plate] != after[&plate] && before[&bracket[0]] != after[&bracket[0]] && before[BOLT] == after[BOLT], "both are updated")?;
    project.is_whole()?;

    // Somebody calls another bolt the app's, with a list that fits it. The app here has that state, so it knows better.
    let mut made_up = Files::new();
    put(&mut made_up, BOLT, part("Bolt", "bought", &[], "cube(9);\n"));
    let folder = root.join("made-up");
    for (path, bytes) in &made_up {
        write(&folder.join(path.strip_prefix("rev0/").ok_or("not of the library")?), bytes)?;
    }
    let forged = Other::new(root, "clashing-forged", &(index_of("rev0", 2, made_up).0.text(), folder), 2)?.source()?;
    let empty = Project::with(&root.join("clashing-empty"), Some(new), &[])?;
    empty.refused(&forged, &bracket, PartsWhy::Differs)?;
    // One that is not what its own list says is not taken by anybody.
    let mut files = own_parts(3);
    files.insert(format!("parts/{BOLT}/model.scad"), b"cube(8);\n".to_vec());
    other.save_files(&files)?;
    empty.refused(&other.source()?, &bracket, PartsWhy::Damaged)?;
    Ok(())
}

/// What a person reads: no file, no name of a value or of a library, no word of code.
fn plain(text: &str) -> Result<(), Failure> {
    println!("  {text}");
    let is_code = |word: &str| [".usda", ".scad", ".json", "/", "@", "_", "--"].iter().any(|mark| word.contains(mark));
    check(!text.is_empty() && !text.split_whitespace().any(is_code) && !["pin", "lock", "file"].iter().any(|word| text.split_whitespace().any(|one| one == *word)), "it is plain")
}

impl Project {
    fn version(&self) -> Result<String, Failure> {
        Ok(self.host.page_in(self.view.clone()).ok_or("no such view")?.version)
    }

    fn goods(&self, source: &Arc<PartsSource>) -> Result<PartsGoods, Failure> {
        let goods = self.host.parts_goods(self.version()?, Arc::clone(source));
        for one in &goods.parts {
            plain(&format!("{}: {} ({:?}){}", one.tile.title, one.tile.detail, one.goods, one.note.as_ref().map(|note| format!(" {note}")).unwrap_or_default()))?;
        }
        Ok(goods)
    }

    fn clash(&self, source: &Arc<PartsSource>, parts: &[String], way: Option<PartsRemedy>, is_near: bool) -> Result<Option<PartsClash>, Failure> {
        let clash = self.host.parts_clash(self.version()?, Arc::clone(source), parts.to_vec(), way, is_near);
        for text in clash.iter().flat_map(|clash| [&clash.words].into_iter().chain(clash.ways.iter().flat_map(|way| [&way.title, &way.words]))) {
            plain(text)?;
        }
        Ok(clash)
    }

    /// One tap on a button: everything lands as one step, and one Undo takes all of it back.
    fn tap(&self, source: &Arc<PartsSource>, parts: &[String], way: PartsRemedy) -> Result<(), Failure> {
        check(self.clash(source, parts, Some(way.clone()), true)?.is_none(), "nothing stands in its way")?;
        let (version, before) = (self.version()?, self.files()?);
        let item = self.host.new_item();
        let traits = [SceneTrait::There { is: true }, SceneTrait::Model { path: Some(format!("parts/{}/part.usda", parts[0])) }, SceneTrait::Name { name: Some("Added".to_owned()) }];
        let mut with = change(&[]);
        with.items = traits.map(|change| SceneItemChange { item: item.clone(), change }).to_vec();
        let planned = self.host.bring_change_by(version, Arc::clone(source), parts.to_vec(), Some(way), with);
        let Some(PartsPlanned::Change { change, .. }) = planned else { return Err(format!("It came to {planned:?}").into()) };
        landed(PartsAnswer::Asked { answer: self.host.change(self.view.clone(), change)? })?;
        self.is_whole()?;
        check(self.host.page_in(self.view.clone()).ok_or("no such view")?.items.iter().any(|one| one.item == item), "it stands there")?;
        let after = self.files()?;
        landed(PartsAnswer::Asked { answer: self.host.undo(self.view.clone(), None)? })?;
        check(self.files()? == before, "one Undo takes all of it back")?;
        landed(PartsAnswer::Asked { answer: self.host.redo(self.view.clone(), None)? })?;
        check(self.files()? == after, "and Redo brings it again")
    }
}

/// What a person sees of another project, and each button of a clash.
fn for_person(root: &Path, old: &AppLibrary, new: &AppLibrary) -> Result<(), Failure> {
    let other = Other::new(root, "person-other", old, 2)?;
    let first = other.source()?;
    let folder = |folder: &Path| folder.to_string_lossy().into_owned();
    check(own_parts_said(folder(&other.folder)).as_deref() == Some("4 parts") && own_parts_said(folder(root)).is_none(), "its parts are counted")?;
    for (has_any, has_away) in [(false, false), (false, true), (true, true)] {
        plain(&parts_projects_said(has_any, has_away).ok_or("nothing is said")?)?;
    }
    check(parts_projects_said(true, false).is_none(), "nothing is said where there is nothing to say")?;

    // The bolt here is the later one, and stands on the plate as a thing of the scene and in a file.
    let project = Project::with(&root.join("person"), Some(new), &[&format!("parts/{BOLT}")])?;
    let goods = project.goods(&first)?;
    let of = |goods: &PartsGoods, title: &str| goods.parts.iter().find(|one| one.tile.title == title).map(|one| one.goods);
    check(goods.empty.is_none() && of(&goods, "Bracket") == Some(PartGoods::New) && of(&goods, "Stray") == Some(PartGoods::Unfit), "what can be added is told apart from what cannot")?;
    let bracket = names(&[&project.offer(&first, "Bracket")?.part]);
    let taps = |clash: &PartsClash| clash.ways.iter().map(|way| way.tap).collect::<Vec<_>>();
    let clash = project.clash(&first, &bracket, None, true)?.ok_or("there is no clash")?;
    check(taps(&clash) == [PartTap::Opens, PartTap::Adds], "the other project can be opened, or both are kept")?;
    let far = project.clash(&first, &bracket, None, false)?.ok_or("there is no clash")?;
    check(taps(&far) == [PartTap::Nothing, PartTap::Adds], "one from a link cannot be opened")?;
    project.tap(&first, &bracket, clash.ways[1].remedy.clone())?;
    check(of(&project.goods(&first)?, "Bracket") == Some(PartGoods::Held), "it is in the project now")?;

    // The bolt there is the later one.
    other.save(new, 2)?;
    let second = other.source()?;
    check(of(&project.goods(&second)?, "Bracket") == Some(PartGoods::Newer), "it was changed there since")?;
    let way = project.clash(&second, &bracket, None, true)?.and_then(|clash| clash.ways.into_iter().find(|way| way.tap == PartTap::Adds)).map(|way| way.remedy);
    let items = project.host.page().items.len();
    let Some(PartsPlanned::Change { change: update, .. }) = project.host.bring_change_by(project.version()?, Arc::clone(&second), bracket.clone(), way, change(&[])) else { return Err("there is no update".into()) };
    landed(PartsAnswer::Asked { answer: project.host.change(project.view.clone(), update)? })?;
    project.is_whole()?;
    check(of(&project.goods(&second)?, "Bracket") == Some(PartGoods::Held) && project.host.page().items.len() == items, "an update places nothing, and then it is as it is there")?;
    let behind = Project::with(&root.join("person-behind"), Some(old), &[&format!("parts/{BOLT}")])?;
    let clash = behind.clash(&second, &bracket, None, true)?.ok_or("there is no clash")?;
    check(taps(&clash) == [PartTap::Adds, PartTap::Adds], "both are taken, or both are kept")?;
    behind.tap(&second, &bracket, clash.ways[0].remedy.clone())?;

    // A board here needs the bolt as it is. Only a newer library helps.
    let board = Project::with(&root.join("person-board"), Some(old), &[&format!("parts/{BOARD}")])?;
    let clash = board.clash(&second, &bracket, None, true)?.ok_or("there is no clash")?;
    check(taps(&clash) == [PartTap::Nothing], "there is nothing newer to take yet")?;
    board.give(new)?;
    let clash = board.clash(&second, &bracket, None, true)?.ok_or("there is no clash")?;
    check(taps(&clash) == [PartTap::Adds], "now there is")?;
    board.tap(&second, &bracket, clash.ways[0].remedy.clone())?;

    let mut files = own_parts(2);
    files.retain(|path, _| !path.starts_with("parts/"));
    let bare = Other { root: root.to_owned(), versions: Versions::open(&folder(&root.join("person-bare")))?, folder: root.join("person-bare") };
    bare.save_files(&files)?;
    let goods = project.goods(&bare.source()?)?;
    check(goods.parts.is_empty(), "it has none")?;
    plain(&goods.empty.ok_or("nothing is said of that")?)?;

    let link = VersionLink { host: VersionHost::Tau, repository: PROJECT.to_owned(), version: "0".repeat(64), folder: String::new() };
    let path = version_link_path(link.clone()).ok_or("no link")?;
    let lead = |text: String, open: &str, here: &[&str]| parts_lead(text, open.to_owned(), names(here));
    check(lead(format!("Look at this: https://tau.new{path}?a=b, please"), "", &[]) == PartsLead::Link { link }, "a link is found in a text")?;
    check(lead(path.clone(), "", &[PROJECT]) == PartsLead::Here { project: PROJECT.to_owned() }, "a project on this device is taken from here")?;
    for (text, open) in [(path, PROJECT), ("https://example.com/drone".to_owned(), "")] {
        let PartsLead::Nowhere { words } = lead(text, open, &[PROJECT]) else { return Err("it leads somewhere".into()) };
        println!("  {words}");
    }
    Ok(())
}

/// The same version from a link to GitHub. Only what was asked for is fetched.
fn from_github(root: &Path, old: &AppLibrary) -> Result<(), Failure> {
    let other = Other::new(root, "github-other", old, 2)?;
    let (server, version) = (root.join("github"), other.save(old, 3)?);
    std::fs::create_dir_all(&server)?;
    git(&server, &["init", "--quiet", "--bare", "--initial-branch=main", "."], &[])?;
    git(&server, &["config", "uploadpack.allowFilter", "true"], &[])?;
    let sending = other.versions.send()?.ok_or("nothing to send")?;
    let mut push = Command::new("git");
    push.current_dir(&server).args(["receive-pack", "--stateless-rpc", "."]).stdin(Stdio::piped()).stdout(Stdio::null());
    let mut push = push.spawn()?;
    push.stdin.take().ok_or("no input")?.write_all(&sending.body)?;
    check(push.wait()?.success(), "the server has it")?;

    let link = VersionLink { host: VersionHost::GitHub, repository: "123456".to_owned(), version: version.clone(), folder: String::new() };
    let path = version_link_path(link).ok_or("no link")?;
    let link = read_version_link(path).ok_or("the link is not read")?;
    let source = Arc::new(PartsSource::new(link, "Drone".to_owned())?);
    let mut asked: Vec<String> = Vec::new();
    let mut fetch = || -> Result<(), Failure> {
        while let Some(request) = source.request() {
            let answer = git(&server, &["upload-pack", "--stateless-rpc", "."], &request)?;
            // An answer that was changed on its way brings nothing else in.
            for at in (0..answer.len()).step_by(97) {
                let mut spoilt = answer.clone();
                spoilt[at] ^= 1;
                let copy = PartsSource::new(VersionLink { host: VersionHost::GitHub, repository: "1".to_owned(), version: version.clone(), folder: String::new() }, String::new())?;
                if asked.is_empty() && copy.receive(spoilt).is_ok() {
                    check(copy.request() == { let same = PartsSource::new(VersionLink { host: VersionHost::GitHub, repository: "1".to_owned(), version: version.clone(), folder: String::new() }, String::new())?; same.receive(answer.clone())?; same.request() }, "a changed byte changes nothing")?;
                }
            }
            asked.extend(wants(&request));
            source.receive(answer)?;
        }
        Ok(())
    };
    fetch()?;
    let project = Project::with(&root.join("github-project"), None, &[])?;
    check(project.host.parts_in(Arc::clone(&source)).len() == 4, "every part is offered")?;
    let bracket = names(&[&project.offer(&source, "Bracket")?.part]);
    source.choose(bracket.clone());
    fetch()?;
    let object = |path: &str| -> Result<String, Failure> { Ok(String::from_utf8(git(&server, &["rev-parse", &format!("{version}:{path}")], &[])?)?.trim().to_owned()) };
    for (path, is_asked) in [("parts/own/bracket/model.scad", true), ("parts/own/plate/model.scad", true), ("parts/rev0/bolt/model.scad", true), ("parts/own/lonely/model.scad", false), ("shared.scad", false), ("main.usda", false)] {
        check(asked.contains(&object(path)?) == is_asked, &format!("{path} is fetched: {is_asked}"))?;
    }
    project.bring(&source, &bracket, change(&[("main.usda", &assembly(&[&format!("parts/{}", bracket[0])]))]))?;
    project.is_whole()?;
    check(project.lock()?.libraries[0].1 == "git~github-123456", "the list says where it is from, without a version")?;
    let counted = String::from_utf8(git(&server, &["rev-list", "--count", &version], &[])?)?.trim().parse::<u64>()?;
    check(project.number(&bracket[0])? == counted && counted == 3, "its number is how many versions there are")?;

    // The same content has the same pin, wherever it is from.
    let near = Project::with(&root.join("github-near"), None, &[])?;
    let local = other.source()?;
    let part = near.offer(&local, "Plate")?.part;
    near.bring(&local, std::slice::from_ref(&part), change(&[]))?;
    check(near.pins()?[&part] == project.pins()?[&bracket[0].replace("bracket", "plate")], "a pin says nothing of the place")
}

/// Tau's answer for a folder: the version, the folders on the way, and everything below it, by SHA-256 names.
fn tau_answer(repository: &Path, version: &str, folder: &str) -> Result<Vec<u8>, Failure> {
    let mut objects = vec![version.to_owned()];
    let list = |arguments: &[&str]| -> Result<Vec<String>, Failure> { Ok(String::from_utf8(git(repository, arguments, &[])?)?.lines().map(str::to_owned).collect()) };
    objects.extend(list(&["rev-parse", &format!("{version}^{{tree}}"), &format!("{version}:{folder}")])?);
    objects.extend(list(&["ls-tree", "-r", "-t", "--object-only", &format!("{version}:{folder}")])?);
    objects.dedup();
    let mut answer = Vec::new();
    for object in objects {
        let kind = String::from_utf8(git(repository, &["cat-file", "-t", &object], &[])?)?.trim().to_owned();
        let bytes = git(repository, &["cat-file", &kind, &object], &[])?;
        answer.extend(format!("{kind} {}\0", bytes.len()).into_bytes());
        answer.extend(bytes);
    }
    Ok(answer)
}

/// The same project from a link to Tau, which is the same library as the project on this device.
fn from_tau(root: &Path, old: &AppLibrary) -> Result<(), Failure> {
    let other = Other::new(root, "tau-other", old, 2)?;
    let server = root.join("tau");
    std::fs::create_dir_all(&server)?;
    git(&server, &["init", "--quiet", "--object-format=sha256", "--initial-branch=main", "."], &[])?;
    let commit = |message: &str| -> Result<String, Failure> {
        git(&server, &["add", "--all"], &[])?;
        git(&server, &["-c", "user.name=Device", "-c", "user.email=a@example.com", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", message], &[])?;
        Ok(String::from_utf8(git(&server, &["rev-parse", "HEAD"], &[])?)?.trim().to_owned())
    };
    let fill = |files: &Files| files.iter().try_for_each(|(path, bytes)| write(&server.join(path), bytes));
    let link = |version: &str| VersionLink { host: VersionHost::Tau, repository: PROJECT.to_owned(), version: version.to_owned(), folder: String::new() };
    let scene = Project::open(&root.join("tau-scene"), &own_parts(2))?;
    scene.give(old)?;
    scene.wish(PartsWish::Take { parts: names(&[BOLT]) })?;
    fill(&scene.files()?)?;
    let version = commit("One")?;
    let answer = tau_answer(&server, &version, &parts_folder(&link(&version)))?;
    let source = Arc::new(PartsSource::whole(link(&version), "Another name".to_owned(), &answer)?);
    check(source.request().is_none(), "Tau answers at once")?;
    check(PartsSource::whole(link(&"0".repeat(64)), String::new(), &answer).is_err(), "it is the version that the link names, or nothing")?;

    // On a project that has the part from this device it is the same part, so nothing changes.
    let project = Project::with(&root.join("tau-project"), None, &[])?;
    let local = other.source()?;
    let bracket = names(&[&project.offer(&local, "Bracket")?.part]);
    project.bring(&local, &bracket, change(&[("main.usda", &assembly(&[&format!("parts/{}", bracket[0])]))]))?;
    check(project.offer(&source, "Bracket")?.part == bracket[0], "a library keeps its name, whatever the project is called now")?;
    let before = project.files()?;
    let _ = project.host.bring_parts(project.view.clone(), Arc::clone(&source), bracket.clone(), change(&[]))?;
    check(project.files()? == before, "it is there already")?;

    // Tau does not say how many versions there were, so what was asked for goes in after what is held.
    fill(&own_parts(4))?;
    let version = commit("Two")?;
    let later = Arc::new(PartsSource::whole(link(&version), "Drone".to_owned(), &tau_answer(&server, &version, "parts")?)?);
    let plate = names(&[&bracket[0].replace("bracket", "plate"), &bracket[0]]);
    project.bring(&later, &plate, change(&[]))?;
    check(project.number(&bracket[0])? == 3, "its number is the next one")?;
    project.is_whole()?;
    let empty = Project::with(&root.join("tau-empty"), None, &[])?;
    let part = names(&[&empty.offer(&later, "Bracket")?.part]);
    empty.bring(&later, &part, change(&[("main.usda", &assembly(&[&format!("parts/{}", part[0])]))]))?;
    empty.is_whole()
}

fn main() -> Result<(), Failure> {
    let root = PathBuf::from(std::env::args().nth(1).ok_or("name an empty folder")?);
    std::fs::create_dir_all(&root)?;
    let (old, new) = (app_library(&root, 1)?, app_library(&root, 2)?);
    let checks: [(&str, &dyn Fn() -> Result<(), Failure>); 5] = [
        ("From another project", &|| adding(&root, &old)),
        ("Two states of one part", &|| clashing(&root, &old, &new)),
        ("What a person sees", &|| for_person(&root, &old, &new)),
        ("From a link to GitHub", &|| from_github(&root, &old)),
        ("From a link to Tau", &|| from_tau(&root, &old)),
    ];
    for (name, run) in checks {
        println!("{name}");
        run()?;
    }
    println!("All of it holds.");
    Ok(())
}
