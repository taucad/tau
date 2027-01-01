//! Asks for parts and places them as the assistant's tools do: `find_part`, `place_beside` with a part, and a file that names one.
//! Every value that does not fit is refused by name and leaves the project as it was. What `content/pack.json` shows the assistant
//! is written into a project as it stands there, so that the guide cannot teach what the core refuses.
//!
//! `cargo run --release --example warehouse_door -- <empty folder>`
//!
//! The library is the app's. In the place of the models of the screw and the washer stand ones in OpenSCAD that take the same values,
//! so that this needs no other kernel.

use std::error::Error;
use std::path::{Path, PathBuf};

use rev_zero_core::warehouse::index::Index;
use rev_zero_core::warehouse::pin::read_folder;
use rev_zero_core::warehouse::store::{Files, LOCK, Lock, index_of};
use rev_zero_core::{
    PartsPlanned, PartsReady, PartsTold, ProjectFile, SceneAgent, SceneAnswer, SceneChange, SceneHost, SceneItemChange, SceneRight, SceneTest,
    SceneThing, SceneTrait, SceneValue, ScenePage,
};
use serde_json::{Value, json};

type Failure = Box<dyn Error>;

const SCREW: &str = "rev0/iso-4762";
const WASHER: &str = "rev0/iso-7089";
const HINGE: &str = "rev0/butt-hinge";
const OWN: &str = "own/cable-clip";
const HEAD: &str = "#usda 1.0\n(\n    defaultPrim = \"World\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\ndef Xform \"World\"\n{\n";
const BODY: &str = "    custom double tau:part:params:plate = 8 (\n        doc = \"Height of the plate\"\n    )\n\n    def Xform \"Plate\" (\n        payload = @./plate.scad@\n    )\n    {\n    }\n";
const PLATE: &str = "cube([40, 40, 8]);\n";

/// Fails with these words, so that a check that fails says which.
fn check(holds: bool, what: &str) -> Result<(), Failure> {
    if holds { Ok(()) } else { Err(format!("Not so: {what}").into()) }
}

/// The app's library with other models, in a folder of its own, and the text of its index.
fn library(root: &Path, number: u64) -> Result<(String, String), Failure> {
    let (from, folder) = (Path::new(env!("CARGO_MANIFEST_DIR")).join("../content/parts"), root.join(format!("library-{number}")));
    let mut files = Files::new();
    for entry in std::fs::read_dir(from)?.flatten().filter(|entry| entry.path().is_dir()) {
        let part = entry.file_name().to_string_lossy().into_owned();
        for file in read_folder(&entry.path())?.files {
            files.insert(format!("rev0/{part}/{}", file.name), std::fs::read(entry.path().join(&file.name))?);
        }
    }
    let screw = "d = 3; // mm\ndk = 5.5; // mm\nk = 3; // mm\nlength = 12; // mm\ncylinder(d = dk, h = k);\ntranslate([0, 0, -length]) cylinder(d = d, h = length + 1);\n";
    let washer = "d1 = 3.2; // mm\nd2 = 7; // mm\nh = 0.5; // mm\ndifference() { cylinder(d = d2, h = h); translate([0, 0, -1]) cylinder(d = d1, h = h + 2); }\n";
    let hinge = "height = 25; // mm\nopen = 25; // mm\nleaf = 1; // mm\nknuckle = 3; // mm\nhole = 3; // mm\nholes = 2;\nknuckles = 3;\npiece = \"\";\ntranslate([piece == \"Swing\" ? -open / 2 : 2, 0, 0]) cube([open / 2 - 2, leaf, height]);\n";
    for (part, model) in [(SCREW, screw), (WASHER, washer), (HINGE, hinge)] {
        files.remove(&format!("{part}/model.ts")).ok_or("there is no model")?;
        files.insert(format!("{part}/model.scad"), format!("{model}// State {number}\n").into_bytes());
        let sheet = files.get_mut(&format!("{part}/part.usda")).ok_or("there is no datasheet")?;
        *sheet = String::from_utf8(sheet.clone())?.replace("@./model.ts@", "@./model.scad@").into_bytes();
    }
    for (path, bytes) in &files {
        let place = folder.join(path.strip_prefix("rev0/").ok_or("not of the library")?);
        std::fs::create_dir_all(place.parent().ok_or("no folder")?)?;
        std::fs::write(place, bytes)?;
    }
    let (index, wrong) = index_of("rev0", number, files);
    check(wrong.is_empty(), &format!("the library is sound: {wrong:?}"))?;
    Ok((index.text(), folder.to_string_lossy().into_owned()))
}

