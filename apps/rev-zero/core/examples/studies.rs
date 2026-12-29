//! Counts what a change to a study costs, and compares every answer that was put together from kept ones with one that
//! was solved afresh. Then it takes each study of a folder from JSON to USD and back.
//!
//! `cargo run --release --example studies -- examples/study-files`
//!
//! The solver here is a stand-in, so that this measures the rules around a solver and not a solver: a bar in 400 pieces
//! that can stretch and, with a film, give heat to the air. It solves step by step, to the accuracy it is asked for.

use std::process::ExitCode;

use rev_zero_core::*;
use serde_json::Value;

type Error = Box<dyn std::error::Error>;

const PIECES: usize = 400;

/// A bar held at its low end. `matrix` is what the film adds to each point.
struct Bar {
    study: Study,
    part: StudyPart,
}

struct Ready {
    /// The stiffness between a point and the one before it, and what holds the point itself.
    links: Vec<f64>,
    films: Vec<f64>,
}

impl Bar {
    fn divides(&self) -> bool {
        // As if this bar buckled by the same equations. What counts here is which solves are asked for.
        self.study.kind != StudyKind::Buckling && self.study.held.iter().all(|held| held.how != StudyHold::Film)
    }

    /// The load on each point, when the load is of this direction and size 1.
    fn pull(&self, what: &StudySolve, ready: &Ready) -> Vec<f64> {
        let mut out = vec![0.0; PIECES];
        match what {
            StudySolve::Imposed => {
                for held in &self.study.held {
                    match (held.how, held.amount.as_slice()) {
                        // The low end is not a point of its own, so its value pulls at the first one.
                        (StudyHold::Temperature, [degrees]) => out[0] += ready.links[0] * degrees,
                        (StudyHold::Film, [degrees, _]) => {
                            out.iter_mut().zip(&ready.films).for_each(|(out, film)| *out += film * degrees);
                        }
                        _ => {}
                    }
                }
            }
            StudySolve::Load { index, direction } => {
                let along = direction[direction.len() - 1];
                match self.study.loads[*index].what {
                    StudyCause::Gravity | StudyCause::Spin => out.fill(along / PIECES as f64),
                    _ => out[self.at(&self.study.loads[*index].on)] += along,
                }
            }
            StudySolve::Whole { times } => {
                out = self.pull(&StudySolve::Imposed, ready);
                for (index, (load, times)) in self.study.loads.iter().zip(times).enumerate() {
                    let direction = load.amount.iter().map(|value| value * times).collect();
                    let own = self.pull(&StudySolve::Load { index, direction }, ready);
                    out.iter_mut().zip(own).for_each(|(sum, own)| *sum += own);
                }
            }
        }
        out
    }

    fn at(&self, place: &StudyPlace) -> usize {
        match place {
            StudyPlace::Near { z, .. } => (*z as usize).min(PIECES - 1),
            _ => PIECES - 1,
        }
    }
}

