//! The app's side of a board on the desk, played against the board's own source (`core/link/src/board.rs`) with the worked example
//! of circuits: a stranger, the first link, the program, the confirmed list, the word, the slider, what the assistant sets and stops, an edit, "Stop" and a link
//! that goes. What it prints is held against `examples/electronics_link.txt`. No radio and no real board are in it.
//!
//! `cargo run --release --example electronics_link`, and with `-- --write` it keeps what it found.

use std::error::Error;
use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::sync::Arc;

use rev_zero_core::electronics::{BenchAnswer, BenchLink, BenchReading, bench_file, bench_service};
use rev_zero_core::{Engine, ParameterOverride, ProjectFile};
use rev_zero_link::board::{Board, PICO_W};

type Done<T> = Result<T, Box<dyn Error>>;

const PROJECT: &str = "../content/examples/servo-on-a-pico";
const ENTRY: &str = "servo-on-a-pico.usda";
const KEPT: &str = "examples/electronics_link.txt";

/// A value of the project that the port's volts follow, so that the person can change them without editing the file.
const VOLTS: (&str, &str) = (
    "    # The breadboard is 8.5 mm",
    "    custom double tau:part:params:volts = 5.25\n\n    over \"Host\"\n    {\n        double tau:elec:source:voltage:max = 5.25 (\n            customData = { dictionary tau = { string is = \"volts\" } }\n        )\n    }\n\n    # The breadboard is 8.5 mm",
);

/// The example as the app opens it, with some of its words changed and with the values that the person set.
fn read(changes: &[(&str, &str)], values: &[(&str, &str)]) -> Done<Arc<BenchReading>> {
    let mut text = fs::read_to_string(Path::new(PROJECT).join(ENTRY))?;
    for (from, to) in changes {
        if text.matches(from).count() != 1 {
            return Err(format!("{ENTRY} should have “{from}” once").into());
        }
        text = text.replace(from, to);
    }
    let engine = Engine::new(64 << 20, None);
    engine.set_entry(ENTRY.to_owned());
    let mut files = Vec::new();
    for file in fs::read_dir(PROJECT)? {
        let file = file?;
        if !file.file_type()?.is_file() {
            continue;
        }
        files.push(ProjectFile { path: file.file_name().to_string_lossy().into_owned(), bytes: Some(fs::read(file.path())?) });
    }
    engine.set_files(files);
    let values = values.iter().map(|(name, literal)| ParameterOverride { name: (*name).into(), literal: (*literal).into() }).collect();
    Ok(engine.bench(text, values)?.ok_or("the example is a circuit")?)
}

/// A board and the app, with nothing between them.
struct Desk {
    app: Arc<BenchLink>,
    board: Board,
    /// How many writes the app made.
    writes: usize,
    out: String,
}

impl Desk {
    fn sends(&mut self, answer: &BenchAnswer) {
        for packet in &answer.packets {
            self.writes += 1;
            self.board.hear(packet);
        }
    }

    /// So many steps of 20 ms.
    fn pass(&mut self, steps: usize) {
        for _ in 0..steps {
            if let Some(packet) = self.board.step() {
                let answer = self.app.hear(packet.bytes(), &[7; 16]);
                self.sends(&answer);
            }
        }
    }

    fn say(&mut self, what: &str) -> Done<()> {
        let shown = self.app.shown();
        let needs = shown.needs.map_or("nothing".to_owned(), |needs| format!("{needs:?}"));
        let pin = self.board.pin(0).map_or("no program".to_owned(), |(pin, out)| format!("pin {pin} {out:?}"));
        writeln!(
            self.out,
            "{what}: {:?}, needs {needs}, on {}, stop {}, slider at {}; the board: {pin}, moving {}",
            shown.sign, shown.is_allowed, shown.shows_stop, shown.at[0], self.board.is_moving()
        )?;
        Ok(())
    }

    /// "Let it move", with a board linked and the list confirmed.
    fn tries(&mut self, what: &str) -> Done<()> {
        let answer = self.app.tap();
        self.sends(&answer);
        self.pass(10);
        self.say(&format!("{what}, and a tap"))
    }

