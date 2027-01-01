//! What each part of a model weighs: its volume times the density of what it is made of.
//!
//! It is worked out when somebody asks and never as part of a build, because the pieces of a part have to be united first.
//! Where two of them overlap, there is material once.
//!
//! A thing whose file gives its mass weighs that, with all that is in it (D735). Its shape is only an envelope, so it is not
//! looked at.
//!
//! How a part is made decides how much of it that is: a print is mostly air, and a milled part leaves most of
//! its block on the floor.

use std::collections::HashMap;
use std::collections::hash_map::Entry;

use openrscad_geom::{Kernel as _, Mesh};

use crate::engine::{EngineError, GivenMass};
use crate::inspect::{self, CONTACT, MAXIMUM_TRIANGLES, Surface};
use crate::kernel::{Part, Plan, ShapeKey, Stop};
use crate::materials::{self, MadeOf};
use crate::matrix::Matrix;
use crate::memo::{Memo, Steps};
use crate::parts::DisplayMode;
use crate::protocol::{
    Design, MaterialNeeded, PartWay, PartWeight, Sides, WeightSum, design_of_way, material_needed, micrograms, usual_filling, way_of_design,
    weighed,
};
use crate::store::Store;
use crate::usd::Placed;
use crate::ways::Ways;
use crate::wood::own_box;

/// One part, or a thing of several parts whose mass is given for all of them together.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct WeighedPart {
    /// `None` for a model without named parts, which is one thing.
    pub name: Option<String>,
    /// The names of the [`Instance`](crate::Instance)s that it is the weight of. For a part it is its own name.
    pub pieces: Vec<String>,
    /// What it is made of, as a person reads it.
    pub material: Option<String>,
    /// Whether nobody said so, and it is what things in this project are usually made of.
    pub is_guessed: bool,
    /// As it is once made. A print is not full.
    pub weight: PartWeight,
    /// What has to be there to make it: with its supports, or the block it is cut from.
    pub taken: PartWeight,
    /// How it is made: as somebody said, or as the project is designed. `None` when nobody can say.
    pub way: Option<PartWay>,
    /// Whether the person or the model said so, and it is not how the project is designed.
    pub is_own_way: bool,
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

pub(crate) fn weigh(plan: &Plan, store: Option<&Store>, ways: &Ways, stop: &Stop) -> Result<Weighing, EngineError> {
    if let Some(problem) = plan.errors.first() {
        return Err(EngineError::Geometry { reason: problem.clone() });
    }
    // The pieces of a part need not stand next to each other. All that one given mass is for is one thing.
    let mut places: HashMap<Thing<'_>, usize> = HashMap::new();
    let mut groups: Vec<Vec<&Part>> = Vec::new();
    for part in plan.parts.iter().filter(|part| part.mode != DisplayMode::Background) {
        match places.entry(Thing::of(part)) {
            Entry::Occupied(place) => groups[*place.get()].push(part),
            Entry::Vacant(place) => {
                place.insert(groups.len());
                groups.push(vec![part]);
            }
        }
    }
    let memo = Memo::default();
    let mut scales = Scales::new(store, memo.until(stop));
    let mut parts = Vec::with_capacity(groups.len());
    for group in groups {
        parts.extend(scales.weigh(&group, ways, stop)?.map(|weighed| weighed.part));
    }
    let whole = parts.iter().fold(WeightSum::default(), |sum, part| sum.with(part.weight));
    let taken = parts.iter().fold(WeightSum::default(), |sum, part| sum.with(part.taken));
    Ok(Weighing { parts, whole, taken })
}

/// What weighing measured, beside the weight.
pub(crate) struct Weighed {
    pub part: WeighedPart,
    /// In kilograms to the cubic metre. Only with `bought`.
    pub density: f64,
    /// The cubic millimetres that have to be there to make it.
    pub bought: Option<u64>,
    /// Of sheet metal, the sides of each flat pattern and its thickness. One that cannot be laid flat is not among them.
    pub sheets: Vec<[f64; 3]>,
}

