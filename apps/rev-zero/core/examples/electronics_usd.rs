//! Reads the worked example of circuits from USD, writes it and reads it again, plants mistakes in it, and turns its program into the
//! table of a board. What it prints is held against `examples/electronics_usd/result.txt`, and the schema for other programs in
//! `content/schema/tauElec` against the names.
//!
//! `cargo run --release --example electronics_usd` fails when either differs. `-- --write-schema` writes the schema,
//! `-- --keep` keeps what is printed, and `-- --into <folder>` writes the circuit there for other programs to open.

use std::error::Error;
use std::fmt::Write as _;
use std::fs;
use std::io::{self, Cursor};
use std::path::{Path, PathBuf};

use openusd::ar::{Asset, ResolvedPath, Resolver};
use openusd::usd::Stage;
use rev_zero_core::electronics::Model;
use rev_zero_core::electronics::circuit::Circuit;
use rev_zero_link::hmac::sum;
use rev_zero_link::table::{self, ONE, Step, Table, VALUES, Value};

// How far a program can go, as the reader asks it.
#[allow(dead_code, unexpected_cfgs)]
#[path = "../src/electronics/program/reach.rs"]
mod reach;

type Done<T> = Result<T, Box<dyn Error>>;

const BENCH: &str = "examples/electronics_usd";
const SCHEMA: &str = "../content/schema/tauElec";
/// The first 16 bytes of SHA-256 over the table that `core/link` is proved with. Its pulse states what the servo takes.
const SUM_IN_RANGE: &str = "b591d34c86afb1958e78fa05578236f9";

/// The table of the worked example, by hand, as the design's `table-example` has it.
fn table_by_hand() -> Table {
    let none = Table::EMPTY.value[0];
    let mut table = Table { values: 2, channels: 1, ..Table::EMPTY };
    table.value[0] = Value { most: 180 * ONE, per_second: Some(240 * ONE), start: 90 * ONE, is_live: true, ..none };
    let steps = [Step::Number(500), Step::Value(0), Step::Number(180 * ONE), Step::Divide, Step::Number(1900), Step::Multiply, Step::Add];
    table.value[1] = Value { least: -table::BOUND, most: table::BOUND, start: 1450, steps: 7, ..none };
    table.value[1].formula[..7].copy_from_slice(&steps);
    table.channel[0] = table::Channel { pin: 15, kind: table::Kind::Pwm, period: 20_000, value: 1, unarmed: table::Unarmed::Low };
    table
}

fn written(table: &Table) -> (usize, String) {
    let mut bytes = [0; table::BYTES];
    let length = table::write(table, &mut bytes);
    (length, sum(&bytes[..length]).iter().map(|byte| format!("{byte:02x}")).collect())
}

/// The example's folder, with one file changed.
struct Changed {
    file: &'static str,
    from: String,
    to: String,
}

struct Bytes(Cursor<Vec<u8>>);

impl io::Read for Bytes {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        self.0.read(to)
    }
}

impl io::Seek for Bytes {
    fn seek(&mut self, to: io::SeekFrom) -> io::Result<u64> {
        self.0.seek(to)
    }
}

impl Asset for Bytes {
    fn size(&self) -> io::Result<u64> {
        Ok(self.0.get_ref().len() as u64)
    }
}

impl Resolver for Changed {
    fn create_identifier(&self, path: &str, anchor: Option<&ResolvedPath>) -> String {
        let folder = anchor.map(|anchor| anchor.to_string()).unwrap_or_default();
        let folder = Path::new(&folder).parent().map(Path::to_path_buf).unwrap_or_default();
        folder.join(path.trim_start_matches("./")).to_string_lossy().into_owned()
    }

    fn resolve(&self, path: &str) -> Option<ResolvedPath> {
        Path::new(path).is_file().then(|| ResolvedPath::new(path))
    }

    fn resolve_for_new_asset(&self, _path: &str) -> Option<ResolvedPath> {
        None
    }