    /// What the assistant asks for, and where the board is two seconds later.
    fn assistant_sets(&mut self, what: &str, to: f64) -> Done<()> {
        let answer = self.app.assistant_sets(0, to);
        if let Some(answer) = &answer {
            self.sends(answer);
        }
        self.pass(100);
        self.say(&format!("{what}, which is {}", if answer.is_some() { "done" } else { "refused" }))
    }

    fn link(&mut self, session: u32) {
        self.app.gone();
        self.board.gone();
        self.board.number(session);
        self.board.connected([1; 8]);
        self.app.connected(182);
        self.pass(20);
    }
}

fn main() -> Done<()> {
    let key = [5; 32];
    let app = BenchLink::new(Vec::new());
    let began = std::time::Instant::now();
    let reading = read(&[], &[])?;
    eprintln!("Read in {:?}", began.elapsed());
    let mut desk = Desk { app, board: Board::new(PICO_W, 1, Some(key)), writes: 0, out: String::new() };
    writeln!(desk.out, "{:?}", bench_service())?;
    let page = reading.page();
    writeln!(desk.out, "Rules: {:?}, not passed: {:?}, unlike: {:?}", page.stands, page.rules, page.unlike)?;
    for line in &page.plugged {
        writeln!(desk.out, "  {line}")?;
    }
    writeln!(desk.out, "Sliders: {:?}", page.sliders)?;

    desk.app.edited(Some(reading.clone()));
    desk.say("Before a board")?;
    desk.link(1);
    desk.say("A board of another Rev0")?;
    desk.app.gone();
    desk.board.gone();

    // The sheet, and the board that has the key of its file.
    let one = desk.app.install_key(&key).ok_or("that is a key")?;
    for step in [desk.app.install_begins(true), desk.app.install_next(), desk.app.install_next(), desk.app.install_hands_over(one), desk.app.install_copied()] {
        writeln!(desk.out, "Sheet: {:?}", step.install)?;
    }
    desk.link(2);
    writeln!(desk.out, "Sheet: {:?}", desk.app.shown().install)?;
    desk.say("Linked")?;
    let answer = desk.app.tap();
    desk.sends(&answer);
    desk.pass(10);
    desk.say("Tapped too soon")?;
    desk.assistant_sets("The assistant sets 45 before anybody let it move", 45.0)?;
    desk.app.confirm(reading.clone());
    desk.assistant_sets("The same once the list is confirmed", 45.0)?;
    desk.say("The bench is like this")?;
    let began = std::time::Instant::now();
    let answer = desk.app.tap();
    eprintln!("A tap takes {:?}", began.elapsed());
    desk.sends(&answer);
    desk.pass(10);
    desk.say("Let it move")?;
    desk.app.slide(0, 120.0);
    desk.pass(100);
    desk.say("The slider at 120, two seconds later")?;
    desk.app.slide(0, 900.0);
    desk.pass(100);
    desk.say("The slider past its end")?;
    desk.assistant_sets("The assistant sets 30", 30.0)?;
    let answer = desk.app.assistant_stops();
    desk.sends(&answer);
    desk.say("The assistant stops it, at once")?;
    desk.pass(10);
    desk.assistant_sets("It sets 60 after that", 60.0)?;
    let answer = desk.app.assistant_stops();
    desk.sends(&answer);
    desk.say("It stops what stands still")?;
    let answer = desk.app.tap();
    desk.sends(&answer);
    desk.pass(10);
    desk.say("The person lets it move once more")?;
    let answer = desk.app.stop();
    desk.sends(&answer);
    desk.say("Stop, at once")?;
    desk.pass(10);
    desk.say("And after that")?;

    let answer = desk.app.tap();
    desk.sends(&answer);
    desk.pass(10);
    desk.say("Let it move again")?;
    let answer = desk.app.edited(None);
    desk.sends(&answer);
    desk.say("An edit, at once")?;
    let same = read(&[], &[])?;
    let answer = desk.app.edited(Some(same));
    desk.sends(&answer);
    desk.pass(10);
    desk.say("The same circuit after the edit")?;

    let other = read(&[("value:angle = 90", "value:angle = 80")], &[])?;
    let answer = desk.app.edited(Some(other));
    desk.sends(&answer);
    desk.say("Another start of the angle")?;
    desk.pass(10);
    desk.say("Once the board has it")?;

    let answer = desk.app.tap();
    desk.sends(&answer);
    desk.pass(10);
    desk.say("Let it move")?;
    // The app hears nothing more, and the board nothing from it.
    for _ in 0..20 {
        desk.board.step();
    }
    desk.say("The app falls silent for 400 ms")?;
    desk.pass(10);
    desk.say("It is back")?;
    desk.pass(10);
    desk.say("And after that")?;
    let answer = desk.app.tap();
    desk.sends(&answer);
    desk.pass(10);
    desk.say("Let it move")?;
    let answer = desk.app.left();
    desk.sends(&answer);
    desk.say("The app leaves the screen")?;
    desk.pass(10);
    let answer = desk.app.tap();
    desk.sends(&answer);
    desk.pass(10);
    desk.app.gone();
    desk.board.gone();
    desk.say("The link goes while it moves")?;

    // What the person sets counts, and what cannot be set leaves nothing to arm.
    for (what, volts) in [("5 V from the port", "5"), ("30 V from the port", "30")] {
        let changed = read(&[VOLTS], &[("Bench.volts", volts)])?;
        writeln!(desk.out, "{what}: {:?}", changed.page().stands)?;
        for rule in changed.page().rules {
            writeln!(desk.out, "  {:?} {:?}: {}", rule.rule, rule.stands, rule.sentences.join(" "))?;
        }
        desk.app.edited(Some(changed.clone()));
        desk.app.confirm(changed);
        desk.link(if volts == "5" { 3 } else { 4 });
        desk.tries(what)?;
    }
    match read(&[], &[("Bench.volts", "5")]) {
        Ok(_) => return Err("a value that nothing takes should be told".into()),
        Err(why) => writeln!(desk.out, "A value that nothing takes: {why}")?,
    }

    // The four rules pass, and the file says that this is not what was meant.
    let in_supply = ("</Bench/Board/Pins/a20>", "</Bench/Board/Pins/g1>");
    let nets = fs::read_to_string(Path::new(PROJECT).join(ENTRY))?;
    let nets = nets.split_once("    # What is meant to be joined.").and_then(|(_, rest)| Some(rest.split_once("    def Xform \"Pointer\"")?.0.to_owned()));
    let nets = nets.ok_or("the example says what is meant")?;
    for (what, changes, session) in [
        ("The orange wire in the 5 V", vec![in_supply], 5),
        ("The same where nothing says what is meant", vec![in_supply, (nets.as_str(), "\n"), ("    rel tau:elec:circuit:ground = </Bench/Nets/GND>\n", "")], 6),
    ] {
        let wrong = read(&changes, &[])?;
        let page = wrong.page();
        writeln!(desk.out, "{what}: {:?}, as meant: {:?}", page.stands, page.as_meant)?;
        for line in page.unlike.iter().chain(page.rules.iter().flat_map(|rule| &rule.sentences)) {
            writeln!(desk.out, "  {line}")?;
        }
        desk.app.edited(Some(wrong.clone()));
        desk.app.confirm(wrong);
        desk.link(session);
        desk.tries(what)?;
    }
    writeln!(desk.out, "A file from what is not the firmware: {}", bench_file(&[0; 4096], &key).is_some())?;
    writeln!(desk.out, "Writes: {}", desk.writes)?;

    print!("{}", desk.out);
    if std::env::args().any(|arg| arg == "--write") {
        return Ok(fs::write(KEPT, &desk.out)?);
    }
    if fs::read_to_string(KEPT)? != desk.out {
        return Err(format!("this is not what {KEPT} has").into());
    }
    Ok(())
}
