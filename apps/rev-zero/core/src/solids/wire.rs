//! Finds the line along the middle of a wire.

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet};

use super::even::Mesh;
use super::space::{P, add, cross, distance, dot, mix, scale, sub, unit};
use super::surface::Surface;
use super::{Shape, Unfit};
use crate::kernel::Stop;

/// More points than this take longer to move than anybody waits.
const MOST: f64 = 20_000.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Wire {
    /// From one end to the other, the same way apart.
    pub points: Vec<P>,
    /// Of a round wire with the same volume, in millimetres.
    pub radius: f64,
    pub length: f64,
}

pub fn wire(shape: &Shape, spacing: f64, stop: &Stop) -> Result<Wire, Unfit> {
    shape.check()?;
    // Of a long rod.
    let about = 2.0 * shape.volume() / shape.area();
    let long = shape.volume() / (std::f64::consts::PI * about * about);
    if !(about > 0.0 && long > 8.0 * about) {
        return Err(Unfit::NotAWire);
    }
    if long / about > MOST {
        return Err(Unfit::TooFine);
    }
    let mut mesh = Mesh { points: shape.points.clone(), triangles: shape.triangles.clone() };
    mesh.split(about, &mut HashSet::new())?;
    let mesh = mesh.tidied();
    let edges = mesh.edges();
    // One surface without a hole through it, or it has no two ends.
    if mesh.points.len() + mesh.triangles.len() != edges.len() + 2 {
        return Err(Unfit::NotAWire);
    }
    let mut near: Vec<Vec<(u32, f64)>> = vec![Vec::new(); mesh.points.len()];
    for (a, b) in edges.keys() {
        let way = distance(mesh.points[*a as usize], mesh.points[*b as usize]);
        near[*a as usize].push((*b, way));
        near[*b as usize].push((*a, way));
    }
    stop.check()?;
    let one = furthest(&ways(&near, 0));
    let from = ways(&near, one);
    let other = furthest(&from);
    let far = from[other];
    if !far.is_finite() {
        return Err(Unfit::NotAWire);
    }
    // Rings around the wire, each as far along the surface from the one end.
    let count = (far / about).floor() as usize;
    let mut sums = vec![([0.0; 3], 0.0); count];
    for t in &mesh.triangles {
        let ways = t.map(|v| from[v as usize]);
        let (low, high) = (ways.iter().copied().fold(f64::INFINITY, f64::min), ways.iter().copied().fold(0.0, f64::max));
        for (ring, (sum, share)) in sums.iter_mut().enumerate().skip((low / about) as usize).take_while(|(r, _)| *r as f64 * about <= high) {
            let level = ring as f64 * about;
            let mut cuts = Vec::with_capacity(2);
            for i in 0..3 {
                let (a, b) = (ways[i], ways[(i + 1) % 3]);
                if (a < level) != (b < level) {
                    cuts.push(mix(mesh.points[t[i] as usize], mesh.points[t[(i + 1) % 3] as usize], (level - a) / (b - a)));
                }
            }
            if let [a, b] = cuts[..] {
                let long = distance(a, b);
                *sum = add(*sum, scale(mix(a, b, 0.5), long));
                *share += long;
            }
        }
    }
    // The first and the last rings go round an end and not round the wire.
    let rings: Vec<P> = sums.iter().skip(3).filter(|(_, share)| *share > 0.0).map(|(sum, share)| scale(*sum, 1.0 / share)).collect();
    let rings = &rings[..rings.len().saturating_sub(3)];
    if rings.len() < 3 {
        return Err(Unfit::NotAWire);
    }
    // A ring that goes the shortest way leans over in a bend, and its middle is not that of the wire. A straight cut has it.
    let mut rings = rings.to_vec();
    let corners = Edges::new(&mesh);
    for _ in 0..3 {
        stop.check()?;
        let before = rings.clone();
        for i in 0..rings.len() {
            let way = unit(sub(before[(i + 1).min(rings.len() - 1)], before[i.saturating_sub(1)]));
            if let Some(middle) = corners.middle(before[i], way) {
                rings[i] = middle;
            }
        }
    }
    let last = rings.len() - 1;
    let mut path = corners.on(rings[0], rings[1], about);
    path.reverse();
    path.extend_from_slice(&rings);
    path.extend(corners.on(rings[last], rings[last - 1], about));
    let length: f64 = path.windows(2).map(|pair| distance(pair[0], pair[1])).sum();
    let spacing = if spacing.is_finite() { spacing.max(length / MOST) } else { length };
    let steps = (length / spacing).round().max(1.0) as usize;
    Ok(Wire { points: spread(&path, length, steps), radius: (shape.volume() / (std::f64::consts::PI * length)).sqrt(), length })
}

/// A surface and which triangles meet at its edges, to follow a cut round it.
struct Edges<'a> {
    mesh: &'a Mesh,
    surface: Surface,
    beside: HashMap<(u32, u32), u32>,
}