fn change(files: &[(&str, &str)]) -> SceneChange {
    let files = files.iter().map(|(path, text)| ProjectFile { path: (*path).to_owned(), bytes: Some(text.as_bytes().to_vec()) });
    SceneChange { files: files.collect(), start: None, values: Vec::new(), items: Vec::new() }
}

/// An assembly with a plate, and with these prims beside it.
fn assembly(prims: &str) -> String {
    format!("{HEAD}{BODY}{prims}}}\n")
}

/// A project with the assistant at work in it.
struct Project {
    host: SceneHost,
    agent: SceneAgent,
    cameras: std::cell::Cell<u32>,
}

impl Project {
    fn start(root: &Path, name: &str, library: &(String, String)) -> Result<Self, Failure> {
        let folder = root.join(name);
        std::fs::create_dir_all(&folder)?;
        let plain = SceneChange { start: Some("main.usda".to_owned()), ..change(&[("main.usda", &assembly("")), ("plate.scad", PLATE)]) };
        let host = SceneHost::open(folder.to_string_lossy().into_owned(), None, 256 << 20, "door".to_owned(), name.as_bytes().to_vec(), plain)?;
        host.set_library(library.0.clone(), library.1.clone())?;
        let agent = host.admit("Assistant".to_owned())?;
        host.grant(agent.clone(), SceneRight::Write, None)?;
        let agent = SceneAgent { agent, request: host.new_request() };
        Ok(Self { host, agent, cameras: std::cell::Cell::new(10) })
    }

    fn page(&self) -> ScenePage {
        self.host.page()
    }

    fn files(&self) -> Files {
        self.page().files.into_iter().filter_map(|file| Some((file.path, self.host.content(file.content)?))).collect()
    }

    fn held(&self) -> Result<Vec<String>, Failure> {
        let lock = self.files().get(LOCK).map_or(Ok(Lock::default()), |bytes| Lock::read(bytes)).map_err(|name| format!("no line at {name}"))?;
        Ok(lock.lines.into_iter().map(|line| line.name).collect())
    }

    fn steps(&self) -> usize {
        self.host.steps(self.page().view).len()
    }

    fn told(&self, asked: Value) -> Result<Value, String> {
        match self.host.find_part(self.page().version, asked.to_string()) {
            PartsTold::Found { json } => serde_json::from_str(&json).map_err(|error| error.to_string()),
            PartsTold::Refused { told } => Err(told),
        }
    }

    fn run(&self) {
        while let Some(job) = self.host.next_job() {
            job.run();
            self.host.finish(job);
        }
    }

    /// As the app does it: a camera builds the change where nobody sees it, and then the scene is asked.
    fn propose(&self, change: SceneChange, read: Vec<SceneThing>) -> Result<SceneAnswer, Failure> {
        let (page, camera) = (self.page(), self.cameras.get());
        self.cameras.set(camera + 2);
        check(self.host.open_camera(camera, page.version.clone(), change.clone()), "it can be tried")?;
        check(self.host.open_camera(camera + 1, page.version.clone(), self::change(&[])), "and what is there")?;
        self.run();
        let tested = SceneTest { after: Some(camera), before: Some(camera + 1) };
        let answer = self.host.propose(Some(self.agent.clone()), page.view, page.version, read, change, tested)?;
        self.host.close_camera(camera);
        self.host.close_camera(camera + 1);
        Ok(answer)
    }

    /// A file that the assistant writes, with the parts that it is the first to name.
    fn write(&self, files: &[(&str, &str)]) -> Result<SceneAnswer, Failure> {
        match self.host.change_with_parts(self.page().version, change(files)).ok_or("there is no such version")? {
            PartsPlanned::Change { change, read } => self.propose(change, read),
            PartsPlanned::Refused { refusal } => Err(refusal.told.into()),
        }
    }

