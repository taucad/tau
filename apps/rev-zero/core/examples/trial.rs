//! Tries models as the app does: draws them, lets them go and says where everything ends.
//!
//! `cargo run --release --features physics --example trial -- <folder> <entry> [<name>=<value>...] [pull=<part>:<x>,<y>,<z>]
//! [at=<x>,<y>,<z>] [runs=<count>]`
//!
//! `twice=<x>,<y>,<z>` sets a second one down that far from the first, in millimetres.
//! `press=<part>:<newtons>:<side>` pulls evenly for two seconds, as somebody asks for it in words, and prints the answer.
//! `pull` moves a finger that far, in millimetres, over the first second and lets go after the second. It also says how far
//! the joint can go that the part hangs on, and where that is by then.
//! `at=<x>,<y>,<z>` is where it holds the part, in the part's own millimetres.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Instant;

use rev_zero_core::{AttemptSide, Engine, ParameterOverride, ProjectFile, SceneTrait, SceneValue, TrialRun, TrialThing};

type Error = Box<dyn std::error::Error>;

fn read(root: &Path, folder: &Path, out: &mut BTreeMap<String, Vec<u8>>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, out)?;
        } else {
            out.insert(path.strip_prefix(root)?.to_string_lossy().replace('\\', "/"), std::fs::read(&path)?);
        }
    }
    Ok(())
}

/// Megabytes this program has in memory.
fn memory() -> f64 {
    let pages = std::fs::read_to_string("/proc/self/statm").ok();
    let pages = pages.and_then(|text| text.split_whitespace().nth(1)?.parse::<f64>().ok());
    pages.unwrap_or(0.0) * 4096.0 / 1e6
}

fn floats(places: &[u8]) -> Vec<f32> {
    places.chunks_exact(4).map(|four| f32::from_le_bytes([four[0], four[1], four[2], four[3]])).collect()
}

