//! Circuits written as scripts in tscircuit's words (D970), held against tscircuit itself and against the same circuits in USD.
//!
//! `cargo run --release --features scripts --example tscircuit -- <tscircuit core at da6ca1e>` does five things:
//!
//! 1. It reads every piece of JSX in tscircuit's own tests that stands alone, and compares parts, values, pins and nets with what
//!    tscircuit says of the piece. `tscircuit/answers.tsv` has the sum of each answer and where the piece is. The pieces themselves
//!    are in tscircuit's source, and nothing of it is kept here. A piece that comes out otherwise is named in `OTHERWISE` with the reason.
//! 2. It takes each of them on to the app's own reader of circuits and compares again, so nothing is lost on the way.
//! 3. It opens the scripts in `tscircuit/own` and the example `servo-on-a-board` as the app does: what a person is told, the same
//!    names as in the same circuit in USD, a pin that an assembly joins by its name, and what runs again after an edit.
//! 4. It gives scripts that must be refused, each with its line and its reason.
//! 5. It reads the script that the assistant is shown, and holds it to what the guide says of it.
//!
//! It fails when one of these is not so, or when a line differs from `tscircuit.txt` and `tscircuit/pieces.txt`. `-- --write` keeps
//! what it found. Without a path to tscircuit the first two are left out, and it says so.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::process::ExitCode;
use std::time::{Duration, Instant};

use rev_zero_core::electronics::circuit::{Kind, Stands};
use rev_zero_core::electronics::{OpenCircuit, Written, from_text};
use rev_zero_core::tscircuit::plainly;
use rev_zero_core::{Build, Design, DrawnPiece, Engine, EngineError, ListedTest, PartMesh, ProjectFile, TestPiece, TestRecord, Ways, mesh_name, needed_tests, tested_parts};
use sha2::{Digest as _, Sha256};

type Done<T> = Result<T, Box<dyn std::error::Error>>;

const KEPT: &str = "examples/tscircuit.txt";
const PIECES: &str = "examples/tscircuit/pieces.txt";
const ANSWERS: &str = "examples/tscircuit/answers.tsv";
const OWN: &str = "examples/tscircuit/own";
const SERVO: &str = "../content/examples/servo-on-a-board";
const SERVO_USD: &str = "../content/examples/servo-on-a-pico";

/// The pieces that Rev0 reads and that come out otherwise than in tscircuit, each with the reason.
const OTHERWISE: [(&str, &str); 6] = [
    ("components/normal-components/connector-rectangular-body-inference.test.tsx", "Two pads say that they are pin 5. tscircuit counts the pin twice. Here it is one pin with two pads"),
    ("components/primitive-components/schematic-symbol-schRotation.test.tsx", "tscircuit refuses the angle at which a symbol is drawn, and leaves the part out. Here nothing is drawn so, which is told"),
    ("components/primitive-components/solderpaste-caching.test.tsx", "tscircuit takes the circuit from a store of its own here, and it comes back without its name and its pins"),
    ("footprint/footprint-missing-library-prefix-invalid-prop-error.test.tsx", "The footprint is none that either knows. tscircuit gives the capacitor four pins. Here it has its two, and that is told"),
    ("repros/repro-c1526234-rotated-component-bounds.test.tsx", "Four pads say that they are the pins 30, 31, 34 and 35. tscircuit adds the pins 1 to 4, which have no pad. Here there are the four"),
    ("repros/repro109-non-overlapping-composite-pin-ambiguous.test.tsx", "Two pads say that they are one pin. tscircuit counts it twice. Here it is one pin with two pads"),
];

