//! Where a part is stressed hardest, and how hard.
//!
//! The coarse answer says where to look. Each such place is looked at more closely until the number stays the same. At
//! an inner corner without a radius, and at the edge of where a part is held, it never would: on paper the stress there
//! has no limit. As is usual for welds (the hot spot stress of the International Institute of Welding), such an edge is
//! read at 0.4 and at once the thickness of the wall away from it, and the line through the two goes on to the edge.

use std::collections::{BTreeMap, HashMap};

use rayon::prelude::*;

use crate::{
    Bit, Mesh, Problem, Refusal, Runner, Solved, Stop, Touch,
    look::{Look, look},
};

/// Two faces that turn towards each other by more than this meet in a sharp edge. In a radius of eight flat pieces for
/// a quarter turn, each turns by 11 degrees.
const SHARP: f64 = 0.5;
/// Less than this is no bend but rounding.
const FLAT: f64 = 0.02;
/// The two distances from a sharp edge, in walls.
const NEAR: f64 = 0.4;
const FAR: f64 = 1.0;
/// How often the sides of a surface that was cut up are halved to find what they meet.
const HALVES: u32 = 40;
const MOST_SIDES: usize = 1 << 18;
/// Places that are looked at closely.
const PLACES: usize = 6;
/// A place whose rough number is this much lower than the hardest one could still turn out to be the hardest.
const UNSURE: f64 = 0.65;

/// At most so many times harder than its rough number a place in a tight bend is taken to be.
const TIGHT: f64 = 4.0;

/// A place and what was found there.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Spot {
    /// In metres.
    pub at: [f64; 3],
    /// As the caller measures it.
    pub hard: f64,
    /// The stress that was read there. Beside a sharp edge it is that at the nearer of the two distances.
    pub stress: [f64; 6],
    /// The share that the last closer look changed. `None` when it did not settle.
    pub off: Option<f64>,
    /// The sharp edge that this was read beside, and carried on to.
    pub edge: Option<[f64; 3]>,
    /// Whether that edge is an inner corner of the part. If not, it is only where what holds the part ends.
    pub is_corner: bool,
}

/// An edge where the stress has no limit on paper.
#[derive(Debug, Clone, Copy)]
struct Edge {
    ends: [[f64; 3]; 2],
    is_corner: bool,
}

impl Edge {
    fn nearest(&self, at: [f64; 3]) -> [f64; 3] {
        let [a, b] = self.ends;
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
    let side = solved.problem.grid.side;
    let (edges, bends) = edges(&solved.part.mesh, &solved.part.touch, side);
    // What a face that is held feels is up to what holds it.
    let open = solved.bits.iter().zip(&solved.stress).filter(|(b, _)| b.pull != [None; 3]);
    // Cubes that are wide against an inner radius read far too little there, and a groove that they span nearly nothing.
    let guess = |bit: &Bit, stress: &[f64; 6]| {
        let round = bends.near(bit.at);
        measure(stress) * (1.0 + 2.0 * side / round).min(TIGHT)
    };
    let mut places: Vec<(f64, &Bit)> = open.filter_map(|(b, s)| Some((guess(b, s.as_ref()?), b))).collect();
    places.par_sort_by(|a, b| b.0.total_cmp(&a.0));

    let mut found: Vec<Place> = vec![];
    let mut seen: Vec<[f64; 3]> = vec![];
    let mut most: f64 = 0.0;
    let close = Close { solved, edges: &edges, good, measure, runner, stop };
    for (rough, bit) in places {
        // Against what was found, and not against the hardest rough number, which means nothing at a sharp edge.
        if seen.len() == PLACES || rough < UNSURE * most {
            break;
        }
        if seen.iter().any(|s| length(less(*s, bit.at)) < 4.0 * side) {
            continue;
        }
        let wall = wall(&solved.problem, bit);
        let edge = edges.iter().map(|e| (e.nearest(bit.at), e.is_corner)).min_by(|a, b| length(less(a.0, bit.at)).total_cmp(&length(less(b.0, bit.at))));
        let place = match edge.filter(|(e, _)| length(less(*e, bit.at)) < NEAR * wall) {
            None => close.begin(bit.at)?,
            // Not at the edge itself, but on the same face a little away from it.
            Some((edge, is_corner)) => match beside(solved, bit, edge, wall, measure) {
                Some(spot) => Place { spot: Spot { is_corner, ..spot }, finer: None, looks: None },
                None => continue,
            },
        };
        seen.push(bit.at);
        most = most.max(place.spot.hard);
        found.push(place);
    }
    // Each was looked at once more closely. Only the one that leads is worth another look.
    loop {
        let Some(first) = (0..found.len()).max_by(|a, b| found[*a].spot.hard.total_cmp(&found[*b].spot.hard)) else { return Ok(None) };
        if found[first].looks.is_none() {
            return Ok(Some(found[first].spot));
        }
        close.look(&mut found[first])?;
    }
}

/// A place that is looked at more and more closely.
struct Place {
    spot: Spot,
    finer: Option<Solved>,
    /// How often it was. `None` when that is over.
    looks: Option<u32>,
}

struct Close<'a> {
    solved: &'a Solved,
    edges: &'a [Edge],
    good: f64,
    measure: &'a (dyn Fn(&[f64; 6]) -> f64 + Sync),
    runner: &'a dyn Runner,
    stop: &'a Stop,
}