    /// `place_beside` without the search for a free place.
    fn place(&self, name: &str, asked: Value) -> Result<String, String> {
        let (path, files, values) = match self.host.part_to_place(self.page().version, asked.to_string()) {
            PartsReady::Ready { path, files, values } => (path, files, values),
            PartsReady::Refused { told } => return Err(told),
        };
        let item = self.host.new_item();
        let says = |change| SceneItemChange { item: item.clone(), change };
        let traits = [SceneTrait::There { is: true }, SceneTrait::Model { path: Some(path) }, SceneTrait::Name { name: Some(name.to_owned()) }];
        let items = traits.into_iter().chain(values.into_iter().map(|value| SceneTrait::Value { value })).map(says).collect();
        match self.propose(SceneChange { files, items, ..change(&[]) }, Vec::new()) {
            Ok(SceneAnswer::Landed { .. }) => Ok(item),
            other => Err(format!("{other:?}")),
        }
    }

    /// What the screen says is wrong, once everything is built, and the size of all of it.
    fn drawn(&self) -> Result<(Vec<String>, Vec<f64>), Failure> {
        self.host.open_surface(1);
        self.run();
        let drawing = self.host.draw(1);
        self.host.close_surface(1);
        self.run();
        check(drawing.settled, "the picture is finished")?;
        let build = drawing.build.ok_or("nothing is drawn")?;
        let size = build.bounds.map(|bounds| bounds.min.iter().zip(&bounds.max).map(|(min, max)| max - min).collect()).unwrap_or_default();
        Ok((drawing.troubles.into_iter().chain(build.warnings).chain(build.degradations).collect(), size))
    }

    /// Where everything stands that is drawn.
    fn places(&self) -> Result<Vec<Vec<f64>>, Failure> {
        self.host.open_surface(1);
        self.run();
        let drawing = self.host.draw(1);
        self.host.close_surface(1);
        self.run();
        let build = drawing.build.ok_or("nothing is drawn")?;
        Ok(build.instances.iter().map(|one| one.transform.iter().map(|number| f64::from(*number)).collect()).collect())
    }
}

fn finding(project: &Project) -> Result<(), Failure> {
    let found = project.told(json!({ "query": "M4 16 cap screw" }))?;
    let first = &found["parts"][0];
    check(first["part"] == SCREW, &format!("the screw comes first: {found}"))?;
    let named = |list: &Value, name: &str| list.as_array().into_iter().flatten().any(|one| one["name"] == name);
    check(named(&first["parameters"], "thread") && named(&first["parameters"], "length"), "with what can be set")?;
    check(named(&first["mates"], "Seat") && first["held"] == false, "and where other things meet it")?;
    check(!named(&first["parameters"], "dk"), "and without what the part sets by itself")?;
    println!("  a search answers in {} bytes: {}", first.to_string().len(), first["name"]);

    let nothing = project.told(json!({ "query": "quantum flux capacitor" }))?;
    check(nothing["parts"] == json!([]) && nothing["categories"].as_array().is_some_and(|all| !all.is_empty()), "a search for nothing says which kinds there are")?;
    let of_kind = project.told(json!({ "query": "M3", "category": "fasteners/washers", "standard": "", "limit": 2 }))?;
    check(of_kind["parts"].as_array().is_some_and(|all| all.iter().all(|part| part["category"] == "fasteners/washers")), "a kind is kept to")?;

    let all = project.told(json!({ "part": SCREW, "set": { "thread": "M4", "length": 16 }, "name": "Lid_screw" }))?;
    let of = |name: &str| all["parameters"].as_array().into_iter().flatten().find(|one| one["name"] == name).cloned().unwrap_or_default();
    check(of("dk")["value"] == 7 && of("length")["least"] == 6 && of("length")["most"] == 40, &format!("the sizes and ends are those of M4: {all}"))?;
    check(all["usda"].as_str().is_some_and(|text| text.contains("def Xform \"Lid_screw\"") && text.contains("\"M4\"")) && all.get("refused").is_none(), "with the text that places it")?;
    println!("  all about one in {} bytes", all.to_string().len());
    let wrong = project.told(json!({ "part": SCREW, "set": { "thread": "M4", "length": 14 } }))?;
    check(wrong["refused"].as_str().is_some_and(|told| told.contains("notAmong length: 14; nearest 12, 16")) && wrong.get("usda").is_none(), &format!("a length that is not there has no text: {}", wrong["refused"]))?;

    for (asked, why) in [
        (json!({}), "query"),
        (json!({ "part": "rev0/iso-9999" }), "There is no part rev0/iso-9999"),
        (json!({ "part": "../main" }), "is no part"),
        (json!({ "set": { "thread": "M4" } }), "set goes with a part"),
        (json!({ "part": SCREW, "size": 4 }), "nothing called size"),
    ] {
        let told = project.told(asked.clone()).err().ok_or_else(|| format!("{asked} is answered"))?;
        check(told.contains(why), &format!("{asked} is refused: {told}"))?;
    }
    check(project.held()?.is_empty() && project.steps() == 1, "nothing of this changes the project")
}