    fn open_asset(&self, path: &ResolvedPath) -> io::Result<Box<dyn Asset>> {
        let path = path.to_string();
        let mut text = fs::read_to_string(&path)?;
        if !self.file.is_empty() && path.ends_with(self.file) {
            if !text.contains(&self.from) {
                return Err(io::Error::other(format!("{path} has no “{}”", self.from)));
            }
            text = text.replacen(&self.from, &self.to, 1);
        }
        Ok(Box::new(Bytes(Cursor::new(text.into_bytes()))))
    }
}

fn open(file: &str, changed: Changed) -> Done<Stage> {
    let path = fs::canonicalize(BENCH)?.join(file);
    let stage = Stage::builder().resolver(changed).schema_registry(openusd_schemas::schema_registry()).open(&path.to_string_lossy())?;
    match stage.composition_errors().first() {
        Some(error) => Err(error.to_string().into()),
        None => Ok(stage),
    }
}

fn as_it_is() -> Changed {
    Changed { file: "", from: String::new(), to: String::new() }
}

/// Which pin of a seated part stands over which hole. The app's own way is package ELC-W1's.
fn seats(circuit: &Circuit, places: &[[f64; 3]]) -> Vec<[u32; 2]> {
    let mut found = Vec::new();
    for part in &circuit.parts {
        let Some(board) = part.seated_in.map(|board| &circuit.parts[board as usize]) else { continue };
        for pin in part.first_pin..part.first_pin + part.pins {
            for hole in board.first_pin..board.first_pin + board.pins {
                let [x, y, z] = std::array::from_fn(|axis| places[pin as usize][axis] - places[hole as usize][axis]);
                if x.hypot(y) <= 0.6 && (-0.5..=4.0).contains(&z) && circuit.pins[pin as usize].number.is_some() {
                    found.push([pin, hole]);
                }
            }
        }
    }
    found
}

fn count<T: PartialEq + Ord>(mut all: Vec<T>) -> usize {
    all.sort();
    all.dedup();
    all.len()
}

