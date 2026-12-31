//! What each part of a model weighs: its volume times the density of what it is made of.
//!
//! It is worked out when somebody asks and never as part of a build, because the pieces of a part have to be united first.
//! Where two of them overlap, there is material once.
//!
//! How a project's parts are made decides how much of it that is: a print is mostly air, and a milled part leaves most of
//! its block on the floor.

use std::collections::HashMap;
use std::collections::hash_map::Entry;

use openrscad_geom::{Kernel as _, Mesh};

use crate::circuit;
use crate::engine::EngineError;
use crate::inspect::{self, CONTACT, MAXIMUM_TRIANGLES, Surface};
use crate::kernel::{Part, Plan, ShapeKey, Stop};
use crate::materials::{self, MadeOf};
use crate::matrix::Matrix;
use crate::memo::{Memo, Steps};
use crate::parts::DisplayMode;
use crate::protocol::{
    Design, MaterialNeeded, PartWeight, Sides, WeightSum, material_needed, micrograms, usual_filling, weighed,
};
use crate::store::Store;
use crate::usd::Placed;

/// One part, by the name its [`Instance`](crate::Instance)s have.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct WeighedPart {
    /// `None` for a model without named parts, which is one thing.
    pub name: Option<String>,
    /// What it is made of, as a person reads it.
    pub material: Option<String>,
    /// Whether nobody said so, and it is what things in this project are usually made of.
    pub is_guessed: bool,
    /// As it is once made. A print is not full.
    pub weight: PartWeight,
    /// What has to be there to make it: with its supports, or the block it is cut from.
    pub taken: PartWeight,
    /// Whether it is printed in layers, so that its weight rests on [`usual_filling`].
    pub is_printed: bool,
    /// Why nobody can say what it weighs.
    pub gap: Option<WeightGap>,
}

#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum WeightGap {
    /// Nobody said what it is made of.
    NoMaterial,
    /// Its surface does not close, so it has no inside.
    NotClosed,
    /// Its pieces overlap and are too detailed to unite on a phone.
    TooDetailed,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Weighing {
    /// In the order the model has them.
    pub parts: Vec<WeighedPart>,
    pub whole: WeightSum,
    pub taken: WeightSum,
}

