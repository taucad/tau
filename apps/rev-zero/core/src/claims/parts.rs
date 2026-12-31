//! The surfaces of named parts, each with all that is joined to it.
//!
//! Nothing here decides: it only finds the triangles that `between.rs`, `gap.rs` and `doing.rs` are asked about.

use std::collections::{HashMap, HashSet};

use super::is_around;
use crate::inspect::{Body, Claimed, MAXIMUM_ROWS, Point, Surface, number_repeats, pieces};

/// The names under which the parts are spoken of.
fn part_names(claimed: &Claimed) -> Vec<String> {
    let mut names: Vec<String> = claimed.parts.iter().map(|(name, _)| name.clone()).collect();
    number_repeats(names.iter_mut(), " ");
    names
}

/// The parts that go by a name: one of several by its number, or all that share it.
fn places(claimed: &Claimed, asked: &str) -> Result<Vec<usize>, String> {
    let (names, asked) = (part_names(claimed), asked.trim());
    let find = |is_it: &dyn Fn(usize) -> bool| -> Vec<usize> { (0..names.len()).filter(|index| is_it(*index)).collect() };
    let found = [
        find(&|index| names[index] == asked),
        find(&|index| claimed.parts[index].0 == asked),
        find(&|index| names[index].eq_ignore_ascii_case(asked)),
    ];
    found.into_iter().find(|found| !found.is_empty()).ok_or_else(|| {
        let known: Vec<&str> = names.iter().take(MAXIMUM_ROWS).map(String::as_str).collect();
        format!("There is no part called “{asked}”. The parts are: {}", known.join(", "))
    })
}

/// The surface of a model by the pieces that hang together, and which of them each part is.
struct Taken<'a> {
    mesh: &'a Surface,
    /// The piece of every corner.
    owner: Vec<usize>,
    /// For each part, by its place, the pieces it is or is joined into, with the hollows in them.
    parts: Vec<HashSet<usize>>,
}

impl<'a> Taken<'a> {
    fn new(claimed: &'a Claimed) -> Self {
        let mesh = &claimed.mesh;
        let (bodies, owner) = pieces(mesh);
        // A hollow goes with the piece it is in. What is joined to its wall is joined to that piece.
        let hollows: Vec<usize> = if claimed.is_assembly { Vec::new() } else { (0..bodies.len()).filter(|id| bodies[*id].volume <= 0.0).collect() };
        let mut around: HashMap<usize, usize> = HashMap::new();
        if !hollows.is_empty() {
            let mut solids: Vec<usize> = (0..bodies.len()).filter(|id| bodies[*id].volume > 0.0).collect();
            solids.sort_by(|a, b| bodies[*a].volume.total_cmp(&bodies[*b].volume));
            let corner: HashMap<usize, Point> = mesh.tris.iter().map(|tri| (owner[tri[0] as usize], mesh.verts[tri[0] as usize])).collect();
            for id in solids {
                let within = |inner: &Body, outer: &Body| (0..3).all(|axis| outer.min[axis] <= inner.min[axis] && inner.max[axis] <= outer.max[axis]);
                let left: Vec<usize> = hollows.iter().copied().filter(|hollow| !around.contains_key(hollow) && within(&bodies[*hollow], &bodies[id])).collect();
                if !left.is_empty() {
                    let own = Surface {
                        verts: mesh.verts.clone(),
                        tris: mesh.tris.iter().filter(|tri| owner[tri[0] as usize] == id).copied().collect(),
                    };
                    around.extend(left.into_iter().filter(|hollow| is_around(&own, corner[hollow])).map(|hollow| (hollow, id)));
                }
            }
        }
        let whole = |(_, part): &(String, Vec<usize>)| {
            let mut ids: HashSet<usize> = part.iter().map(|id| around.get(id).copied().unwrap_or(*id)).collect();
            ids.extend(around.iter().filter(|(_, outer)| ids.contains(outer)).map(|(hollow, _)| *hollow).collect::<Vec<_>>());
            ids
        };
        let parts = claimed.parts.iter().map(whole).collect();
        Self { mesh, owner, parts }
    }

    fn ids(&self, parts: &[usize]) -> HashSet<usize> {
        parts.iter().flat_map(|part| self.parts[*part].iter().copied()).collect()
    }