fn times(ready: &Ready, x: &[f64]) -> Vec<f64> {
    (0..PIECES)
        .map(|i| {
            let below = if i == 0 { 0.0 } else { x[i - 1] };
            let above = if i + 1 == PIECES { 0.0 } else { ready.links[i + 1] * (x[i] - x[i + 1]) };
            ready.links[i] * (x[i] - below) + above + ready.films[i] * x[i]
        })
        .collect()
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

/// The answer itself, straight from the equations.
fn exact(ready: &Ready, pull: &[f64]) -> Vec<f64> {
    let (mut pivot, mut right) = (vec![0.0; PIECES], pull.to_vec());
    for i in 0..PIECES {
        let above = ready.links.get(i + 1).copied().unwrap_or(0.0);
        pivot[i] = ready.links[i] + above + ready.films[i];
        if i > 0 {
            let share = ready.links[i] / pivot[i - 1];
            pivot[i] -= share * ready.links[i];
            right[i] += share * right[i - 1];
        }
    }
    let mut x = vec![0.0; PIECES];
    for i in (0..PIECES).rev() {
        let above = if i + 1 == PIECES { 0.0 } else { ready.links[i + 1] * x[i + 1] };
        x[i] = (right[i] + above) / pivot[i];
    }
    x
}

impl StudySolver for Bar {
    type Ready = Ready;
    type Answer = Vec<f64>;
    type Error = String;

    fn prepare(&self) -> Result<Ready, String> {
        let shape = f64::from(self.part.shape[0]) + 1.0;
        let size = if self.divides() { 1.0 } else { self.part.stuff[0].size };
        let film = self.study.held.iter().find(|held| held.how == StudyHold::Film).map_or(0.0, |held| held.amount[1]);
        // It is thinner towards the top.
        let links = (0..PIECES).map(|i| size * shape * (2.0 - i as f64 / PIECES as f64)).collect();
        Ok(Ready { links, films: vec![film / PIECES as f64; PIECES] })
    }

    /// The exact answer, made worse on purpose until it is only as good as was asked for.
    fn solve(&self, ready: &Ready, what: &StudySolve, _: Option<&Vec<f64>>, good: f64) -> Result<StudySolved<Vec<f64>>, String> {
        let mut answer = exact(ready, &self.pull(what, ready));
        let size = dot(&answer, &times(ready, &answer)).sqrt();
        let wave: Vec<f64> = (0..PIECES).map(|i| (i as f64 * 0.37).sin()).collect();
        let off = good * size * 0.98;
        let share = off / dot(&wave, &times(ready, &wave)).sqrt();
        answer.iter_mut().zip(&wave).for_each(|(x, wave)| *x += share * wave);
        let size = dot(&answer, &times(ready, &answer)).sqrt();
        Ok(StudySolved { answer, bytes: 8 * PIECES as u64, off, size })
    }

    fn add(&self, ready: &Ready, parts: &[(&Vec<f64>, f64)]) -> Result<(Vec<f64>, f64), String> {
        let sum: Vec<f64> = (0..PIECES).map(|i| parts.iter().map(|(x, times)| x[i] * times).sum()).collect();
        let size = dot(&sum, &times(ready, &sum)).sqrt();
        Ok((sum, size))
    }
}

/// How far a study's answers are from the exact ones, as a share of those, by the root of the energy.
fn error(bar: &Bar, answers: &[StudyAnswer<Vec<f64>>]) -> Result<f64, String> {
    let size = bar.part.stuff[0].size;
    // The bar as it is, with its own stiffness and every load at its own size, all at once.
    let mut ready = bar.prepare()?;
    if bar.divides() {
        ready.links.iter_mut().for_each(|link| *link *= size);
    }
    let mut worst = 0.0_f64;
    for answer in answers {
        let mut pull = bar.pull(&StudySolve::Imposed, &ready);
        for (index, load) in bar.study.loads.iter().enumerate() {
            let mix = bar.study.mixes.iter().find(|mix| Some(&mix.name) == answer.mix.as_ref());
            let taken = mix.map_or(1.0, |mix| mix.of.iter().find(|it| it.load == load.name).map_or(0.0, |it| it.times));
            let along = load.amount[load.amount.len() - 1];
            let along = match load.what {
                StudyCause::Gravity => along * bar.part.stuff[0].density,
                StudyCause::Spin => along * along * bar.part.stuff[0].density,
                _ => along,
            };
            let direction = vec![0.0, 0.0, along * taken];
            let own = bar.pull(&StudySolve::Load { index, direction }, &ready);
            pull.iter_mut().zip(own).for_each(|(sum, own)| *sum += own);
        }
        let right = exact(&ready, &pull);
        let wrong: Vec<f64> = right.iter().zip(&answer.answer).map(|(a, b)| a - b).collect();
        let share = (dot(&wrong, &times(&ready, &wrong)) / dot(&right, &times(&ready, &right))).sqrt();
        // The check has to know, too.
        if answer.off.is_none_or(|off| share > off * (1.0 + 1e-6)) {
            return Err(format!("the answer is off by {share:.6} and says {:?}", answer.off));
        }
        worst = worst.max(share);
    }
    Ok(worst)
}

const SHELF: &str = r#"{
  "name": "Holds a full shelf", "of": "/Shelf/Bracket", "kind": "strength",
  "held": [{ "how": "fixed", "on": "wall" }],
  "loads": {
    "books": { "what": "push", "on": { "side": "top" }, "amount": [0, 0, -300] },
    "hand": { "what": "push", "on": { "near": [0, 0, 200], "within": 5 }, "amount": [0, 0, -80] }
  },
  "mixes": { "both": { "books": 1, "hand": 1 }, "books only": { "books": 1 } },
  "expect": { "safety": { "above": 2 }, "bend": { "below": 0.5 } }
}"#;