/// What has to be refused, and the words that have to be in the reason.
const REFUSED: [(&str, &str, &str); 22] = [
    ("a word of tscircuit that is not read yet", "<board>\n  <opamp name=\"U1\" />\n</board>", "Line 4: Rev0 cannot model <opamp> yet"),
    ("no word of tscircuit", "<board>\n  <resistr name=\"R1\" resistance=\"1k\" />\n</board>", "Line 4: <resistr> is no word of tscircuit"),
    ("no property", "<board>\n  <resistor name=\"R1\" resistance=\"1k\" ohms={3} />\n</board>", "Line 4: <resistor> has no property “ohms”"),
    ("a property that would change the circuit", "<board>\n  <chip name=\"U1\" footprint=\"soic8\" spiceModel={{}} />\n</board>", "Line 4: Rev0 does not read “spiceModel” of <chip> yet"),
    ("a part that is left off", "<board>\n  <resistor name=\"R1\" resistance=\"1k\" doNotPlace />\n</board>", "Line 4: Rev0 does not read “doNotPlace”"),
    ("a value that is none", "<board>\n  <resistor name=\"R1\" resistance=\"ten\" />\n</board>", "Line 4: “resistance” of <resistor> has to be a number"),
    ("a value that is missing", "<board>\n  <resistor name=\"R1\" />\n</board>", "Line 4: <resistor> needs resistance"),
    ("no ohms at all", "<board>\n  <resistor name=\"R1\" resistance={0} />\n</board>", "Line 4: R1 has a resistance of 0"),
    ("a battery without volts", "<board>\n  <battery name=\"BT1\" />\n</board>", "Line 4: BT1 needs a voltage"),
    ("a source of a wave", "<board>\n  <voltagesource name=\"V1\" voltage=\"5V\" frequency=\"1kHz\" waveShape=\"sinewave\" />\n</board>", "Line 4: V1 gives a wave"),
    ("a function where a value belongs", "<board>\n  <resistor name=\"R1\" resistance=\"1k\" pcbX={() => 3} />\n</board>", "Line 4: "),
    ("no such pin", "<board>\n  <resistor name=\"R1\" resistance=\"1k\" />\n  <trace from=\"R1.pin7\" to=\"net.GND\" />\n</board>", "Line 5: There is no pin “R1.pin7”"),
    ("two parts of one name", "<board>\n  <resistor name=\"R1\" resistance=\"1k\" />\n  <resistor name=\"R1\" resistance=\"2k\" />\n</board>", "Line 5: Two parts are called R1"),
    ("names that USD cannot tell apart", "<board>\n  <resistor name=\"R-1\" resistance=\"1k\" />\n  <resistor name=\"R_1\" resistance=\"2k\" />\n</board>", "Line 5: R_1 would have the name R_1"),
    ("pins that nobody knows", "<board>\n  <chip name=\"U1\" footprint=\"nothing3000\" />\n</board>", "Line 4: The pins of U1 are not known"),
    ("a button with four loose legs", "<board>\n  <pushbutton name=\"B1\" footprint=\"pushbutton\" />\n</board>", "Line 4: B1 has 4 legs"),
    ("a switch of another kind", "<board>\n  <switch name=\"S1\" type=\"spdt\" />\n</board>", "Line 4: S1 "),
    ("a pin of the library by another number", "<board>\n  <chip name=\"U1\" manufacturerPartNumber=\"Raspberry Pi Pico WH\" pinLabels={{ pin19: 'GP15' }} />\n</board>", "Line 4: U1: pin 19 is GP14 in the library"),
    ("ground and power at once", "<board>\n  <resistor name=\"R1\" resistance=\"1k\" connections={{ pin1: 'net.A', pin2: 'net.B' }} />\n  <net name=\"A\" isGroundNet />\n  <net name=\"C\" isPowerNet />\n  <trace from=\"net.A\" to=\"net.C\" />\n</board>", "One net is said to be ground and power"),
    ("two boards", "<>\n  <board />\n  <board />\n</>", "The script gives 2 things"),
    ("a text that is no script", "<board>\n  <resistor name=\"R1\"\n</board>", "Line "),
    ("a mistake of the script", "<board>\n  {nobody.map((one) => <net name={one} />)}\n</board>", "Line 4: Can't find variable: nobody"),
];

fn sum(bytes: &[u8]) -> String {
    Sha256::digest(bytes)[..8].iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A piece or a circuit alone, as the script that gives it. Its first line is the script's third.
fn script(piece: &str) -> String {
    format!("export default () => (\n  // What follows is given.\n{piece}\n);\n")
}

fn alone(name: &str, text: &str) -> Result<String, String> {
    plainly(name, &|path| (path == name).then(|| text.to_owned()))
}

fn engine(entry: &str, files: Vec<ProjectFile>) -> Engine {
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry.to_owned());
    engine.set_files(files);
    engine
}

fn folder(path: &str) -> Done<Vec<ProjectFile>> {
    let mut files = Vec::new();
    for file in fs::read_dir(path)? {
        let path = file?.path();
        if path.is_file() {
            files.push(ProjectFile { path: path.file_name().ok_or("no name")?.to_string_lossy().into_owned(), bytes: Some(fs::read(&path)?) });
        }
    }
    Ok(files)
}

// ---- The pieces of tscircuit

/// What a circuit says in few words: each part with its pins, and each set of pins that is one net. Names are those of USD.
#[derive(Debug, Default, PartialEq)]
struct Few {
    parts: BTreeMap<String, BTreeSet<String>>,
    nets: BTreeSet<BTreeSet<String>>,
}

