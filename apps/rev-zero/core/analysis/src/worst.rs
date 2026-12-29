//! Where a part is stressed hardest, and how hard.
//!
//! The coarse answer says where to look. Each such place is looked at more closely until the number stays the same. At
//! an inner corner without a radius, and at the edge of where a part is held, it never would: on paper the stress there
//! has no limit. As is usual for welds (the hot spot stress of the International Institute of Welding), such an edge is
//! read at 0.4 and at once the thickness of the wall away from it, and the line through the two goes on to the edge.

use std::collections::HashMap;

use rayon::prelude::*;

use crate::{
    Bit, Mesh, Problem, Refusal, Runner, Solved, Stop, Touch,
    look::{Look, look},
};

/// Two faces that turn towards each other by more than this meet in a sharp edge. In a radius of eight flat pieces for
/// a quarter turn, each turns by 11 degrees.
const SHARP: f64 = 0.5;
/// The two distances from a sharp edge, in walls.
const NEAR: f64 = 0.4;
const FAR: f64 = 1.0;
/// Places that are looked at closely.
const PLACES: usize = 6;
/// A place whose rough number is this much lower than the hardest one could still turn out to be the hardest.
const UNSURE: f64 = 0.65;

/// A place and what was found there.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Spot {
    /// In metres.
    pub at: [f64; 3],
    /// As the caller measures it.
    pub hard: f64,
    /// The share that the last closer look changed. `None` when it did not settle.
    pub off: Option<f64>,
    /// The sharp edge that this was read beside, and carried on to.
    pub edge: Option<[f64; 3]>,
}

/// An edge where the stress has no limit on paper.
#[derive(Debug, Clone, Copy)]
struct Edge([[f64; 3]; 2]);

impl Edge {
    fn nearest(&self, at: [f64; 3]) -> [f64; 3] {
        let [a, b] = self.0;
        let along = less(b, a);
        let t = (dot(less(at, a), along) / dot(along, along).max(f64::MIN_POSITIVE)).clamp(0.0, 1.0);
        std::array::from_fn(|x| a[x] + t * along[x])
    }
}

/// The hardest place of a part that was solved, by `measure`, which is given a stress and says how hard it is. `good` is
/// the share by which a number may still change. `None` when nothing can be read anywhere.
pub fn worst(
    solved: &Solved,
    good: f64,
    measure: &(dyn Fn(&[f64; 6]) -> f64 + Sync),
    runner: &dyn Runner,
    stop: &Stop,
) -> Result<Option<Spot>, Refusal> {
    let edges = edges(&solved.part.mesh, &solved.part.touch);
    let side = solved.problem.grid.side;
    // What a face that is held feels is up to what holds it.
    let open = solved.bits.iter().zip(&solved.stress).filter(|(b, _)| b.pull != [None; 3]);
    let mut places: Vec<(f64, &Bit)> = open.filter_map(|(b, s)| Some((measure(s.as_ref()?), b))).collect();
    places.par_sort_by(|a, b| b.0.total_cmp(&a.0));

    let mut found: Vec<Spot> = vec![];
    let mut seen: Vec<[f64; 3]> = vec![];
    let mut most: f64 = 0.0;
    for (rough, bit) in places {
        if seen.len() == PLACES || rough < UNSURE * most {
            break;
        }
        if seen.iter().any(|s| length(less(*s, bit.at)) < 4.0 * side) {
            continue;
        }
        let wall = wall(&solved.problem, bit);
        let edge = edges.iter().map(|e| e.nearest(bit.at)).min_by(|a, b| length(less(*a, bit.at)).total_cmp(&length(less(*b, bit.at))));
        let spot = match edge.map(|e| (e, length(less(e, bit.at)))).filter(|(_, far)| *far < NEAR * wall) {
            None => closely(solved, bit.at, &edges, good, measure, runner, stop)?,
            // Not at the edge itself, but on the same face a little away from it.
            Some((edge, _)) => match beside(solved, bit, edge, wall, measure) {
                Some(spot) => spot,
                None => continue,
            },
        };
        seen.push(bit.at);
        most = most.max(spot.hard);
        found.push(spot);
    }
    Ok(found.into_iter().max_by(|a, b| a.hard.total_cmp(&b.hard)))
}

/// Looks more and more closely until the number stays, or cannot be expected to.
fn closely(
    solved: &Solved,
    at: [f64; 3],
    edges: &[Edge],
    good: f64,
    measure: &(dyn Fn(&[f64; 6]) -> f64 + Sync),
    runner: &dyn Runner,
    stop: &Stop,
) -> Result<Spot, Refusal> {
    let read = |solved: &Solved, at: [f64; 3], within: f64| {
        let near = solved.bits.iter().zip(&solved.stress).filter(|(b, _)| length(less(b.at, at)) < within);
        // An edge that comes near on the finer grid is still none to be read.
        let far = near.filter(|(b, _)| {
            let far = |e: &Edge| length(less(e.nearest(b.at), b.at)) >= length(less(e.nearest(at), at)).min(within) * 0.5;
            edges.iter().all(far)
        });
        far.filter_map(|(b, s)| Some((measure(s.as_ref()?), b.at))).max_by(|a, b| a.0.total_cmp(&b.0))
    };
    let side = solved.problem.grid.side;
    let Some((mut hard, mut at)) = read(solved, at, side) else { return Err(Refusal::Empty) };
    let mut finer: Option<Solved> = None;
    let mut looks = 0;
    loop {
        let from = finer.as_ref().unwrap_or(solved);
        let next = from.closer(at, 1e-3, runner, stop)?;
        let Some((now, place)) = read(&next, at, 3.0 * from.problem.grid.side) else {
            return Ok(Spot { at, hard, off: None, edge: None });
        };
        let change = (now - hard).abs() / now.abs().max(f64::MIN_POSITIVE);
        (hard, at, finer) = (now, place, Some(next));
        match look(looks, change, good) {
            Look::Closer(now) => looks = now,
            Look::Settled => return Ok(Spot { at, hard, off: Some(change), edge: None }),
            Look::Endless => return Ok(Spot { at, hard, off: None, edge: None }),
        }
    }
}

