//! Weighs assemblies whose things give their own mass (D735), as the app does, and again after the project was closed and
//! opened. It ends with a failure when one weighs something else than is written beside it.
//!
//! `cargo run --release --example given_weights`

use std::process::ExitCode;

use rev_zero_core::{Build, Design, Engine, EngineError, GivenMass, PartWeight, ProjectFile, Ways, Weighing};

/// A board of 3.4 g with a chip on it that gives 0.4 g. Neither says what it is made of.
const BOARD: &str = r#"
def Xform "Board"
{
    custom token tau:part:made = "bought"
    float physics:mass = 0.0034
    def "Plate" (references = @10.usda@) {}
    def Xform "Chip"
    {
        float physics:mass = 0.0004
        double3 xformOp:translate = (0, 0, 7)
        uniform token[] xformOpOrder = ["xformOp:translate"]
        def "Case" (references = @4.usda@) {}
    }
}
"#;

/// A cube of 1 mm around the origin, which `SIDE` makes larger.
const CUBE: &str = r#"
def Mesh "Cube"
{
    int[] faceVertexCounts = [4, 4, 4, 4, 4, 4]
    int[] faceVertexIndices = [0, 2, 3, 1, 4, 5, 7, 6, 0, 1, 5, 4, 2, 6, 7, 3, 0, 4, 6, 2, 1, 3, 7, 5]
    point3f[] points = [(-0.5, -0.5, -0.5), (0.5, -0.5, -0.5), (-0.5, 0.5, -0.5), (0.5, 0.5, -0.5), (-0.5, -0.5, 0.5), (0.5, -0.5, 0.5), (-0.5, 0.5, 0.5), (0.5, 0.5, 0.5)]
    uniform token subdivisionScheme = "none"
    double3 xformOp:scale = (SIDE, SIDE, SIDE)
    uniform token[] xformOpOrder = ["xformOp:scale"]
}
"#;

const PLA: &str = r#"def Material "PLA" { custom string tau:material:id = "pla" }"#;

struct Case {
    name: &'static str,
    head: &'static str,
    /// What is in the assembly, beside the material PLA.
    inside: &'static str,
    /// In micrograms, and how many parts nobody can weigh.
    whole: (u64, u32),
    rows: usize,
}

/// A cube of 20 mm in PLA weighs 9.92 g.
const CASES: &[Case] = &[
    Case {
        name: "a board with its chip counted once",
        head: "",
        inside: r#"def "One" (references = @board.usda@) {}"#,
        whole: (3_400_000, 0),
        rows: 1,
    },
    Case {
        name: "a bracket with two boards",
        head: "",
        inside: r#"
            def "Bracket" (references = @20.usda@) { rel material:binding = </Top/PLA> }
            def "One" (references = @board.usda@) {}
            def "Two" (instanceable = true references = @board.usda@) {}"#,
        whole: (9_920_000 + 2 * 3_400_000, 0),
        rows: 3,
    },
    Case {
        name: "a shape with neither beside a board",
        head: "",
        inside: r#"
            def "Loose" (references = @20.usda@) {}
            def "One" (references = @board.usda@) {}"#,
        whole: (3_400_000, 1),
        rows: 2,
    },
    Case {
        name: "a board that gives nought weighs its material and its chip",
        head: "",
        inside: r#"
            def "One" (references = @board.usda@) {
                float physics:mass = 0
                over "Plate" { double3 xformOp:scale = (20, 20, 20); rel material:binding = </Top/PLA> }
            }"#,
        whole: (9_920_000 + 400_000, 0),
        rows: 2,
    },
    Case {
        name: "a mass around both boards",
        head: "",
        inside: r#"
            def Xform "Pair" {
                float physics:mass = 0.01
                def "One" (references = @board.usda@) {}
                def "Two" (references = @board.usda@) {}
            }"#,
        whole: (10_000_000, 0),
        rows: 1,
    },
    Case {
        name: "a mass in grams",
        head: "kilogramsPerUnit = 0.001",
        inside: r#"def "Nut" (references = @4.usda@) { float physics:mass = 1.25 }"#,
        whole: (1_250_000, 0),
        rows: 1,
    },
];