/// As [`plainly`] writes it.
fn few_of_plain(text: &str) -> Few {
    let name = |name: &str| -> String {
        let one = |name: &str| name.chars().enumerate().map(|(at, c)| if c == '_' || c.is_ascii_alphabetic() || at > 0 && c.is_ascii_digit() { c } else { '_' }).collect::<String>();
        name.split('/').map(one).collect::<Vec<_>>().join("/")
    };
    // Behind its name a part has its kind and its values, each one word.
    let called = |line: &str| -> Option<String> {
        let words = line.strip_prefix("part ")?.rsplit_once(" [")?.0.rsplit(' ').skip_while(|word| word.contains('='));
        Some(words.skip(1).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" "))
    };
    // A name with a space in it would be two words of a net.
    let spaced: Vec<String> = text.lines().filter_map(called).filter(|name| name.contains(' ')).collect();
    let mut few = Few::default();
    for line in text.lines() {
        let inside = line.rsplit_once('[').and_then(|(_, rest)| rest.split_once(']')).map_or("", |(inside, _)| inside);
        if let Some(part) = called(line) {
            few.parts.insert(name(&part), inside.split_whitespace().map(str::to_owned).collect());
        } else {
            let inside = spaced.iter().fold(inside.to_owned(), |inside, one| inside.replace(one.as_str(), &name(one)));
            let pin = |pin: &str| pin.rsplit_once('.').map(|(part, pin)| format!("{}.{pin}", name(part)));
            let pins: BTreeSet<String> = inside.split_whitespace().filter_map(pin).collect();
            if !pins.is_empty() {
                few.nets.insert(pins);
            }
        }
    }
    few
}

/// As the app reads it. The board is no part of what the script lists.
fn few_of_read(of: &Written) -> Few {
    let circuit = &of.model.circuit;
    let part = |part: usize| of.model.part_paths[part].trim_start_matches(&of.path).trim_start_matches('/').to_owned();
    let pin = |pin: u32| circuit.pins[pin as usize].number.map_or_else(|| of.model.pin_names[pin as usize].clone(), |number| number.to_string());
    let mut few = Few::default();
    for (at, one) in circuit.parts.iter().enumerate().filter(|(_, one)| one.kind != Kind::Breadboard) {
        few.parts.insert(part(at), (one.first_pin..one.first_pin + one.pins).map(pin).collect());
    }
    for net in &circuit.nets {
        few.nets.insert(net.pins.iter().map(|one| format!("{}.{}", part(circuit.pins[*one as usize].part as usize), pin(*one))).collect());
    }
    few
}

/// The one circuit of a model, as its tests get it.
fn circuit(engine: &Engine, text: &str) -> Result<Written, String> {
    let build = engine.build(text.to_owned(), vec![], vec![]).map_err(|error| error.to_string())?;
    match build.circuits.as_slice() {
        [one] => from_text(one),
        all => Err(format!("there are {} circuits", all.len())),
    }
}

fn pieces(source: &Path, out: &mut String) -> Done<()> {
    let (mut same, mut both, mut later, mut refused, mut otherwise) = (0, 0, BTreeMap::new(), Vec::new(), Vec::new());
    let (mut read_on, mut unworkable) = (0, BTreeMap::<String, usize>::new());
    let mut all = 0;
    let answers = fs::read_to_string(ANSWERS)?;
    for row in answers.lines() {
        let [file, from, to, piece, answer] = row.split('\t').collect::<Vec<_>>()[..] else { return Err(format!("no row: {row}").into()) };
        let text = fs::read(source.join("tests").join(file))?;
        let bytes = text.get(from.parse()?..to.parse()?).filter(|bytes| sum(bytes) == piece).ok_or_else(|| format!("{file} is not that of da6ca1e"))?;
        let text = script(std::str::from_utf8(bytes)?);
        all += 1;
        // tscircuit gives no circuit, or finds something wrong in it.
        let is_wrong = answer == "fails" || answer.ends_with('!');
        let plain = match alone("piece.tsx", &text) {
            Ok(plain) => plain,
            Err(_) if is_wrong => {
                both += 1;
                continue;
            }
            Err(why) if why.contains("Rev0 cannot model <") || why.contains("Rev0 does not read “") => {
                let what = why.split_once(": ").map_or(why.as_str(), |(_, what)| what);
                *later.entry(what.to_owned()).or_insert(0) += 1;
                continue;
            }
            Err(why) => {
                refused.push(format!("{file}: {why}"));
                continue;
            }
        };
        if sum(plain.as_bytes()) == answer.trim_end_matches('!') { same += 1 } else { otherwise.push(file) }

        // The same piece as the app opens it.
        let engine = engine("piece.tsx", Vec::new());
        match circuit(&engine, &text) {
            Ok(read) => {
                let (wanted, found) = (few_of_plain(&plain), few_of_read(&read));
                if wanted != found {
                    return Err(format!("{file}, {from}: on the way to the app something is lost\n{wanted:#?}\n{found:#?}").into());
                }
                read_on += 1;
            }
            Err(why) => {
                let what = why.strip_prefix("Line ").and_then(|why| why.split_once(": ")).map(|(_, what)| what).ok_or_else(|| format!("{file}, {from}: {why}"))?;
                let name = what.split([' ', ':']).next().unwrap_or_default();
                *unworkable.entry(what.replacen(name, "…", 1)).or_default() += 1;
            }
        }
    }
    writeln!(out, "{all} pieces of tscircuit's tests stand alone. Parts, values, pins and nets, held against tscircuit at da6ca1e:\n")?;
    writeln!(out, "{same} are the same.")?;
    writeln!(out, "{both} are refused by both, or tscircuit finds something wrong in them.")?;
    writeln!(out, "{} come out otherwise:", otherwise.len())?;
    for file in &otherwise {
        let why = OTHERWISE.iter().find(|(known, _)| known == file).map(|(_, why)| why).ok_or_else(|| format!("{file} comes out otherwise, and nothing says why"))?;
        writeln!(out, "  {file}: {why}.")?;
    }
    if let Some((gone, _)) = OTHERWISE.iter().find(|(known, _)| !otherwise.contains(known)) {
        return Err(format!("{gone} no longer comes out otherwise. Take it out of the list").into());
    }
    writeln!(out, "{} have a word or a property that Rev0 does not read yet:", later.values().sum::<usize>())?;
    for (what, count) in &later {
        writeln!(out, "  {count}: {what}")?;
    }
    writeln!(out, "{} are refused for another reason:", refused.len())?;
    for why in &refused {
        writeln!(out, "  {why}")?;
    }
    writeln!(out, "\nOf those that are read, {read_on} are the same circuit when the app opens them. The others say too little to be worked out:")?;
    for (what, count) in &unworkable {
        writeln!(out, "  {count}: {what}")?;
    }
    Ok(())
}