/// Weighs parts, and remembers the shapes of those that it had.
pub(crate) struct Scales<'a> {
    pub shapes: Placed<'a>,
    steps: Steps<'a>,
    /// Copies of a part are the same shape in another place. A move keeps its measures.
    known: HashMap<(ShapeKey, [u64; 4], bool), Result<Solid, WeightGap>>,
    boxes: HashMap<(ShapeKey, [u64; 4], bool), Option<[f64; 3]>>,
}

impl<'a> Scales<'a> {
    pub fn new(store: Option<&'a Store>, steps: Steps<'a>) -> Self {
        Self { shapes: Placed::from(store), steps, known: HashMap::new(), boxes: HashMap::new() }
    }

    /// The box around all pieces of a part in millimetres, as what it is cut from lies. What is sawn lies along its own edges,
    /// and anything else along the axes of its model. `None` when there is nothing of it.
    pub fn sides(&mut self, group: &[&Part], is_sawn: bool, stop: &Stop) -> Result<Option<[f64; 3]>, EngineError> {
        let key = match group {
            [only] => Some((only.recipe.key(), scales(&only.transform), is_sawn)),
            _ => None,
        };
        if let Some(sides) = key.and_then(|key| self.boxes.get(&key)) {
            return Ok(*sides);
        }
        let meshes = self.meshes(group, stop)?;
        let axes = group.first().map_or([[0.0; 3]; 3], |part| axes(&part.transform));
        let sides = if is_sawn { own_box(&meshes) } else { (!meshes.is_empty()).then(|| sides(&meshes, &axes)) };
        if let Some(key) = key {
            self.boxes.insert(key, sides);
        }
        Ok(sides)
    }

    fn meshes(&mut self, group: &[&Part], stop: &Stop) -> Result<Vec<Mesh>, EngineError> {
        let mut meshes = Vec::with_capacity(group.len());
        for part in group {
            let (mesh, errors) = self.shapes.part(part, stop)?;
            if let Some(problem) = errors.first() {
                return Err(EngineError::Geometry { reason: problem.clone() });
            }
            if !mesh.is_empty() {
                meshes.push(mesh);
            }
        }
        Ok(meshes)
    }

    /// Weighs all pieces of a part as one. `None` when there is nothing of it.
    pub fn weigh(&mut self, group: &[&Part], ways: &Ways, stop: &Stop) -> Result<Option<Weighed>, EngineError> {
        self.weigh_as(group, way(group, ways), ways, stop)
    }