fn placing(project: &Project, newer: &(String, String)) -> Result<(), Failure> {
    let (before, steps) = (project.files(), project.steps());
    let refused = |set: Value, why: &str| -> Result<(), Failure> {
        let told = project.place("Screw", json!({ "part": SCREW, "set": set })).err().ok_or("it is placed")?;
        println!("  refused: {told}");
        check(told.contains(why) && project.files() == before && project.page().items.len() == 1, &format!("it is refused with “{why}”, and nothing changes: {told}"))
    };
    refused(json!({ "thread": "M7" }), "notAmong thread: M7; there are M10, M12, M1.6, M2, M2.5, M3, M4")?;
    refused(json!({ "thread": "M3", "length": 35 }), "above length: 35; 5 to 30")?;
    refused(json!({ "lenght": 16 }), "unknown lenght; has ")?;
    refused(json!({ "length": "16" }), "wrongKind length")?;
    refused(json!({ "length": null }), "wrongKind length")?;
    refused(json!({ "dk": 9 }), "notFree dk")?;
    refused(json!({ "thread": 4 }), "notAmong thread")?;
    let formula = project.place("Screw", json!({ "part": SCREW, "follows": { "length": "plate + 8" } })).err().ok_or("it follows something")?;
    check(formula.contains("inside an assembly"), &format!("a thing has nothing to follow: {formula}"))?;

    let screw = project.place("Lid screw", json!({ "part": SCREW, "set": { "thread": "M4", "length": 16 } }))?;
    check(project.steps() == steps + 1 && project.held()? == [SCREW], "the screw and what it needs come in one change")?;
    check(project.host.part_faults(None).is_empty(), "and the list of parts is true")?;
    let (wrong, size) = project.drawn()?;
    // The plate is 40 by 40 by 8 from its corner, and the head stands on nought. A round head is drawn a little within its circle.
    check(wrong.is_empty() && size[..2].iter().all(|side| (43.2..=43.5).contains(side)) && size[2] == 24.0, &format!("it is 7 wide, with 16 below: {wrong:?} {size:?}"))?;
    let controls = project.host.controls_of_item(screw.clone(), None).ok_or("it has nothing to set")?;
    println!("  its controls: {}", controls.iter().map(|one| format!("{} = {}", one.name, one.literal)).collect::<Vec<_>>().join(", "));

    // The library moves on, and the project's own copy counts.
    project.host.set_library(newer.0.clone(), newer.1.clone())?;
    let one = project.files();
    let second = project.place("Another screw", json!({ "part": SCREW, "set": { "thread": "M2.5" } }))?;
    check(project.files() == one, "a second one copies and updates nothing")?;
    check(project.told(json!({ "part": SCREW }))?["held"] == true, "and it is known to be here")?;

    // Changed afterwards to what there is not, it is kept as it was.
    let set = |name: &str, literal: &str| SceneChange {
        items: vec![SceneItemChange { item: second.clone(), change: SceneTrait::Value { value: SceneValue { name: name.to_owned(), literal: Some(literal.to_owned()) } } }],
        ..change(&[])
    };
    let name = &controls.iter().find(|one| one.name.ends_with("length")).ok_or("there is no length")?.name;
    let answer = project.propose(set(name, "70"), Vec::new())?;
    println!("  70 long comes to {answer:?}");
    check(matches!(&answer, SceneAnswer::Worse { why: Some(why), .. } if why.contains("length")), "a wrong value is refused by name")?;
    check(matches!(project.propose(set(name, "20"), Vec::new())?, SceneAnswer::Landed { .. }), "and a right one is taken")?;

    // A part with a joint in it has that to set as well, and is folded that far.
    let hinge = project.place("Hinge", json!({ "part": HINGE, "set": { "size": "25 x 25" } }))?;
    let turn = |literal: &str| SceneChange {
        items: vec![SceneItemChange { item: hinge.clone(), change: SceneTrait::Value { value: SceneValue { name: "Turn.position".to_owned(), literal: Some(literal.to_owned()) } } }],
        ..change(&[])
    };
    let is = |project: &Project| project.host.controls_of_item(hinge.clone(), None).and_then(|all| Some(all.into_iter().find(|one| one.name == "Turn.position")?.literal));
    check(is(project).as_deref() == Some("0"), &format!("a hinge can be turned: {:?}", is(project)))?;
    let before = project.places()?;
    let answer = project.propose(turn("-60"), Vec::new())?;
    check(matches!(answer, SceneAnswer::Landed { .. }), &format!("it turns: {answer:?}"))?;
    let after = project.places()?;
    // One leaf stands where it was, and the other has turned by those 60 degrees.
    let moved: Vec<_> = before.iter().zip(&after).filter(|(old, new)| old.iter().zip(*new).any(|(old, new)| (old - new).abs() > 1e-4)).collect();
    check(before.len() == after.len() && moved.len() == 1, &format!("one leaf turns and the other stays: {} of {}", moved.len(), before.len()))?;
    let trace: f64 = (0..3).flat_map(|row| (0..3).map(move |column| (row, column))).map(|(row, column)| moved[0].0[row * 4 + column] * moved[0].1[row * 4 + column]).sum();
    check((trace - 2.0).abs() < 1e-3, &format!("by as much as was said: {trace}"))?;
    check(project.host.part_faults(None).is_empty(), "as the same part")
}

