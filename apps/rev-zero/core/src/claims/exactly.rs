//! What a claim about the triangles of a model says of the exact shape they were made for (D522). Each triangle comes with how far
//! the exact skin is at most from it, so what is true of the triangles with that much to spare is true of the exact shape.
//!
//! Nothing here decides: it looks for the smallest border, and the proved `triangles.rs` says whether it is enough.

use std::collections::HashMap;

use super::solid::{GIVE, Room, evidence};
use super::triangles::{Mesh, P, TICKS, shows_exactly};
use super::{CheckedClaim, Claim, ClaimAnswer, ClaimKind, ClaimRegion, ExactClaim};
use crate::kernel::Stop;

/// The triangles of a model with how far the exact skin is from each, in ticks.
pub(crate) struct Skin {
    pub triangles: Vec<(u32, [P; 3])>,
    /// Between which two numbers the volume of the exact shape lies, in cubic millimetres.
    pub volume: Option<[f64; 2]>,
}

/// Once a claim is known to within this of the skin, a finer mesh would tell nobody more. In millimetres.
const FINE: f64 = 0.01;
/// The widest border that is told, in ticks. With a wider one a thin wall would be said to be there though half of it is not.
const WIDEST: i64 = (0.25 * TICKS) as i64;

/// Whether the exact shape is looked at for this claim.
fn is_asked(one: &CheckedClaim) -> bool {
    match (one.claim.kind, &one.answer) {
        (ClaimKind::Free | ClaimKind::Solid | ClaimKind::Within, ClaimAnswer::Kept) => true,
        (ClaimKind::Free | ClaimKind::Solid, ClaimAnswer::Broken { .. }) => most(one) >= 4 * GIVE,
        (ClaimKind::Weighs, answer) => !matches!(answer, ClaimAnswer::Open { .. }),
        _ => false,
    }
}

/// The widest border worth telling. Where the triangles are only a little in the way, the exact shape may still keep the claim, but
/// not one that gives way by as much as they are in it. A border that anyone can measure would hide that the claim is false.
fn most(one: &CheckedClaim) -> i64 {
    match one.answer {
        ClaimAnswer::Broken { by, .. } if by * TICKS <= WIDEST as f64 => (by.min(2.0 * FINE) * TICKS / 2.0) as i64,
        ClaimAnswer::Broken { .. } => 0,
        _ => WIDEST,
    }
}

/// Whether anything is asked of the exact shape.
pub(crate) fn is_wanted(checked: &[CheckedClaim]) -> bool {
    checked.iter().any(is_asked)
}

/// Nothing is known of the exact shape, and why.
pub(crate) fn unknown(checked: &mut [CheckedClaim], reason: &str) {
    for one in checked.iter_mut().filter(|one| is_asked(one) && one.exact.is_none() && !matches!(one.answer, ClaimAnswer::Broken { .. })) {
        one.exact = Some(ExactClaim::Unknown { reason: reason.to_owned() });
    }
}

/// Look at the claims with one mesh, and keep what it says better than the last. True when a finer one is of no use.
pub(crate) fn look(checked: &mut [CheckedClaim], skin: &Skin, number: impl Fn(&str) -> Option<f64>, stop: &Stop) -> bool {
    let Some((mesh, far)) = mesh(&skin.triangles) else { return false };
    let mut is_enough = true;
    for one in checked.iter_mut().filter(|one| is_asked(one)) {
        let numbers: Option<Vec<f64>> = one.claim.region.numbers().iter().map(|text| number(text)).collect();
        let Some(numbers) = numbers else { continue };
        if one.claim.kind == ClaimKind::Weighs {
            let Some([least, most]) = skin.volume else {
                is_enough = false;
                continue;
            };
            // Both ends in the range, or both on one side of it.
            is_enough &= numbers.iter().all(|end| !(least..=most).contains(end));
            one.exact = Some(ExactClaim::Volume { least, most });
            continue;
        }
        let known = match one.exact {
            Some(ExactClaim::Within { by }) => by,
            _ => f64::INFINITY,
        };
        if known <= FINE {
            continue;
        }
        let by = border(&mesh, &far, &one.claim, &numbers, most(one), stop).map_or(f64::INFINITY, |by| by as f64 / TICKS);
        if by < known && by.is_finite() {
            one.exact = Some(ExactClaim::Within { by });
        }
        // What hardly got better with an eighth of the distance rests on something else, such as how well the model knows its edges.
        is_enough &= by <= FINE || (known.is_finite() && by > known * 0.75);
    }
    is_enough
}

/// The triangles as one mesh, and the number of each. None when it is not closed.
fn mesh(triangles: &[(u32, [P; 3])]) -> Option<(Mesh, Vec<i64>)> {
    let (mut corners, mut known) = (Vec::new(), HashMap::with_capacity(triangles.len()));
    let mut place = |corner: P| {
        *known.entry(corner).or_insert_with(|| {
            corners.push(corner);
            corners.len() as u32 - 1
        })
    };
    let faces = triangles.iter().map(|(_, triangle)| triangle.map(&mut place)).collect();
    let mesh = Mesh { corners, faces };
    mesh.is_closed().then(|| (mesh, triangles.iter().map(|(e, _)| i64::from(*e)).collect()))
}

/// How much smaller the region has to be on every side for the exact shape to keep the claim, or how much larger when all of the
/// shape is to be within it. In ticks.
fn border(mesh: &Mesh, far: &[i64], claim: &Claim, numbers: &[f64], widest: i64, stop: &Stop) -> Option<i64> {
    let Claim { kind, region, .. } = claim;
    let is_full = *kind == ClaimKind::Solid;
    if *kind == ClaimKind::Within {
        // Of a pipe, only what is outside of it is looked at.
        if matches!(region, ClaimRegion::Tube { .. }) {
            return None;
        }
        let room = Room::new(region, numbers, GIVE).ok()?;
        let is_within = mesh.faces.iter().flat_map(|face| mesh.corners_of(*face)).all(|corner| room.zone.has(corner));
        let most = far.iter().max()? + GIVE;
        return (is_within && most <= widest).then_some(most);
    }
    let keeps = |by: i64| {
        let room = Room::new(region, numbers, -by).ok()?;
        let evidence = evidence(mesh, &room, is_full, far)?;
        shows_exactly(mesh, &room.zone, room.hole, is_full, &evidence, far).then_some(by)
    };
    // Mostly none is needed. Where the widest is not enough, no other is.
    let first = 4 * GIVE;
    if first > widest || stop.check().is_err() {
        return None;
    }
    if let Some(by) = keeps(first) {
        return Some(by);
    }
    // A thin region has nothing left with the widest.
    let (mut low, mut high) = (first, widest);
    while Room::new(region, numbers, -high).is_err() {
        high = low + (high - low) / 2;
        if high <= low + 1 {
            return None;
        }
    }
    keeps(high)?;
    while high > low + low / 4 + 1 && stop.check().is_ok() {
        let middle = (low as f64 * high as f64).sqrt() as i64;
        let middle = middle.clamp(low + 1, high - 1);
        if keeps(middle).is_some() { high = middle } else { low = middle }
    }
    Some(high)
}