/// The schema as Pixar's library loads it, and what that needs to find it.
fn schema() -> (String, String) {
    let mut usda = String::from(
        r#"#usda 1.0
(
    "WRITTEN BY write.sh from core/src/electronics/names.rs. Do not change it here."
    doc = """The names of electronic circuits in USD, version 1.

How to read a circuit without Rev0. Load the file with any USD library; nothing here has to be installed for that. With this folder
on PXR_PLUGINPATH_NAME, Pixar's library knows the schemas as well, and gives what holds where nothing is written.

1. A circuit is a prim with TauElecCircuitAPI in its apiSchemas, and everything below it. Read tau:elec:schema first. If it is more
than 1, show the file and work nothing out from it: a later version may mean something else by a name. Otherwise a name that
begins with tau:elec: and is not in this file is a mistake to report, but for tau:elec:value:<name>.
2. A part is a prim with TauElecPartAPI. A pin is a prim with TauElecPinAPI, and it is a pin of the nearest part above it. A part inside
another part is inside a module. Only apiSchemas and these names count. What a prim is called means nothing.
3. A net is a prim with TauElecNetAPI. If the nearest part above it is nearer than the nearest circuit, its pins are joined inside that
part, and its role means nothing. Otherwise they are meant to be joined, and nothing says that they are.
4. Built are: each pin with its tau:elec:pin:seat; each pin of a part with tau:elec:part:seatedIn, with the pin of that part it stands
over; the joins inside parts. The two pins of a wire touch through its ohms, which are 1.72e-8 x length / area for copper.
5. Units are volts, amperes, ohms, farads, henries, seconds, metres, square metres, newton metres, kelvin and degrees, whatever the
units of the file are. Only where a prim stands is in the units of the file.
6. A number with :min and :max beside it, or tau:elec:part:tolerance, may be anywhere between.
7. A number may say in its customData, in a dictionary tau, where it is from (string source) and that nobody measured it (bool
assumed). If it does not, the nearest prim above it that says so counts, up to the circuit. Show assumed numbers as such.
8. A shape is not here. It is what the part's prim holds beside this, as any prim. A wire is drawn from seat to seat.
"""
)

"#,
    );
    let mut types = serde_json::Map::new();
    for schema in Model::SCHEMAS {
        let _ = write!(usda, "class \"{}\" (\n    doc = \"\"\"{}\"\"\"\n)\n{{\n", schema.name, schema.says.trim());
        for (at, name) in schema.names.iter().enumerate() {
            // The names of the crate's own type for this, in the words of USD.
            let kind = match format!("{:?}", name.form).as_str() {
                "Number" => "double",
                "Whole" => "uniform int",
                "Flag" => "bool",
                "Fixed" => "uniform bool",
                "Text" => "uniform string",
                "Texts" => "uniform string[]",
                "Word" => "uniform token",
                "Words" => "uniform token[]",
                _ => "rel",
            };
            let otherwise = name.otherwise.map(|value| format!(" = {value}")).unwrap_or_default();
            let between = if at == 0 { "" } else { "\n" };
            let _ = writeln!(usda, "{between}    {kind} {}{otherwise} (", name.text);
            if !name.words.is_empty() {
                let words: Vec<String> = name.words.iter().map(|word| format!("\"{word}\"")).collect();
                let _ = writeln!(usda, "        allowedTokens = [{}]", words.join(", "));
            }
            let _ = write!(usda, "        doc = \"\"\"{}\"\"\"\n    )\n", name.says.trim());
        }
        usda.push_str("}\n\n");
        let mut one = serde_json::Map::new();
        one.insert("alias".into(), serde_json::json!({ "UsdSchemaBase": schema.name }));
        one.insert("autoGenerated".into(), true.into());
        one.insert("bases".into(), serde_json::json!(["UsdAPISchemaBase"]));
        one.insert("schemaKind".into(), "singleApplyAPI".into());
        one.insert("schemaIdentifier".into(), schema.name.into());
        // The type has another name than its schema, or Pixar's library refuses the alias.
        types.insert(format!("Tau{}", schema.name), one.into());
    }
    let plug = serde_json::json!({ "Plugins": [{
        "Info": { "Types": types }, "LibraryPath": "", "Name": "tauElec", "ResourcePath": ".", "Root": ".", "Type": "resource"
    }] });
    (format!("{}\n", usda.trim_end()), format!("{plug:#}\n").replace(ONE_BASE[0], ONE_BASE[1]))
}

/// A list of one name stands on one line, as the house formats every file.
const ONE_BASE: [&str; 2] = ["[\n              \"UsdAPISchemaBase\"\n            ]", "[\"UsdAPISchemaBase\"]"];

fn check_schema(out: &mut String) -> Done<()> {
    let (usda, plug) = schema();
    for (file, now) in [("generatedSchema.usda", &usda), ("plugInfo.json", &plug)] {
        if fs::read_to_string(Path::new(SCHEMA).join(file))? != *now {
            return Err(format!("{SCHEMA}/{file} does not say what core/src/electronics/names.rs does. Run {SCHEMA}/write.sh").into());
        }
    }
    let names: Vec<&str> = Model::SCHEMAS.iter().flat_map(|schema| schema.names).map(|name| name.text).collect();
    let kept = fs::read_to_string(Path::new(SCHEMA).join("names.txt"))?;
    let kept: Vec<&str> = kept.lines().filter(|line| !line.starts_with('#')).collect();
    if names != kept {
        return Err("A version keeps its names: names.txt and core/src/electronics/names.rs differ.".into());
    }
    writeln!(out, "Version {}: {} schemas with {} names, the same in the app, in the schema and in the list", Model::SCHEMA_VERSION, Model::SCHEMAS.len(), names.len())?;
    Ok(())
}