// ---- As the app opens them

fn indented(text: &str) -> String {
    text.lines().map(|line| format!("    {line}").trim_end().to_owned()).collect::<Vec<_>>().join("\n")
}

/// The circuit as a person is told of it.
fn open(engine: &Engine, text: &str) -> Done<OpenCircuit> {
    let mut open = engine.circuits(text.to_owned(), vec![]);
    match (open.circuits.pop(), open.problems.pop()) {
        (Some(one), None) if open.circuits.is_empty() => Ok(one),
        (_, why) => Err(why.unwrap_or_else(|| "one circuit is wanted".into()).into()),
    }
}

fn tell(out: &mut String, circuit: &OpenCircuit) -> Done<()> {
    writeln!(out, "  {}: {} numbers, {} of them assumed, {} unsaid", circuit.path, circuit.numbers, circuit.assumed, circuit.unsaid)?;
    circuit.plugged.iter().chain(&circuit.not_as_meant).try_for_each(|line| writeln!(out, "    {line}"))?;
    for rule in circuit.rules.iter().filter(|rule| rule.stands != Stands::Passed) {
        writeln!(out, "    {}: {:?}. {}", rule.id, rule.stands, rule.sentences.join(" "))?;
    }
    if circuit.unsaid > 0 || !circuit.not_as_meant.is_empty() {
        return Err(format!("{}: a number without a source, or a board that is not as it is meant", circuit.path).into());
    }
    Ok(())
}

fn own(out: &mut String) -> Done<()> {
    for entry in ["kinds.tsx", "divider.tsx", "lamp.tsx"] {
        let text = fs::read_to_string(format!("{OWN}/{entry}"))?;
        let engine = engine(entry, folder(OWN)?);
        let build = engine.build(text.clone(), vec![], vec![])?;
        writeln!(out, "\n{entry}: {} shapes", build.instances.len())?;
        writeln!(out, "{}", indented(&plainly(entry, &|path| fs::read_to_string(format!("{OWN}/{path}")).ok())?))?;
        build.warnings.iter().try_for_each(|told| writeln!(out, "  Told: {told}"))?;
        if let Some(problem) = build.degradations.first() {
            return Err(format!("{entry}: {problem}").into());
        }
        tell(out, &open(&engine, &text)?)?;
    }
    Ok(())
}

/// Every name and number of a circuit that a rule or a study reads, without what each language has of its own: where a number is from.
fn plain(mut of: Written) -> Written {
    of.model.sources_of_numbers.clear();
    of.pin_places.clear();
    for part in &mut of.model.circuit.parts {
        part.forward.iter_mut().for_each(|(number, _)| number.is_assumed = false);
    }
    of
}

/// The same circuit in two languages has the same names (ELC-I2).
fn two_languages(out: &mut String) -> Done<()> {
    let read = |entry: &str| -> Done<Written> { Ok(circuit(&engine(entry, folder(OWN)?), &fs::read_to_string(format!("{OWN}/{entry}"))?)?) };
    let (script, usd) = (plain(read("lamp.tsx")?), plain(read("lamp.usda")?));
    if script.part_paths_and_nets() != usd.part_paths_and_nets() {
        return Err(format!("lamp.tsx and lamp.usda have other names\n{:#?}\n{:#?}", script.part_paths_and_nets(), usd.part_paths_and_nets()).into());
    }
    writeln!(out, "\nlamp.tsx and lamp.usda are one circuit in two languages: each part, pin, net and number is the same under the same name.")?;
    Ok(())
}

trait Names {
    fn part_paths_and_nets(&self) -> BTreeSet<String>;
}