/// Reads a face at two distances from a sharp edge and carries that on to it.
fn beside(solved: &Solved, bit: &Bit, edge: [f64; 3], wall: f64, measure: &(dyn Fn(&[f64; 6]) -> f64 + Sync)) -> Option<Spot> {
    let away = less(bit.at, edge);
    // Along the face, away from the edge.
    let up = dot(away, bit.facing);
    let away: [f64; 3] = std::array::from_fn(|x| away[x] - up * bit.facing[x]);
    let long = length(away);
    if long == 0.0 {
        return None;
    }
    let side = solved.problem.grid.side;
    let read = |far: f64| {
        let to: [f64; 3] = std::array::from_fn(|x| edge[x] + away[x] / long * far * wall);
        let same = solved.bits.iter().zip(&solved.stress).filter(|(b, _)| dot(b.facing, bit.facing) > 0.8);
        let near = same.filter_map(|(b, s)| Some((length(less(b.at, to)), b.at, measure(s.as_ref()?))));
        near.min_by(|a, b| a.0.total_cmp(&b.0)).filter(|n| n.0 < 1.5 * side)
    };
    let (_, at, near) = read(NEAR)?;
    let slope = read(FAR).map_or(0.0, |(_, _, far)| (near - far) / (FAR - NEAR));
    Some(Spot { at, hard: near + NEAR * slope.max(0.0), off: Some(slope.max(0.0) * NEAR / near.max(f64::MIN_POSITIVE)), edge: Some(edge) })
}

/// How thick the part is under a bit of its surface, in metres.
fn wall(problem: &Problem, bit: &Bit) -> f64 {
    let grid = &problem.grid;
    let most = grid.cells.iter().sum::<u32>() * 2;
    let step = 0.5 * grid.side;
    let is_solid = |far: f64| {
        let at: [f64; 3] = std::array::from_fn(|x| (bit.at[x] - far * bit.facing[x] - grid.origin[x]) / grid.side);
        (0..3).all(|x| at[x] >= 0.0 && at[x] < f64::from(grid.cells[x]))
            && problem.fill.of(grid.cube(at.map(|v| v as u32))) > 0.0
    };
    let end = (2..most).map(|i| f64::from(i) * step).find(|far| !is_solid(*far));
    end.unwrap_or(f64::from(most) * step).max(grid.side)
}

/// The inner edges without a radius, and the edges of where the part is held.
fn edges(mesh: &Mesh, touch: &[Touch]) -> Vec<Edge> {
    // Surfaces from a file often give each triangle corners of its own.
    let mut names = HashMap::new();
    let name: Vec<usize> = mesh
        .points
        .iter()
        .map(|p| {
            let next = names.len();
            *names.entry(p.map(|v| (v * 1e8).round() as i64)).or_insert(next)
        })
        .collect();
    let mut sides: HashMap<(usize, usize), (usize, usize)> = HashMap::new();
    let mut edges = vec![];
    for (t, corners) in mesh.triangles.iter().enumerate() {
        for i in 0..3 {
            let (a, b) = (corners[i] as usize, corners[(i + 1) % 3] as usize);
            let Some((other, far)) = sides.remove(&(name[b], name[a])) else {
                sides.insert((name[a], name[b]), (t, corners[(i + 2) % 3] as usize));
                continue;
            };
            let (one, two) = (facing(mesh, t), facing(mesh, other));
            let turn = dot(one, two).clamp(-1.0, 1.0).acos();
            // The other triangle rises above this one where the solid is the outer side of the bend.
            let is_inner = dot(one, less(mesh.points[far], mesh.points[a])) > 0.0;
            let (held, too) = (touch[t].held, touch[other].held);
            let is_end = held != too && (held == [true; 3] || too == [true; 3] || turn < SHARP);
            if is_end || (turn > SHARP && is_inner) {
                edges.push(Edge([mesh.points[a], mesh.points[b]]));
            }
        }
    }
    edges
}

fn facing(mesh: &Mesh, triangle: usize) -> [f64; 3] {
    let facing = crate::grid::facing(mesh.triangles[triangle].map(|c| mesh.points[c as usize]));
    let long = length(facing).max(f64::MIN_POSITIVE);
    facing.map(|v| v / long)
}

fn less(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn length(v: [f64; 3]) -> f64 {
    dot(v, v).sqrt()
}