fn writing(project: &Project) -> Result<(), Failure> {
    let steps = project.steps();
    let told = |asked: Value| -> Result<String, Failure> { Ok(project.told(asked)?["usda"].as_str().ok_or("there is no text")?.to_owned()) };
    let missing = "    def Xform \"One\" (\n        references = @./parts/rev0/iso-9999/part.usda@\n    )\n    {\n    }\n";
    let why = project.write(&[("main.usda", &assembly(missing))]).err().ok_or("it lands")?;
    check(why.to_string().contains("rev0/iso-9999") && project.steps() == steps, &format!("a file that names a part that is not there is refused: {why}"))?;

    let screw = told(json!({ "part": SCREW, "name": "Screw", "set": { "thread": "M4" }, "follows": { "length": "plate + 8" } }))?;
    let washer = told(json!({ "part": WASHER, "name": "Washer" }))?;
    let second = told(json!({ "part": SCREW, "name": "Screw_2", "set": { "thread": "M4" }, "follows": { "length": "plate + 8" } }))?;
    let again = "def \"Screw_3\" (\n    references = </World/Screw>\n)\n{\n    double3 xformOp:translate = (20, 20, 0)\n    uniform token[] xformOpOrder = [\"xformOp:translate\"]\n}\n";
    let answer = project.write(&[("main.usda", &assembly(&format!("{screw}{washer}{second}")))])?;
    check(matches!(answer, SceneAnswer::Landed { .. }), &format!("what find_part writes lands: {answer:?}"))?;
    check(project.held()? == [SCREW, WASHER] && project.steps() == steps + 1, "with its parts, in one change")?;
    let (wrong, size) = project.drawn()?;
    check(wrong.is_empty() && size[2] == 24.0, &format!("the screw is as long as the formula says: {wrong:?} {size:?}"))?;

    let answer = project.write(&[("main.usda", &assembly(&format!("{screw}{again}")))])?;
    check(matches!(answer, SceneAnswer::Landed { .. }), "the rest of that is not held up either")?;
    check(project.drawn()?.0.iter().any(|wrong| wrong.contains("Screw_3: sealed references")), "a copy that references a copy is named")?;

    // With a plate of 6 the screw would be 14 long, and there is none.
    let thin = assembly(&screw).replace("plate = 8", "plate = 6");
    // The rest of the assembly stands, so it lands like any other with something wrong in it, and what is wrong is named.
    check(matches!(project.write(&[("main.usda", &thin)])?, SceneAnswer::Landed { .. }), "the rest of it is not held up")?;
    let (wrong, _) = project.drawn()?;
    println!("  with a plate of 6: {}", wrong.join("; "));
    check(wrong.iter().any(|wrong| wrong.contains("Screw: notAmong length: 14")), "a formula that comes to no length is named")?;

    // A project that lacks something from before is not held up by it.
    let host = &project.host;
    check(matches!(host.change(project.page().view, change(&[("other.usda", &format!("{HEAD}{missing}}}\n"))]))?, SceneAnswer::Landed { .. }), "the person's own hand may")?;
    check(matches!(project.write(&[("plate.scad", "cube([40, 40, 8.5]);\n")])?, SceneAnswer::Landed { .. }), "other work goes on")?;
    check(host.part_faults(None).iter().any(|fault| fault.told == "missing rev0/iso-9999, used by One"), "and the fault is told")
}