fn check_bench(out: &mut String, into: Option<&Path>) -> Done<()> {
    let began = std::time::Instant::now();
    let read = Model::from_usd(&open("bench.checks.usda", as_it_is())?, &seats)?;
    eprintln!("Read in {:?}", began.elapsed());
    let [bench] = read.circuits.as_slice() else { return Err("the example is one circuit".into()) };
    let circuit = &bench.model.circuit;
    writeln!(out, "\n{}: {} parts, {} pins, {} joins, {} nets, {} metals", bench.path, circuit.parts.len(), circuit.pins.len(), circuit.joins.len(), circuit.nets.len(), count(bench.metals()))?;
    let name = |pin: u32| &bench.pin_paths[pin as usize];
    writeln!(out, "Ground: {}", circuit.ground.map_or("none", |pin| name(pin)))?;
    let sources = &bench.model.sources_of_numbers;
    let assumed = sources.iter().filter(|number| number.is_assumed).count();
    let unsaid = sources.iter().filter(|number| number.source.is_empty()).count();
    writeln!(out, "Numbers: {}, of which {assumed} are assumed and {unsaid} do not say where they are from", sources.len())?;
    let mut from: Vec<(&str, bool)> = sources.iter().map(|number| (number.source.as_str(), number.is_assumed)).collect();
    from.sort_unstable();
    for all in from.chunk_by(|one, other| one == other) {
        let source = if all[0].0.is_empty() { "nothing" } else { all[0].0 };
        writeln!(out, "  {} from {source}{}", all.len(), if all[0].1 { ", assumed" } else { "" })?;
    }
    for joint in &bench.joints {
        writeln!(out, "Turned: {}, from {} to {} degrees by at most {:.3} N m", joint.path, joint.limits[0].unwrap_or(f64::NEG_INFINITY), joint.limits[1].unwrap_or(f64::INFINITY), joint.most)?;
    }
    for cord in bench.cords() {
        writeln!(out, "Cord: {} from {:.2?} to {:.2?}", bench.model.part_paths[cord.part as usize], cord.ends[0], cord.ends[1])?;
    }
    for told in &read.told {
        writeln!(out, "Told: {told}")?;
    }

    for board in &bench.model.boards {
        let kind = rev_zero_link::board::kind_of(&board.kind).ok_or("the board is not known")?;
        writeln!(out, "Board: {} is a {}, kind {kind}", bench.model.part_paths[board.part as usize], board.kind)?;
    }
    for program in &bench.programs {
        let table = program.table(circuit)?;
        let (length, sum) = written(&table);
        writeln!(out, "Program: {} is {length} bytes, sum {sum}", program.path)?;
        for at in 0..table.values as usize {
            writeln!(out, "  value {at}: {:?}, goes from {} to {}", &table.value[at].formula[..table.value[at].steps as usize], reach::reach(&table)[at][0], reach::reach(&table)[at][1])?;
        }
        let now = table::begin(&table);
        for channel in &table.channel[..table.channels as usize] {
            writeln!(out, "  pin {}: {:?} at the start, {:?} while nothing may move", channel.pin, table::out(channel, &now, true), table::out(channel, &now, false))?;
        }
        if table != table_by_hand() {
            return Err("the program is not the table of the design".into());
        }
    }
    let said = "string is = \"0.0005 + angle / 180 * 0.0019\"\n";
    let stated = Changed { file: "bench.usda", from: said.into(), to: format!("double least = 0.0005\n                        double most = 0.0024\n                        {said}") };
    let stated = Model::from_usd(&open("bench.checks.usda", stated)?, &seats)?.circuits.remove(0);
    let (length, sum) = written(&stated.programs[0].table(&stated.model.circuit)?);
    writeln!(out, "With 0.0005 and 0.0024 stated as the least and most of the pulse it is {length} bytes, sum {sum}")?;
    if (length, sum.as_str()) != (112, SUM_IN_RANGE) {
        return Err(format!("the program with its range should be 112 bytes with the sum {SUM_IN_RANGE}").into());
    }

    for file in ["bench.checks.usda", "bench.fast.usda"] {
        let mut read = Model::from_usd(&open(file, as_it_is())?, &seats)?;
        let bench = read.circuits.remove(0);
        // The writer reads what it wrote, and gives nothing where that differs. It is read here once more, with places alone.
        let text = bench.to_usd()?;
        let again = std::env::temp_dir().join(format!("rev0-circuit-{}.usda", std::process::id()));
        fs::write(&again, &text)?;
        let stage = Stage::builder().schema_registry(openusd_schemas::schema_registry()).open(&again.to_string_lossy())?;
        let mut read = Model::from_usd(&stage, &seats)?;
        fs::remove_file(&again)?;
        let is_same = read.circuits.pop().is_some_and(|again| again == bench);
        writeln!(out, "{file}: written with {} letters and read again, {}", text.len(), if is_same { "the same" } else { "NOT the same" })?;
        if !is_same {
            return Err("what is written is not what was read".into());
        }
        if let Some(into) = into {
            fs::create_dir_all(into)?;
            fs::write(into.join(file), text)?;
        }
    }
    Ok(())
}