impl Names for Written {
    fn part_paths_and_nets(&self) -> BTreeSet<String> {
        let circuit = &self.model.circuit;
        let parts = self.model.part_paths.iter().zip(&circuit.parts).map(|(path, part)| {
            let pins = (part.first_pin..part.first_pin + part.pins).map(|pin| {
                let one = &circuit.pins[pin as usize];
                format!("{} {:?} {:?} {:?}", self.pin_paths[pin as usize], self.model.pin_names[pin as usize], one.number, one.role)
            });
            let pins: Vec<String> = pins.collect();
            format!("{path} {:?} {:?} {:?} {:?} {:?} {:?} {:?}", part.kind, part.resistance, part.capacitance, part.forward, part.softness, part.source.map(|source| source.volts), pins)
        });
        let nets = self.net_paths.iter().zip(&circuit.nets).map(|(path, net)| {
            let pins: BTreeSet<&String> = net.pins.iter().map(|pin| &self.pin_paths[*pin as usize]).collect();
            format!("{path} {:?} {pins:?}", net.role)
        });
        let ground = circuit.ground.map(|pin| format!("ground {}", self.pin_paths[pin as usize]));
        parts.chain(nets).chain(ground).collect()
    }
}

/// The parts that are in a net, and the nets, without the circuit that they are in and without what joins them: a breadboard and
/// its jumpers in one, and a board in the other.
fn parts_and_nets(of: &Written) -> (BTreeSet<String>, BTreeSet<String>) {
    let name = |path: &String| path.trim_start_matches(&of.path).trim_start_matches('/').to_owned();
    let circuit = &of.model.circuit;
    let is_real = |kind: Kind| !matches!(kind, Kind::Breadboard | Kind::Wire);
    let parts = (0..circuit.parts.len()).filter(|at| is_real(circuit.parts[*at].kind)).map(|at| {
        let part = &circuit.parts[at];
        format!("{} {:?} “{}” {:?} {:?}", name(&of.model.part_paths[at]), part.kind, if part.capacitance.is_some() { "" } else { &of.part_models[at] }, part.capacitance.map(|it| it.value), part.rating[1])
    });
    let nets = of.net_paths.iter().zip(&circuit.nets).map(|(path, net)| {
        // A pin of the library has the library's name. The capacitor is the circuit's own, and its pins go by their numbers.
        let pin = |pin: &u32| match circuit.pins[*pin as usize].number.filter(|_| circuit.parts[circuit.pins[*pin as usize].part as usize].capacitance.is_some()) {
            Some(number) => format!("{}.{number}", name(&of.model.part_paths[circuit.pins[*pin as usize].part as usize])),
            None => name(&of.pin_paths[*pin as usize]),
        };
        format!("{} {:?}", name(path), net.pins.iter().map(pin).collect::<BTreeSet<_>>())
    });
    (parts.collect(), nets.collect())
}

/// The example of the app in both languages.
fn servo(out: &mut String) -> Done<()> {
    let read = |project: &str, entry: &str| -> Done<(Engine, String, Written)> {
        let (engine, text) = (engine(entry, folder(project)?), fs::read_to_string(format!("{project}/{entry}"))?);
        let circuit = circuit(&engine, &text)?;
        Ok((engine, text, circuit))
    };
    let (.., usd) = read(SERVO_USD, "servo-on-a-pico.usda")?;
    let (.., board) = read(SERVO, "servo-board.tsx")?;
    let (engine, text, whole) = read(SERVO, "servo-on-a-board.usda")?;
    let (wanted, found) = (parts_and_nets(&usd), parts_and_nets(&board));
    if wanted != found || wanted != parts_and_nets(&whole) {
        return Err(format!("the servo's circuit is another as a script\n{wanted:#?}\n{found:#?}").into());
    }
    writeln!(out, "\nservo-on-a-board has the parts and the nets of servo-on-a-pico:")?;
    wanted.0.iter().chain(&wanted.1).try_for_each(|line| writeln!(out, "    {line}"))?;
    let circuit = open(&engine, &text)?;
    tell(out, &circuit)?;
    if circuit.rules.len() != 13 || circuit.rules.iter().any(|rule| rule.stands != Stands::Passed) {
        return Err("with its program the board should keep all thirteen rules".into());
    }
    let Some(bench) = engine.bench(text, vec![])? else { return Err("the bench should find the board".into()) };
    writeln!(out, "  The Bench has it: {:?}", bench.page())?;
    Ok(())
}

// ---- An assembly, edits and time

/// An assembly that joins a pin which only the script knows, by its name, and seats one of its own in the board.
const ASSEMBLY: &str = r#"#usda 1.0
(
    defaultPrim = "Desk"
    metersPerUnit = 0.001
    kilogramsPerUnit = 1
    upAxis = "Z"
)

