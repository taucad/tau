//! Proves the owner's second step, `core/src/protocol/scene/surface.rs`, by taking it through every state that a small
//! scene can reach, as TLC does for the models. Kani proves the rules that the step calls. The step itself is lists in
//! lists, which Kani does not get through.
//!
//! The source is included by path, so what runs here is what the app ships. A state counts jobs and turns only by their
//! order, so the states of a scene are finite in number and a run ends with all of them: that covers histories of every
//! length. States are told apart by 128 bits of a hash, where TLC uses 64.
//!
//! `cargo run --release` runs every scene of [`SCENES`].

mod checks;
#[allow(dead_code, unused_imports)]
#[path = "../../../src/protocol/scene/mod.rs"]
mod scene;
mod world;

use std::collections::hash_map::DefaultHasher;
use std::collections::{HashSet, VecDeque};
use std::hash::{Hash, Hasher};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::process::ExitCode;
use std::thread;

use world::{Scene, State, SCENES};

fn fingerprint(state: &State) -> (u64, u64) {
    let of = |salt: u8| {
        let mut hasher = DefaultHasher::new();
        (salt, state).hash(&mut hasher);
        hasher.finish()
    };
    (of(0), of(1))
}

/// Every state of a scene. Answers how many there are and how many steps lead between them, or how one went wrong.
fn explore(scene: &Scene) -> Result<(usize, usize), String> {
    let first = scene.start();
    let mut seen = HashSet::from([fingerprint(&first)]);
    // How each state came to be: the state before it, and what happened then.
    let mut story: Vec<(usize, String)> = vec![(0, String::new())];
    let mut waiting = VecDeque::from([(first, 0)]);
    let mut steps = 0;
    while let Some((state, at)) = waiting.pop_front() {
        for (happened, world) in scene.what_can_happen(&state) {
            steps += 1;
            let label = world::tell(&happened, &world);
            let next = catch_unwind(AssertUnwindSafe(|| checks::step(&state, happened, world)))
                .unwrap_or_else(|_| Err("the step stopped".to_owned()));
            let next = next.map_err(|wrong| {
                let mut told = vec![label.clone()];
                let mut before = at;
                while before != 0 {
                    told.push(story[before].1.clone());
                    before = story[before].0;
                }
                told.reverse();
                format!("{wrong}, after:\n  {}", told.join("\n  "))
            })?;
            if seen.insert(fingerprint(&next)) {
                story.push((at, label));
                waiting.push_back((next, story.len() - 1));
            }
        }
    }
    Ok((seen.len(), steps))
}

fn main() -> ExitCode {
    let wanted = std::env::args().nth(1);
    let scenes = SCENES.iter().filter(|scene| wanted.as_ref().is_none_or(|name| scene.name == name));
    let results = thread::scope(|scope| {
        let runs: Vec<_> = scenes.map(|scene| (scene.name, scope.spawn(|| explore(scene)))).collect();
        runs.into_iter().map(|(name, run)| (name, run.join().expect("a run ends"))).collect::<Vec<_>>()
    });
    let mut good = !results.is_empty();
    for (name, result) in results {
        match result {
            Ok((states, steps)) => println!("{name}: right in all {states} states, over {steps} steps"),
            Err(wrong) => {
                good = false;
                println!("{name}: {wrong}");
            }
        }
    }
    if good { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