/// Files that hold no circuit are no fault, and their names are looked at all the same.
fn check_library(out: &mut String) -> Done<()> {
    writeln!(out)?;
    for part in ["breadboard-830", "jumper", "pico-w", "sg90", "usb-host"] {
        let read = Model::from_usd(&open(&format!("electronics/{part}.usda"), as_it_is())?, &seats)?;
        writeln!(out, "{part}: {} circuits, {} things told", read.circuits.len(), read.told.len())?;
    }
    Ok(())
}

/// One change each, and what is said of it.
fn check_mistakes(out: &mut String) -> Done<()> {
    const PICO: &str = "electronics/pico-w.usda";
    const SG90: &str = "electronics/sg90.usda";
    const HOST: &str = "electronics/usb-host.usda";
    const JUMPER: &str = "electronics/jumper.usda";
    let resistor = |numbers: &str, pins: usize| {
        let pins: String = (1..=pins).map(|pin| format!("def Xform \"P{pin}\" (prepend apiSchemas = [\"TauElecPinAPI\"]) {{}} ")).collect();
        format!("def Xform \"R1\" (prepend apiSchemas = [\"TauElecPartAPI\"])\n    {{\n        uniform token tau:elec:part:kind = \"resistor\"\n        {numbers}\n        {pins}\n    }}\n    def Scope \"Nets\"\n")
    };
    let nets = "def Scope \"Nets\"\n";
    let formula = "0.0005 + angle / 180 * 0.0019";
    let mistakes: Vec<(&str, &'static str, &str, String)> = vec![
        ("a misspelt name", SG90, "tau:elec:actuator:pulse:max", "tau:elec:actuator:pulse:most".into()),
        ("a misspelt name in the circuit", "bench.usda", "tau:elec:part:tolerance", "tau:elec:part:tolerence".into()),
        ("a misspelt schema", SG90, "\"TauElecActuatorAPI\"", "\"TauElecActorAPI\"".into()),
        ("no version", "bench.usda", "uniform int tau:elec:schema = 1", String::new()),
        ("a word that is none", SG90, "\"servo\"", "\"serwo\"".into()),
        ("a text for a number", "bench.usda", "double tau:elec:part:capacitance = 0.00047", "string tau:elec:part:capacitance = \"470u\"".into()),
        ("a pin that is not there", "bench.usda", "</Bench/Board/Pins/a20>", "</Bench/Board/Pins/a99>".into()),
        (
            "a name that no pin has",
            "bench.usda",
            "                </Bench/Servo/Pins/SIG>,\n            ]",
            "                </Bench/C1>,\n            ]\n            uniform string[] tau:elec:net:pins:names = [\"\", \"R1.1\"]".into(),
        ),
        ("a ground without a source", "bench.usda", "</Bench/Host/Pins/GND>,", String::new()),
        ("a ground that is no net", "bench.usda", "ground = </Bench/Nets/GND>", "ground = </Bench/Nets/NOTHING>".into()),
        ("a channel on a pin without gpio", "bench.usda", "channel:pin = </Bench/Pico/Pins/GP15>", "channel:pin = </Bench/Pico/Pins/RUN>".into()),
        ("a channel on the servo", "bench.usda", "channel:pin = </Bench/Pico/Pins/GP15>", "channel:pin = </Bench/Servo/Pins/SIG>".into()),
        ("a channel of no value", "bench.usda", "Program.tau:elec:value:pulse>", "Program.tau:elec:value:pulses>".into()),
        ("a wave with no period", "bench.usda", "double tau:elec:channel:period = 0.02", String::new()),
        ("nothing said of the unarmed pin", "bench.usda", "uniform token tau:elec:channel:unarmed = \"low\"", String::new()),
        ("a pulse that is too long", "bench.usda", "double most = 180", "double most = 190".into()),
        ("a pulse that is too short", "bench.usda", "double least = 0\n", "double least = -10\n".into()),
        ("a formula with another word", "bench.usda", formula, "0.0005 + sin(angle) * 0.0019".into()),
        ("a formula with a name that is none", "bench.usda", formula, "0.0005 + angel / 180 * 0.0019".into()),
        ("a formula with a sign of another kind", "bench.usda", formula, "angle > 90 ? 0.001 : 0.002".into()),
        ("two formulas in one", "bench.usda", formula, "0.001; x = 2".into()),
        ("a number that is nought on the board", "bench.usda", formula, "0.0005 + angle * 0.0000001".into()),
        ("a formula that is too long", "bench.usda", formula, "0.0005 + angle * 0 + angle * 0 + angle * 0 + angle * 0 + angle * 0".into()),
        ("a value that follows itself", "bench.usda", formula, "pulse + 0.0001".into()),
        ("a value that never moves", "bench.usda", "double perSecond = 240", "double perSecond = 0.00001".into()),
        ("a board that nobody knows", PICO, "\"rp2040-pico-w\"", "\"rp2040-pico-x\"".into()),
        ("a part that says its high too high", PICO, "out:high:min = 2.62", "out:high:min = 3.0".into()),
        ("a part that says its low too low", PICO, "out:low:max = 0.5", "out:low:max = 0.4".into()),
        ("a pin that is high and low at once", SG90, "pin:high:min = 2.4", "pin:high:min = 0.8".into()),
        ("an efficiency above 1", PICO, "efficiency:min = 0.8", "efficiency:min = 1.1".into()),
        ("an efficiency of 0", PICO, "efficiency:min = 0.8", "efficiency:min = 0".into()),
        ("a switching regulator without one", PICO, "\"switching\"", "\"linear\"".into()),
        ("a dropout below 0", PICO, "\"switching\"", "\"linear\"\n            double tau:elec:regulator:dropout = -0.1".into()),
        ("a least input of 0", PICO, "regulator:input:min = 1.8", "regulator:input:min = 0".into()),
        ("a servo that makes power", SG90, "current:stall = 0.65", "current:stall = 0.3".into()),
        ("a servo whose drive says another torque", SG90, "maxForce = 176000", "maxForce = 200000".into()),
        ("a source above its own most", HOST, "source:voltage = 5\n", "source:voltage = 5.5\n".into()),
        ("a wire of iron", JUMPER, "\"copper\"", "\"iron\"".into()),
        ("a wire of no length", JUMPER, "wire:length = 0.2", "wire:length = 0".into()),
        ("a resistor without ohms", "bench.usda", nets, resistor("", 2)),
        ("a resistor below 0", "bench.usda", nets, resistor("double tau:elec:part:resistance = -1", 2)),
        ("a resistor with three pins", "bench.usda", nets, resistor("double tau:elec:part:resistance = 220", 3)),
    ];
    // A second source, whose minus is in the ground net and in no hole.
    let second = "def Xform \"Other\" (prepend references = @./electronics/usb-host.usda@) {}\n    def Scope \"Nets\"\n    {\n        def Scope \"GND\" (\n            prepend apiSchemas = [\"TauElecNetAPI\"]\n        )\n        {\n            uniform token tau:elec:net:role = \"ground\"\n            rel tau:elec:net:pins = [\n                </Bench/Other/Pins/GND>,\n";
    let first = "def Scope \"Nets\"\n    {\n        def Scope \"GND\" (\n            prepend apiSchemas = [\"TauElecNetAPI\"]\n        )\n        {\n            uniform token tau:elec:net:role = \"ground\"\n            rel tau:elec:net:pins = [\n";
    writeln!(out)?;
    let mut let_by = 0;
    for (what, file, from, to) in mistakes {
        let read = Model::from_usd(&open("bench.checks.usda", Changed { file, from: from.to_owned(), to })?, &seats);
        match read {
            Err(refused) => writeln!(out, "{what}: {refused}")?,
            Ok(read) if what == "a switching regulator without one" => {
                writeln!(out, "a share that a linear regulator has no use for: {}", read.told.iter().map(ToString::to_string).find(|told| told.contains("efficiency")).unwrap_or_default())?;
            }
            Ok(_) => {
                let_by += 1;
                writeln!(out, "{what}: LET BY")?;
            }
        }
    }
    // Volts are counted from the one that is on the Pico's ground. That nothing joins the two is told where the wiring is held against the nets.
    let grounds = Model::from_usd(&open("bench.checks.usda", Changed { file: "bench.usda", from: first.to_owned(), to: second.into() })?, &seats)?;
    let bench = &grounds.circuits[0];
    let ground = bench.model.circuit.ground.map_or("nothing", |pin| &bench.pin_paths[pin as usize]);
    writeln!(out, "two sources on the ground net: volts are counted from {ground}")?;
    let newer = Changed { file: "bench.usda", from: "uniform int tau:elec:schema = 1".into(), to: "uniform int tau:elec:schema = 2\n    double tau:elec:new = 1".into() };
    let read = Model::from_usd(&open("bench.checks.usda", newer)?, &seats)?;
    writeln!(out, "a newer version: {} circuits to test; {}", read.circuits.len(), read.newer.iter().map(ToString::to_string).collect::<Vec<_>>().join(", "))?;

    let scripted = Changed {
        file: "bench.usda",
        from: "                </Bench/Pico/Pins/GP15>,\n".into(),
        to: "                </Bench/Pico/Pins/GP15>,\n                </Bench/Pointer>,\n".into(),
    };
    // The pointer stands for a board whose script is not run. A part that is read has its pins, and another name of one is a mistake.
    let named = scripted.to.clone() + "                </Bench/Servo/Pins/SIG>,\n            ]\n            uniform string[] tau:elec:net:pins:names = [\"\", \"R1.1\", \"\"";
    let from = scripted.from.clone() + "                </Bench/Servo/Pins/SIG>,\n";
    let read = Model::from_usd(&open("bench.checks.usda", Changed { from, to: named, ..scripted })?, &seats)?;
    let bench = &read.circuits[0];
    for pin in &bench.scripted {
        writeln!(out, "a pin that only a script knows: “{}” of {}, kept for {:?}", pin.name, pin.path, pin.from)?;
    }
    bench.to_usd()?;
    if let_by > 0 { Err(format!("{let_by} mistakes were let by").into()) } else { Ok(()) }
}

