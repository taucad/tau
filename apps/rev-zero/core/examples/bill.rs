//! Holds the bill of materials against a small project made in every way: what is on it, what follows from what is said of its
//! pieces, and what two people who say things apart come to (docs/decisions/bill-of-materials.md).
//!
//! `cargo run --release --example bill`

use std::process::ExitCode;

use rev_zero_core::{
    BomEdit, BomLine, BomList, BomPlaced, BomRefusal, BomSaid, BomSubject, BomUnread, Design, Engine, ProjectFile, bom_table, bring_facts,
};
use serde_json::{Value, json};

type Failure = Box<dyn std::error::Error>;
type File = Option<Vec<u8>>;

const HEAD: &str = "#usda 1.0\n(\n    defaultPrim = \"World\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\ndef Xform \"World\"\n{\n";
const SHAPES: [(&str, &str); 5] = [
    ("post.scad", "cube([90, 45, 1200]);\n"),
    ("rail.scad", "cube([800, 45, 90]);\n"),
    ("knob.scad", "cylinder(d = 20, h = 15);\n"),
    ("block.scad", "cube([40, 30, 12.3]);\n"),
    ("motor.scad", "cube([28, 28, 20]);\n"),
];

struct Project {
    engine: Engine,
    text: String,
}

impl Project {
    fn of(prims: &[(&str, &str)]) -> Self {
        let one = |(name, file): &(&str, &str)| format!("def Xform \"{name}\" (\n payload = @./{file}@\n)\n{{\n}}\n");
        let text = format!("{HEAD}{}}}\n", prims.iter().map(one).collect::<String>());
        let engine = Engine::new(64 << 20, None);
        engine.set_entry("main.usda".to_owned());
        let main = ("main.usda", text.as_str());
        engine.set_files(SHAPES.into_iter().chain([main]).map(|(path, text)| ProjectFile { path: path.to_owned(), bytes: Some(text.as_bytes().to_vec()) }).collect());
        Self { engine, text }
    }

    fn list(&self, file: &File) -> Result<BomList, Failure> {
        Ok(self.engine.bom(self.text.clone(), Vec::new(), file.clone(), Design::Realistic)?)
    }

    fn say(&self, file: &File, edits: &[(&str, &str, Option<&str>)]) -> Result<BomSaid, Failure> {
        let edit = |(of, word, value): &(&str, &str, Option<&str>)| BomEdit {
            of: if of.contains(':') { BomSubject::Fact { about: (*of).to_owned() } } else { BomSubject::Pieces { names: vec![(*of).to_owned()] } },
            word: (!word.is_empty()).then(|| (*word).to_owned()),
            value: value.map(str::to_owned),
        };
        Ok(self.engine.bom_say(self.text.clone(), Vec::new(), file.clone(), Design::Realistic, edits.iter().map(edit).collect())?)
    }

    /// The file with all of it said.
    fn said(&self, file: &File, edits: &[(&str, &str, Option<&str>)]) -> Result<File, Failure> {
        match self.say(file, edits)? {
            BomSaid::File { bytes } => Ok(bytes),
            other => Err(format!("{edits:?} came to {other:?}").into()),
        }
    }
}

fn lines(list: &BomList) -> Vec<String> {
    let one = |entry: &rev_zero_core::BomEntry| {
        let to = entry.to.as_ref().map(|to| format!(" to {to}")).unwrap_or_default();
        format!("{} {} {:?}{to}", entry.count, entry.title, entry.line)
    };
    list.entries.iter().map(one).collect()
}

fn stock(list: &BomList) -> Vec<String> {
    list.stock.iter().map(|one| format!("{}{}: {}", one.count.map(|count| format!("{count} ")).unwrap_or_default(), one.title, one.amount)).collect()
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

fn all(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| (*word).to_owned()).collect()
}

fn facts(file: &File) -> Value {
    file.as_ref().and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok()).map(|file| file["facts"].clone()).unwrap_or_default()
}

