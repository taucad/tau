//! Holds the list of parts, the JSON of a use and the file for other programs against projects that place parts of the library.
//!
//! `cargo run --release --example warehouse_list -- ../content/parts`
//!
//! The datasheets are the library's own. In the place of each model stands a block in OpenSCAD that takes the same values, so
//! that this needs no other kernel. The projects are the one of `specs/warehouse-lean/Bom.lean`, and one with a bolt that is
//! written in several ways.

use std::process::ExitCode;

use openusd::sdf::{Path, SpecType};
use openusd::usd::{PrimPredicate, Stage};
use openusd::vt::Value as UsdValue;
use rev_zero_core::warehouse::datasheet;
use rev_zero_core::warehouse::json::{self, Use};
use rev_zero_core::warehouse::pin::offered;
use rev_zero_core::warehouse::store::{self, Files, Library, PartsWish, index_of};
use rev_zero_core::{Design, Engine, ExportFormat, BomEdit, BomLine, BomList, BomSaid, BomSubject, PartWay, ProjectFile};
use serde_json::{Value, json};

type Failure = Box<dyn std::error::Error>;

const PARTS: [&str; 5] = ["iso-4762", "iso-7089", "raspberry-pi-pico", "cyw43439", "pin-header"];
const BRACKET: &str = "width = 30;\ncube([width, 20, 4]);\n";
const HEAD: &str = "#usda 1.0\n(\n    defaultPrim = \"World\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\ndef Xform \"World\"\n{\n";

/// The library as a project holds it.
fn library(root: &str) -> Result<Files, Failure> {
    let mut shelf = Files::new();
    for part in PARTS {
        let sheet = std::fs::read_to_string(format!("{root}/{part}/part.usda"))?.replace("@./model.ts@", "@./model.scad@");
        let model = match part {
            "iso-4762" => "d = 3; // mm\nlength = 12; // mm\ntranslate([0, 0, -length]) cylinder(d = d, h = length);\n",
            "iso-7089" => "h = 0.5; // mm\ncylinder(d = 7, h = h);\n",
            _ => "cube([51, 21, 1]);\n",
        };
        shelf.insert(format!("rev0/{part}/part.usda"), sheet.into_bytes());
        shelf.insert(format!("rev0/{part}/model.scad"), model.as_bytes().to_vec());
    }
    let (index, wrong) = index_of("rev0", 1, shelf.clone());
    if !wrong.is_empty() {
        return Err(wrong.join("; ").into());
    }
    let (lines, needs) = offered(&index);
    let wish = PartsWish::Take { parts: lines.iter().map(|line| line.name.clone()).collect() };
    let library = Library::of_project(vec![("rev0".to_owned(), "app".to_owned())], lines, needs, shelf);
    let empty = Files::new();
    let taken = store::change(&store::Project { tree: &empty, uses: &[], library: Some(&library), history: &|_| None }, &wish);
    let taken = taken.map_err(|refusal| refusal.told)?;
    let mut files: Files = taken.into_iter().filter_map(|file| Some((file.path, file.bytes?))).collect();
    files.insert("bracket.scad".to_owned(), BRACKET.as_bytes().to_vec());
    Ok(files)
}

fn lock_pin(library: &Files, part: &str) -> Option<String> {
    let lock: Value = serde_json::from_slice(library.get(store::LOCK)?).ok()?;
    Some(lock["parts"][part]["pin"].as_str()?.to_owned())
}

struct Project {
    engine: Engine,
    text: String,
    errors: Vec<String>,
}

impl Project {
    fn open(library: &Files, prims: &str) -> Result<Self, Failure> {
        let text = format!("{HEAD}{prims}}}\n");
        let engine = Engine::new(64 << 20, None);
        engine.set_entry("main.usda".to_owned());
        let main = ("main.usda".to_owned(), text.clone().into_bytes());
        engine.set_files(library.clone().into_iter().chain([main]).map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes) }).collect());
        let build = engine.build(text.clone(), Vec::new(), Vec::new())?;
        Ok(Self { engine, text, errors: [build.degradations, build.warnings].concat() })
    }

    fn bom(&self, file: Option<Vec<u8>>) -> Result<BomList, Failure> {
        Ok(self.engine.bom(self.text.clone(), Vec::new(), file, Design::Printing)?)
    }

    fn say(&self, file: Option<Vec<u8>>, edits: Vec<BomEdit>) -> Result<BomSaid, Failure> {
        Ok(self.engine.bom_say(self.text.clone(), Vec::new(), file, Design::Printing, edits)?)
    }

    fn uses(&self) -> Result<Vec<Value>, Failure> {
        Ok(serde_json::from_str(&self.engine.part_uses(self.text.clone(), Vec::new())?)?)
    }
}