def Xform "Desk" (
    prepend apiSchemas = ["TauElecCircuitAPI"]
)
{
    uniform int tau:elec:schema = 1

    def Xform "Lamp" (
        prepend references = @./divider.tsx@
    )
    {
    }

    def Xform "Load" (
        prepend apiSchemas = ["TauElecPartAPI"]
    )
    {
        uniform token tau:elec:part:kind = "resistor"
        double tau:elec:part:resistance = 1000

        def Scope "Pins"
        {
            def Xform "A" (
                prepend apiSchemas = ["TauElecPinAPI"]
            )
            {
                rel tau:elec:pin:seat = </Desk/Lamp>
                uniform string tau:elec:pin:seat:name = "Board.B_MID_1"
            }

            def Xform "B" (
                prepend apiSchemas = ["TauElecPinAPI"]
            )
            {
            }
        }
    }

    def Scope "Nets"
    {
        def Scope "TAP" (
            prepend apiSchemas = ["TauElecNetAPI"]
        )
        {
            rel tau:elec:net:pins = [</Desk/Load/Pins/A>, </Desk/Lamp>]
            uniform string[] tau:elec:net:pins:names = ["", "B/R1.pin2"]
        }
    }
}
"#;

fn joined(out: &mut String) -> Done<()> {
    let engine = engine("desk.usda", folder(OWN)?);
    let read = circuit(&engine, ASSEMBLY)?;
    let at = read.net_paths.iter().position(|path| path == "/Desk/Nets/TAP").ok_or("the net is not there")?;
    let pins: Vec<&str> = read.model.circuit.nets[at].pins.iter().map(|pin| read.pin_paths[*pin as usize].as_str()).collect();
    if pins != ["/Desk/Load/Pins/A", "/Desk/Lamp/B/R1/Pins/pin2"] || !read.scripted.is_empty() {
        return Err(format!("the net should have the pin of the script: {pins:?}, {:?}", read.scripted).into());
    }
    let told = open(&engine, ASSEMBLY)?;
    if !told.not_as_meant.is_empty() {
        return Err(format!("the load sits in the pad of that net: {:?}", told.not_as_meant).into());
    }
    writeln!(out, "\nAn assembly joins “B/R1.pin2” of a script by its name: {}", pins.join(", "))?;
    let wrong = circuit(&engine, &ASSEMBLY.replace("B/R1.pin2", "B/R9.pin2")).err().ok_or("a pin that is not there should be refused")?;
    writeln!(out, "  And “B/R9.pin2”: {wrong}")?;
    // A script that fails takes nothing else off the screen, and its circuit is none.
    let mut files = folder(OWN)?;
    files.retain(|file| file.path != "divider.tsx");
    files.push(ProjectFile { path: "divider.tsx".into(), bytes: Some(script("<board>\n  <opamp name=\"U1\" />\n</board>").into_bytes()) });
    engine.set_files(files);
    let build = engine.build(ASSEMBLY.to_owned(), vec![], vec![])?;
    let why = build.circuits.first().map(|text| from_text(text).err());
    writeln!(out, "  With a script that fails: {}", build.degradations.join(" "))?;
    if build.degradations.is_empty() || why.flatten().is_none() {
        return Err("a script that fails should be told, and give no circuit".into());
    }
    Ok(())
}

/// The tests of the circuit that run, by their titles. The app's own tests of a shape are none of them.
fn runs(engine: &Engine, meshes: &mut HashMap<u64, PartMesh>, record: &TestRecord, text: &str) -> Done<BTreeSet<String>> {
    let Build { instances, circuits, .. } = engine.build(text.to_owned(), vec![], meshes.keys().copied().collect())?;
    for one in &instances {
        if let Some(mesh) = engine.take_mesh(one.mesh_key) {
            meshes.insert(one.mesh_key, mesh);
        }
    }
    let piece = |one: rev_zero_core::Instance| -> Done<DrawnPiece> {
        let mesh = meshes.get(&one.mesh_key).ok_or("a mesh is missing")?.clone();
        Ok(DrawnPiece { piece: TestPiece { part: one.name, within: one.within, mesh: mesh_name(mesh.clone()), transform: one.transform, material: one.material, made: one.made }, mesh })
    };
    let drawn: Vec<DrawnPiece> = instances.into_iter().filter(|one| one.beside.is_none()).map(piece).collect::<Done<_>>()?;
    let pieces: Vec<TestPiece> = drawn.iter().map(|one| one.piece.clone()).collect();
    let parts: BTreeSet<String> = pieces.iter().filter_map(|piece| piece.part.clone()).collect();
    let ways = Ways { design: Design::Realistic, picked: HashMap::new() };
    let list = record.checklist(parts.into_iter().collect(), needed_tests(&pieces, true, &ways, &[], &circuits));
    let of_circuit = |one: &ListedTest| !["closed", "one-piece", "clear", "prints", "resin", "cut", "flat"].contains(&one.test.id.split('/').next().unwrap_or_default());
    let mut run = BTreeSet::new();
    for one in list.parts.into_iter().flat_map(|part| part.tests).chain(list.questions).filter(|one| one.is_due_when_asked && of_circuit(one)) {
        if run.insert(one.test.title.clone()) {
            let looks = tested_parts(&one.test, &pieces);
            let handed: Vec<DrawnPiece> = drawn.iter().filter(|one| looks.contains(&one.piece.part)).cloned().collect();
            record.run_rule(&one.test, &handed, &circuits, 1)?;
        }
    }
    Ok(run)
}

