//! Runs the examples that show a kind of physics, and holds what each does against a formula or a published value
//! (`docs/physics-examples.md`). It fails when a value is outside its band, when nothing was measured, and when the
//! reader has something to say about an example's physics.
//!
//! `cargo run --release --features physics --example physics -- [C4 ...]`
//!
//! With `solvers` it writes `docs/physics-solvers.md` instead, which has to be up to date otherwise.
//!
//! Each kind of physics has a file of its own here. An example is a row in its `EXAMPLES` and a function that runs the
//! model and says what it measured.

mod contact;
mod guide;
mod limbs;
mod mechanisms;
mod run;
mod soft;
mod solvers;
mod springs;
mod verdict;

use std::process::ExitCode;
use std::time::Instant;

use run::{Example, Report};
use verdict::Verdict;

/// The examples of every lane.
const EVERY: &[&[Example]] = &[contact::EXAMPLES, soft::EXAMPLES, mechanisms::EXAMPLES, springs::EXAMPLES, limbs::EXAMPLES, guide::EXAMPLES];

fn main() -> ExitCode {
    let wanted: Vec<String> = std::env::args().skip(1).collect();
    let is_told = wanted.iter().any(|name| name == "solvers");
    match solvers::solvers(is_told) {
        Ok(true) if is_told => return ExitCode::SUCCESS,
        Ok(true) => {}
        Ok(false) => {
            println!("docs/physics-solvers.md is not what the program has. Run this with `solvers`.");
            return ExitCode::FAILURE;
        }
        Err(error) => {
            println!("docs/physics-solvers.md: {error}");
            return ExitCode::FAILURE;
        }
    }
    let mut examples: Vec<&Example> = EVERY.iter().copied().flatten().collect();
    let known = |name: &String| examples.iter().any(|example| example.is(name));
    if let Some(unknown) = wanted.iter().find(|name| !known(name)) {
        println!("There is no example {unknown}");
        return ExitCode::FAILURE;
    }
    examples.retain(|example| wanted.is_empty() || wanted.iter().any(|name| example.is(name)));
    // Each on its own core, and told in order.
    let next = std::sync::atomic::AtomicUsize::new(0);
    let done: Vec<_> = examples.iter().map(|_| std::sync::Mutex::new(None)).collect();
    std::thread::scope(|scope| {
        for _ in 0..std::thread::available_parallelism().map_or(1, usize::from) {
            scope.spawn(|| {
                while let Some((example, slot)) = {
                    let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    examples.get(index).zip(done.get(index))
                } {
                    let clock = Instant::now();
                    let mut report = Report::default();
                    if let Err(error) = (example.measure)(example, &mut report) {
                        report.broke(error);
                    }
                    report.paid(&run::accounts());
                    if let Ok(mut slot) = slot.lock() {
                        *slot = Some((report, clock.elapsed()));
                    }
                }
            });
        }
    });
    let (mut failed, mut listed) = (Vec::new(), Vec::new());
    for (example, slot) in examples.iter().zip(done) {
        let Ok(Some((report, took))) = slot.into_inner() else {
            failed.push(example.id);
            continue;
        };
        println!("{} {} ({:.1} s)", example.id, example.folder, took.as_secs_f64());
        print!("{}", report.text);
        match (report.tally.verdict(example.fails.is_some()), example.fails) {
            (Verdict::Passes, _) => {}
            (Verdict::FailsAsListed, why) => {
                println!("  FAILS, as the list says: {}", why.unwrap_or_default());
                listed.push(example.id);
            }
            (Verdict::Fails, why) => {
                if why.is_some() && !report.tally.outside && !report.tally.broke {
                    println!("  It is listed as failing and does not. Take away its `fails`.");
                }
                failed.push(example.id);
            }
        }
    }
    println!("{} of {} inside their bands", examples.len() - failed.len() - listed.len(), examples.len());
    if !listed.is_empty() {
        println!("Failing, as the list says: {}", listed.join(", "));
    }
    if failed.is_empty() {
        ExitCode::SUCCESS
    } else {
        println!("WRONG: {}", failed.join(", "));
        ExitCode::FAILURE
    }
}