/// Numbers that look like chance and are the same every time.
struct Chance(u64);

impl Chance {
    fn below(&mut self, most: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ (z >> 31)) % most
    }

    /// Small and large ones alike.
    fn number(&mut self) -> i64 {
        let size = 1u64 << self.below(33);
        self.below(2 * size + 1) as i64 - size as i64
    }

    fn table(&mut self) -> Table {
        let mut table = Table { values: 1 + self.below(4) as u8, ..Table::EMPTY };
        for at in 0..table.values {
            let mut ends = [self.number(), self.number()];
            ends.sort();
            let start = (ends[0] + self.below((ends[1] - ends[0]) as u64 + 1) as i64).min(ends[1]);
            let mut value = Value { least: ends[0], most: ends[1], start, ..Table::EMPTY.value[0] };
            value.per_second = (self.below(3) == 0).then(|| 50 + self.below(1 << 30) as i64);
            value.is_live = self.below(3) == 0;
            let mut deep = 0;
            while !value.is_live && value.steps < 13 && (deep != 1 || self.below(4) > 0) {
                value.formula[value.steps as usize] = if deep < 2 || self.below(3) == 0 {
                    deep += 1;
                    if at > 0 && self.below(3) > 0 { Step::Value(self.below(at as u64) as u8) } else { Step::Number(self.number()) }
                } else {
                    deep -= 1;
                    [Step::Add, Step::Subtract, Step::Multiply, Step::Divide, Step::Least, Step::Most][self.below(6) as usize]
                };
                value.steps += 1;
            }
            while deep > 1 && value.steps < 16 {
                value.formula[value.steps as usize] = Step::Add;
                value.steps += 1;
                deep -= 1;
            }
            table.value[at as usize] = value;
        }
        table
    }
}