fn opened(folder: &str, text: &str) -> Engine {
    let engine = Engine::new(64 << 20, Some(folder.to_owned()));
    engine.set_entry("main.usda".to_owned());
    let layer = |top: &str, inside: &str| {
        format!("#usda 1.0\n(\n    defaultPrim = \"{top}\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n{inside}")
    };
    let mut files = vec![("main.usda".to_owned(), text.to_owned()), ("board.usda".to_owned(), layer("Board", BOARD))];
    files.extend(["4", "10", "20"].map(|side| (format!("{side}.usda"), layer("Cube", &CUBE.replace("SIDE", side)))));
    engine.set_files(files.into_iter().map(|(path, text)| ProjectFile { path, bytes: Some(text.into_bytes()) }).collect());
    engine
}

fn given(build: &Build) -> Vec<Option<GivenMass>> {
    build.instances.iter().map(|instance| instance.given.clone()).collect()
}

/// What is wrong with a case.
fn faults(case: &Case, folder: &str) -> Result<Vec<String>, EngineError> {
    let Case { head, inside, .. } = case;
    let text = format!(
        "#usda 1.0\n(\n    defaultPrim = \"Top\"\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n    {head}\n)\ndef Xform \"Top\"\n{{\n{PLA}\n{inside}\n}}\n"
    );
    let weigh = |engine: &Engine, design| {
        engine.weigh(text.clone(), Vec::new(), Ways { design, picked: Default::default() })
    };
    let mut faults = Vec::new();
    let engine = opened(folder, &text);
    let build = engine.build(text.clone(), Vec::new(), Vec::new())?;
    faults.extend(build.warnings.iter().chain(&build.degradations).cloned());
    let Weighing { parts, whole, taken } = weigh(&engine, Design::Realistic)?;
    for part in &parts {
        println!("    {}: {:?}, for {}", part.name.as_deref().unwrap_or("the model"), part.weight, part.pieces.join(" and "));
    }
    let (micrograms, unknown) = case.whole;
    if (whole.micrograms, whole.unknown, parts.len()) != (micrograms, unknown, case.rows) {
        faults.push(format!("it should be {micrograms} micrograms in {} rows with {unknown} unknown, and is {whole:?} in {}", case.rows, parts.len()));
    }
    if taken != whole {
        faults.push(format!("it takes {taken:?}"));
    }
    // As the app does while nothing moves.
    while engine.save_next() {}
    drop(engine);

    let engine = opened(folder, &text);
    let again = engine.build(text.clone(), Vec::new(), Vec::new())?;
    if again.planned_files != 0 || given(&again) != given(&build) {
        faults.push(format!("opened again it ran {} files and gives {:?}, not {:?}", again.planned_files, given(&again), given(&build)));
    }
    let sum = weigh(&engine, Design::Realistic)?.whole;
    if sum != whole {
        faults.push(format!("opened again it weighs {sum:?}, not {whole:?}"));
    }
    // What is given is neither less nor more because the project is printed.
    let own = |weighing: Weighing| {
        let given = weighing.parts.into_iter().filter(|part| matches!(part.weight, PartWeight::Given { .. }));
        given.map(|part| (part.name, part.weight, part.taken)).collect::<Vec<_>>()
    };
    let (printed, plain) = (own(weigh(&engine, Design::Printing)?), own(weigh(&engine, Design::Realistic)?));
    if printed != plain {
        faults.push(format!("printed it weighs {printed:?}, not {plain:?}"));
    }
    Ok(faults)
}

fn main() -> ExitCode {
    let folder = std::env::temp_dir().join(format!("given-weights-{}", std::process::id()));
    let mut is_well = true;
    for case in CASES {
        println!("{}", case.name);
        let found = faults(case, &folder.to_string_lossy()).unwrap_or_else(|error| vec![error.to_string()]);
        found.iter().for_each(|fault| println!("  WRONG: {fault}"));
        is_well &= found.is_empty();
    }
    let _ = std::fs::remove_dir_all(&folder);
    if is_well { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
