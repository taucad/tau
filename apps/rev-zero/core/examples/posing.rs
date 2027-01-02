//! Works every joint of the app's own examples by hand, and holds what the hand sees at once against what is built afterwards:
//! every part has to be at one place in both, every cord has to have one shape in both, and so does the line that the next hand takes hold by. Also how long the hand waits.
//!
//! `cargo run --release --example posing -- [<project folder>…]`, or without folders all of `content/examples` that have joints.
//! It ends with an error when one is wrong. What is drawn while a hand moves is proved in `proofs/src/steer.rs`; that the numbers
//! agree is shown here for these models and places, and not proved for all.

use std::error::Error;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rev_zero_core::{Build, Handle, JointValue, PartMesh, Poses, ProjectFile, SceneChange, SceneHost, SceneItemChange, SceneTrait, SceneValue};

type Failure = Box<dyn Error>;
/// How far a part may be from where it is built, in millimetres, or this share of the size of a large model. Places are `f32`.
const SAME: (f64, f64) = (0.01, 2e-6);
/// The same for all the cords that one model has.
const SLOWEST_CORDS: Duration = Duration::from_millis(6);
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

/// Sets joints of the project's own model, or of a thing beside it.
fn change(values: &[JointValue], beside: Option<&str>) -> SceneChange {
    set(values.iter().map(|value| SceneValue { name: value.control.clone(), literal: Some(value.position.to_string()) }).collect(), beside)
}

fn set(values: Vec<SceneValue>, beside: Option<&str>) -> SceneChange {
    let (values, items) = match beside {
        None => (values, Vec::new()),
        Some(item) => (Vec::new(), values.into_iter().map(|value| SceneItemChange { item: item.to_owned(), change: SceneTrait::Value { value } }).collect()),
    };
    SceneChange { files: Vec::new(), start: None, values, items }
}

