//! Builds a folder twice and says which parts would move on the way from the first build to the second, and how far.
//!
//! `cargo run --release --example glide -- <folder> [entry] <name>=<before>:<after>...`

use std::collections::HashMap;
use std::path::Path;

use rev_zero_core::{Build, Engine, ParameterOverride, PartMark, PartMesh, ProjectFile, pair_parts, trace_passage};

type Error = Box<dyn std::error::Error>;

fn read(root: &Path, folder: &Path, out: &mut Vec<ProjectFile>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, out)?;
        } else {
            let name = path.strip_prefix(root)?.to_string_lossy().replace('\\', "/");
            out.push(ProjectFile { path: name, bytes: Some(std::fs::read(&path)?) });
        }
    }
    Ok(())
}

fn points(mesh: &PartMesh) -> Vec<[f32; 3]> {
    let floats: Vec<f32> = mesh.vertices.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    floats.chunks_exact(6).map(|v| [v[0], v[1], v[2]]).collect()
}

/// How far the points of a part are from their places when the glide starts, for those that move at all.
fn moved(new: &PartMesh, old: &PartMesh) -> Option<Vec<([f32; 3], f32)>> {
    let passage = trace_passage(new.clone(), old.clone(), u32::MAX)?;
    let before = points(old);
    let at = |c: &[u8]| [c[0], c[1], c[2], c[3]];
    let far = points(new).into_iter().zip(passage.origins.chunks_exact(24)).filter_map(|(end, origin)| {
        let mut start = [0.0f32; 3];
        for corner in 0..3 {
            let from = before[u32::from_le_bytes(at(&origin[corner * 4..])) as usize];
            let share = f32::from_le_bytes(at(&origin[12 + corner * 4..]));
            (0..3).for_each(|axis| start[axis] += from[axis] * share);
        }
        let far = (0..3).map(|axis| (start[axis] - end[axis]).powi(2)).sum::<f32>().sqrt();
        (far > 1e-3).then_some((end, far))
    });
    Some(far.collect())
}

/// The parts as the app describes them (App/Viewer/Motion.swift).
fn marks(build: &Build, size: f64, meshes: &HashMap<u64, PartMesh>, spots: &mut Vec<Vec<f32>>, kinds: &mut Vec<Kind>) -> Vec<PartMark> {
    fn number<T: PartialEq>(all: &mut Vec<T>, one: T) -> u64 {
        all.iter().position(|a| *a == one).unwrap_or_else(|| {
            all.push(one);
            all.len() - 1
        }) as u64
    }
    build.instances.iter().enumerate().map(|(place, part)| {
        let m = &part.transform;
        let (mut low, mut high) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
        for p in points(&meshes[&part.mesh_key]) {
            for axis in 0..3 {
                let at = m[axis] * p[0] + m[4 + axis] * p[1] + m[8 + axis] * p[2] + m[12 + axis];
                (low[axis], high[axis]) = (low[axis].min(at), high[axis].max(at));
            }
        }
        let share = |c: f32| (f64::from(c) / size * 1_000.0).round() as i32;
        let ([low_x, low_y, low_z], [high_x, high_y, high_z]) = (low.map(share), high.map(share));
        PartMark {
            mesh: part.mesh_key,
            spot: number(spots, m.clone()),
            kind: number(kinds, (part.name.clone(), part.source_start, part.source_end)),
            place: place as u32,
            low_x, low_y, low_z, high_x, high_y, high_z,
        }
    }).collect()
}

type Kind = (Option<String>, Option<u32>, Option<u32>);

fn main() -> Result<(), Error> {
    let (set, plain): (Vec<String>, Vec<String>) = std::env::args().skip(1).partition(|a| a.contains('='));
    let folder = Path::new(plain.first().ok_or("name a folder")?);
    let entry = plain.get(1).map_or("main.scad", String::as_str);
    let mut files = Vec::new();
    read(folder, folder, &mut files)?;
    let text = String::from_utf8(std::fs::read(folder.join(entry))?)?;
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry.to_owned());
    engine.set_files(files);
    let mut meshes = HashMap::new();
    let mut build = |after: bool| -> Result<Build, Error> {
        let values = set.iter().filter_map(|a| a.split_once('=')).filter_map(|(name, both)| {
            let (first, second) = both.split_once(':')?;
            Some(ParameterOverride { name: name.to_owned(), literal: if after { second } else { first }.to_owned() })
        });
        let build = engine.build(text.clone(), values.collect(), meshes.keys().copied().collect())?;
        for instance in &build.instances {
            if let Some(mesh) = engine.take_mesh(instance.mesh_key) {
                meshes.insert(instance.mesh_key, mesh);
            }
        }
        Ok(build)
    };
    let (old, new) = (build(false)?, build(true)?);
    let bounds = new.bounds.as_ref().ok_or("nothing was built")?;
    let size = bounds.max.iter().zip(&bounds.min).map(|(high, low)| (high - low).powi(2)).sum::<f64>().sqrt();
    let (mut spots, mut kinds) = (Vec::new(), Vec::new());
    let mut marks = |build| marks(build, size, &meshes, &mut spots, &mut kinds);
    let partners = pair_parts(marks(&new), marks(&old), new.instances.len() == old.instances.len());
    for (index, (part, partner)) in new.instances.iter().zip(&partners).enumerate() {
        let name = part.name.as_deref().unwrap_or("part");
        let Some(was) = partner.map(|p| &old.instances[p as usize]) else {
            println!("{index} {name}: appears");
            continue;
        };
        if part.mesh_key == was.mesh_key && part.transform == was.transform {
            continue;
        }
        let placed = if part.transform == was.transform { "" } else { ", and is carried to another place" };
        if part.mesh_key == was.mesh_key {
            println!("{index} {name}: same shape{placed}");
            continue;
        }
        let started = std::time::Instant::now();
        match moved(&meshes[&part.mesh_key], &meshes[&was.mesh_key]) {
            None => println!("{index} {name}: dissolves{placed}"),
            Some(far) => {
                let most = far.iter().map(|f| f.1).fold(0.0, f32::max);
                let grow = |to: fn(f32, f32) -> f32, from: f32| far.iter().fold([from; 3], |b, f| [0, 1, 2].map(|i| to(b[i], f.0[i])));
                let (low, high) = (grow(f32::min, f32::INFINITY), grow(f32::max, f32::NEG_INFINITY));
                println!("{index} {name}: {} points move by up to {most:.2} within {low:.1?} to {high:.1?}, {:.1?}{placed}", far.len(), started.elapsed());
            }
        }
    }
    for index in (0..old.instances.len()).filter(|i| !partners.contains(&Some(*i as u32))) {
        println!("{index} {}: goes", old.instances[index].name.as_deref().unwrap_or("part"));
    }
    Ok(())
}