    fn surface(&self, is_in: impl Fn(usize) -> bool) -> Surface {
        Surface { verts: self.mesh.verts.clone(), tris: self.mesh.tris.iter().filter(|tri| is_in(self.owner[tri[0] as usize])).copied().collect() }
    }
}

/// The surfaces of two parts, each with all that is joined to it, or why there is no such pair.
pub(super) fn two_parts(claimed: &Claimed, asked: [&str; 2]) -> Result<[Surface; 2], String> {
    let [one, other] = [places(claimed, asked[0])?, places(claimed, asked[1])?];
    if one.iter().any(|part| other.contains(part)) {
        return Err("Both are the same part".to_owned());
    }
    let taken = Taken::new(claimed);
    let sides = [taken.ids(&one), taken.ids(&other)];
    if !sides[0].is_disjoint(&sides[1]) {
        return Err("The two are joined into one piece, so there is no gap between them".to_owned());
    }
    Ok(sides.map(|side| taken.surface(|id| side.contains(&id))))
}

/// One part with all that is joined to it.
pub(super) fn one_part(claimed: &Claimed, asked: &str) -> Result<Surface, String> {
    let part = places(claimed, asked)?;
    let taken = Taken::new(claimed);
    let side = taken.ids(&part);
    Ok(taken.surface(|id| side.contains(&id)))
}

/// All but one part, and that part with all that is joined to it.
pub(super) fn part_and_rest(claimed: &Claimed, asked: &str) -> Result<[Surface; 2], String> {
    let part = places(claimed, asked)?;
    let taken = Taken::new(claimed);
    let side = taken.ids(&part);
    // What it is one piece with would come along, and nothing would be said about the two.
    let name = |part: usize| claimed.parts[part].0.as_str();
    let joined = |other: &usize| !part.contains(other) && name(*other) != name(part[0]) && !taken.parts[*other].is_disjoint(&side);
    if let Some(other) = (0..claimed.parts.len()).find(joined) {
        return Err(format!("{asked} and {} are joined into one piece, or touch, so the one cannot leave the other", name(other)));
    }
    let rest = taken.surface(|id| !side.contains(&id));
    if rest.tris.is_empty() {
        return Err("There is nothing else in the model that is not joined to it".to_owned());
    }
    Ok([rest, taken.surface(|id| side.contains(&id))])
}

/// Every part that comes apart from the others, by its name. Parts that are joined go by all their names.
pub(super) fn loose_parts(claimed: &Claimed) -> Vec<(String, Surface)> {
    let names = part_names(claimed);
    let taken = Taken::new(claimed);
    let mut groups: Vec<(Vec<usize>, HashSet<usize>)> = Vec::new();
    for part in 0..names.len() {
        let mut own = (vec![part], taken.parts[part].clone());
        let (joined, apart): (Vec<_>, Vec<_>) = groups.into_iter().partition(|(_, ids)| !ids.is_disjoint(&own.1));
        for (parts, ids) in joined.into_iter().rev() {
            own.0.splice(0..0, parts);
            own.1.extend(ids);
        }
        groups = apart;
        groups.push(own);
    }
    let known: HashSet<usize> = groups.iter().flat_map(|(_, ids)| ids.iter().copied()).collect();
    let rest = taken.surface(|id| !known.contains(&id));
    let mut all: Vec<(String, Surface)> = groups
        .into_iter()
        .map(|(parts, ids)| {
            // Several shapes of one name are one part to a person.
            let one = &claimed.parts[parts[0]].0;
            let is_alone = parts.iter().all(|part| claimed.parts[*part].0 == *one)
                && !(0..names.len()).any(|part| !parts.contains(&part) && claimed.parts[part].0 == *one);
            let name = match &parts[..] {
                _ if is_alone => one.clone(),
                [part] => names[*part].clone(),
                [part, rest @ ..] if rest.len() > 2 => format!("{} with {} more", names[*part], rest.len()),
                parts => parts.iter().map(|part| names[*part].as_str()).collect::<Vec<_>>().join(" with "),
            };
            (name, taken.surface(|id| ids.contains(&id)))
        })
        .filter(|(_, surface)| !surface.tris.is_empty())
        .collect();
    if !rest.tris.is_empty() {
        all.push(("the rest".to_owned(), rest));
    }
    all
}