/// `2 Raspberry Pi Pico W` for each line.
fn lines(needed: &BomList) -> Vec<String> {
    needed.entries.iter().map(|line| {
        let what = line.package.as_ref().and_then(|package| package.designation.clone());
        format!("{} {} ({})", line.count, what.unwrap_or_else(|| line.title.clone()), if line.line == BomLine::Unclear { "nobody knows" } else { "known" })
    }).collect()
}

struct Checks(bool);

impl Checks {
    fn same<T: PartialEq + std::fmt::Debug>(&mut self, what: &str, found: T, wanted: T) {
        let good = found == wanted;
        self.0 &= good;
        println!("{} {what}", if good { "ok  " } else { "FAIL" });
        if !good {
            println!("     found  {found:?}\n     wanted {wanted:?}");
        }
    }
}

fn bolt(name: &str, variants: &str, body: &str) -> String {
    format!("def Xform \"{name}\" (\n references = @./parts/rev0/iso-4762/part.usda@\n variants = {{ {variants} }}\n)\n{{\n{body}\n}}\n")
}

fn of_the_brief(library: &Files, checks: &mut Checks) -> Result<(), Failure> {
    let board = |name: &str| {
        format!("def Xform \"{name}\" (\n references = @./parts/rev0/raspberry-pi-pico/part.usda@\n variants = {{ string wireless = \"true\" }}\n)\n{{\n}}\n")
    };
    let length = "custom double tau:part:params:length = 12";
    let bracket = |name: &str| {
        let bolts = ["Bolt_1", "Bolt_2"].map(|name| bolt(name, "string thread = \"M3\"", length)).concat();
        format!("def Xform \"{name}\" (\n payload = @./bracket.scad@\n)\n{{\n{bolts}}}\n")
    };
    let project = Project::open(library, &[board("Pico_1"), bracket("Bracket_1"), board("Pico_2"), bracket("Bracket_2")].concat())?;
    checks.same("the project of the brief builds", project.errors.clone(), Vec::new());
    let needed = project.bom(None)?;
    checks.same("it has three lines", lines(&needed), ["2 SC0918 (known)", "2 Bracket (known)", "4 ISO 4762 - M3 x 12 - 12.9 (known)"].map(str::to_owned).to_vec());
    let json: Value = serde_json::from_str(&needed.json)?;
    let json = &json["parts"];
    let bolt = &json[2];
    checks.same("the bolt's line says who made it and under which licence", (&bolt["licence"], &bolt["author"], &bolt["part"]), (&json!("Apache-2.0"), &json!("Rev0"), &json!("rev0/iso-4762")));
    checks.same("and its values by their labels", (&bolt["set"]["thread"], &bolt["set"]["length"], &bolt["set"]["material"]), (&json!("M3"), &json!(12), &json!("12.9")));
    checks.same("the board's line has its weight and its shop", (&json[0]["mass"], &json[0]["supply"]["maker"]["name"]), (&json!(0.004), &json!("Raspberry Pi approved resellers")));
    checks.same("a board is known by what is drawn of itself, and not by its chip", needed.entries[0].names.clone(),
        ["/World/Pico_1/Board", "/World/Pico_2/Board"].map(str::to_owned).to_vec());
    // The person's pick goes before the word of the datasheet (D613), and what is in a thing that is made is bought.
    let printed = BomEdit { of: BomSubject::Pieces { names: vec!["/World/Pico_1".to_owned()] }, word: Some("way".to_owned()), value: Some("3d-printing".to_owned()) };
    let BomSaid::File { bytes } = project.say(None, vec![printed.clone()])? else { return Err("nothing was written".into()) };
    checks.same("to say it again changes nothing", project.say(bytes.clone(), vec![printed])?, BomSaid::Same);
    let made = project.bom(bytes)?;
    let titles: Vec<_> = made.entries.iter().map(|line| (line.count, line.title.as_str())).collect();
    checks.same("a board that is made is a line of its own, and its chip is bought", titles,
        vec![(1, "Raspberry Pi Pico W"), (1, "Wi-Fi and Bluetooth chip"), (2, "Bracket"), (4, "Socket head cap screw"), (1, "Raspberry Pi Pico W")]);
    Ok(())
}

