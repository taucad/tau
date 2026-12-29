//! What each part of a model weighs: its volume times the density of what it is made of.
//!
//! It is worked out when somebody asks and never as part of a build, because the pieces of a part have to be united first.
//! Where two of them overlap, there is material once.

use std::collections::HashMap;
use std::collections::hash_map::Entry;

use openrscad_geom::{Kernel as _, Mesh};

use crate::engine::EngineError;
use crate::inspect::{self, CONTACT, MAXIMUM_TRIANGLES, Surface};
use crate::kernel::{Part, Plan, ShapeKey, Stop};
use crate::memo::{Memo, Steps};
use crate::parts::DisplayMode;
use crate::protocol::{PartWeight, WeightSum, micrograms};
use crate::store::Store;
use crate::usd::Placed;

/// One part, by the name its [`Instance`](crate::Instance)s have.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct WeighedPart {
    /// `None` for a model without named parts, which is one thing.
    pub name: Option<String>,
    /// What it is made of, as a person reads it.
    pub material: Option<String>,
    pub weight: PartWeight,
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
}

pub(crate) fn weigh(plan: &Plan, store: Option<&Store>, stop: &Stop) -> Result<Weighing, EngineError> {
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
    // Copies of a part are the same shape in another place. A move keeps its volume.
    let mut known: HashMap<(ShapeKey, u64), Result<f64, WeightGap>> = HashMap::new();
    let mut parts = Vec::with_capacity(groups.len());
    for group in groups {
        stop.check()?;
        let first = group.first().and_then(|part| part.made_of.as_ref());
        // One name for pieces of two materials would be wrong for one of them.
        let made_of = first.filter(|made_of| group.iter().all(|part| part.made_of.as_ref() == Some(made_of)));
        let name = group.first().and_then(|part| part.name.as_deref()).map(str::to_owned);
        // Without a material there is nothing to work out, and uniting pieces can take seconds.
        let Some(made_of) = made_of else {
            parts.push(WeighedPart { name, material: None, weight: PartWeight::Unknown, gap: Some(WeightGap::NoMaterial) });
            continue;
        };
        let alone = match group.as_slice() {
            [only] => Some((only.recipe.key(), only.transform.determinant().to_bits())),
            _ => None,
        };
        let volume = match alone.and_then(|key| known.get(&key)) {
            Some(volume) => *volume,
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
                let volume = volume(meshes, &steps);
                stop.check()?;
                if let Some(key) = alone {
                    known.insert(key, volume);
                }
                volume
            }
        };
        // A part that a cut removed altogether, or a flat one, is not there to be weighed.
        if volume == Ok(0.0) {
            continue;
        }
        let (weight, gap) = match volume {
            Ok(volume) => (micrograms(volume, made_of.density), None),
            Err(gap) => (None, Some(gap)),
        };
        parts.push(WeighedPart {
            name,
            material: made_of.name.as_deref().map(str::to_owned),
            weight: weight.map_or(PartWeight::Unknown, |micrograms| PartWeight::Stated { micrograms }),
            gap,
        });
    }
    let whole = parts.iter().fold(WeightSum::default(), |sum, part| sum.with(part.weight));
    Ok(Weighing { parts, whole })
}

/// In mm³. 0 when there is nothing solid.
fn volume(meshes: Vec<Mesh>, steps: &Steps<'_>) -> Result<f64, WeightGap> {
    let mut whole = 0.0;
    for mesh in &meshes {
        whole += closed(mesh)?;
    }
    if !overlap(&meshes) {
        return Ok(whole);
    }
    if meshes.iter().map(|mesh| mesh.tris.len()).sum::<usize>() > MAXIMUM_TRIANGLES {
        return Err(WeightGap::TooDetailed);
    }
    steps.union(meshes).map_or(Err(WeightGap::NotClosed), |united| closed(&united))
}

/// The volume inside a surface that closes.
fn closed(mesh: &Mesh) -> Result<f64, WeightGap> {
    let Mesh { verts, tris } = mesh.welded(CONTACT);
    let surface = Surface { verts, tris };
    if inspect::open_edges(&surface).is_some() {
        return Err(WeightGap::NotClosed);
    }
    let volume = mesh.signed_volume();
    // Inside out: what it encloses is outside.
    if volume < 0.0 { Err(WeightGap::NotClosed) } else { Ok(volume) }
}

/// Whether the boxes of any two of them share some space.
fn overlap(meshes: &[Mesh]) -> bool {
    let mut boxes: Vec<_> = meshes.iter().filter_map(Mesh::bbox).collect();
    boxes.sort_by(|(a, _), (b, _)| a[0].total_cmp(&b[0]));
    boxes.iter().enumerate().any(|(index, (low, high))| {
        boxes[index + 1..]
            .iter()
            .take_while(|(from, _)| from[0] < high[0])
            .any(|(from, to)| (1..3).all(|axis| low[axis] < to[axis] && from[axis] < high[axis]))
    })
}
