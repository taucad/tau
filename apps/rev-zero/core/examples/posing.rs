//! Works every joint of the app's own examples by hand, and holds what the hand sees at once against what is built afterwards:
//! every part has to be at one place in both, and so does the line that the next hand takes hold by. Also how long the hand waits.
//!
//! `cargo run --release --example posing -- [<project folder>…]`, or without folders all of `content/examples` that have joints.
//! It ends with an error when one is wrong. What is drawn while a hand moves is proved in `proofs/src/steer.rs`; that the numbers
//! agree is shown here for these models and places, and not proved for all.

use std::error::Error;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rev_zero_core::{Build, Handle, JointValue, Poses, ProjectFile, SceneChange, SceneHost, SceneValue};

type Failure = Box<dyn Error>;
/// How far a part may be from where it is built, in millimetres, or this share of the size of a large model. Places are `f32`.
const SAME: (f64, f64) = (0.01, 2e-6);
/// A picture of a 120 Hz screen has 8.3 ms, and most of it is not for this.
const SLOWEST: Duration = Duration::from_millis(2);

fn read(root: &Path, folder: &Path, files: &mut Vec<ProjectFile>) -> Result<(), Failure> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, files)?;
        } else if let Some(name) = path.strip_prefix(root)?.to_str().filter(|name| !name.starts_with('.')) {
            files.push(ProjectFile { path: name.to_owned(), bytes: Some(std::fs::read(&path)?) });
        }
    }
    Ok(())
}

fn change(values: &[JointValue]) -> SceneChange {
    let values = values.iter().map(|value| SceneValue { name: value.control.clone(), literal: Some(value.position.to_string()) });
    SceneChange { files: Vec::new(), start: None, values: values.collect(), items: Vec::new() }
}

/// The model as it is now, with what its joints do.
fn built(host: &SceneHost) -> Result<(Build, Option<std::sync::Arc<Poses>>), Failure> {
    while let Some(job) = host.next_job() {
        job.run();
        host.finish(job);
    }
    let drawing = host.draw(0);
    host.shows(0, drawing.turn);
    let build = drawing.build.ok_or_else(|| format!("nothing is drawn: {:?}", drawing.troubles))?;
    Ok((build, host.poses(0)))
}

fn apply(place: &[f32], point: [f64; 3]) -> [f64; 3] {
    let cell = |column: usize, row: usize| f64::from(place[column * 4 + row]);
    std::array::from_fn(|row| cell(0, row) * point[0] + cell(1, row) * point[1] + cell(2, row) * point[2] + cell(3, row))
}

fn far(one: [f64; 3], other: [f64; 3]) -> f64 {
    (0..3).map(|i| (one[i] - other[i]).powi(2)).sum::<f64>().sqrt()
}

/// How far what the hand takes hold by is from what the build says, at the worst.
fn apart(one: &Handle, other: &Handle) -> f64 {
    let point = |values: &[f64]| [values[0], values[1], values[2]];
    let ways = far(point(&one.axis), point(&other.axis)) * 100.0;
    // Any point of the line of a turn will do, and a slide has only a way.
    let (pivot, there, along) = (point(&one.pivot), point(&other.pivot), point(&other.axis));
    let between: [f64; 3] = std::array::from_fn(|i| pivot[i] - there[i]);
    let on: f64 = (0..3).map(|i| between[i] * along[i]).sum();
    let aside = if one.turns { far(between, along.map(|way| way * on)) } else { 0.0 };
    ways.max(aside).max((one.position - other.position).abs())
}

#[derive(Default)]
struct Came {
    places: usize,
    parts: usize,
    /// How far a part went from where it was first built, at the most: a check in which nothing moved would show nothing.
    went: f64,
    worst: f64,
    slowest: Duration,
    whole: bool,
    wrong: Vec<String>,
}

fn look(folder: &Path, start: &str) -> Result<Option<Came>, Failure> {
    let mut files = Vec::new();
    read(folder, folder, &mut files)?;
    let scratch = std::env::temp_dir().join(format!("posing-{}", std::process::id()));
    let plain = SceneChange { files, start: Some(start.to_owned()), values: Vec::new(), items: Vec::new() };
    let host = SceneHost::open(scratch.to_string_lossy().into_owned(), None, 256 << 20, "posing".into(), vec![7; 32], plain)?;
    let found = work(&host);
    std::fs::remove_dir_all(&scratch).ok();
    found
}