const SINK: &str = r#"{
  "name": "Stays cool", "kind": "heat",
  "held": [{ "how": "temperature", "on": { "side": "bottom" }, "amount": 60 }, { "how": "film", "amount": [20, 10] }],
  "loads": { "chip": { "what": "warmth", "on": { "side": "top" }, "amount": 5 } },
  "expect": { "hottest": { "below": 80 } }
}"#;

fn part(size: f64, ratio: f64) -> StudyPart {
    StudyPart {
        shape: [1; 16],
        grid: 1.0,
        stuff: vec![StudyStuff { size, ratios: vec![ratio], density: 7.8 }],
        places: Vec::new(),
        judged_by: vec![235.0],
        scripts: [0; 16],
        rest: [0; 16],
    }
}

/// One row: what changes, and what that may cost: parts prepared, solves, better solves and additions.
type Row = (&'static str, StudyWork, [u32; 4], fn(&mut Bar));

fn counted(title: &str, study: &str, first: [u32; 4], rows: &[Row]) -> Result<bool, Error> {
    println!("{title}\n{:<44} {:>8} {:>7} {:>7} {:>6} {:>6} {:>9}", "", "says", "prepare", "solve", "better", "add", "off by");
    let mut bar = Bar { study: study_from_json(study.to_owned())?, part: part(210_000.0, 0.3) };
    let mut keep = StudyKeep::new(1 << 20);
    let mut shown = None;
    let mut is_fine = true;
    let start: Row = ("Asked for the first time", StudyWork::Prepare, first, |_| {});
    for (what, says, cost, change) in std::iter::once(&start).chain(rows) {
        change(&mut bar);
        let problems = study_problems(&bar.study);
        let plan = study_plan(&bar.study, &bar.part);
        let work = keep.work(&plan, shown.as_ref());
        keep.count = StudyCount::default();
        let mut off = 0.0;
        if work > StudyWork::Judge {
            off = error(&bar, &keep.answers(&plan, &bar)?)?;
        }
        let StudyCount { prepared, solved, improved, added } = keep.count;
        let found = [prepared, solved, improved, added];
        let is_right = problems.is_empty() && work == *says && found == *cost && off <= bar.study.accuracy;
        is_fine &= is_right;
        println!(
            "{what:<44} {:>8} {prepared:>7} {solved:>7} {improved:>7} {added:>6} {:>8.3}%{}",
            format!("{work:?}"),
            off * 100.0,
            if is_right { "" } else { "  WRONG" }
        );
        shown = Some(plan.asked);
    }
    println!();
    Ok(is_fine)
}

/// Every study in the folder, from JSON to a study to USD to a study to JSON.
fn round_trips(folder: &str) -> Result<bool, Error> {
    let mut paths: Vec<_> = std::fs::read_dir(folder)?.map(|entry| entry.map(|entry| entry.path())).collect::<Result<_, _>>()?;
    paths.sort();
    let mut is_fine = !paths.is_empty();
    for path in paths {
        let text = std::fs::read_to_string(&path)?;
        let study = study_from_json(text.clone())?;
        let back = study_from_usd(study_to_usd(study.clone())?)?;
        let is_same = back == study
            && serde_json::from_str::<Value>(&study_to_json(back)?)? == serde_json::from_str::<Value>(&text)?;
        is_fine &= is_same;
        println!("{:<60} {}", path.display(), if is_same { "the same after USD" } else { "CHANGED" });
    }
    Ok(is_fine)
}

/// Laws of a study's own, and whether they may be used.
fn laws() -> bool {
    let steel = |young: f64, poisson: f64| -> Vec<f64> {
        let across = young * poisson / ((1.0 + poisson) * (1.0 - 2.0 * poisson));
        let shear = young / (2.0 * (1.0 + poisson));
        let value = |i, j| match (i == j, i < 3 && j < 3) {
            (true, true) => across + 2.0 * shear,
            (true, false) => shear,
            (false, true) => across,
            (false, false) => 0.0,
        };
        (0..36).map(|at| value(at / 6, at % 6)).collect()
    };
    // The third row is the sum of the others, but for `more`. So one direction costs only what `more` gives it.
    let thin = |more: f64| vec![2.0, 1.0, 3.0, 1.0, 2.0, 3.0, 3.0, 3.0, 6.0 + more];
    let rows: [(&str, &str, Vec<f64>, bool); 9] = [
        ("Wood that carries heat along its grain", "heat", vec![0.1, 0.0, 0.0, 0.0, 0.1, 0.0, 0.0, 0.0, 0.3], true),
        ("Steel", "strength", steel(210_000.0, 0.3), true),
        ("Steel that gets thicker when it is pulled, too much", "strength", steel(210_000.0, -1.1), false),
        ("Steel that grows when it is pressed", "strength", steel(210_000.0, 0.6), false),
        ("A direction that costs nothing", "heat", thin(0.0), false),
        ("A direction that costs a tenth of a millionth", "heat", thin(6e-7), false),
        ("A direction that costs a hundredth", "heat", thin(0.06), true),
        ("Heat that goes round in circles", "heat", vec![1.0, 0.5, 0.0, -0.5, 1.0, 0.0, 0.0, 0.0, 1.0], false),
        ("Six rows where three belong", "heat", steel(1.0, 0.3), false),
    ];
    let mut is_fine = true;
    for (what, kind, law, may) in rows {
        let study = study_from_json(format!(r#"{{ "name": "a", "kind": "{kind}" }}"#));
        let problems = study.map(|study| study_problems(&Study { law: law.clone(), ..study })).unwrap_or_default();
        let is_right = problems.is_empty() == may && !(may && law.is_empty());
        is_fine &= is_right;
        let said = problems.first().map_or("may be used", String::as_str);
        println!("{what:<52} {said}{}", if is_right { "" } else { "  WRONG" });
    }
    println!();
    is_fine
}

fn run() -> Result<bool, Error> {
    let shelf = counted(
        "A bracket under two loads, in two mixes",
        SHELF,
        [1, 2, 0, 2],
        &[
            ("Nothing", StudyWork::Nothing, [0, 0, 0, 0], |_| {}),
            ("A name, a colour, another part", StudyWork::Nothing, [0, 0, 0, 0], |bar| {
                bar.study.name = "Another name".into();
                bar.part.rest = [9; 16];
            }),
            ("A limit", StudyWork::Judge, [0, 0, 0, 0], |bar| bar.study.expect[0].value = 3.0),
            ("A line of its own measure", StudyWork::Judge, [0, 0, 0, 0], |bar| bar.part.scripts = [1; 16]),
            ("Twice the books", StudyWork::Add, [0, 0, 0, 2], |bar| bar.study.loads[0].amount = vec![0.0, 0.0, -600.0]),
            ("Another mix", StudyWork::Add, [0, 0, 0, 2], |bar| bar.study.mixes[0].of[1].times = 0.5),
            ("Aluminium with the same Poisson's ratio", StudyWork::Add, [0, 0, 0, 2], |bar| bar.part.stuff[0].size = 69_000.0),
            ("The hand in another place", StudyWork::Solve, [0, 1, 0, 2], |bar| {
                bar.study.loads[1].on = StudyPlace::Near { x: 0.0, y: 0.0, z: 100.0, within: 5.0 };
            }),
            ("The hand back where it was", StudyWork::Add, [0, 0, 0, 2], |bar| {
                bar.study.loads[1].on = StudyPlace::Near { x: 0.0, y: 0.0, z: 200.0, within: 5.0 };
            }),
            // What is left of two loads is small, and most of what each is off by stays. So both are solved better.
            ("The hand holds most of the books up", StudyWork::Add, [0, 0, 2, 4], |bar| bar.study.loads[1].amount = vec![0.0, 0.0, 900.0]),
            ("The hand rests on it again", StudyWork::Add, [0, 0, 0, 2], |bar| bar.study.loads[1].amount = vec![0.0, 0.0, -80.0]),
            ("Another Poisson's ratio", StudyWork::Prepare, [1, 2, 0, 2], |bar| bar.part.stuff[0].ratios = vec![0.33]),
            ("Another shape", StudyWork::Prepare, [1, 2, 0, 2], |bar| bar.part.shape = [2; 16]),
            ("A better answer, 1%", StudyWork::Solve, [0, 0, 2, 2], |bar| bar.study.accuracy = 0.01),
            ("A rougher one again", StudyWork::Add, [0, 0, 0, 2], |bar| bar.study.accuracy = 0.05),
        ],
    )?;
    let sink = counted(
        "A heat sink: held at 60 °C, 5 W go in, and air takes it away",
        SINK,
        [1, 2, 0, 1],
        &[
            ("Twice the heat", StudyWork::Add, [0, 0, 0, 1], |bar| bar.study.loads[0].amount = vec![10.0]),
            ("Warmer air", StudyWork::Solve, [0, 1, 0, 1], |bar| bar.study.held[1].amount[0] = 30.0),
            ("More wind", StudyWork::Prepare, [1, 2, 0, 1], |bar| bar.study.held[1].amount[1] = 25.0),
            ("Another material, which air makes a new problem", StudyWork::Prepare, [1, 2, 0, 1], |bar| {
                bar.part.stuff[0].size = 160.0;
            }),
        ],
    )?;
    let leg = counted(
        "A leg that buckles, where twice the load is not twice the answer",
        &SHELF.replace("strength", "buckling").replace(r#""safety": { "above": 2 }, "bend": { "below": 0.5 }"#, r#""buckles": { "above": 3 }"#),
        [1, 2, 0, 2],
        &[
            ("A limit", StudyWork::Judge, [0, 0, 0, 0], |bar| bar.study.expect[0].value = 4.0),
            ("Another mix, and the other one stays", StudyWork::Solve, [0, 1, 0, 2], |bar| bar.study.mixes[0].of[1].times = 0.5),
            ("Another name for a mix", StudyWork::Add, [0, 0, 0, 2], |bar| bar.study.mixes[1].name = "without the hand".into()),
            ("Twice the books", StudyWork::Solve, [0, 2, 0, 2], |bar| bar.study.loads[0].amount = vec![0.0, 0.0, -600.0]),
            ("Aluminium", StudyWork::Prepare, [1, 2, 0, 2], |bar| bar.part.stuff[0].size = 69_000.0),
        ],
    )?;
    let folder = std::env::args().nth(1).ok_or("Which folder has the studies?")?;
    Ok(shelf & sink & leg & laws() & round_trips(&folder)?)
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
