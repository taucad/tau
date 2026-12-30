//! Tries models as the app does: draws them, lets them go and says where everything ends.
//!
//! `cargo run --release --features physics --example trial -- <folder> <entry> [<name>=<value>...] [pull=<part>:<x>,<y>,<z>]
//! [runs=<count>]`
//!
//! `twice=<x>,<y>,<z>` sets a second one down that far from the first, in millimetres.
//! `pull` moves a finger that far, in millimetres, over the first second and lets go after the second.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Instant;

use rev_zero_core::{Engine, ParameterOverride, ProjectFile, TrialRun, TrialThing};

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
    let mut twice = None;
    for (name, value) in set.iter().filter_map(|word| word.split_once('=')) {
        match name {
            "pull" => pull = value.split_once(':'),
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
    let mut build = engine.build(source, values.clone(), Vec::new())?;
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
        things.insert(0, TrialThing { item: "2".into(), name: "The other".into(), place, ..thing });
    }
    for run in 0..runs {
        let began = Instant::now();
        let trial = TrialRun::new(files.clone(), things.clone(), build.instances.clone())?;
        let ready = began.elapsed();
        let (mut worst, mut spent, mut frames, mut hardest) = (0f64, 0f64, 0u32, 0f64);
        let part = pull.map(|(name, by)| -> Result<_, Error> {
            let part = build.instances.iter().position(|one| one.name.as_deref().is_some_and(|own| own.contains(name)));
            let by = by.split(',').map(str::parse).collect::<Result<Vec<f64>, _>>()?;
            Ok((part.ok_or("no such part")?, by))
        });
        let part = part.transpose()?;
        let last = loop {
            let time = f64::from(frames) / 60.0;
            if let Some((part, by)) = &part {
                if time < 2.0 {
                    let at = &build.instances[*part].transform[12..15];
                    let to = at.iter().zip(by).map(|(at, by)| f64::from(*at) + by * time.min(1.0)).collect();
                    trial.hold(*part as u32, vec![0.0; 3], to);
                } else {
                    trial.let_go();
                }
            }
            let began = Instant::now();
            let moment = trial.next()?;
            let took = began.elapsed().as_secs_f64() * 1e3;
            (worst, spent, frames) = (worst.max(took), spent + took, frames + 1);
            hardest = hardest.max(moment.force.unwrap_or(0.0));
            if std::env::var_os("WATCH").is_some() && frames % 60 == 0 {
                println!("  {time:.0} s: {:?}", floats(&moment.places).chunks_exact(16).map(|place| place[12..15].to_vec()).collect::<Vec<_>>());
            }
            if moment.is_still || frames == 1200 {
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
        let kept = trial.kept(last.places);
        kept.changes.iter().for_each(|change| println!("  keep {} {:?}", change.item, change.change));
        println!("  could not be kept: {:?}", kept.broken);
    }
    Ok(())
}