impl Close<'_> {
    fn begin(&self, at: [f64; 3]) -> Result<Place, Refusal> {
        let Some((hard, at, stress)) = self.read(self.solved, at, self.solved.problem.grid.side) else { return Err(Refusal::Empty) };
        let mut place = Place { spot: Spot { at, hard, stress, off: None, edge: None, is_corner: false }, finer: None, looks: Some(0) };
        self.look(&mut place)?;
        Ok(place)
    }

    /// One more look, with cubes half as wide.
    fn look(&self, place: &mut Place) -> Result<(), Refusal> {
        let (Some(looks), spot) = (place.looks, &mut place.spot) else { return Ok(()) };
        let from = place.finer.as_ref().unwrap_or(self.solved);
        let next = from.closer(spot.at, if self.solved.part.warm.is_some() { 1e-5 } else { 1e-3 }, self.runner, self.stop)?;
        let Some((now, at, stress)) = self.read(&next, spot.at, 3.0 * from.problem.grid.side) else {
            place.looks = None;
            return Ok(());
        };
        let change = (now - spot.hard).abs() / now.abs().max(f64::MIN_POSITIVE);
        (spot.hard, spot.at, spot.stress) = (now, at, stress);
        place.finer = Some(next);
        place.looks = match look(looks, change, self.good) {
            Look::Closer(looks) => Some(looks),
            Look::Settled => {
                spot.off = Some(change);
                None
            }
            Look::Endless => None,
        };
        Ok(())
    }

    /// The hardest bit of the surface around a place.
    fn read(&self, solved: &Solved, at: [f64; 3], within: f64) -> Option<(f64, [f64; 3], [f64; 6])> {
        let near = solved.bits.iter().zip(&solved.stress).filter(|(b, _)| length(less(b.at, at)) < within);
        // An edge that comes near on the finer grid is still none to be read.
        let far = near.filter(|(b, _)| {
            let far = |e: &Edge| length(less(e.nearest(b.at), b.at)) >= length(less(e.nearest(at), at)).min(within) * 0.5;
            self.edges.iter().all(far)
        });
        far.filter_map(|(b, s)| s.map(|s| ((self.measure)(&s), b.at, s))).max_by(|a, b| a.0.total_cmp(&b.0))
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
        let near = same.filter_map(|(b, s)| s.map(|s| (length(less(b.at, to)), b.at, s)));
        near.min_by(|a, b| a.0.total_cmp(&b.0)).filter(|n| n.0 < 1.5 * side)
    };
    let (_, at, stress) = read(NEAR)?;
    let near = measure(&stress);
    let slope = read(FAR).map_or(0.0, |(_, _, far)| (near - measure(&far)) / (FAR - NEAR));
    Some(Spot { at, hard: near + NEAR * slope.max(0.0), stress, off: Some(slope.max(0.0) * NEAR / near.max(f64::MIN_POSITIVE)), edge: Some(edge), is_corner: false })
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

/// The radius of each inner bend that is no sharp corner, by where it is.
struct Bends {
    side: f64,
    round: HashMap<[i64; 3], f64>,
}

impl Bends {
    fn cell(&self, at: [f64; 3]) -> [i64; 3] {
        at.map(|v| (v / self.side).floor() as i64)
    }

    fn add(&mut self, [a, b]: [[f64; 3]; 2], round: f64) {
        // What is wide against the cubes needs no guess.
        if round > 32.0 * self.side {
            return;
        }
        let steps = (length(less(b, a)) / self.side).ceil().max(1.0);
        for i in 0..=steps as u32 {
            let cell = self.cell(std::array::from_fn(|x| a[x] + (b[x] - a[x]) * f64::from(i) / steps));
            let least = self.round.entry(cell).or_insert(f64::INFINITY);
            *least = least.min(round);
        }
    }