/// What a person does to the script of the servo, as words that are changed in it.
const EDITS: [(&str, &str, &str); 7] = [
    ("A comment is written", "export default", "// The same as before.\nexport default"),
    ("The capacitor is moved", "pcbX={20}", "pcbX={25}"),
    ("The board is larger", "width='110mm'", "width='120mm'"),
    ("The nets are said before the parts", "<board width='110mm' height='70mm'>", "<board width='110mm' height='70mm'>\n    <net name='SERVO_SIG' />"),
    ("The capacitor is a larger one", "capacitance='470uF'", "capacitance='1mF'"),
    ("The servo's signal is left out", "SIG: 'net.SERVO_SIG', ", ""),
    ("A lamp is added to a pin of its own", "    <net name='GND' isGroundNet />", "    <resistor name='R1' resistance='330' connections={{ pin1: 'Pico.GP14', pin2: '.D1 > .anode' }} pcbX={20} pcbY={0} />\n    <led name='D1' color='red' connections={{ cathode: 'net.GND' }} pcbX={24} pcbY={0} />\n    <net name='GND' isGroundNet />"),
];

/// Only what an edit changes is worked out again, because names stay equal (ELC-D7).
fn edits(out: &mut String) -> Done<()> {
    let (entry, board) = ("servo-on-a-board.usda", "servo-board.tsx");
    let engine = engine(entry, folder(SERVO)?);
    let (text, script) = (fs::read_to_string(format!("{SERVO}/{entry}"))?, fs::read_to_string(format!("{SERVO}/{board}"))?);
    let folder = std::env::temp_dir().join(format!("rev0-tscircuit-{}", std::process::id()));
    let record = TestRecord::new(folder.to_string_lossy().into_owned())?;
    let mut meshes = HashMap::new();
    let first = runs(&engine, &mut meshes, &record, &text)?;
    writeln!(out, "\nThe tests of the board, {}:", first.len())?;
    first.iter().try_for_each(|title| writeln!(out, "  - {title}"))?;
    let mut put = |script: &str| -> Done<BTreeSet<String>> {
        engine.set_files(vec![ProjectFile { path: board.into(), bytes: Some(script.as_bytes().to_vec()) }]);
        runs(&engine, &mut meshes, &record, &text)
    };
    for (what, from, to) in EDITS {
        if script.matches(from).count() != 1 {
            return Err(format!("{board} should have “{from}” once").into());
        }
        let run = put(&script.replace(from, to))?;
        writeln!(out, "{what}: {}", if run.is_empty() { "nothing runs".into() } else { format!("{} run", run.len()) })?;
        run.iter().try_for_each(|title| writeln!(out, "  - {title}"))?;
        let back = put(&script)?;
        if !back.is_empty() {
            return Err(format!("{what}: taking it back runs {back:?}").into());
        }
    }
    fs::remove_dir_all(&folder)?;
    Ok(())
}

fn refused(out: &mut String) -> Done<()> {
    writeln!(out, "\nRefused:")?;
    for (what, piece, words) in REFUSED {
        let text = script(piece);
        let engine = engine("circuit.tsx", Vec::new());
        match engine.build(text.clone(), vec![], vec![]) {
            Ok(_) => return Err(format!("{what} should be refused").into()),
            Err(error) if !error.to_string().contains(words) => return Err(format!("{what} is refused otherwise than with “{words}”: {error}").into()),
            Err(error) => writeln!(out, "  {what}: {error}")?,
        }
        if engine.circuits(text, vec![]).problems.is_empty() {
            return Err(format!("{what}: a person should be told").into());
        }
    }
    // A script that never ends is ended, by itself and by whoever does not want it any more.
    let (endless, started) = ("for (;;) {}\nexport default () => <board />;\n", Instant::now());
    let alone = engine("circuit.tsx", Vec::new()).build(endless.to_owned(), vec![], vec![]).err().ok_or("a script without an end should be ended")?;
    if started.elapsed() > Duration::from_secs(60) {
        return Err(format!("it took {:?} to end a script without an end", started.elapsed()).into());
    }
    writeln!(out, "  a script without an end: {alone}")?;
    let engine = engine("circuit.tsx", Vec::new());
    // Each turn of this one is slow, so it would go on for minutes.
    let slow = endless.replace("{}", "{ Array.from({ length: 100_000 }, (_, at) => -at).sort(); }");
    let stopped = std::thread::scope(|scope| {
        let build = scope.spawn(|| engine.build(slow, vec![], vec![]));
        std::thread::sleep(Duration::from_millis(100));
        engine.stop();
        build.join()
    });
    if !matches!(stopped, Ok(Err(EngineError::Cancelled))) {
        return Err(format!("a script should stop when it is told to: {stopped:?}").into());
    }
    writeln!(out, "  The same, stopped by a person: it stops.")?;
    Ok(())
}

// ---- What the assistant is told

/// An assembly around the guide's circuit that reaches one pin by its path and one by the script's own name for it, as the guide says.
const AROUND: &str = r#"#usda 1.0
(
    defaultPrim = "Bench"
    metersPerUnit = 0.001
    kilogramsPerUnit = 1
    upAxis = "Z"
)