/// The scene as it is now, with what the joints of one thing in it do.
fn built(host: &SceneHost, beside: Option<&str>) -> Result<(Build, Option<std::sync::Arc<Poses>>), Failure> {
    while let Some(job) = host.next_job() {
        job.run();
        host.finish(job);
    }
    let drawing = host.draw(0);
    host.shows(0, drawing.turn);
    let build = drawing.build.ok_or_else(|| format!("nothing is drawn: {:?}", drawing.troubles))?;
    let own = host.poses(0).into_iter().find(|one| one.item.as_deref() == beside);
    Ok((build, own.map(|one| one.poses)))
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

type V3 = [f64; 3];

/// The points of a mesh's vertices or edges. Every second one of the vertices is a normal.
fn points(bytes: &[u8], step: usize) -> Vec<V3> {
    let number = |four: &[u8]| f64::from(f32::from_le_bytes([four[0], four[1], four[2], four[3]]));
    bytes.chunks_exact(12).step_by(step).map(|at| [number(&at[..4]), number(&at[4..8]), number(&at[8..])]).collect()
}

fn minus(a: V3, b: V3) -> V3 {
    std::array::from_fn(|i| a[i] - b[i])
}

fn dot(a: V3, b: V3) -> f64 {
    (0..3).map(|i| a[i] * b[i]).sum()
}

fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// How far a point is from a triangle.
fn from_triangle(p: V3, [a, b, c]: [V3; 3]) -> f64 {
    let normal = cross(minus(b, a), minus(c, a));
    let size = dot(normal, normal).sqrt();
    let is_over = size > 0.0 && [(a, b), (b, c), (c, a)].iter().all(|(a, b)| dot(cross(minus(*b, *a), minus(p, *a)), normal) >= 0.0);
    if is_over {
        return (dot(minus(p, a), normal) / size).abs();
    }
    let side = |(a, b): (V3, V3)| {
        let way = minus(b, a);
        let share = (dot(minus(p, a), way) / dot(way, way).max(1e-30)).clamp(0.0, 1.0);
        far(p, std::array::from_fn(|i| a[i] + way[i] * share))
    };
    [(a, b), (b, c), (c, a)].into_iter().map(side).fold(f64::INFINITY, f64::min)
}

/// How far what a hand sees of a cord is from the surface that is built, and the least that this has to be less than. Its skin has
/// sixteen sides, and a build may begin to count them elsewhere round it, which is 2% of its half thickness.
fn unlike(shown: &[u8], built: &PartMesh) -> (f64, f64) {
    let there = points(&built.vertices, 2);
    let corners: Vec<usize> = built.indices.chunks_exact(4).map(|four| u32::from_le_bytes([four[0], four[1], four[2], four[3]]) as usize).collect();
    let triangles: Vec<[V3; 3]> = corners.chunks_exact(3).map(|three| [there[three[0]], there[three[1]], there[three[2]]]).collect();
    let (mut area, mut volume) = (0.0, 0.0);
    for [a, b, c] in &triangles {
        let normal = cross(minus(*b, *a), minus(*c, *a));
        area += dot(normal, normal).sqrt() / 2.0;
        volume += dot(*a, normal) / 6.0;
    }
    let off = points(shown, 2).into_iter().map(|point| triangles.iter().map(|three| from_triangle(point, *three)).fold(f64::INFINITY, f64::min));
    (off.fold(0.0, f64::max), SAME.0 + 0.04 * 2.0 * volume.abs() / area)
}

#[derive(Default)]
struct Came {
    places: usize,
    parts: usize,
    cords: usize,
    cord_off: f64,
    /// The first time that a hand moves them, and every time after that.
    skinned: Duration,
    drawn: Duration,
    /// Parts and cords of the same model beside it.
    beside: usize,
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
    let found = work(&host, None).and_then(|own| {
        let Some(mut own) = own else { return Ok(None) };
        // The same model once more beside it, turned over, with joints of its own.
        let item = host.new_item();
        let rows = vec![0.0, 0.0, 1.0, 900.0, 1.0, 0.0, 0.0, -400.0, 0.0, 1.0, 0.0, 70.0];
        let traits = [SceneTrait::There { is: true }, SceneTrait::Model { path: Some(start.to_owned()) }, SceneTrait::Place { rows: Some(rows) }];
        let items = traits.map(|change| SceneItemChange { item: item.clone(), change }).into();
        host.change(host.page().view, SceneChange { items, ..set(Vec::new(), None) })?;
        let other = work(&host, Some(&item))?.ok_or("the same model has no joints when it is beside another")?;
        if other.parts == 0 {
            own.wrong.push("nothing was looked at beside it".into());
        }
        own.beside = other.parts + other.cords;
        own.worst = own.worst.max(other.worst);
        own.cord_off = own.cord_off.max(other.cord_off);
        own.wrong.extend(other.wrong.into_iter().map(|wrong| format!("beside it: {wrong}")));
        Ok(Some(own))
    });
    std::fs::remove_dir_all(&scratch).ok();
    found
}

fn work(host: &SceneHost, beside: Option<&str>) -> Result<Option<Came>, Failure> {
    if beside.is_none() {
        host.open_surface(0);
    }
    let (first, poses) = built(host, beside)?;
    let Some(poses) = poses else { return Ok(None) };
    let mut came = Came { whole: poses.only_moves(), ..Came::default() };
    let mut sliders: Vec<(String, f64, f64)> = Vec::new();
    for handle in &first.handles {
        if !sliders.iter().any(|(name, ..)| *name == handle.control) {
            sliders.push((handle.control.clone(), handle.min, handle.max));
        }
    }
    let value = |(name, least, most): &(String, f64, f64), part: f64| JointValue { control: name.clone(), position: least + (most - least) * part };
    let mut tried: Vec<Vec<JointValue>> = sliders[..if beside.is_none() { sliders.len() } else { 0 }].iter().flat_map(|slider| [0.04, 0.5, 0.97].map(|part| vec![value(slider, part)])).collect();
    tried.extend([0.3, 0.64].map(|part| sliders.iter().map(|slider| value(slider, part)).collect()));
    // Each thing has names of its own.
    let parts: Vec<_> = first.instances.iter().map(|part| part.name.clone().filter(|_| part.beside.as_deref() == beside)).collect();
    let bodies = poses.bodies(parts.clone());
    let cords = poses.cords(parts);
    let size = first.bounds.as_ref().map_or(0.0, |bounds| bounds.min.iter().zip(&bounds.max).map(|(low, high)| high - low).fold(0.0, f64::max));
    let same = SAME.0.max(SAME.1 * size);
    let view = host.page().view;
    for values in tried {
        let begun = Instant::now();
        let moves = poses.moves(values.clone());
        came.slowest = came.slowest.max(begun.elapsed());
        let begun = Instant::now();
        let shapes = poses.shapes(values.clone());
        came.skinned = came.skinned.max(begun.elapsed());
        let begun = Instant::now();
        poses.shapes(values.clone());
        came.drawn = came.drawn.max(begun.elapsed());
        host.change(view.clone(), change(&values, beside))?;
        let (now, there) = built(host, beside)?;
        came.places += 1;
        let said = || values.iter().map(|value| format!("{} {}", value.control, value.position)).collect::<Vec<_>>().join(", ");
        for (index, (was, is)) in first.instances.iter().zip(&now.instances).enumerate() {
            if was.name != is.name {
                return Err("the build has other parts".into());
            }
            if was.mesh_key != is.mesh_key {
                let shown = shapes.iter().find(|shape| cords[shape.cord as usize] == Some(index as u32));
                let (Some(shown), Some(mesh)) = (shown, host.take_mesh(is.mesh_key)) else {
                    came.wrong.push(format!("{:?} has another shape with {}, and a hand does not see it", is.name, said()));
                    continue;
                };
                let (off, least) = unlike(&shown.vertices, &mesh);
                came.cords += 1;
                came.cord_off = came.cord_off.max(off);
                if off > least {
                    came.wrong.push(format!("{} is drawn {off:.3} mm from its shape with {}", is.name.as_deref().unwrap_or("a cord"), said()));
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
        for handle in now.handles.iter().filter(|_| beside.is_none()) {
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
        host.change(view.clone(), set(values.iter().map(|value| SceneValue { name: value.control.clone(), literal: None }).collect(), beside))?;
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
                let is_slow = came.slowest > SLOWEST || came.drawn > SLOWEST_CORDS;
                failed += usize::from(!came.wrong.is_empty() || is_slow);
                let told = if came.whole { "waits for no build" } else { "tells of a circuit after a build" };
                println!("{name}: {} places, {} parts and {} beside it held against a build, moved by up to {:.1} mm, {:.4} mm off at the worst, {:?} at the slowest, {told}", came.places, came.parts, came.beside, came.went, came.worst, came.slowest);
                if came.cords > 0 {
                    println!("  {} shapes of cords, {:.3} mm off at the worst, {:?} at the slowest and {:?} at first", came.cords, came.cord_off, came.drawn, came.skinned);
                }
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