pub(crate) fn weigh(plan: &Plan, store: Option<&Store>, design: Design, stop: &Stop) -> Result<Weighing, EngineError> {
    if let Some(problem) = plan.errors.first() {
        return Err(EngineError::Geometry { reason: problem.clone() });
    }
    // The pieces of a part need not stand next to each other.
    let mut places: HashMap<Option<&str>, usize> = HashMap::new();
    let mut groups: Vec<Vec<&Part>> = Vec::new();
    for part in plan.parts.iter().filter(|part| part.mode != DisplayMode::Background) {
        match places.entry(part.name.as_deref()) {
            Entry::Occupied(place) => groups[*place.get()].push(part),
            Entry::Vacant(place) => {
                place.insert(groups.len());
                groups.push(vec![part]);
            }
        }
    }
    let memo = Memo::default();
    let steps = memo.until(stop);
    let mut shapes = Placed::from(store);
    // Copies of a part are the same shape in another place. A move keeps its measures.
    let mut known: HashMap<(ShapeKey, [u64; 4]), Result<Solid, WeightGap>> = HashMap::new();
    let mut parts = Vec::with_capacity(groups.len());
    for group in groups {
        stop.check()?;
        let first = group.first().and_then(|part| part.made_of.as_ref());
        // One name for pieces of two materials would be wrong for one of them.
        let made_of = first.filter(|made_of| group.iter().all(|part| part.made_of.as_ref() == Some(made_of)));
        let name = group.first().and_then(|part| part.name.as_deref()).map(str::to_owned);
        let is_open = group.iter().all(|part| part.made_of.is_none());
        let usual = if is_open { usual(design, name.as_deref()) } else { None };
        let is_guessed = usual.is_some();
        // Without a material there is nothing to work out, and uniting pieces can take seconds.
        let Some(made_of) = made_of.or(usual.as_ref()) else {
            let (weight, taken) = (PartWeight::Unknown, PartWeight::Unknown);
            let gap = Some(WeightGap::NoMaterial);
            parts.push(WeighedPart { name, material: None, is_guessed, weight, taken, is_printed: false, gap });
            continue;
        };
        let alone = match group.as_slice() {
            [only] => Some((only.recipe.key(), scales(&only.transform))),
            _ => None,
        };
        let solid = match alone.and_then(|key| known.get(&key)) {
            Some(solid) => *solid,
            None => {
                let mut meshes = Vec::with_capacity(group.len());
                for part in &group {
                    let (mesh, errors) = shapes.part(part, stop)?;
                    if let Some(problem) = errors.first() {
                        return Err(EngineError::Geometry { reason: problem.clone() });
                    }
                    if !mesh.is_empty() {
                        meshes.push(mesh);
                    }
                }
                let axes = group.first().map_or([[0.0; 3]; 3], |part| axes(&part.transform));
                let solid = solid(meshes, &axes, &steps);
                stop.check()?;
                if let Some(key) = alone {
                    known.insert(key, solid);
                }
                solid
            }
        };
        // A part that a cut removed altogether, or a flat one, is not there to be weighed.
        if solid.is_ok_and(|solid| solid.volume == 0.0) {
            continue;
        }
        let row = made_of.id.and_then(materials::material);
        // What the project alone knows is taken to be what the project is made of.
        let is_made = row.map_or(design != Design::Realistic, |row| materials::is_made_by(design, row));
        let is_made = is_made && !name.as_deref().is_some_and(inspect::is_standard);
        let cut = if is_made && design == Design::SheetMetal { sheets(&group, stop)? } else { Vec::new() };
        let needed = solid.ok().filter(|_| is_made).and_then(|solid| needed(design, &solid, &cut));
        let is_printed = design == Design::Printing && needed.is_some();
        let full = solid.ok().and_then(|solid| micrograms(solid.volume, made_of.density));
        let (weight, taken) = full.map_or((PartWeight::Unknown, PartWeight::Unknown), |full| {
            let of = |volume: u64| micrograms(volume as f64, made_of.density);
            let in_part = needed.filter(|_| is_printed).and_then(|needed| of(needed.in_part));
            // Rounded to whole cubic millimetres, so only where it says something of its own.
            let bought = needed.filter(|needed| needed.bought > needed.in_part).and_then(|needed| of(needed.bought));
            let (in_part, taken) = weighed(full, in_part, bought);
            let sure = |micrograms, is_sure| match is_sure && !is_guessed {
                true => PartWeight::Stated { micrograms },
                false => PartWeight::Assumed { micrograms },
            };
            (sure(in_part, !is_printed), sure(taken, !is_printed && bought.is_none()))
        });
        parts.push(WeighedPart {
            name,
            material: made_of.name.as_deref().map(str::to_owned),
            is_guessed,
            weight,
            taken,
            is_printed,
            gap: solid.err(),
        });
    }
    let whole = parts.iter().fold(WeightSum::default(), |sum, part| sum.with(part.weight));
    let taken = parts.iter().fold(WeightSum::default(), |sum, part| sum.with(part.taken));
    Ok(Weighing { parts, whole, taken })
}

/// What a part is taken to be made of when nobody said. A screw is not printed because its project is, and the body of an
/// electronic component is many things.
fn usual(design: Design, name: Option<&str>) -> Option<MadeOf> {
    let is_bought = name.is_some_and(|name| inspect::is_standard(name) || name.starts_with(circuit::ROOT));
    materials::usual(design).filter(|_| !is_bought).map(MadeOf::from)
}

/// What a part measures, in millimetres.
#[derive(Clone, Copy)]
struct Solid {
    /// 0 when there is nothing solid.
    volume: f64,
    area: f64,
    /// The box around it, along its own axes. A copy that lies askew is not cut from a larger block.
    sides: [f64; 3],
}

/// The sheets that a part is cut from, as large as the part is placed: several where a whole model is one part of another,
/// and none for what cannot be laid flat.
fn sheets(group: &[&Part], stop: &Stop) -> Result<Vec<[f64; 3]>, EngineError> {
    let mut sheets = Vec::new();
    for part in group {
        let sides = part.recipe.sheet(stop);
        stop.check()?;
        // What a part weighs is known without its pattern, so one that fails does not take that away.
        if let Ok(Some(sides)) = sides {
            let scale = part.transform.determinant().abs().cbrt();
            sheets.push(sides.map(|side| side * scale));
        }
    }
    Ok(sheets)
}