/// Made-up programs, asked for anything: no value may ever be where the reader says that it cannot go.
fn check_reach(out: &mut String) -> Done<()> {
    let mut chance = Chance(20_261_231);
    let (mut programs, mut seen, mut narrow) = (0, 0u64, 0);
    while programs < 20_000 {
        let table = chance.table();
        if table::look_at(&table).is_err() {
            continue;
        }
        programs += 1;
        let spans = reach::reach(&table);
        narrow += (0..table.values as usize).filter(|at| spans[*at] != [table.value[*at].least, table.value[*at].most]).count();
        let mut now = table::begin(&table);
        for _ in 0..60 {
            for (at, now) in now.iter().enumerate().take(table.values as usize) {
                seen += 1;
                if !(spans[at][0]..=spans[at][1]).contains(now) {
                    return Err(format!("value {at} is {now} and should stay in {:?}: {table:?}", spans[at]).into());
                }
            }
            let mut asked = [0; VALUES];
            asked.iter_mut().for_each(|asked| *asked = chance.number());
            table::tick(&table, &mut now, &asked);
        }
    }
    writeln!(out, "\n{programs} made-up programs with {seen} numbers: none went where the reader says it cannot. {narrow} values go less far than their own ends")?;
    writeln!(out, "One whole is {ONE} in a table")?;
    Ok(())
}

