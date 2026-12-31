//! The surfaces of two named parts, each with all that is joined to it.
//!
//! Nothing here decides: it only finds the triangles that `between.rs` and `gap.rs` are asked about.

use std::collections::{HashMap, HashSet};

use super::is_around;
use crate::inspect::{Body, Claimed, MAXIMUM_ROWS, Point, Surface, number_repeats, pieces};

/// The surfaces of two parts, each with all that is joined to it, or why there is no such pair.
pub(super) fn two_parts(claimed: &Claimed, asked: [&str; 2]) -> Result<[Surface; 2], String> {
    let Claimed { mesh, parts, is_assembly } = claimed;
    let mut names: Vec<String> = parts.iter().map(|(name, _)| name.clone()).collect();
    number_repeats(names.iter_mut(), " ");
    // One of several by its number, or all that go by one name.
    let places = |asked: &str| {
        let asked = asked.trim();
        let find = |is_it: &dyn Fn(usize) -> bool| -> Vec<usize> { (0..names.len()).filter(|index| is_it(*index)).collect() };
        let found = [
            find(&|index| names[index] == asked),
            find(&|index| parts[index].0 == asked),
            find(&|index| names[index].eq_ignore_ascii_case(asked)),
        ];
        found.into_iter().find(|found| !found.is_empty()).ok_or_else(|| {
            let known: Vec<&str> = names.iter().take(MAXIMUM_ROWS).map(String::as_str).collect();
            format!("There is no part called “{asked}”. The parts are: {}", known.join(", "))
        })
    };
    let [one, other] = [places(asked[0])?, places(asked[1])?];
    if one.iter().any(|part| other.contains(part)) {
        return Err("Both are the same part".to_owned());
    }
    let (bodies, owner) = pieces(mesh);
    // A hollow goes with the piece it is in. What is joined to its wall is joined to that piece.
    let surface = |id: usize| Surface {
        verts: mesh.verts.clone(),
        tris: mesh.tris.iter().filter(|tri| owner[tri[0] as usize] == id).copied().collect(),
    };
    let hollows: Vec<usize> = if *is_assembly { Vec::new() } else { (0..bodies.len()).filter(|id| bodies[*id].volume <= 0.0).collect() };
    let mut around: HashMap<usize, usize> = HashMap::new();
    if !hollows.is_empty() {
        let mut solids: Vec<usize> = (0..bodies.len()).filter(|id| bodies[*id].volume > 0.0).collect();
        solids.sort_by(|a, b| bodies[*a].volume.total_cmp(&bodies[*b].volume));
        let corner: HashMap<usize, Point> = mesh.tris.iter().map(|tri| (owner[tri[0] as usize], mesh.verts[tri[0] as usize])).collect();
        for id in solids {
            let within = |inner: &Body, outer: &Body| (0..3).all(|axis| outer.min[axis] <= inner.min[axis] && inner.max[axis] <= outer.max[axis]);
            let left: Vec<usize> = hollows.iter().copied().filter(|hollow| !around.contains_key(hollow) && within(&bodies[*hollow], &bodies[id])).collect();
            if !left.is_empty() {
                let own = surface(id);
                around.extend(left.into_iter().filter(|hollow| is_around(&own, corner[hollow])).map(|hollow| (hollow, id)));
            }
        }
    }
    let sides = [one, other].map(|side| {
        let mut ids: HashSet<usize> = side.iter().flat_map(|part| parts[*part].1.iter()).map(|id| around.get(id).copied().unwrap_or(*id)).collect();
        ids.extend(around.iter().filter(|(_, outer)| ids.contains(outer)).map(|(hollow, _)| *hollow).collect::<Vec<_>>());
        ids
    });
    if !sides[0].is_disjoint(&sides[1]) {
        return Err("The two are joined into one piece, so there is no gap between them".to_owned());
    }
    Ok(sides.map(|side| Surface {
        verts: mesh.verts.clone(),
        tris: mesh.tris.iter().filter(|tri| side.contains(&owner[tri[0] as usize])).copied().collect(),
    }))
}