/// `None` for what is too small or too large to be counted in whole cubic millimetres.
fn needed(design: Design, solid: &Solid, sheets: &[[f64; 3]]) -> Option<MaterialNeeded> {
    let whole = |value: f64| (value >= 1.0 && value < f64::from(u32::MAX)).then(|| value.round() as u32);
    let (volume, area) = (whole(solid.volume)?, whole(solid.area)?);
    let from = |sides: [f64; 3]| {
        let [x, y, z] = sides.map(|side| whole(side * 100.0));
        Some(material_needed(design, volume, area, Sides { x: x?, y: y?, z: z? }, usual_filling()))
    };
    if design != Design::SheetMetal {
        return from(solid.sides);
    }
    // A volume of nothing, because each sheet would else count as no less than the whole part.
    let cut = |sides: &[f64; 3]| {
        let [x, y, z] = sides.map(|side| whole(side * 100.0));
        Some(material_needed(design, 0, 0, Sides { x: x?, y: y?, z: z? }, usual_filling()).bought)
    };
    let (in_part, cut) = (u64::from(volume), sheets.iter().filter_map(cut).sum::<u64>());
    Some(MaterialNeeded { in_part, bought: cut.max(in_part) })
}

/// Where the three axes of a part point, each one long.
fn axes(at: &Matrix) -> [[f64; 3]; 3] {
    std::array::from_fn(|axis| {
        let along: [f64; 3] = std::array::from_fn(|row| at.0[row][axis]);
        let length = along.iter().map(|x| x * x).sum::<f64>().sqrt();
        if length > 0.0 { along.map(|x| x / length) } else { [0.0; 3] }
    })
}

/// How much a transform stretches each axis, and its determinant: alike for all copies that were only moved. Turning one
/// leaves differences in the last digits, which must not count.
fn scales(at: &Matrix) -> [u64; 4] {
    let rounded = |value: f64| ((value * 1e9).round() / 1e9).to_bits();
    let long = |axis: usize| (0..3).map(|row| at.0[row][axis].powi(2)).sum::<f64>().sqrt();
    [rounded(long(0)), rounded(long(1)), rounded(long(2)), rounded(at.determinant())]
}

fn solid(meshes: Vec<Mesh>, axes: &[[f64; 3]; 3], steps: &Steps<'_>) -> Result<Solid, WeightGap> {
    let sides = axes.map(|axis| {
        let along = |p: &[f64; 3]| p.iter().zip(axis).map(|(x, a)| x * a).sum::<f64>();
        let all = || meshes.iter().flat_map(|mesh| &mesh.verts).map(along);
        (all().fold(f64::NEG_INFINITY, f64::max) - all().fold(f64::INFINITY, f64::min)).max(0.0)
    });
    let mut whole = Solid { volume: 0.0, area: 0.0, sides };
    for mesh in &meshes {
        let (volume, area) = closed(mesh)?;
        whole.volume += volume;
        whole.area += area;
    }
    if !overlap(&meshes) {
        return Ok(whole);
    }
    if meshes.iter().map(|mesh| mesh.tris.len()).sum::<usize>() > MAXIMUM_TRIANGLES {
        return Err(WeightGap::TooDetailed);
    }
    let (volume, area) = steps.union(meshes).map_or(Err(WeightGap::NotClosed), |united| closed(&united))?;
    Ok(Solid { volume, area, sides })
}

/// The volume inside a surface that closes, and its area.
fn closed(mesh: &Mesh) -> Result<(f64, f64), WeightGap> {
    let Mesh { verts, tris } = mesh.welded(CONTACT);
    let area = tris.iter().map(|corners| area(corners.map(|corner| verts[corner as usize]))).sum();
    let surface = Surface { verts, tris };
    if inspect::open_edges(&surface).is_some() {
        return Err(WeightGap::NotClosed);
    }
    let volume = mesh.signed_volume();
    // Inside out: what it encloses is outside.
    if volume < 0.0 { Err(WeightGap::NotClosed) } else { Ok((volume, area)) }
}

fn area([a, b, c]: [[f64; 3]; 3]) -> f64 {
    let (u, v): ([f64; 3], [f64; 3]) = (std::array::from_fn(|i| b[i] - a[i]), std::array::from_fn(|i| c[i] - a[i]));
    let across = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    across.iter().map(|x| x * x).sum::<f64>().sqrt() / 2.0
}

/// Whether the boxes of any two of them share some space.
fn overlap(meshes: &[Mesh]) -> bool {
    share(meshes.iter().filter_map(Mesh::bbox).collect())
}

/// Whether any two of these boxes share some space.
pub(crate) fn share(mut boxes: Vec<([f64; 3], [f64; 3])>) -> bool {
    boxes.sort_by(|(a, _), (b, _)| a[0].total_cmp(&b[0]));
    boxes.iter().enumerate().any(|(index, (low, high))| {
        boxes[index + 1..]
            .iter()
            .take_while(|(from, _)| from[0] < high[0])
            .any(|(from, to)| (1..3).all(|axis| low[axis] < to[axis] && from[axis] < high[axis]))
    })
}