fn one_bolt_in_many_ways(library: &Files, checks: &mut Checks) -> Result<(), Failure> {
    let length = "custom double tau:part:params:length = 16";
    let label = "custom string tau:part:params:thread = \"M4\"";
    let prims = [
        bolt("Bolt_1", "string thread = \"M4\"\n string material = \"12_9\"", length),
        bolt("Bolt_2", "string material = \"12_9\"\n string thread = \"M4\"", &format!("{length}\n{label}")),
        bolt("Bolt_3", "string thread = \"M4\"", &format!("{label}\n{length}")),
        bolt("Printed", "string thread = \"M4\"", &format!("{length}\ncustom token tau:part:made = \"3d-printing\"")),
        bolt("Wrong", "string thread = \"M3\"", "custom double tau:part:params:length = 35"),
    ];
    let project = Project::open(library, &prims.concat())?;
    let needed = project.bom(None)?;
    let found: Vec<_> = needed.entries.iter().map(|line| (line.count, line.way)).collect();
    checks.same("three ways to write a bolt are one line, and a printed one is another", found, vec![(3, Some(PartWay::Bought)), (1, Some(PartWay::Printing))]);
    checks.same("one that is wrong is told, and is on no line", needed.gaps.iter().map(|gap| gap.title.as_str()).collect(), vec!["Wrong"]);
    let package = needed.entries.first().and_then(|line| line.package.clone());
    checks.same("the line has the pin of the lock file", package.and_then(|package| package.pin), lock_pin(library, "rev0/iso-4762"));
    Ok(())
}

/// From JSON to a prim, through the engine, and back.
fn there_and_back(library: &Files, checks: &mut Checks) -> Result<(), Failure> {
    let read = |library: &Files| {
        let library = library.clone();
        move |place: &str| library.get(&format!("parts/{place}")).cloned()
    };
    let sheet = |part: &str| datasheet::open(&format!("rev0/{part}/part.usda"), read(library));
    let uses = [
        json!({ "name": "Bolt_1", "part": "rev0/iso-4762", "set": { "length": 16, "thread": "M4" }, "place": { "translate": [10, 0.000_001, -5.25] } }),
        json!({ "name": "Bolt_2", "part": "rev0/iso-4762", "set": { "length": 16, "thread": "M2.5", "material": "A2-70" }, "follows": { "length": "plate + 8" },
            "place": { "translate": [0, 0, 0], "rotate": [90, 0, 12.5], "follows": { "translate": "[plate, 0, 0]" } } }),
        json!({ "name": "Pico", "part": "rev0/raspberry-pi-pico", "set": { "headers": true, "wireless": true }, "place": { "translate": [0, 0, 0] },
            "made": "3d-printing", "supply": { "shop": { "name": "A \"shop\"", "pack": 5, "sku": "0-1", "url": "https://example.com" } } }),
        json!({ "name": "As_it_is", "part": "rev0/iso-4762", "set": {}, "place": { "translate": [0, 0, 0] } }),
    ];
    let mut prims = "custom double tau:part:params:plate = 8 (\n customData = { dictionary tau = { string unit = \"mm\" } }\n)\n".to_owned();
    for one in &uses {
        let one = Use::read(one)?;
        prims += &one.usda(&sheet(one.part.trim_start_matches("rev0/"))?)?;
    }
    let project = Project::open(library, &prims)?;
    checks.same("what was written from JSON builds", project.errors.clone(), Vec::new());
    let found = project.uses()?;
    for one in &uses {
        let back = found.iter().find(|found| found["name"] == one["name"] && found["path"] == json!(format!("/World/{}", one["name"].as_str().unwrap_or_default())));
        let back = back.cloned().map(|mut back| {
            back.as_object_mut().map(|fields| fields.remove("path"));
            back
        });
        // A place that follows the plate has the number that came out.
        let mut wanted = one.clone();
        if one["name"] == json!("Bolt_2") {
            wanted["place"]["translate"] = json!([8, 0, 0]);
        }
        checks.same(&format!("{} comes back from USD as it was", one["name"]), back, Some(wanted));
    }

    let bolt = sheet("iso-4762")?;
    let refused = |set: Value| Use::read(&json!({ "name": "Bolt", "part": "rev0/iso-4762", "set": set })).and_then(|one| one.usda(&bolt)).unwrap_or_else(|reason| reason);
    checks.same("a number for a choice is refused", refused(json!({ "thread": 4, "length": 16 })), "Bolt: wrongKind thread".to_owned());
    checks.same("a label that is not there is refused", refused(json!({ "thread": "M7" })), "Bolt: notAmong thread".to_owned());
    checks.same("so is a length that does not fit", refused(json!({ "thread": "M3", "length": 35 })), "Bolt: above length: 35; 5 to 30 mm with thread M3".to_owned());
    checks.same("and a name that USD does not take", Use::read(&json!({ "name": "Lid screw", "part": "rev0/iso-4762" })).and_then(|one| one.usda(&bolt)).is_err(), true);

    let whole = json::datasheet("rev0/iso-4762", &bolt, &[("thread".to_owned(), rev_zero_core::PartValue::Text("M4".to_owned()))]).unwrap_or_default();
    let length = whole["parameters"].as_array().and_then(|all| all.iter().find(|one| one["name"] == json!("length"))).cloned().unwrap_or_default();
    checks.same("the datasheet as JSON has the ends that go with a choice", (&length["least"], &length["most"], &length["unit"]), (&json!(6), &json!(40), &json!("mm")));
    checks.same("and the licence", &whole["licence"], &json!("Apache-2.0"));
    Ok(())
}