def Xform "Bench" (
    kind = "assembly"
    prepend apiSchemas = ["TauElecCircuitAPI"]
)
{
    uniform int tau:elec:schema = 1

    def Xform "Circuit" (
        prepend references = @./board.tsx@
    )
    {
    }

    def Scope "Nets"
    {
        def Scope "V5" (
            prepend apiSchemas = ["TauElecNetAPI"]
        )
        {
            uniform token tau:elec:net:role = "power"
            rel tau:elec:net:pins = [</Bench/Circuit/Host/Pins/VBUS>, </Bench/Circuit/R1/Pins/pin1>, </Bench/Circuit>]
            uniform string[] tau:elec:net:pins:names = ["", "", "R2.pin1"]
        }
    }
}
"#;

/// The guide's script has to do what the guide says of it: it is read whole, it is wired as meant, no rule is open, and an
/// assembly reaches its pins in both ways. The same script in two files is the same circuit.
fn guide(out: &mut String) -> Done<()> {
    let pack: serde_json::Value = serde_json::from_str(include_str!("../../content/pack.json"))?;
    let guide = pack["guides"]["electronics"].as_str().ok_or("the assistant is told nothing of circuits")?;
    let shown = guide.split("```tsx\n").nth(1).and_then(|rest| rest.split("```").next()).ok_or("the guide shows no script")?;
    let engine = engine("board.tsx", Vec::new());
    let build = engine.build(shown.to_owned(), vec![], vec![])?;
    if let Some(told) = build.degradations.iter().chain(&build.warnings).next() {
        return Err(format!("the guide's script: {told}").into());
    }
    writeln!(out, "\nThe script that the assistant is shown:")?;
    let read = plainly("board.tsx", &|_| Some(shown.to_owned()))?;
    writeln!(out, "{}", indented(&read))?;
    tell(out, &open(&engine, shown)?)?;
    let page = engine.bench(shown.to_owned(), Vec::new())?.ok_or("the guide's script has no circuit")?.page();
    writeln!(out, "  as meant: {:?}, all rules: {:?}, open: {:?}", page.as_meant, page.stands, page.rules)?;
    if page.stands != Stands::Passed || page.as_meant != Some(Stands::Passed) {
        return Err("the guide shows a script whose circuit does not work".into());
    }
    let (lamp, board) = shown.split_once("\n\nexport default").ok_or("the guide's script has one part of its own")?;
    let board = format!("import {{ Lamp }} from './lamp';\nexport default{board}");
    let lamp = format!("export {lamp}\n");
    let split = plainly("board.tsx", &|path| match path {
        "board.tsx" => Some(board.clone()),
        "lamp.tsx" => Some(lamp.clone()),
        _ => None,
    })?;
    if split != read {
        return Err("the guide's script in two files is another circuit".into());
    }
    engine.set_entry("around.usda".to_owned());
    engine.set_files(vec![ProjectFile { path: "board.tsx".into(), bytes: Some(shown.as_bytes().to_vec()) }]);
    let around = circuit(&engine, AROUND)?;
    let net = around.net_paths.iter().position(|path| path == "/Bench/Nets/V5").ok_or("the net is not there")?;
    let pins: Vec<&str> = around.model.circuit.nets[net].pins.iter().map(|pin| around.pin_paths[*pin as usize].as_str()).collect();
    writeln!(out, "  From an assembly: {}", pins.join(", "))?;
    if pins != ["/Bench/Circuit/Host/Pins/VBUS", "/Bench/Circuit/R1/Pins/pin1", "/Bench/Circuit/R2/Pins/pin1"] {
        return Err("an assembly does not reach the pins that the guide names".into());
    }
    Ok(())
}

// ---- All of it

fn keep(path: &str, out: &str, write: bool) -> Done<()> {
    print!("{out}");
    if write {
        fs::write(path, out)?;
    } else if fs::read_to_string(path).unwrap_or_default() != out {
        return Err(format!("this is not what {path} keeps. If it is right, write it anew with -- --write").into());
    }
    Ok(())
}

fn run() -> Done<()> {
    let (words, paths): (Vec<String>, Vec<String>) = std::env::args().skip(1).partition(|word| word.starts_with("--"));
    let write = words.iter().any(|word| word == "--write");
    let mut out = String::from("Circuits as scripts in tscircuit's words\n");
    own(&mut out)?;
    two_languages(&mut out)?;
    servo(&mut out)?;
    joined(&mut out)?;
    edits(&mut out)?;
    refused(&mut out)?;
    guide(&mut out)?;
    keep(KEPT, &out, write)?;
    let Some(source) = paths.first() else {
        eprintln!("NOT COMPARED with tscircuit: that needs the path of its source at da6ca1e.");
        return Ok(());
    };
    let mut out = String::new();
    pieces(Path::new(source), &mut out)?;
    keep(PIECES, &out, write)
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