/// The texts between the fences of the guide, by the language that they are in.
fn blocks(guide: &str) -> Vec<(&str, &str)> {
    guide.split("```").skip(1).step_by(2).filter_map(|block| block.split_once('\n')).collect()
}

fn guide(project: &Project) -> Result<(), Failure> {
    let pack: Value = serde_json::from_str(&std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../content/pack.json"))?)?;
    let blocks = blocks(pack["guides"]["find_part"].as_str().ok_or("there is no guide")?);
    let [("usda", screw), ("usda", hinge), ("usda", sheet), ("scad", model)] = blocks[..] else { return Err(format!("the guide has {} texts", blocks.len()).into()) };
    let clip = "    def Xform \"Clip\" (\n        references = @./parts/own/cable-clip/part.usda@\n    )\n    {\n        custom double tau:part:params:cable = 8\n    }\n";
    let own = [("parts/own/cable-clip/part.usda", sheet), ("parts/own/cable-clip/model.scad", model)];
    let answer = project.write(&[("main.usda", &assembly(&format!("{screw}{hinge}{clip}"))), own[0], own[1]])?;
    check(matches!(answer, SceneAnswer::Landed { .. }), &format!("what the guide shows lands: {answer:?}"))?;
    check(project.held()? == [OWN, HINGE, SCREW], "with the hinge, and the screw that both need")?;
    let (wrong, _) = project.drawn()?;
    check(wrong.is_empty(), &format!("and all of it is built: {wrong:?}"))?;
    let answer = project.told(json!({ "part": HINGE }))?;
    check(answer["fasten"].as_str().is_some_and(|told| told.contains("Leaf/Seat, Swing/Seat")), &format!("a hinge tells how it is held: {}", answer["fasten"]))?;
    let told = project.told(json!({ "part": OWN, "set": { "cable": 13 } }))?;
    check(told["refused"].as_str().is_some_and(|told| told.contains("above cable: 13; 3 to 12")), &format!("an own part has its ends: {told}"))?;
    check(project.told(json!({ "query": "cable clip" }))?["parts"][0]["part"] == OWN, "and is found")?;
    project.place("Clip", json!({ "part": OWN, "set": { "cable": 4 } }))?;
    let by_hand = [(format!("parts/{SCREW}/model.scad"), "cube(1);\n".to_owned())];
    let answer = project.write(&[(&by_hand[0].0, &by_hand[0].1)])?;
    check(!matches!(answer, SceneAnswer::Landed { .. }), "the copies stay closed")
}

fn main() -> Result<(), Failure> {
    let root: PathBuf = std::env::args().nth(1).ok_or("name an empty folder")?.into();
    std::fs::create_dir_all(&root)?;
    check(std::fs::read_dir(&root)?.next().is_none(), "the folder is empty")?;
    let hundred = Index::read(&std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("examples/warehouse-find/library.json"))?)?;
    let (old, new) = (library(&root, 1)?, library(&root, 2)?);

    println!("The assistant asks for parts");
    finding(&Project::start(&root, "finding", &old)?)?;
    finding_among(&root, &hundred, &old)?;
    println!("It places one beside the model");
    placing(&Project::start(&root, "placing", &old)?, &new)?;
    println!("It writes an assembly");
    writing(&Project::start(&root, "writing", &old)?)?;
    println!("It does what its guide shows");
    guide(&Project::start(&root, "guide", &old)?)?;
    println!("All of it is so");
    Ok(())
}

/// The same question among a hundred parts.
fn finding_among(root: &Path, hundred: &Index, old: &(String, String)) -> Result<(), Failure> {
    let project = Project::start(root, "hundred", &(hundred.text(), old.1.clone()))?;
    let found = project.told(json!({ "query": "M4 16 cap screw" }))?;
    let parts = found["parts"].as_array().ok_or("there are no parts")?;
    check(parts.len() == 5 && parts[0]["part"] == SCREW, &format!("the screw comes first of a hundred: {:?}", parts.iter().map(|part| &part["part"]).collect::<Vec<_>>()))?;
    println!("  five of a hundred in {} bytes", found.to_string().len());
    Ok(())
}