/// The file for other programs has what the datasheets say, and leaves nothing to choose.
fn shared(library: &Files, checks: &mut Checks) -> Result<(), Failure> {
    let prims = bolt("Bolt", "string thread = \"M2_5\"", "custom double tau:part:params:length = 16");
    let project = Project::open(library, &prims)?;
    let bytes = project.engine.export(project.text.clone(), Vec::new(), ExportFormat::Usdz)?;
    let place = std::env::temp_dir().join(format!("warehouse-list-{}.usdz", std::process::id()));
    std::fs::write(&place, bytes)?;
    let stage = Stage::builder().open(&place.to_string_lossy())?;
    let prim = stage.prim("/World/Bolt")?;
    let get = |name: &str| prim.attribute(name).get::<UsdValue>().ok().flatten();
    let text = |name: &str| match get(name) {
        Some(UsdValue::String(text)) => text,
        Some(UsdValue::Token(text)) => text.as_str().to_owned(),
        other => format!("{other:?}"),
    };
    checks.same("a shared bolt has its label, its order and its licence", ["tau:part:params:thread", "tau:part:designation", "tau:part:licence", "tau:part:made"].map(text),
        ["M2.5", "ISO 4762 - {thread} x {length} - {material}", "Apache-2.0", "bought"].map(str::to_owned));
    checks.same("and its length and head", [get("tau:part:params:length"), get("tau:part:params:dk")].map(|value| format!("{value:?}")), [16.0, 4.5].map(|n| format!("{:?}", Some(UsdValue::Double(n)))));
    let layer = stage.root_layer();
    let layer = layer.borrow();
    let mut choices = Vec::new();
    for prim in stage.prim("/")?.filtered_descendants(PrimPredicate::ALL)? {
        let path: Path = prim?.path().clone();
        for field in ["variantSelection", "variantSetNames"] {
            if layer.data().spec_type(&path) == Some(SpecType::Prim) && layer.data().try_field(&path, field)?.is_some() {
                choices.push(format!("{path} {field}"));
            }
        }
    }
    checks.same("and nothing is left to choose", choices, Vec::new());
    std::fs::remove_file(&place)?;

    let wrong = Project::open(library, &bolt("Bolt", "string thread = \"M3\"", "custom double tau:part:params:length = 35"))?;
    checks.same("a model with a part that is wrong is not shared", wrong.engine.export(wrong.text.clone(), Vec::new(), ExportFormat::Usdz).is_err(), true);
    Ok(())
}

fn main() -> ExitCode {
    let run = || -> Result<bool, Failure> {
        let library = library(&std::env::args().nth(1).ok_or("name the folder of the library")?)?;
        let mut checks = Checks(true);
        of_the_brief(&library, &mut checks)?;
        one_bolt_in_many_ways(&library, &mut checks)?;
        there_and_back(&library, &mut checks)?;
        shared(&library, &mut checks)?;
        Ok(checks.0)
    };
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            println!("FAIL {error}");
            ExitCode::FAILURE
        }
    }
}