    /// The tightest within about a cube.
    fn near(&self, at: [f64; 3]) -> f64 {
        let [x, y, z] = self.cell(at);
        let around = (-1..=1).flat_map(|i| (-1..=1).flat_map(move |j| (-1..=1).map(move |k| [x + i, y + j, z + k])));
        around.filter_map(|cell| self.round.get(&cell)).copied().fold(f64::INFINITY, f64::min)
    }
}

/// The inner edges without a radius, and the edges of where the part is held. Then the inner bends that have one.
fn edges(mesh: &Mesh, touch: &[Touch], side: f64) -> (Vec<Edge>, Bends) {
    // Surfaces from a file often give each triangle corners of its own.
    let mut names = HashMap::new();
    let name: Vec<usize> = mesh
        .points
        .iter()
        .map(|p| {
            let next = names.len();
            *names.entry(place(*p)).or_insert(next)
        })
        .collect();
    let mut sides: BTreeMap<(usize, usize), Side> = BTreeMap::new();
    let mut edges = vec![];
    let mut bends = Bends { side, round: HashMap::new() };
    for (t, corners) in mesh.triangles.iter().enumerate() {
        for i in 0..3 {
            let [a, b, far] = [i, (i + 1) % 3, (i + 2) % 3].map(|c| corners[c] as usize);
            let side = Side { triangle: t, ends: [mesh.points[a], mesh.points[b]], far: mesh.points[far] };
            match sides.remove(&(name[b], name[a])) {
                Some(other) => edges.extend(meet(mesh, touch, &side, &other, &mut bends)),
                None => _ = sides.insert((name[a], name[b]), side),
            }
        }
    }
    // Where a surface was cut up, a side can lie along two that are half as long, or four. Halving the longer ones
    // finds them. Each round halves the longest that are left.
    let mut left: Vec<Side> = sides.into_values().collect();
    for _ in 0..HALVES {
        let longest = left.iter().map(Side::long).fold(0.0, f64::max);
        let mut open: BTreeMap<[[i64; 3]; 2], Side> = BTreeMap::new();
        for side in std::mem::take(&mut left) {
            let halves = if side.long() > 0.75 * longest { side.halves().to_vec() } else { vec![side] };
            for side in halves {
                let [a, b] = side.ends.map(place);
                match open.remove(&[b, a]) {
                    Some(other) => edges.extend(meet(mesh, touch, &side, &other, &mut bends)),
                    None => _ = open.insert([a, b], side),
                }
            }
        }
        // A side that meets nothing would be halved for ever.
        if open.is_empty() || open.len() > MOST_SIDES {
            break;
        }
        left = open.into_values().collect();
    }
    (edges, bends)
}

/// Of a triangle.
#[derive(Clone, Copy)]
struct Side {
    triangle: usize,
    ends: [[f64; 3]; 2],
    /// The third corner.
    far: [f64; 3],
}

impl Side {
    fn long(&self) -> f64 {
        length(less(self.ends[1], self.ends[0]))
    }

    /// From the side to the corner that is not on it.
    fn wide(&self) -> f64 {
        let edge = Edge { ends: self.ends, is_corner: false };
        length(less(edge.nearest(self.far), self.far))
    }

    fn halves(&self) -> [Self; 2] {
        let [a, b] = self.ends;
        let middle = std::array::from_fn(|x| (a[x] + b[x]) / 2.0);
        [Self { ends: [a, middle], ..*self }, Self { ends: [middle, b], ..*self }]
    }
}

/// Points that are nearer than this are one, in metres.
fn place(at: [f64; 3]) -> [i64; 3] {
    at.map(|v| (v * 1e8).round() as i64)
}

/// The edge where two triangles meet, if it is one that has to be read from beside.
fn meet(mesh: &Mesh, touch: &[Touch], side: &Side, other: &Side, bends: &mut Bends) -> Option<Edge> {
    let (one, two) = (facing(mesh, side.triangle), facing(mesh, other.triangle));
    let turn = dot(one, two).clamp(-1.0, 1.0).acos();
    // The other triangle rises above this one where the solid is the outer side of the bend.
    let is_inner = dot(one, less(other.far, side.ends[0])) > 0.0;
    let (held, too) = (touch[side.triangle].held, touch[other.triangle].held);
    let is_end = held != too && (held == [true; 3] || too == [true; 3] || turn < SHARP);
    let is_corner = turn > SHARP && is_inner;
    if is_inner && !is_corner && turn > FLAT {
        // Each flat piece of a bend turns by its own width over the radius.
        bends.add(side.ends, side.wide().min(other.wide()) / turn);
    }
    (is_end || is_corner).then_some(Edge { ends: side.ends, is_corner })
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