impl<'a> Edges<'a> {
    fn new(mesh: &'a Mesh) -> Self {
        let sides = |(i, t): (usize, &[u32; 3])| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])].map(|side| (side, i as u32));
        let beside = mesh.triangles.iter().enumerate().flat_map(sides).collect();
        Self { mesh, surface: Surface::new(&mesh.points, &mesh.triangles), beside }
    }

    /// From one point of the middle to the end of the wire, step by step.
    fn on(&self, at: P, before: P, about: f64) -> Vec<P> {
        let mut path = Vec::new();
        let (mut at, mut way) = (at, unit(sub(at, before)));
        // The rings that were left out took up no more than this.
        for _ in 0..64 {
            let next = add(at, scale(way, 0.5 * about));
            let Some(next) = self.surface.holds(next).then(|| self.middle(next, way)).flatten() else { break };
            way = unit(add(way, unit(sub(next, at))));
            at = next;
            path.push(at);
        }
        let mut end: Option<f64> = None;
        self.surface.crossings(at, way, |far, _, leaves| {
            if leaves {
                end = Some(end.map_or(far, |end| end.min(far)));
            }
        });
        path.extend(end.map(|far| add(at, scale(way, far))));
        path
    }

    /// The middle of the area where a plane cuts the wire at `at`.
    fn middle(&self, at: P, normal: P) -> Option<P> {
        let above = |v: u32| dot(sub(self.mesh.points[v as usize], at), normal);
        // Some way across to the surface, and from there round.
        let aside = cross(normal, if normal[0].abs() < 0.6 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] });
        let mut first: Option<(f64, usize)> = None;
        self.surface.crossings(at, aside, |far, face, _| {
            if first.is_none_or(|(before, _)| far < before) {
                first = Some((far, face));
            }
        });
        // The face is made of triangles that lie together, and one of them is cut.
        let face = &self.surface.faces()[first?.1];
        let mut start = face.name as u32;
        let is_cut = |t: u32| {
            let sides = self.mesh.triangles[t as usize].map(|v| above(v) >= 0.0);
            sides.contains(&true) && sides.contains(&false)
        };
        if !is_cut(start) {
            let spot = add(at, scale(aside, first?.0));
            let near = |t: &u32| {
                let corners = self.mesh.triangles[*t as usize].map(|v| self.mesh.points[v as usize]);
                distance(scale(add(corners[0], add(corners[1], corners[2])), 1.0 / 3.0), spot)
            };
            start = (0..self.mesh.triangles.len() as u32).filter(|t| is_cut(*t)).min_by(|a, b| near(a).total_cmp(&near(b)))?;
        }
        let mut around: Vec<P> = Vec::new();
        let mut t = start;
        for _ in 0..self.mesh.triangles.len() {
            // Out over the edge that goes from below to above.
            let [a, b, c] = self.mesh.triangles[t as usize];
            let (a, b) = [(a, b), (b, c), (c, a)].into_iter().find(|(a, b)| above(*a) < 0.0 && above(*b) >= 0.0)?;
            around.push(mix(self.mesh.points[a as usize], self.mesh.points[b as usize], above(a) / (above(a) - above(b))));
            t = *self.beside.get(&(b, a))?;
            if t == start {
                break;
            }
        }
        let (mut sum, mut whole) = ([0.0; 3], 0.0);
        for (i, a) in around.iter().enumerate() {
            let b = around[(i + 1) % around.len()];
            let area = dot(cross(sub(*a, at), sub(b, at)), normal);
            sum = add(sum, scale(add(sub(*a, at), sub(b, at)), area / 3.0));
            whole += area;
        }
        (whole != 0.0).then(|| add(at, scale(sum, 1.0 / whole)))
    }
}

/// Points along a path, the same way apart, with its ends.
fn spread(path: &[P], length: f64, steps: usize) -> Vec<P> {
    let step = length / steps as f64;
    let mut points = vec![path[0]];
    let mut gone = 0.0;
    for pair in path.windows(2) {
        let way = distance(pair[0], pair[1]);
        while points.len() < steps && points.len() as f64 * step <= gone + way {
            points.push(mix(pair[0], pair[1], (points.len() as f64 * step - gone) / way));
        }
        gone += way;
    }
    points.extend(path.last());
    points
}

fn furthest(ways: &[f64]) -> usize {
    (0..ways.len()).fold(0, |best, i| if ways[i] > ways[best] { i } else { best })
}

/// The shortest way along edges from one point to every other.
fn ways(near: &[Vec<(u32, f64)>], start: usize) -> Vec<f64> {
    let mut ways = vec![f64::INFINITY; near.len()];
    ways[start] = 0.0;
    // Lengths of at least zero order the same as their bits.
    let mut waiting = BinaryHeap::from([Reverse((0u64, start))]);
    while let Some(Reverse((way, at))) = waiting.pop() {
        let way = f64::from_bits(way);
        if way > ways[at] {
            continue;
        }
        for (next, step) in &near[at] {
            let there = way + step;
            if there < ways[*next as usize] {
                ways[*next as usize] = there;
                waiting.push(Reverse((there.to_bits(), *next as usize)));
            }
        }
    }
    ways
}