    /// The same for a part that is got in this way.
    pub fn weigh_as(&mut self, group: &[&Part], way: Option<PartWay>, ways: &Ways, stop: &Stop) -> Result<Option<Weighed>, EngineError> {
        stop.check()?;
        let first = group.first().and_then(|part| part.made_of.as_ref());
        // One name for pieces of two materials would be wrong for one of them.
        let made_of = first.filter(|made_of| group.iter().all(|part| part.made_of.as_ref() == Some(made_of)));
        let name = group.first().and_then(|part| part.name.as_deref()).map(str::to_owned);
        let is_open = group.iter().all(|part| part.made_of.is_none());
        let design = design_of_way(way);
        let is_own_way = way.is_some() && way != way_of_design(ways.design) && !is_rule(group, ways);
        if let Some(GivenMass { by, micrograms }) = group.first().and_then(|part| part.given.as_ref()) {
            // A part of several colours has its pieces next to each other.
            let mut pieces: Vec<String> = group.iter().filter_map(|part| part.name.as_deref()).map(str::to_owned).collect();
            pieces.dedup();
            let weight = PartWeight::Given { micrograms: *micrograms };
            let part = WeighedPart {
                name: Some(by.clone()),
                pieces,
                material: made_of.and_then(|made_of| made_of.name.as_deref()).map(str::to_owned),
                is_guessed: false,
                weight,
                taken: weight,
                way,
                is_own_way,
                is_printed: false,
                gap: None,
            };
            return Ok(Some(Weighed { part, density: 0.0, bought: None, sheets: Vec::new() }));
        }
        let pieces = name.iter().cloned().collect();
        let usual = materials::usual(design).filter(|_| is_open).map(MadeOf::from);
        let is_guessed = usual.is_some();
        // Without a material there is nothing to work out, and uniting pieces can take seconds.
        let Some(made_of) = made_of.or(usual.as_ref()) else {
            let (weight, taken) = (PartWeight::Unknown, PartWeight::Unknown);
            let gap = Some(WeightGap::NoMaterial);
            let part = WeighedPart { name, pieces, material: None, is_guessed, weight, taken, way, is_own_way, is_printed: false, gap };
            return Ok(Some(Weighed { part, density: 0.0, bought: None, sheets: Vec::new() }));
        };
        let alone = match group {
            [only] => Some((only.recipe.key(), scales(&only.transform), design == Design::Woodworking)),
            _ => None,
        };
        let solid = match alone.and_then(|key| self.known.get(&key)) {
            Some(solid) => *solid,
            None => {
                let meshes = self.meshes(group, stop)?;
                let axes = group.first().map_or([[0.0; 3]; 3], |part| axes(&part.transform));
                // A rafter is drawn askew and comes from a board all the same.
                let own = if design == Design::Woodworking && group.len() == 1 { own_box(&meshes) } else { None };
                let solid = solid(meshes, &axes, &self.steps).map(|solid| Solid { sides: own.unwrap_or(solid.sides), ..solid });
                stop.check()?;
                if let Some(key) = alone {
                    self.known.insert(key, solid);
                }
                solid
            }
        };
        // A part that a cut removed altogether, or a flat one, is not there to be weighed.
        if solid.is_ok_and(|solid| solid.volume == 0.0) {
            return Ok(None);
        }
        // Of a frame that is one part its boards are in the list of timber, and a box around it says nothing.
        let is_made = design != Design::Realistic && (design != Design::Woodworking || group.len() == 1);
        let cut = if design == Design::SheetMetal { sheets(group, stop)? } else { Vec::new() };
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
        let part = WeighedPart {
            name,
            pieces,
            material: made_of.name.as_deref().map(str::to_owned),
            is_guessed,
            weight,
            taken,
            way,
            is_own_way,
            is_printed,
            gap: solid.err(),
        };
        let bought = needed.map(|needed| needed.bought);
        Ok(Some(Weighed { part, density: made_of.density, bought, sheets: cut }))
    }
}

/// What is weighed as one.
#[derive(PartialEq, Eq, Hash)]
enum Thing<'a> {
    Given(&'a str),
    Part(Option<&'a str>),
}

impl<'a> Thing<'a> {
    fn of(part: &'a Part) -> Self {
        part.given.as_ref().map_or(Self::Part(part.name.as_deref()), |given| Self::Given(&given.by))
    }
}

/// How all the pieces of a part are made. One that has several ways, as a whole model in another can, has none.
pub(crate) fn way(group: &[&Part], ways: &Ways) -> Option<PartWay> {
    let mut each = group.iter().map(|part| ways.of(part.name.as_deref(), part.within.as_deref(), part.made, part.made_of.as_ref().and_then(|made_of| made_of.id)));
    let first = each.next()?;
    first.filter(|_| each.all(|way| way == first))
}

/// Whether nobody said how a part is made, neither the person nor the model.
fn is_rule(group: &[&Part], ways: &Ways) -> bool {
    group.iter().all(|part| part.made.is_none() && ways.pick(part.name.as_deref(), part.within.as_deref()).is_none())
}

/// What a part measures, in millimetres.
#[derive(Clone, Copy)]
struct Solid {
    /// 0 when there is nothing solid.
    volume: f64,
    area: f64,
    /// The box around it, along its own axes, or along its own edges if it is sawn. A copy that lies askew is not cut from
    /// a larger block.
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

fn sides(meshes: &[Mesh], axes: &[[f64; 3]; 3]) -> [f64; 3] {
    axes.map(|axis| {
        let along = |p: &[f64; 3]| p.iter().zip(axis).map(|(x, a)| x * a).sum::<f64>();
        let all = || meshes.iter().flat_map(|mesh| &mesh.verts).map(along);
        (all().fold(f64::NEG_INFINITY, f64::max) - all().fold(f64::INFINITY, f64::min)).max(0.0)
    })
}

fn solid(meshes: Vec<Mesh>, axes: &[[f64; 3]; 3], steps: &Steps<'_>) -> Result<Solid, WeightGap> {
    let sides = sides(&meshes, axes);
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