fn work(host: &SceneHost) -> Result<Option<Came>, Failure> {
    host.open_surface(0);
    let (first, poses) = built(host)?;
    let Some(poses) = poses else { return Ok(None) };
    let mut came = Came { whole: poses.only_moves(), ..Came::default() };
    let mut sliders: Vec<(String, f64, f64)> = Vec::new();
    for handle in &first.handles {
        if !sliders.iter().any(|(name, ..)| *name == handle.control) {
            sliders.push((handle.control.clone(), handle.min, handle.max));
        }
    }
    let value = |(name, least, most): &(String, f64, f64), part: f64| JointValue { control: name.clone(), position: least + (most - least) * part };
    let mut tried: Vec<Vec<JointValue>> = sliders.iter().flat_map(|slider| [0.04, 0.5, 0.97].map(|part| vec![value(slider, part)])).collect();
    tried.extend([0.3, 0.64].map(|part| sliders.iter().map(|slider| value(slider, part)).collect()));
    let bodies = poses.bodies(first.instances.iter().map(|part| part.name.clone()).collect());
    let size = first.bounds.as_ref().map_or(0.0, |bounds| bounds.min.iter().zip(&bounds.max).map(|(low, high)| high - low).fold(0.0, f64::max));
    let same = SAME.0.max(SAME.1 * size);
    let view = host.page().view;
    for values in tried {
        let begun = Instant::now();
        let moves = poses.moves(values.clone());
        came.slowest = came.slowest.max(begun.elapsed());
        host.change(view.clone(), change(&values))?;
        let (now, there) = built(host)?;
        came.places += 1;
        let said = || values.iter().map(|value| format!("{} {}", value.control, value.position)).collect::<Vec<_>>().join(", ");
        for (index, (was, is)) in first.instances.iter().zip(&now.instances).enumerate() {
            if was.name != is.name {
                return Err("the build has other parts".into());
            }
            // A cord has another shape, and is built.
            if was.mesh_key != is.mesh_key {
                if came.whole {
                    came.wrong.push(format!("{:?} has another shape with {}", is.name, said()));
                }
                continue;
            }
            let body = bodies[index] as usize;
            came.went = came.went.max(far(apply(&was.transform, [100.0; 3]), apply(&is.transform, [100.0; 3])));
            let off = [[0.0; 3], [100.0, 0.0, 0.0], [0.0, 100.0, 0.0], [0.0, 0.0, 100.0]].map(|point| {
                let was = apply(&was.transform, point);
                far(if moves.is_empty() { was } else { apply(&moves[body * 16..body * 16 + 16], was) }, apply(&is.transform, point))
            });
            let off = off.into_iter().fold(0.0, f64::max);
            came.worst = came.worst.max(off);
            came.parts += 1;
            if off > same {
                came.wrong.push(format!("{} is {off:.3} mm from where it is built with {}", is.name.as_deref().unwrap_or("a part"), said()));
            }
        }
        for handle in &now.handles {
            let Some(was) = first.handles.iter().find(|was| was.parts == handle.parts && was.control == handle.control) else { continue };
            let off = apart(&poses.handle(was.clone(), values.clone()), handle);
            if off > same.max(0.02) {
                came.wrong.push(format!("a hand would take {} by a line {off:.3} off with {}", handle.control, said()));
            }
        }
        // The app lets go of a value when the build has it, by this answer.
        if there.is_none_or(|there| !there.moves(values.clone()).is_empty()) {
            came.wrong.push(format!("the build does not know that it has {}", said()));
        }
        // Back to how it was, so that each place is reached from the same one.
        host.change(view.clone(), SceneChange { values: values.iter().map(|value| SceneValue { name: value.control.clone(), literal: None }).collect(), ..change(&[]) })?;
    }
    if came.went < 0.1 {
        came.wrong.push("nothing moved at all".into());
    }
    Ok(Some(came))
}

/// The assembly that a project starts with, if it has joints.
fn start(folder: &Path) -> Option<String> {
    let name = |path: &Path| path.file_name()?.to_str().map(str::to_owned);
    let mut all: Vec<PathBuf> = std::fs::read_dir(folder).ok()?.filter_map(|entry| Some(entry.ok()?.path())).collect();
    all.retain(|path| path.extension().is_some_and(|kind| kind == "usda") && std::fs::read_to_string(path).is_ok_and(|text| text.contains("def Physics")));
    all.sort();
    let own = format!("{}.usda", name(folder)?);
    all.iter().find(|path| path.ends_with(&own)).or(all.first()).and_then(|path| name(path))
}

fn main() -> Result<(), Failure> {
    let mut folders: Vec<PathBuf> = std::env::args().skip(1).map(PathBuf::from).collect();
    if folders.is_empty() {
        let examples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../content/examples");
        folders = std::fs::read_dir(examples)?.filter_map(|entry| Some(entry.ok()?.path())).collect();
        folders.sort();
    }
    let (mut failed, mut looked) = (0, 0);
    for folder in folders {
        let Some(start) = start(&folder) else { continue };
        let name = folder.file_name().unwrap_or_default().to_string_lossy().into_owned();
        match look(&folder, &start) {
            Ok(None) => println!("{name}: no hand can move anything"),
            Ok(Some(came)) => {
                looked += 1;
                let is_slow = came.slowest > SLOWEST;
                failed += usize::from(!came.wrong.is_empty() || is_slow);
                let told = if came.whole { "moves only" } else { "has cords or a circuit" };
                println!("{name}: {} places, {} parts held against a build, moved by up to {:.1} mm, {:.4} mm off at the worst, {:?} at the slowest, {told}", came.places, came.parts, came.went, came.worst, came.slowest);
                came.wrong.iter().take(6).for_each(|wrong| println!("  WRONG: {wrong}"));
            }
            Err(why) => {
                failed += 1;
                println!("{name}: {why}");
            }
        }
    }
    println!("{looked} models");
    if failed > 0 { Err(format!("{failed} are wrong").into()) } else { Ok(()) }
}