fn main() -> std::process::ExitCode {
    match run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            std::process::ExitCode::FAILURE
        }
    }
}

fn run() -> Done<()> {
    let asked: Vec<String> = std::env::args().skip(1).collect();
    if asked.iter().any(|word| word == "--write-schema") {
        let (usda, plug) = schema();
        fs::write(Path::new(SCHEMA).join("generatedSchema.usda"), usda)?;
        fs::write(Path::new(SCHEMA).join("plugInfo.json"), plug)?;
        return Ok(());
    }
    let into: Option<PathBuf> = asked.iter().position(|word| word == "--into").and_then(|at| asked.get(at + 1)).map(PathBuf::from);
    let mut out = String::new();
    let done = check_schema(&mut out)
        .and_then(|()| check_bench(&mut out, into.as_deref()))
        .and_then(|()| check_library(&mut out))
        .and_then(|()| check_mistakes(&mut out))
        .and_then(|()| check_reach(&mut out));
    print!("{out}");
    done?;
    let kept = Path::new(BENCH).join("result.txt");
    if asked.iter().any(|word| word == "--keep") {
        fs::write(kept, out)?;
    } else if fs::read_to_string(&kept)? != out {
        return Err(format!("this is not what {} has", kept.display()).into());
    }
    Ok(())
}