fn main() -> Result<(), Error> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [folder, entry, set @ ..] = &arguments[..] else { return Err("name a folder and the file to start with".into()) };
    let (mut values, mut pull, mut runs) = (Vec::new(), None, 1);
    let (mut twice, mut press, mut grip) = (None, None, vec![0f64; 3]);
    for (name, value) in set.iter().filter_map(|word| word.split_once('=')) {
        match name {
            "pull" => pull = value.split_once(':'),
            "at" => grip = value.split(',').map(str::parse).collect::<Result<_, _>>()?,
            "press" => {
                let [name, newtons, side] = value.split(':').collect::<Vec<_>>()[..] else { return Err("press=<part>:<newtons>:<side>".into()) };
                let side = match side {
                    "left" => AttemptSide::Left,
                    "right" => AttemptSide::Right,
                    "front" => AttemptSide::Front,
                    "behind" => AttemptSide::Behind,
                    "down" => AttemptSide::Down,
                    _ => AttemptSide::Up,
                };
                press = Some((name, newtons.parse::<f64>()?, side));
            }
            "twice" => twice = Some(value.split(',').map(str::parse).collect::<Result<Vec<f64>, _>>()?),
            "runs" => runs = value.parse()?,
            _ => values.push(ParameterOverride { name: name.to_owned(), literal: value.to_owned() }),
        }
    }
    let mut files = BTreeMap::new();
    read(Path::new(folder), Path::new(folder), &mut files)?;
    let source = String::from_utf8(files.get(entry).ok_or("no such file")?.clone())?;
    let files: Vec<_> = files.into_iter().map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes) }).collect();
    let engine = Engine::new(1 << 28, None);
    engine.set_entry(entry.clone());
    engine.set_files(files.clone());
    let mut build = engine.build(source.clone(), values.clone(), Vec::new())?;
    let mut meshes: BTreeMap<_, _> = build.instances.iter().filter_map(|one| Some((one.mesh_key, engine.take_mesh(one.mesh_key)?))).collect();
    let thing = TrialThing { item: "1".into(), name: "It".into(), model: entry.clone(), values, place: None };
    let mut things = vec![thing.clone()];
    if let Some([x, y, z]) = twice.as_deref() {
        let mut others = build.instances.clone();
        for other in &mut others {
            [x, y, z].into_iter().zip(&mut other.transform[12..15]).for_each(|(by, at)| *at += *by as f32);
            other.beside = Some("2".into());
        }
        build.instances.extend(others);
        // The other way round than they are drawn, which must not matter.
        let place = Some(vec![1.0, 0.0, 0.0, *x, 0.0, 1.0, 0.0, *y, 0.0, 0.0, 1.0, *z]);
        things.insert(0, TrialThing { item: "2".into(), name: "The other".into(), place, ..thing.clone() });
    }
    for run in 0..runs {
        let began = Instant::now();
        let trial = TrialRun::new(files.clone(), things.clone(), build.instances.clone())?;
        let ready = began.elapsed();
        for skin in trial.take_skins() {
            meshes.insert(build.instances[skin.part as usize].mesh_key, skin.mesh);
        }
        let (mut worst, mut spent, mut frames, mut hardest) = (0f64, 0f64, 0u32, 0f64);
        let (mut changed, mut pulled) = (0f32, 0f32);
        let mut was_at_end = false;
        let part = pull.map(|(name, by)| -> Result<_, Error> {
            let part = build.instances.iter().position(|one| one.name.as_deref().is_some_and(|own| own.contains(name)));
            let by = by.split(',').map(str::parse).collect::<Result<Vec<f64>, _>>()?;
            Ok((part.ok_or("no such part")?, by))
        });
        let part = part.transpose()?;
        let last = loop {
            let time = f64::from(frames) / 60.0;
            if let Some((part, by)) = &part {
                if frames == 0 || frames == 119 {
                    let said = |way: rev_zero_core::Handle| format!("{} is {:.2} of {:.2} to {:.2}, about {:.2?} along {:.3?}", way.control, way.position, way.min, way.max, way.pivot, way.axis);
                    println!("  after {time:.2} s: {}", trial.look(Some(*part as u32)).map_or("no way of its own".into(), |way| said(way.handle)));
                }
                if time < 2.0 {
                    let place = &build.instances[*part].transform;
                    let at = (0..3).map(|row| (0..3).map(|i| f64::from(place[i * 4 + row]) * grip[i]).sum::<f64>() + f64::from(place[12 + row]));
                    let to = at.zip(by).map(|(at, by)| at + by * time.min(1.0)).collect();
                    trial.hold(*part as u32, grip.clone(), to);
                } else {
                    trial.let_go();
                }
            }
            if let Some((name, newtons, side)) = press {
                if frames == 0 {
                    let part = build.instances.iter().position(|one| one.name.as_deref().is_some_and(|own| own.contains(name)));
                    trial.press(part.ok_or("no such part")? as u32, vec![0.0; 3], side, newtons);
                } else if frames == 120 {
                    println!("{}", trial.pressed().unwrap_or_default());
                    trial.let_go();
                }
            }
            let began = Instant::now();
            let moment = trial.next()?;
            let took = began.elapsed().as_secs_f64() * 1e3;
            (worst, spent, frames) = (worst.max(took), spent + took, frames + 1);
            for shape in &moment.shapes {
                // The indices on the graphics card are those of the mesh that was drawn.
                let instance = &build.instances[shape.part as usize];
                let mesh = &meshes[&instance.mesh_key];
                if (mesh.vertices.len(), mesh.edges.len()) != (shape.vertices.len(), shape.edges.len()) {
                    return Err("a bent part has other vertices than the drawing".into());
                }
                if part.as_ref().is_some_and(|(part, _)| *part == shape.part as usize) {
                    let apart = floats(&mesh.vertices).into_iter().zip(floats(&shape.vertices)).map(|(a, b)| (a - b).abs());
                    pulled = apart.fold(pulled, f32::max);
                }
                if frames == 1 {
                    let apart = floats(&mesh.vertices).into_iter().zip(floats(&shape.vertices)).map(|(a, b)| (a - b).abs());
                    changed = apart.fold(changed, f32::max);
                }
            }
            hardest = hardest.max(moment.force.unwrap_or(0.0));
            if moment.is_at_end && !was_at_end {
                println!("  at an end after {time:.2} s, with {:.1} of {:.1} N", moment.force.unwrap_or(0.0), moment.most.unwrap_or(0.0));
            }
            was_at_end = moment.is_at_end;
            if std::env::var_os("WATCH").is_some() && frames % 60 == 0 {
                println!("  {time:.0} s: {:?}", floats(&moment.places).chunks_exact(16).map(|place| place[12..15].to_vec()).collect::<Vec<_>>());
            }
            if moment.is_still || frames == 1200 {
                if pulled > 0.0 {
                    println!("the pulled part was bent by {pulled:.1} mm at most");
                }
                println!("run {run}: read in {ready:.2?}, still: {} after {time:.2} s, {:.2} ms a frame, {worst:.2} at worst, finger {hardest:.1} N, {:.1} MB", moment.is_still, spent / f64::from(frames), memory());
                break moment;
            }
        };
        if run > 0 {
            continue;
        }
        for ((instance, place), loose) in build.instances.iter().zip(floats(&last.places).chunks_exact(16)).zip(trial.loose()) {
            let way: Vec<_> = place[12..15].iter().zip(&instance.transform[12..15]).map(|(now, then)| now - then).collect();
            println!("  {} loose: {loose}, moved {:.2} {:.2} {:.2}", instance.name.as_deref().unwrap_or("the part"), way[0], way[1], way[2]);
        }
        println!("  {} parts are bent, and by {changed:.4} at most in the first frame", last.shapes.len());
        for shape in &last.shapes {
            let instance = &build.instances[shape.part as usize];
            let ends = |bytes: &[u8]| -> Vec<(f32, f32)> {
                let all = floats(bytes);
                (0..3).map(|axis| all.iter().skip(axis).step_by(6).fold((f32::INFINITY, f32::NEG_INFINITY), |(low, high), at| (low.min(*at), high.max(*at)))).collect()
            };
            println!("  {} reaches {:.1?} and did {:.1?}", instance.name.as_deref().unwrap_or("the part"), ends(&shape.vertices), ends(&meshes[&instance.mesh_key].vertices));
        }
        let kept = trial.kept(last.places.clone());
        kept.changes.iter().for_each(|change| println!("  keep {} {:?}", change.item, change.change));
        println!("  could not be kept: {:?}, bent {:?}", kept.broken, kept.bent);
        if kept.bent.is_empty() && !last.shapes.is_empty() && twice.is_none() {
            // With the joints as they were kept, the files have to draw the same cords.
            let mut values = thing.values.clone();
            for change in &kept.changes {
                if let SceneTrait::Value { value: SceneValue { name, literal: Some(literal) } } = &change.change {
                    values.retain(|value| value.name != *name);
                    values.push(ParameterOverride { name: name.clone(), literal: literal.clone() });
                }
            }
            let redrawn = engine.build(source.clone(), values, Vec::new())?;
            let mut most = (0f32, "");
            for shape in &last.shapes {
                let instance = &redrawn.instances[shape.part as usize];
                let Some(mesh) = engine.take_mesh(instance.mesh_key) else { continue };
                // A sharper bend can split a corner in two, so they are not always in the same order.
                let again = floats(&mesh.vertices);
                for point in floats(&shape.vertices).chunks_exact(6) {
                    let way = |other: &[f32]| other[..3].iter().zip(point).map(|(a, b)| (a - b).powi(2)).sum::<f32>().sqrt();
                    let apart = again.chunks_exact(6).map(way).fold(f32::INFINITY, f32::min);
                    if apart > most.0 {
                        most = (apart, instance.name.as_deref().unwrap_or(""));
                    }
                }
            }
            println!("  drawn from the files again, the bent parts differ by {:.3} mm at most, {}", most.0, most.1);
        }
    }
    Ok(())
}