fn run() -> Result<bool, Failure> {
    let mut checks = Checks(true);
    let prims = [
        ("Post_1", "post.scad"), ("Post_2", "post.scad"), ("Post_3", "post.scad"), ("Rail", "rail.scad"), ("Knob_1", "knob.scad"), ("Knob_2", "knob.scad"),
        ("Block", "block.scad"), ("Motor", "motor.scad"),
    ];
    let project = Project::of(&prims);

    // Nobody said how, and nothing is told as to make.
    let bare = project.list(&None)?;
    checks.same("without a word nobody can say how", bare.entries.iter().all(|entry| entry.line == BomLine::Unclear), true);
    checks.same("and there is nothing to make things from", stock(&bare), Vec::new());

    let ways = [
        ("Post", "way", Some("woodworking")), ("Rail", "way", Some("woodworking")), ("Knob", "way", Some("3d-printing")), ("Block", "way", Some("cnc-machining")),
        ("Motor", "way", Some("bought")), ("Motor", "sku", Some("M-28")), ("Motor", "pack", Some("4")),
    ];
    let file = project.said(&None, &ways)?;
    checks.same("what is said of all copies is said of their row", facts(&file)["row:/World/Post"].clone(), json!({ "way": "woodworking" }));
    let made = project.list(&file)?;
    checks.same("each way has its lines", lines(&made), all(&["3 Post Make", "1 Rail Make", "2 Knob Make", "1 Block Make", "1 Motor Buy"]));
    checks.same("and what they are made from", stock(&made), all(&["PLA, filament: about 6 g", "1 Aluminium 6061, block: 19 x 36 x 46 mm", "1 90 x 45: 4.8 m"]));
    checks.same("a pack is bought whole", made.entries.last().map(|entry| (entry.pack, entry.packs, entry.sku.clone())), Some((Some(4), Some(1), Some("M-28".to_owned()))));
    checks.same("what is assumed is told as that", made.entries.iter().map(|entry| entry.is_assumed).collect::<Vec<_>>(), vec![true, true, true, true, false]);

    // Machines and suppliers.
    let makers = [
        ("target:Shed saw", "kind", Some("machine")), ("target:Shed saw", "woodworking", Some("yes")), ("target:Carpenter", "kind", Some("supplier")),
        ("target:Carpenter", "woodworking", Some("yes")), ("way:woodworking", "to", Some("Shed saw")), ("/World/Post_2", "to", Some("Carpenter")),
    ];
    let given = project.said(&file, &makers)?;
    let list = project.list(&given)?;
    checks.same("one post goes to the carpenter and the rest as is usual", lines(&list)[..3].to_vec(), all(&["2 Post Make to Shed saw", "1 Post Make to Carpenter", "1 Rail Make to Shed saw"]));
    checks.same("whose wood is not bought here", stock(&list)[2..].to_vec(), all(&["1 90 x 45: 3.6 m"]));
    checks.same("each has its number of pieces", list.makers.iter().map(|maker| maker.pieces).collect::<Vec<_>>(), vec![3, 1]);
    let back = project.said(&given, &[("Post", "to", Some("nobody"))])?;
    checks.same("said of all, it is said once", (facts(&back)["piece:/World/Post_2"].clone(), facts(&back)["row:/World/Post"]["to"].clone()), (Value::Null, json!("nobody")));
    let some = project.said(&back, &[("/World/Post_1", "to", None)])?;
    checks.same("taken back for one, it stays for the others", [1, 2, 3].map(|at| facts(&some)[format!("piece:/World/Post_{at}")]["to"].clone()).to_vec(), vec![Value::Null, json!("nobody"), json!("nobody")]);
    let gone = project.list(&project.said(&given, &[("target:Carpenter", "", None)])?)?;
    let missing = gone.entries.iter().find(|entry| entry.to.as_deref() == Some("Carpenter")).map(|entry| entry.placed);
    checks.same("what goes to one that is no more is told, and its wood is bought", (missing, stock(&gone).last().cloned()), (Some(BomPlaced::Missing), Some("1 90 x 45: 4.8 m".to_owned())));

    let renamed = project.said(&given, &[("target:Carpenter", "name", Some("Bob & Co"))])?;
    checks.same("another name takes along what goes there", lines(&project.list(&renamed)?)[1].clone(), "1 Post Make to Bob & Co".to_owned());
    for (name, why) in [("Shed saw", "one that there is"), ("nobody", "the word for none")] {
        let refused = project.say(&given, &[("target:Carpenter", "name", Some(name))])?;
        checks.same(&format!("no two have one name, and {why} is refused"), matches!(refused, BomSaid::Refused { why: BomRefusal::Unclear { .. } }), true);
    }

    // Later versions of the model.
    let more = Project::of(&[&prims[..3], &[("Post_4", "post.scad")]].concat()).list(&given)?;
    checks.same("a new copy is made and given like its row", lines(&more), all(&["3 Post Make to Shed saw", "1 Post Make to Carpenter"]));
    checks.same("what is about nothing now is told", more.unused.iter().map(|one| one.title.clone()).collect::<Vec<_>>(), all(&["Rail", "Knob", "Block", "Motor"]));

    // What is refused.
    let unknown = project.say(&given, &[("Lid", "to", Some("Carpenter"))])?;
    checks.same("a piece that is not there is refused", unknown, BomSaid::Refused { why: BomRefusal::NoPiece { names: all(&["Lid"]) } });
    checks.same("so is a pack of none", matches!(project.say(&given, &[("Motor", "pack", Some("0"))])?, BomSaid::Refused { why: BomRefusal::Unclear { .. } }), true);
    for (text, why) in [("{\"schema\":2,\"facts\":{}}", BomUnread::Newer), ("[]", BomUnread::Broken), ("{\"facts\":[]}", BomUnread::Broken)] {
        let file = Some(text.as_bytes().to_vec());
        checks.same("a file that cannot be read is told and not written", (project.list(&file)?.unread, project.say(&file, &ways)?), (Some(why), BomSaid::Refused { why: BomRefusal::Unread { why } }));
    }
    let odd = Some(br#"{"schema":1,"later":5,"facts":{"colour:red":{"x":"y"},"piece:/World/Rail":{"way":"grown","to":7,"note":"n"}}}"#.to_vec());
    let kept: Value = serde_json::from_slice(&project.said(&odd, &[("Motor", "note", Some("two"))])?.ok_or("no file")?)?;
    checks.same("what is not known stays in the file", (kept["later"].clone(), kept["facts"]["colour:red"].clone(), kept["facts"]["piece:/World/Rail"]["to"].clone()), (json!(5), json!({ "x": "y" }), json!(7)));

    // Two people apart.
    let mine = project.said(&given, &[("Rail", "note", Some("sand it")), ("/World/Post_2", "to", None)])?;
    let theirs = project.said(&given, &[("Rail", "to", Some("Carpenter")), ("/World/Post_2", "note", Some("the long one"))])?;
    let both = bring_facts(given.clone(), mine.clone(), theirs.clone());
    checks.same("different words are brought together", (facts(&both)["row:/World/Rail"].clone(), facts(&both)["piece:/World/Post_2"].clone()),
        (json!({ "way": "woodworking", "note": "sand it", "to": "Carpenter" }), json!({ "note": "the long one" })));
    let clash = bring_facts(given.clone(), project.said(&given, &[("Rail", "to", Some("nobody"))])?, theirs.clone());
    checks.same("of one word the first is taken", facts(&clash)["row:/World/Rail"]["to"].clone(), json!("nobody"));
    checks.same("two first words make one file", facts(&bring_facts(None, file.clone(), project.said(&None, &[("Rail", "note", Some("x"))])?))["row:/World/Rail"].clone(), json!({ "way": "woodworking", "note": "x" }));
    checks.same("and when both take all back there is none", bring_facts(file.clone(), None, None), None);
    let all_back: Vec<_> = ["Post", "Rail", "Knob", "Block", "Motor"].map(|name| (name, "", None)).to_vec();
    checks.same("nothing said is no file", project.said(&file, &all_back)?, None);

    let table = String::from_utf8(bom_table(&project.list(&project.said(&given, &[("Rail", "note", Some("=1+1, \"x\""))])?)?))?;
    checks.same("the table starts no formula", table.lines().find(|line| line.contains("Rail")).is_some_and(|line| line.ends_with("\"'=1+1, \"\"x\"\"\"")), true);
    checks.same("and has every line", table.lines().count(), 1 + list.entries.len() + list.stock.len());
    Ok(checks.0)
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            println!("FAIL {error}");
            ExitCode::FAILURE
        }
    }
}
