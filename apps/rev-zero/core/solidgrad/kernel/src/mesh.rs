// Changed for Rev0, as README.md beside `src` says.
//! Triangle meshes with exact rates.
//!
//! Every mesh point follows a rule that depends smoothly on the shape. Corners
//! are vertices. Points along an edge divide its length evenly. Points inside
//! a face are midpoints in the surface's own coordinates. A shape built again
//! with slightly different parameters gives points by the same rules, so the
//! rates are those of the mesh and not of an approximation to it.

use crate::chart::{lay_out, Chart, Rim};
use crate::curve::Sample;
use crate::error::{Error, Result};
use crate::measure::{gauss, slopes};
use crate::patch::{way, Corner, Loop, Patch, Way};
use crate::scalar::Var;
use crate::solid::{Edge, Face, Solid, SurfaceRecord};
use crate::stop;
use crate::surface::{Kind, Surface};
use crate::tape::{Tape, Terms, Terms3};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, P};
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap, HashMap, HashSet};
use std::f64::consts::{FRAC_PI_2, TAU};
use std::sync::Arc;

/// Points per stretch of an edge when its motion is integrated.
const ORDER: usize = 8;
/// The most times that the points of an edge are multiplied where edges nearly
/// meet.
const FINEST: usize = 64;
/// Fewer sides to a circle than this can be too few to follow a face at all.
const COARSE: usize = 12;
/// How many times longer than asked an edge inside a face may be. Repeated halving
/// often gives simple fractions, so this is not one.
const LONGEST: f64 = 1.27;

/// A closed triangle mesh of a solid.
#[derive(Clone, Debug)]
pub struct Mesh {
    pub positions: Vec<P>,
    pub triangles: Vec<[u32; 3]>,
    /// The face of the solid that each triangle belongs to.
    pub triangle_faces: Vec<u32>,
    /// Exact outward normals. Faces do not share them.
    pub normals: Vec<P>,
    /// Indices into `normals`, corner for corner.
    pub normal_triangles: Vec<[u32; 3]>,
    pub rates: MeshRates,
    layout: Arc<Layout>,
}

/// Everything about a mesh that does not depend on where the shape is: which
/// points there are, the rule behind each and how they are connected.
#[derive(Debug)]
struct Layout {
    signature: u64,
    /// Parts of each edge.
    shares: Vec<Vec<f64>>,
    /// Points of each edge.
    runs: Vec<Vec<usize>>,
    faces: Vec<Piece>,
}

/// The layout of one face. Nodes are its edge points loop by loop, followed by
/// inner points.
#[derive(Debug)]
enum Piece {
    /// Inner points are midpoints of two earlier nodes, some laps away.
    Sheet {
        /// Where the first node of each loop is, to within half a lap.
        begins: Vec<[f64; 2]>,
        /// How many parts lie between the edges at each corner on a tip.
        fans: Vec<usize>,
        chart: Chart,
        middles: Vec<[Corner; 2]>,
        tris: Vec<[usize; 3]>,
    },
    /// Inner points keep their direction from the centre.
    Ball {
        /// Directions in the frame the surface was made with.
        inner: Vec<P>,
        tris: Vec<[usize; 3]>,
    },
}

/// How mesh points and normals move with the design parameters.
#[derive(Clone, Debug)]
pub struct MeshRates {
    tape: Tape,
    /// Where each coordinate's rate is kept.
    positions: Vec<[u32; 3]>,
    normals: Vec<[u32; 3]>,
    /// The rate of every tape input in every design parameter.
    inputs: Vec<Vec<f64>>,
    /// How the whole mesh moves with each parameter, on top of that.
    drift: Vec<P>,
    /// Parameters that would tear the mesh.
    pub undefined: Vec<usize>,
}

impl Mesh {
    /// The same mesh somewhere else.
    pub fn shifted(mut self, by: &[Var; 3]) -> Mesh {
        let to = by.each_ref().map(|x| x.v);
        self.positions.iter_mut().for_each(|p| *p = add(p, &to));
        let count = by.iter().map(|x| x.d.len()).max().unwrap_or(0);
        let drift = &mut self.rates.drift;
        drift.resize(drift.len().max(count), [0.0; 3]);
        for (k, x) in by.iter().enumerate() {
            x.d.iter()
                .zip(drift.iter_mut())
                .for_each(|(d, w)| w[k] += d);
        }
        self
    }
}

impl MeshRates {
    /// Rates of all positions and normals in one design parameter.
    pub fn forward(&self, parameter: usize) -> (Vec<P>, Vec<P>) {
        let all = match self.inputs.get(parameter) {
            Some(d) => self.tape.forward(d),
            None => vec![0.0; self.tape.len()],
        };
        let read = |at: &Vec<[u32; 3]>| -> Vec<P> {
            let get = |i: &[u32; 3]| i.map(|i| all[i as usize]);
            at.iter().map(get).collect()
        };
        let mut moves = read(&self.positions);
        if let Some(d) = self.drift.get(parameter) {
            moves.iter_mut().for_each(|p| *p = add(p, d));
        }
        (moves, read(&self.normals))
    }

    /// Gradient in every design parameter from the gradient in the positions
    /// and, unless empty, the normals.
    pub fn backward(&self, positions: &[P], normals: &[P]) -> Vec<f64> {
        let mut bar = vec![0.0; self.tape.len()];
        let pairs = self.positions.iter().zip(positions);
        for (at, g) in pairs.chain(self.normals.iter().zip(normals)) {
            (0..3).for_each(|k| bar[at[k] as usize] += g[k]);
        }
        let bar = self.tape.backward(bar);
        let sum = |d: &Vec<f64>| d.iter().zip(&bar).map(|(d, b)| d * b).sum();
        let mut out: Vec<f64> = self.inputs.iter().map(sum).collect();
        out.resize(out.len().max(self.drift.len()), 0.0);
        let whole = positions.iter().fold([0.0; 3], |a, g| add(&a, g));
        for (o, d) in out.iter_mut().zip(&self.drift) {
            *o += dot(d, &whole);
        }
        out
    }
}

/// Mesh points along one edge, in its own direction.
struct Run {
    /// Both ends included. A closed edge repeats its first point.
    points: Vec<usize>,
}

/// The midpoints and triangles of a face.
type Division = (Vec<[Corner; 2]>, Vec<[usize; 3]>);

/// What fixes the first point of a closed edge.
enum Anchor {
    /// The half plane `u = 0` of a surface around which the edge goes.
    Zero(usize),
    /// The plane through the edge's centroid with this normal.
    Middle(P),
}

/// What the first attempts at a mesh showed.
struct Plan {
    /// Whether the mesh is asked how it moves with each parameter.
    rates: bool,
    /// How many times more points each edge gets.
    finer: Vec<usize>,
    /// Pairs of points, lower first, that no side inside a face may join.
    split: HashSet<[usize; 2]>,
    /// Places on edges at which they need points.
    beside: HashMap<usize, Vec<Side>>,
}

/// A stretch of an edge that runs beside another edge.
struct Side {
    sign: f64,
    /// The parameters of the points, along the way that `sign` tells.
    places: Vec<f64>,
}

/// A way along an edge from a place on it, and how far that goes at most.
struct Leg {
    edge: usize,
    from: f64,
    sign: f64,
    room: f64,
}

struct Builder<'a> {
    solid: &'a Solid,
    /// Largest turn of a direction across a mesh edge, for each surface.
    steps: Vec<f64>,
    /// Whether nothing on the solid changes with a parameter, so that no rates are needed.
    still: bool,
    /// How many times more points each edge gets.
    plan: &'a Plan,
    /// The layout to follow, or else one is chosen.
    like: Option<&'a Layout>,
    /// For each surface.
    rulers: Vec<[Ruler; 2]>,
    shares: Vec<Vec<f64>>,
    pieces: Vec<Piece>,
    positions: Vec<P>,
    /// Tape places of position rates.
    rates: Vec<[u32; 3]>,
    tape: Tape,
    /// First tape input of each surface, and which inputs ever change.
    base: Vec<usize>,
    live: Vec<bool>,
    normals: Vec<P>,
    normal_rates: Vec<[u32; 3]>,
    triangles: Vec<[u32; 3]>,
    normal_triangles: Vec<[u32; 3]>,
    faces: Vec<u32>,
}

/// Angle between unit vectors, accurate when it is small.
fn angle(a: &P, b: &P) -> f64 {
    2.0 * (0.5 * dist(a, b)).min(1.0).asin()
}

fn axis(k: usize) -> P {
    std::array::from_fn(|m| (m == k) as u8 as f64)
}

/// Counts the smooth pieces of a freeform surface along `u` or `v`. A mesh edge
/// should not pass over a whole piece, where it could miss a wave. A piece that
/// turns less than the mesh allows counts for that share only, but never for
/// nothing: a flat piece still needs points that show how it would bend, if anybody asks.
struct Ruler {
    marks: Vec<(f64, f64)>,
    /// Whether the end is the start of another lap.
    closed: bool,
}

impl Ruler {
    fn new(s: &Surface, k: usize, step: f64, rates: bool) -> Self {
        let (along, across) = (s.breaks(k), s.breaks(1 - k));
        let normal = |t: f64, other: f64| {
            let q = if k == 0 { [t, other] } else { [other, t] };
            s.upright(q[0], q[1])
        };
        let pieces = along.len().saturating_sub(1) as f64;
        let whole = along.last().unwrap_or(&0.0) - along.first().unwrap_or(&0.0);
        let least = (TAU / step / 6.0 / pieces).max(if rates { 0.5 } else { 0.0 });
        let mut count = 0.0;
        let mut marks: Vec<_> = along.first().map(|t| (*t, 0.0)).into_iter().collect();
        for w in along.windows(2) {
            let mut most: f64 = 0.0;
            for x in across.windows(2) {
                for share in [0.0, 0.5, 1.0] {
                    let other = x[0] + share * (x[1] - x[0]);
                    let [a, m, b] = [w[0], 0.5 * (w[0] + w[1]), w[1]].map(|t| normal(t, other));
                    most = most.max(angle(&a, &m) + angle(&m, &b));
                }
            }
            // Two knots that nearly coincide need no points of their own.
            let share = (w[1] - w[0]) * pieces / whole;
            count += (most / step).min(1.0).max(least * (16.0 * share).min(1.0));
            marks.push((w[1], count));
        }
        Ruler {
            marks,
            closed: s.net.as_ref().is_some_and(|n| n.grid.closed[k]),
        }
    }

    /// Into how many equal parts to divide a stretch, at least `count`, so that none
    /// passes over a whole piece.
    fn parts(&self, from: f64, to: f64, mut count: usize) -> usize {
        loop {
            let at = |i: usize| self.at(from + (to - from) * i as f64 / count as f64);
            if (0..count).all(|i| (at(i + 1) - at(i)).abs() <= 1.0) || count > 100_000 {
                return count;
            }
            count += count.div_ceil(8);
        }
    }

    fn at(&self, t: f64) -> f64 {
        let b = &self.marks;
        if b.is_empty() {
            return 0.0;
        }
        let (first, last) = (b[0], b[b.len() - 1]);
        let turn = last.0 - first.0;
        let laps = if self.closed {
            ((t - first.0) / turn).floor()
        } else {
            0.0
        };
        let t = t - laps * turn;
        let i = b.partition_point(|x| x.0 <= t).clamp(1, b.len() - 1);
        let (lo, hi) = (b[i - 1], b[i]);
        laps * last.1 + lo.1 + (t - lo.0) / (hi.0 - lo.0) * (hi.1 - lo.1)
    }

    /// The count between two near places, the short way around.
    fn gap(&self, a: f64, b: f64) -> f64 {
        let gap = (self.at(a) - self.at(b)).abs();
        match self.marks.last() {
            Some((_, all)) if self.closed => gap.min(all - gap).max(0.0),
            _ => gap,
        }
    }
}

/// Divide an edge into equal parts and halve those that turn too far. `turned`
/// lists how far the edge has turned at some distances along it. Returns the
/// ends of the parts as shares of the length.
fn halved(count: usize, turned: &[(f64, f64)], step: f64) -> Vec<f64> {
    let length = turned[turned.len() - 1].0;
    let at = |share: f64| {
        let x = share * length;
        let k = turned
            .partition_point(|t| t.0 < x)
            .clamp(1, turned.len() - 1);
        let ((a, from), (b, to)) = (turned[k - 1], turned[k]);
        let part = if b > a { (x - a) / (b - a) } else { 1.0 };
        from + (to - from) * part.clamp(0.0, 1.0)
    };
    let mut out = vec![0.0];
    let mut todo: Vec<(f64, f64, usize)> = (0..count)
        .rev()
        .map(|k| (k as f64 / count as f64, (k + 1) as f64 / count as f64, 0))
        .collect();
    while let Some((a, b, depth)) = todo.pop() {
        if depth < 30 && at(b) - at(a) > LONGEST * step {
            let mid = 0.5 * (a + b);
            todo.extend([(mid, b, depth + 1), (a, mid, depth + 1)]);
        } else {
            out.push(b);
        }
    }
    out
}

impl Solid {
    /// A closed mesh in which a full circle has at least `segments` sides.
    pub fn mesh(&self, segments: usize) -> Result<Mesh> {
        self.mesh_each(segments, &[])
    }

    /// A closed mesh in which a full circle on each surface has at least as many sides as
    /// `each` says, and never more than `segments`. Edges follow the finer of their two sides.
    pub fn mesh_each(&self, segments: usize, each: &[usize]) -> Result<Mesh> {
        self.planned(segments, each, true)
    }

    /// The same mesh, which does not say how it moves with any parameter. Each point of a fitted
    /// surface depends on thousands of numbers, and the record of that can take gigabytes.
    pub fn mesh_still(&self, segments: usize, each: &[usize]) -> Result<Mesh> {
        self.planned(segments, each, false)
    }

    fn planned(&self, segments: usize, each: &[usize], rates: bool) -> Result<Mesh> {
        let mut last = Error::InvalidInput("a circle needs at least three sides");
        if segments < 3 {
            return Err(last);
        }
        // Edges that nearly meet can need finer points than their own shape.
        // Then only the edges around the face that needs it get them.
        let mut plan = Plan {
            rates,
            finer: vec![1; self.edges.len()],
            split: HashSet::new(),
            beside: HashMap::new(),
        };
        loop {
            let mut failed = Vec::new();
            match self.mesh_at(segments, each, &plan, None, &mut failed) {
                Err(e @ Error::Inconsistent(_)) => last = e,
                Err(e) => return Err(e),
                Ok(mesh) => {
                    let (inner, around) = self.shared_sides(&mesh);
                    if inner.is_empty() && around.is_empty() {
                        return Ok(mesh);
                    }
                    last = Error::Inconsistent("two walls of the mesh share a side");
                    if around.is_empty() && inner.iter().any(|w| !plan.split.contains(w)) {
                        plan.split.extend(inner);
                        continue;
                    }
                    failed = around;
                    if failed.is_empty() {
                        let ends: HashSet<usize> = inner.into_iter().flatten().collect();
                        let runs = mesh.layout.runs.iter().enumerate();
                        let near = runs.filter(|(_, r)| r.iter().any(|p| ends.contains(p)));
                        failed = near.map(|(i, _)| i).collect();
                    }
                }
            }
            // Edges that leave a place in the same direction are close together for a while.
            // Only with points side by side do they not cross each other.
            let known = plan.beside.keys().copied();
            let edges: Vec<usize> = failed.iter().copied().chain(known).collect();
            let beside = self.beside(&edges, &plan, segments);
            let known = |(e, sides): (&usize, &Vec<Side>)| {
                plan.beside.get(e).is_some_and(|k| k.len() >= sides.len())
            };
            if !beside.iter().all(known) {
                plan.beside = beside;
                plan.split.clear();
                continue;
            }
            let around = failed;
            let finer = &mut plan.finer;
            let most = around.iter().map(|&e| finer[e]).max().unwrap_or(FINEST);
            // Finer edges do not help a face that is itself too coarse.
            if segments < COARSE && (around.is_empty() || most >= 4) {
                return self.mesh_each(2 * segments, &[]);
            }
            if most >= FINEST {
                break;
            }
            around.iter().for_each(|&e| finer[e] = 2 * most);
            let ends: Vec<usize> = plan.beside.keys().copied().collect();
            plan.beside = self.beside(&ends, &plan, segments);
            // Points get other numbers.
            plan.split.clear();
        }
        Err(last)
    }

    /// For edges that leave one place in the same direction, or pass close by each other: the
    /// places at which they need points, until they are as far apart as those points.
    fn beside(&self, edges: &[usize], plan: &Plan, segments: usize) -> HashMap<usize, Vec<Side>> {
        let mut edges = edges.to_vec();
        edges.sort();
        edges.dedup();
        let near = 1e-9 * self.bounds.diagonal();
        let length = |e: usize| self.edges[e].range.1 - self.edges[e].range.0;
        let at = |way: &Leg, far: f64| self.at(way.edge, way.from + way.sign * far);
        // How far points on an edge are apart that bends as it does here.
        let step = |way: &Leg, first: &Sample| -> Option<f64> {
            let far = 1e-4 * length(way.edge);
            let ahead = at(way, far).ok()?;
            let bend = dist(&first.tangent, &ahead.tangent) / far;
            let finer = plan.finer[way.edge] as f64;
            let step = TAU / (segments as f64 * finer * bend.max(1e-300));
            Some(step.min(length(way.edge) / (3.0 * finer)))
        };
        let mut starts = Vec::new();
        for &edge in &edges {
            let (from, to) = self.edges[edge].range;
            if self.edges[edge].ends.is_none() {
                continue;
            }
            for (from, sign) in [(from, 1.0), (to, -1.0)] {
                let room = length(edge);
                let way = Leg {
                    edge,
                    from,
                    sign,
                    room,
                };
                if let Ok(x) = at(&way, 0.0) {
                    starts.push((way, x));
                }
            }
        }
        let mut groups: Vec<Vec<(Leg, Sample)>> = Vec::new();
        for (way, x) in starts {
            let leaves = |w: &Leg, x: &Sample| scale(&x.tangent, &w.sign);
            let same = |g: &&mut Vec<(Leg, Sample)>| {
                let turn = dist(&leaves(&g[0].0, &g[0].1), &leaves(&way, &x));
                dist(&g[0].1.p, &x.p) <= near && turn < 1e-4
            };
            match groups.iter_mut().find(same) {
                Some(g) => g.push((way, x)),
                None => groups.push(vec![(way, x)]),
            }
        }
        groups.retain(|g| g.len() > 1);
        // Unless edges that leave a place together also meet again, one may end beside another.
        let mut ends: HashMap<usize, usize> = HashMap::new();
        for (way, _) in groups.iter().flatten() {
            *ends.entry(way.edge).or_default() += 1;
        }
        for (way, _) in groups.iter_mut().flatten() {
            way.room = length(way.edge) / ends[&way.edge] as f64;
        }
        for (i, &a) in edges.iter().enumerate() {
            for &b in &edges[i + 1..] {
                for (x, y) in self.close_by([a, b], plan, segments) {
                    let ahead = dot(&x.1.tangent, &y.1.tangent).signum();
                    for way in [1.0, -1.0] {
                        let side = |edge: usize, (from, x): &(f64, Sample), sign: f64| {
                            let (lo, hi) = self.edges[edge].range;
                            let room = if self.edges[edge].ends.is_none() {
                                0.4 * (hi - lo)
                            } else if sign > 0.0 {
                                hi - from
                            } else {
                                from - lo
                            };
                            (
                                Leg {
                                    edge,
                                    from: *from,
                                    sign,
                                    room,
                                },
                                *x,
                            )
                        };
                        groups.push(vec![side(a, &x, way), side(b, &y, way * ahead)]);
                    }
                }
            }
        }
        let mut out: HashMap<usize, Vec<Side>> = HashMap::new();
        for group in groups {
            let steps = group.iter().filter_map(|(w, x)| step(w, x));
            let step = steps.fold(f64::INFINITY, f64::min);
            let room = group.iter().map(|g| g.0.room).fold(f64::INFINITY, f64::min);
            // Whether the edge already has points there that lie beside others.
            let done = |(way, _): &(Leg, Sample)| {
                let ahead = way.from + 0.1 * way.sign * step;
                let within = |side: &Side| {
                    let last = side.places[side.places.len() - 1];
                    (side.places[0] - ahead) * (last - ahead) <= 0.0
                };
                out.get(&way.edge)
                    .is_some_and(|sides: &Vec<Side>| sides.iter().any(within))
            };
            if room < 1e-3 * step || group.iter().all(done) {
                continue;
            }
            let mut rows = vec![vec![0.0]; group.len()];
            for k in 1..=200 {
                // An edge that ends on the way has a point there.
                let far = k as f64 * step;
                let far = if far > room - 0.4 * step { room } else { far };
                let mut points: Vec<P> = Vec::new();
                for ((way, _), row) in group.iter().zip(&mut rows) {
                    // On the other edges the point is the foot of the first one.
                    let mut to = far;
                    for _ in 0..if points.is_empty() { 0 } else { 20 } {
                        let Ok(x) = at(way, to) else { break };
                        let more = way.sign * dot(&sub(&points[0], &x.p), &x.tangent);
                        to = (to + more).clamp(far - 0.5 * step, way.room.min(far + 0.5 * step));
                        if more.abs() < 1e-13 * step {
                            break;
                        }
                    }
                    let Ok(x) = at(way, to) else { break };
                    points.push(x.p);
                    row.push(to);
                }
                if points.len() < group.len() {
                    rows.iter_mut().for_each(|r| r.truncate(k));
                    break;
                }
                let apart = |i: usize| points[..i].iter().all(|p| dist(p, &points[i]) > 0.4 * step);
                if far == room || (1..points.len()).all(apart) {
                    break;
                }
            }
            for ((way, _), row) in group.into_iter().zip(rows) {
                let places = row.iter().map(|far| way.from + way.sign * far).collect();
                let sign = way.sign;
                out.entry(way.edge).or_default().push(Side { sign, places });
            }
        }
        out
    }

    /// The parameter as it is on an edge: a closed one goes around, and others end.
    fn along(&self, edge: usize, t: f64) -> f64 {
        let (lo, hi) = self.edges[edge].range;
        if (lo..=hi).contains(&t) {
            t
        } else if self.edges[edge].ends.is_none() {
            lo + (t - lo).rem_euclid(hi - lo)
        } else {
            t.clamp(lo, hi)
        }
    }

    fn at(&self, edge: usize, t: f64) -> Result<Sample> {
        self.sample(&self.edges[edge], self.along(edge, t))
    }

    /// Where two edges pass by each other in the same direction and so close that their
    /// chords could cross.
    fn close_by(
        &self,
        pair: [usize; 2],
        plan: &Plan,
        segments: usize,
    ) -> Vec<((f64, Sample), (f64, Sample))> {
        let row = |e: usize| -> Vec<(f64, Sample)> {
            let edge = &self.edges[e];
            let n = 4 * segments.min(64);
            let (from, to) = edge.range;
            let place = |k: usize| from + (to - from) * k as f64 / n as f64;
            (0..=n)
                .filter_map(|k| Some((place(k), self.sample(edge, place(k)).ok()?)))
                .collect()
        };
        let [a, b] = pair.map(row);
        let size = self.bounds.diagonal();
        let finer = pair.map(|e| plan.finer[e]).into_iter().min().unwrap_or(1);
        let turn = TAU / (segments * finer) as f64;
        // Go to the foot on the other edge.
        let foot = |y: &(f64, Sample), p: &P| -> Option<(f64, Sample)> {
            let mut y = *y;
            for _ in 0..20 {
                let more = dot(&sub(p, &y.1.p), &y.1.tangent);
                let t = self.along(pair[1], y.0 + more);
                y = (t, self.at(pair[1], t).ok()?);
                if more.abs() < 1e-14 * size {
                    break;
                }
            }
            Some(y)
        };
        let nearest = |x: &P| {
            let far = |s: &(f64, Sample)| dist(&s.1.p, x);
            let first = b.iter().min_by(|s, t| far(s).total_cmp(&far(t)))?;
            foot(first, x)
                .filter(|y| far(y) < far(first))
                .or(Some(*first))
        };
        let feet: Vec<_> = a.iter().filter_map(|s| nearest(&s.1.p)).collect();
        let mut out: Vec<((f64, Sample), (f64, Sample))> = Vec::new();
        if feet.len() != a.len() || a.len() < 3 {
            return out;
        }
        let gaps: Vec<f64> = a
            .iter()
            .zip(&feet)
            .map(|(x, y)| dist(&x.1.p, &y.1.p))
            .collect();
        let round = self.edges[pair[0]].ends.is_none();
        for k in 0..a.len() {
            let beside = [k.checked_sub(1), Some(k + 1)];
            let mut beside = beside.iter().flatten().filter_map(|&k| gaps.get(k));
            if beside.any(|g| gaps[k] > *g) || gaps[k] > size / segments as f64 {
                continue;
            }
            let (mut x, mut y) = (a[k], feet[k]);
            // The smallest gap between the neighbours. Curves that touch in more than their
            // direction come closer so slowly that steps toward it would hardly move.
            let next = a[1].0 - a[0].0;
            let (mut lo, mut hi) = (a[k].0 - next, a[k].0 + next);
            if !round {
                (lo, hi) = (lo.max(a[0].0), hi.min(a[a.len() - 1].0));
            }
            for _ in 0..60 {
                let parts = [0.382, 0.618].map(|part| lo + part * (hi - lo));
                let ways = parts.map(|t| {
                    let x = self.at(pair[0], t).ok()?;
                    let y = foot(&y, &x.p)?;
                    Some((dist(&x.p, &y.1.p), (t, x), y))
                });
                let [Some(p), Some(q)] = ways else { break };
                if p.0 < q.0 {
                    (hi, x, y) = (parts[1], p.1, p.2);
                } else {
                    (lo, x, y) = (parts[0], q.1, q.2);
                }
            }
            // An end that is as close is better, as it has a point anyway.
            let least = dist(&x.1.p, &y.1.p) + 1e-10 * size;
            for end in [&a[0], &a[a.len() - 1]] {
                let foot = foot(&y, &end.1.p).filter(|f| dist(&f.1.p, &end.1.p) < least);
                if let Some(foot) = foot.filter(|_| dist(&end.1.p, &x.1.p) < next) {
                    (x, y) = (*end, foot);
                }
            }
            let ends = |e: usize, t: f64| {
                let (lo, hi) = self.edges[e].range;
                self.edges[e].ends.is_some() && (t - lo).min(hi - t) < 1e-3 * (hi - lo)
            };
            let level = dot(&x.1.tangent, &y.1.tangent).abs();
            let step = (a[1].0 - a[0].0).max(b[1].0 - b[0].0);
            let new = out.iter().all(|o| (o.0 .0 - x.0).abs() > step);
            if new
                && !(ends(pair[0], x.0) && ends(pair[1], y.0))
                && level > turn.min(1.0).cos()
                && dist(&x.1.p, &y.1.p) < turn * step
            {
                out.push((x, y));
            }
        }
        out
    }

    /// The mesh that a mesh of a similar solid becomes when that solid turns
    /// into this one. It has the same points and triangles in the same order.
    /// Fails if the solids are connected differently or triangles turn over.
    pub fn mesh_like(&self, other: &Mesh) -> Result<Mesh> {
        if self.signature() != other.layout.signature {
            return Err(Error::InvalidInput("the solids are connected differently"));
        }
        let same = vec![1; self.edges.len()];
        let plan = Plan {
            rates: true,
            finer: same,
            split: HashSet::new(),
            beside: HashMap::new(),
        };
        self.mesh_at(3, &[], &plan, Some(&other.layout), &mut vec![])
    }

    /// Pairs of points that more than two triangles join. Where a wall is much
    /// thinner than the mesh is fine, both of its faces can run straight from
    /// one point to another. Returns pairs that lie inside faces, and edges that
    /// join the same two points as another edge does.
    fn shared_sides(&self, m: &Mesh) -> (Vec<[usize; 2]>, Vec<usize>) {
        let mut uses: HashMap<[usize; 2], usize> = HashMap::new();
        for t in &m.triangles {
            for k in 0..3 {
                let (a, b) = (t[k] as usize, t[(k + 1) % 3] as usize);
                *uses.entry([a.min(b), a.max(b)]).or_default() += 1;
            }
        }
        uses.retain(|_, n| *n > 2);
        let mut inner: Vec<_> = uses.into_keys().collect();
        inner.sort();
        let mut around = Vec::new();
        if !inner.is_empty() {
            let mut first: HashMap<[usize; 2], usize> = HashMap::new();
            for (i, points) in m.layout.runs.iter().enumerate() {
                for w in points.windows(2) {
                    let pair = [w[0].min(w[1]), w[0].max(w[1])];
                    if let Some(other) = first.insert(pair, i) {
                        around.extend([other, i]);
                    }
                }
            }
        }
        (inner, around)
    }

    /// `failed` gets the edges around a face that could not be meshed.
    fn mesh_at(
        &self,
        segments: usize,
        each: &[usize],
        plan: &Plan,
        like: Option<&Layout>,
        failed: &mut Vec<usize>,
    ) -> Result<Mesh> {
        let mut base = Vec::new();
        let mut live = Vec::new();
        for s in &self.surfaces {
            base.push(live.len());
            live.extend(
                s.source
                    .params()
                    .iter()
                    .map(|p: &Var| p.d.iter().any(|d| *d != 0.0)),
            );
        }
        let vertices = live.len();
        let count = if plan.rates { self.parameters() } else { 0 };
        let still = count == 0;
        live.resize(vertices + 3 * self.vertices.len(), true);
        let sides = |s: usize| each.get(s).map_or(segments, |n| (*n).clamp(3, segments));
        let steps: Vec<f64> = (0..self.surfaces.len())
            .map(|s| TAU / sides(s) as f64)
            .collect();
        let ruler = |(s, step): (&SurfaceRecord, &f64)| {
            [0, 1].map(|k| Ruler::new(&s.shape, k, *step, plan.rates))
        };
        let mut b = Builder {
            solid: self,
            rulers: self.surfaces.iter().zip(&steps).map(ruler).collect(),
            steps,
            still,
            plan,
            like,
            shares: vec![],
            pieces: vec![],
            positions: self.vertices.iter().map(|v| v.p).collect(),
            rates: (0..self.vertices.len())
                .map(|i| [0, 1, 2].map(|k| (vertices + 3 * i + k) as u32))
                .collect(),
            tape: Tape::new(live.len()),
            base,
            live,
            normals: vec![],
            normal_rates: vec![],
            triangles: vec![],
            normal_triangles: vec![],
            faces: vec![],
        };
        let runs: Vec<Run> = self
            .edges
            .iter()
            .map(|e| b.edge(e))
            .collect::<Result<_>>()?;
        for (i, f) in self.faces.iter().enumerate() {
            b.face(i, f, &runs)
                .inspect_err(|_| failed.extend(f.loops.iter().flatten().map(|c| c.edge)))?;
        }

        let mut inputs = vec![vec![0.0; b.live.len()]; count];
        for (s, base) in self.surfaces.iter().zip(&b.base) {
            for i in 0..s.source.size() {
                let p = s.source.param(i);
                for (d, row) in p.d.iter().zip(&mut inputs) {
                    row[base + i] = *d;
                }
            }
        }
        let mut torn: Vec<bool> = vec![false; count];
        if plan.rates {
            self.kinks.iter().for_each(|k| torn[k.parameter] = true);
        }
        for i in 0..if plan.rates { self.vertices.len() } else { 0 } {
            for (k, w) in self.vertex_rate(i)?.into_iter().enumerate() {
                match w {
                    Some(w) => (0..3).for_each(|m| inputs[k][vertices + 3 * i + m] = w[m]),
                    None => torn[k] = true,
                }
            }
        }
        Ok(Mesh {
            layout: Arc::new(Layout {
                signature: self.signature(),
                shares: b.shares,
                runs: runs.into_iter().map(|r| r.points).collect(),
                faces: b.pieces,
            }),
            positions: b.positions,
            triangles: b.triangles,
            triangle_faces: b.faces,
            normals: b.normals,
            normal_triangles: b.normal_triangles,
            rates: MeshRates {
                tape: b.tape,
                positions: b.rates,
                normals: b.normal_rates,
                inputs,
                drift: vec![],
                undefined: (0..count).filter(|&k| torn[k]).collect(),
            },
        })
    }

    /// A name for each face: its surface, numbered when that has several.
    pub fn face_names(&self) -> Vec<String> {
        let mut seen: HashMap<&str, usize> = HashMap::new();
        let mut out = Vec::new();
        for f in &self.faces {
            let name = self.surfaces[f.surface].name.as_str();
            let k = seen.entry(name).or_insert(0);
            *k += 1;
            out.push(if *k == 1 {
                name.into()
            } else {
                format!("{name}#{k}")
            });
        }
        out
    }

    /// A number that changes when faces, edges or vertices are connected or
    /// named differently, and not when they only move.
    pub fn signature(&self) -> u64 {
        let mut h: u64 = 0xcbf29ce484222325;
        let mut feed = |bytes: &[u8]| {
            for b in bytes.iter().chain(&[0xff]) {
                h = (h ^ *b as u64).wrapping_mul(0x100000001b3);
            }
        };
        for (f, name) in self.faces.iter().zip(self.face_names()) {
            feed(name.as_bytes());
            // Where edges surround a face, `base` depends on how the surface's
            // coordinates happen to be turned.
            feed(&[(f.sense > 0.0) as u8, (f.base && f.loops.is_empty()) as u8]);
            for l in &f.loops {
                for c in l {
                    feed(&(c.edge as u64).to_le_bytes());
                    feed(&[c.forward as u8]);
                }
                feed(b"loop");
            }
        }
        for e in &self.edges {
            let ends = e.ends.map_or([usize::MAX; 2], |v| v);
            ends.iter().for_each(|v| feed(&(*v as u64).to_le_bytes()));
        }
        h
    }
}

impl Builder<'_> {
    fn shape(&self, s: usize) -> &Surface {
        &self.solid.surfaces[s].shape
    }

    /// Adds `w` times a surface parameter, unless it never changes.
    fn param(&self, out: &mut Terms, s: usize, p: usize, w: f64) {
        let i = self.base[s] + p;
        if w != 0.0 && self.live[i] {
            out.push((i as u32, w));
        }
    }

    /// Adds the rate along `g` of the least motion that keeps `p` on both
    /// surfaces that define an edge.
    fn follow(&self, out: &mut Terms, on: [usize; 2], p: &P, g: &P) {
        let feet = on.map(|s| self.shape(s).project(p));
        let [a, b] = feet.map(|q| q.normal);
        let c = dot(&a, &b);
        let det = 1.0 - c * c;
        let (x, y) = (dot(g, &a), dot(g, &b));
        let share = [(x - c * y) / det, (y - c * x) / det];
        for i in 0..2 {
            for r in &self.shape(on[i]).motion(feet[i].u, feet[i].v).rates {
                self.param(out, on[i], r.param, share[i] * dot(&feet[i].normal, &r.p));
            }
        }
    }

    /// Where a closed edge starts, and the rule that fixes that point.
    fn start(&self, e: &Edge) -> Result<(f64, Anchor)> {
        let solid = self.solid;
        // The place between `a` and `b` where `f` changes sign. `up` tells
        // whether it is positive at `b`.
        let find =
            |f: &dyn Fn(f64) -> Result<f64>, mut a: f64, mut b: f64, up: bool| -> Result<f64> {
                for _ in 0..60 {
                    let m = 0.5 * (a + b);
                    if (f(m)? >= 0.0) == up {
                        b = m;
                    } else {
                        a = m;
                    }
                }
                Ok(b)
            };
        for s in e.between.into_iter().chain(e.on) {
            let shape = self.shape(s);
            if !matches!(shape.kind, Kind::Cylinder | Kind::Cone | Kind::Torus) {
                continue;
            }
            let ts = solid.spans_on(e, shape)?;
            let u = |t: f64| -> Result<f64> { Ok(shape.project(&solid.sample(e, t)?.p).u) };
            let mut us: Vec<f64> = ts.iter().map(|t| u(*t)).collect::<Result<_>>()?;
            let total: f64 = us.windows(2).map(|w| shape.u_delta(w[1], w[0])).sum();
            if total.abs() < 0.5 * TAU {
                continue;
            }
            // Both ends are one point, whatever rounding says.
            *us.last_mut().unwrap() = us[0];
            let mut best: Option<(f64, f64)> = None;
            for (w, t) in us.windows(2).zip(ts.windows(2)) {
                let near = w[0].abs() < FRAC_PI_2 && w[1].abs() < FRAC_PI_2;
                if near && (w[0] >= 0.0) != (w[1] >= 0.0) {
                    let t = find(&u, t[0], t[1], w[1] >= 0.0)?;
                    let x = solid.sample(e, t)?;
                    let v = shape.project(&x.p).v;
                    let steep = dot(&x.tangent, &shape.y).abs() > 1e-3;
                    if steep && best.is_none_or(|b| v < b.1) {
                        best = Some((t, v));
                    }
                }
            }
            if let Some((t, _)) = best {
                return Ok((t, Anchor::Zero(s)));
            }
        }
        // The edge goes around neither surface. Use its own centroid.
        let rule = gauss(ORDER);
        let ts = Solid::spans(e);
        let (mut center, mut len) = ([0.0; 3], 0.0);
        for w in ts.windows(2) {
            let half = 0.5 * (w[1] - w[0]);
            for (x, wx) in &rule {
                let at = solid.sample(e, w[0] + half * (1.0 + x))?;
                center = along(&center, wx * half * at.speed, &at.p);
                len += wx * half * at.speed;
            }
        }
        let center = scale(&center, &(1.0 / len));
        for steep in [0.7, 0.3, 0.05] {
            for k in 0..6 {
                let (n, side) = (axis(k % 3), axis((k + 1 + k / 3) % 3));
                let off = |t: f64| Ok(dot(&sub(&solid.sample(e, t)?.p, &center), &n));
                let mut up: Vec<bool> = Vec::new();
                for t in &ts {
                    up.push(off(*t)? >= 0.0);
                }
                *up.last_mut().unwrap() = up[0];
                for (w, up) in ts.windows(2).zip(up.windows(2)) {
                    if up[0] == up[1] {
                        continue;
                    }
                    let t = find(&off, w[0], w[1], up[1])?;
                    let x = solid.sample(e, t)?;
                    // Clearly on one side, or rounding would choose.
                    let away = sub(&x.p, &center);
                    let ahead = dot(&away, &side) > 0.1 * norm(&away);
                    if ahead && dot(&x.tangent, &n).abs() > steep {
                        return Ok((t, Anchor::Middle(n)));
                    }
                }
            }
        }
        Err(Error::Touching {
            what: "a closed edge has no clear start",
            at: center,
        })
    }

    fn point(&mut self, p: P, rate: &Terms3) -> usize {
        self.positions.push(p);
        let at = self.tape.push3(rate);
        self.rates.push(at);
        self.positions.len() - 1
    }

    /// Place points along an edge at equal distances.
    fn edge(&mut self, e: &Edge) -> Result<Run> {
        let solid = self.solid;
        let mut e = e.clone();
        let anchor = if e.ends.is_none() {
            let (t, anchor) = self.start(&e)?;
            e.range = (t, t + e.curve.length());
            Some(anchor)
        } else {
            None
        };
        let mut ts = solid.spans_on(&e, self.shape(e.on[0]))?;
        ts.extend(solid.spans_on(&e, self.shape(e.on[1]))?);
        ts.sort_by(f64::total_cmp);
        let short = 1e-9 * (e.range.1 - e.range.0);
        ts.dedup_by(|b, a| *b - *a < short);
        *ts.last_mut().unwrap() = e.range.1;

        // Lengths, and how fast directions turn on the way.
        let rule = gauss(ORDER);
        let run = |a: f64, b: f64| -> Result<f64> {
            let half = 0.5 * (b - a);
            let mut sum = 0.0;
            for (x, w) in &rule {
                sum += w * half * solid.sample(&e, a + half * (1.0 + x))?.speed;
            }
            Ok(sum)
        };
        let faces = e.between.map(|s| self.shape(s));
        let look = |t: f64| -> Result<([P; 3], [[f64; 2]; 2], P)> {
            let mut x = solid.sample(&e, t)?;
            if faces.iter().any(|s| s.is_tip(&x.p)) {
                // A cone has no normal at its tip, but it has one beside it.
                let middle = 0.5 * (e.range.0 + e.range.1);
                x = solid.sample(&e, t + 1e-6 * (middle - t))?;
            }
            let [a, b] = faces.map(|s| s.project(&x.p));
            let places = [[a.u, a.v], [b.u, b.v]];
            Ok(([x.tangent, a.normal, b.normal], places, x.p))
        };
        let rulers = e.between.map(|s| &self.rulers[s]);
        let [one, two] = e.between.map(|s| self.steps[s]);
        let step = one.min(two);
        // A turn counts by how much of what its surface allows it takes up.
        let share = [1.0, step / one, step / two];
        let mut lengths = Vec::new();
        let (mut total, mut fastest): (f64, f64) = (0.0, 0.0);
        // How far the edge has turned at some distances along it.
        let mut turned = vec![(0.0, 0.0)];
        let mut last = look(ts[0])?;
        for w in ts.windows(2) {
            let start: f64 = lengths.iter().sum();
            let part = run(w[0], w[1])?;
            lengths.push(part);
            // Look closer where it turns a lot from one place to the next.
            let mut todo: Vec<_> = (1..=4).rev().map(|k| (0.25 * k as f64, 0)).collect();
            let mut from = 0.0;
            while let Some((to, depth)) = todo.pop() {
                let next = look(w[0] + to * (w[1] - w[0]))?;
                let mut turn = (0..3)
                    .map(|i| share[i] * angle(&last.0[i], &next.0[i]))
                    .fold(0.0, f64::max);
                if turn > 0.5 && depth < 30 {
                    todo.extend([(to, depth + 1), (0.5 * (from + to), depth + 1)]);
                    continue;
                }
                for (i, k) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
                    let gap = rulers[i][k].gap(last.1[i][k], next.1[i][k]);
                    turn = turn.max(step * gap);
                }
                total += turn;
                turned.push((start + to * part, total));
                let gone = dist(&last.2, &next.2);
                if gone > 1e3 * short && turn > 1e-9 {
                    fastest = fastest.max(turn / gone);
                }
                (last, from) = (next, to);
            }
        }
        let length: f64 = lengths.iter().sum();
        let turn = (length * fastest).min(3.0 * total);
        let least = if e.ends.is_none() { 3.0 } else { 1.0 };
        let shares = match self.like {
            Some(l) => l.shares[self.shares.len()].clone(),
            None => {
                let finer = self.plan.finer[self.shares.len()];
                // An edge that needs exactly a whole number of parts must not
                // get one more through rounding.
                let count = (turn / step - 0.1).ceil().max(least) as usize * finer;
                let shares = halved(count, &turned, step / finer as f64);
                self.beside(shares, |t| {
                    let (from, to) = e.range;
                    let round = e.ends.is_none();
                    let t = if round {
                        from + (t - from).rem_euclid(to - from)
                    } else {
                        t
                    };
                    let i = ts.partition_point(|x| *x <= t).clamp(1, ts.len() - 1) - 1;
                    let before: f64 = lengths[..i].iter().sum();
                    Ok((before + run(ts[i], t)?) / length)
                })?
            }
        };
        let count = shares.len() - 1;
        self.shares.push(shares.clone());

        // Find the parameter at each distance.
        let mut marks = vec![e.range.0];
        for share in &shares[1..count] {
            let mut left = length * share;
            let mut i = 0;
            while i + 1 < lengths.len() && left > lengths[i] {
                left -= lengths[i];
                i += 1;
            }
            let (a, b) = (ts[i], ts[i + 1]);
            let mut t = a + (b - a) * left / lengths[i];
            let (least, mut last) = (1e-15 * (e.range.1 - e.range.0), 0.0);
            for _ in 0..8 {
                let step = (left - run(a, t)?) / solid.sample(&e, t)?.speed;
                t = (t + step).clamp(a, b);
                // The next step is shorter by this share at least.
                if step.abs() * (step.abs() / last).min(1.0) <= 0.01 * least || step.abs() <= least
                {
                    break;
                }
                last = step.abs();
            }
            marks.push(t);
        }
        marks.push(e.range.1);
        if count == 1 {
            return Ok(Run {
                points: e.ends.unwrap().to_vec(),
            });
        }

        if self.still {
            let (first, last) = match e.ends {
                Some([a, b]) => (Some(a), Some(b)),
                None => (None, None),
            };
            let mut points = Vec::with_capacity(count + 1);
            points.extend(first);
            for t in &marks[points.len()..count] {
                let p = solid.sample(&e, *t)?.p;
                points.push(self.point(p, &Terms3::default()));
            }
            points.push(last.unwrap_or(points[0]));
            return Ok(Run { points });
        }

        // Rates. Points move with the surfaces across the edge. Along it they
        // move so that every part keeps its share of the length.
        let mut cuts: Vec<(f64, Option<usize>)> =
            marks.iter().copied().zip((0..).map(Some)).collect();
        cuts.extend(ts.iter().map(|t| (*t, None)));
        cuts.sort_by(|a, b| a.0.total_cmp(&b.0));
        let slope = slopes(&rule);
        let mut gained = vec![self.tape.push(&[])];
        let mut middle: Vec<(P, P, P, f64)> = Vec::new();
        for w in cuts.windows(2) {
            let (from, half) = (w[0].0, 0.5 * (w[1].0 - w[0].0));
            let mut sum = vec![(*gained.last().unwrap(), 1.0)];
            if half > 0.0 {
                let at: Vec<_> = rule
                    .iter()
                    .map(|(x, _)| solid.sample(&e, from + half * (1.0 + x)))
                    .collect::<Result<_>>()?;
                for (i, (_, w)) in rule.iter().enumerate() {
                    let mut bend = [0.0; 3];
                    for (d, x) in slope[i].iter().zip(&at) {
                        // Relative to this tangent, so that a line has none.
                        bend = along(&bend, w * d, &sub(&x.tangent, &at[i].tangent));
                    }
                    if norm(&bend) > 1e-15 {
                        self.follow(&mut sum, e.on, &at[i].p, &bend);
                    }
                    middle.push((at[i].p, at[i].tangent, bend, w * half * at[i].speed));
                }
            }
            let next = self.tape.push(&sum);
            gained.push(next);
        }
        let first = solid.sample(&e, e.range.0)?;
        let end = solid.sample(&e, e.range.1)?;
        let slide = |x: &P, rate: [u32; 3]| -> Terms { (0..3).map(|k| (rate[k], x[k])).collect() };
        let (from, to) = match (e.ends, anchor) {
            (Some([a, b]), _) => (
                slide(&first.tangent, self.rates[a]),
                slide(&end.tangent, self.rates[b]),
            ),
            (None, Some(anchor)) => {
                let mut sum = Vec::new();
                let n = match anchor {
                    Anchor::Zero(s) => {
                        let shape = self.shape(s).clone();
                        let w = sub(&first.p, &shape.origin);
                        for (k, w) in w.iter().enumerate() {
                            self.param(&mut sum, s, k, shape.y[k]);
                            self.param(&mut sum, s, 6 + k, -w);
                        }
                        shape.y
                    }
                    Anchor::Middle(n) => {
                        let mut center = [0.0; 3];
                        for (p, _, _, ds) in &middle {
                            center = along(&center, ds / length, p);
                        }
                        for (p, _, bend, ds) in &middle {
                            let lever = dot(&sub(p, &center), &n);
                            let g = sub(&scale(&n, ds), &scale(bend, &lever));
                            self.follow(&mut sum, e.on, p, &scale(&g, &(1.0 / length)));
                        }
                        n
                    }
                };
                self.follow(&mut sum, e.on, &first.p, &scale(&n, &-1.0));
                let k = 1.0 / dot(&first.tangent, &n);
                sum.iter_mut().for_each(|t| t.1 *= k);
                (sum.clone(), sum)
            }
            _ => unreachable!("a closed edge has an anchor"),
        };
        let (from, to) = (self.tape.push(&from), self.tape.push(&to));
        let whole = *gained.last().unwrap();
        let mut points = Vec::new();
        for (i, c) in cuts.iter().enumerate() {
            let Some(k) = c.1 else { continue };
            if k == count {
                break;
            }
            if let (0, Some([a, _])) = (k, e.ends) {
                points.push(a);
                continue;
            }
            let share = shares[k];
            let slid = self.tape.push(&[
                (from, 1.0 - share),
                (to, share),
                (whole, -share),
                (gained[i], 1.0),
            ]);
            let x = solid.sample(&e, c.0)?;
            let rate = [0, 1, 2].map(|m| {
                let mut out = vec![(slid, x.tangent[m])];
                self.follow(&mut out, e.on, &x.p, &axis(m));
                out
            });
            points.push(self.point(x.p, &rate));
        }
        points.push(e.ends.map_or(points[0], |v| v[1]));
        Ok(Run { points })
    }

    /// The ends of the parts of an edge with those that the plan asks for. `share` tells at
    /// which part of the length a place on the edge is.
    fn beside(&self, mut shares: Vec<f64>, share: impl Fn(f64) -> Result<f64>) -> Result<Vec<f64>> {
        let edge = self.shares.len();
        let round = self.solid.edges[edge].ends.is_none();
        for side in self.plan.beside.get(&edge).into_iter().flatten() {
            let mut marks = Vec::new();
            for place in &side.places {
                marks.push(share(*place)?);
            }
            let first = marks[0];
            // How far a share is from the first along the way.
            let gone = |s: f64| match (s - first) * side.sign {
                x if round => x.rem_euclid(1.0),
                x => x,
            };
            let end = gone(marks[marks.len() - 1]);
            let room = 0.4 * end / (marks.len() - 1).max(1) as f64;
            let covered = |s: f64| gone(s) < end + room || round && gone(s) > 1.0 - room;
            let covered = |s: f64| gone(s) > -room && covered(s);
            shares.retain(|&s| s == 0.0 || s == 1.0 || !covered(s));
            shares.extend(marks.iter().filter(|s| (1e-9..1.0 - 1e-9).contains(*s)));
            shares.sort_by(f64::total_cmp);
            shares.dedup_by(|b, a| *b - *a < 1e-9);
        }
        Ok(shares)
    }

    /// How many times more points the edges of a face got.
    fn finest(&self, f: &Face) -> usize {
        f.loops
            .iter()
            .flatten()
            .map(|c| self.plan.finer[c.edge])
            .max()
            .unwrap_or(1)
    }

    fn face(&mut self, index: usize, f: &Face, runs: &[Run]) -> Result<()> {
        let mut loops = Vec::new();
        for l in &f.loops {
            let mut walk = Vec::new();
            for c in l {
                let points = &runs[c.edge].points;
                let n = points.len() - 1;
                if c.forward {
                    walk.extend_from_slice(&points[..n]);
                } else {
                    walk.extend(points[1..].iter().rev());
                }
            }
            loops.push(walk);
        }
        let s = self.shape(f.surface);
        if s.kind == Kind::Sphere || s.pole().is_some() {
            return self.ball(index, f, loops);
        }
        self.sheet(index, f, loops)
    }

    /// Record a triangle of a face from its position and normal indices.
    fn triangle(&mut self, face: usize, sense: f64, mut p: [usize; 3], mut n: [usize; 3]) {
        if sense < 0.0 {
            p.swap(1, 2);
            n.swap(1, 2);
        }
        self.triangles.push(p.map(|i| i as u32));
        self.normal_triangles.push(n.map(|i| i as u32));
        self.faces.push(face as u32);
    }

    /// Mesh a face in the coordinates of its surface.
    fn sheet(&mut self, index: usize, f: &Face, loops: Vec<Vec<usize>>) -> Result<()> {
        let s = self.shape(f.surface).clone();
        let known = match self.like.map(|l| &l.faces[index]) {
            Some(Piece::Sheet { begins, fans, .. }) => Some((begins, fans)),
            _ => None,
        };
        // Points in surface coordinates, followed around each loop.
        let mut points: Vec<usize> = Vec::new();
        let mut uv: Vec<[f64; 2]> = Vec::new();
        let mut rims = Vec::new();
        // Nodes at a corner that is the tip of a cone: each with the nodes
        // before and after the corner, and its share of the way between.
        let mut tips: BTreeMap<usize, (usize, usize, f64)> = BTreeMap::new();
        let mut fans = Vec::new();
        let apex = s.apex();
        for (k, l) in loops.iter().enumerate() {
            let mut l = l.clone();
            let at_tip = |i: &usize| s.is_tip(&self.positions[*i]);
            let corner = apex.and_then(|v| Some((l.iter().position(at_tip)?, v)));
            if let Some((at, _)) = corner {
                // The edges lead from one side of the tip to the other.
                l.rotate_left(at + 1);
            }
            let mut last = known.map(|b| b.0[k]);
            let mut nodes: Vec<usize> = Vec::new();
            let near = |q: [f64; 2], p: [f64; 2]| {
                [p[0] + s.u_delta(q[0], p[0]), p[1] + s.v_delta(q[1], p[1])]
            };
            // Around a tip, the way that keeps the face on the left.
            let past = |q: f64, p: f64| {
                let first = apex == Some(s.v_range().0) || s.kind == Kind::Cone && s.b > 0.0;
                let way = if first { f.sense } else { -f.sense };
                let by = s.u_delta(q, p);
                let whole = if by * way < -1e-9 { TAU * way } else { 0.0 };
                p + by + whole
            };
            let mut waits = None;
            let mut turns = [0; 2];
            for (n, &i) in l.iter().enumerate() {
                if let (Some((_, v)), true) = (corner, at_tip(&i)) {
                    let a = nodes.len().checked_sub(1).map(|a| nodes[a]);
                    let a = a.filter(|_| waits.is_none());
                    let a =
                        a.ok_or(Error::Inconsistent("an edge at a cone's tip is too coarse"))?;
                    let ends = n + 1 == l.len();
                    let next = match ends {
                        true => uv[nodes[0]][0],
                        false => s.project(&self.positions[l[n + 1]]).u,
                    };
                    let from = uv[a][0];
                    let to = past(next, from);
                    let step = self.steps[f.surface] / self.finest(f) as f64;
                    let count = match known {
                        Some(b) => b.1[fans.len()],
                        None => {
                            let count = ((to - from).abs() / step).ceil().max(1.0) as usize;
                            self.rulers[f.surface][0].parts(from, to, count)
                        }
                    };
                    fans.push(count);
                    let b = match ends {
                        true => nodes[0],
                        false => points.len() + count + 1,
                    };
                    for m in 0..=count {
                        let share = m as f64 / count as f64;
                        tips.insert(points.len(), (a, b, share));
                        nodes.push(points.len());
                        points.push(i);
                        uv.push([from + share * (to - from), v]);
                    }
                    if ends {
                        turns[0] = ((to - next) / TAU).round() as i32;
                    }
                    waits = Some(to);
                    continue;
                }
                let q = s.project(&self.positions[i]);
                let q = match waits.take() {
                    Some(u) => [u, q.v],
                    None => last.map_or([q.u, q.v], |p| near([q.u, q.v], p)),
                };
                last = Some(q);
                nodes.push(points.len());
                points.push(i);
                uv.push(q);
            }
            if corner.is_none() {
                let first = uv[nodes[0]];
                let back = near(first, uv[uv.len() - 1]);
                turns = [0, 1].map(|k| ((back[k] - first[k]) / TAU).round() as i32);
            }
            rims.push(Rim { nodes, turns });
        }
        let edge_nodes = uv.len();
        let firsts: Vec<usize> = rims.iter().map(|r| r.nodes[0]).collect();
        let ends = self.solid.tips_of(f)?;
        let (chart, middles, tris) = match self.like.map(|l| &l.faces[index]) {
            Some(Piece::Sheet {
                chart,
                middles,
                tris,
                ..
            }) => {
                uv.extend(chart.extra.iter().map(|e| match ends[..] {
                    [v] if e.tip => [e.at[0], v],
                    _ => e.at,
                }));
                (chart.clone(), middles.clone(), tris.clone())
            }
            Some(_) => return Err(Error::Inconsistent("a face changed its kind")),
            None => {
                let step = self.steps[f.surface] / self.finest(f) as f64;
                let around = |axis: usize| {
                    let count = (TAU / step).ceil().max(3.0) as usize;
                    self.rulers[f.surface][axis].parts(0.0, TAU, count)
                };
                let (chart, walks) = lay_out(&s, f.sense, &mut uv, rims, &ends, &around)?;
                let (middles, tris) = self.divide(&s, f.surface, &uv, &points, &chart, walks)?;
                (chart, middles, tris)
            }
        };
        let begins = firsts.iter().map(|&i| uv[i]).collect();
        let mut places: Vec<[u32; 2]> = Vec::new();
        if s.kind != Kind::Plane && !self.still {
            for i in 0..edge_nodes {
                let here = match tips.contains_key(&i) {
                    true => [0; 2],
                    false => self.unmap(f.surface, points[i], uv[i]),
                };
                places.push(here);
            }
            for (&i, &(a, b, share)) in &tips {
                let turn = [(places[a][0], 1.0 - share), (places[b][0], share)];
                let slide = self.tip_slide(f.surface);
                places[i] = [&turn[..], &slide].map(|t| self.tape.push(t));
            }
        }
        for (i, e) in chart.extra.iter().enumerate() {
            let q = uv[edge_nodes + i];
            if self.still {
                points.push(match e.twin == i {
                    true => self.point(s.point(q[0], q[1]), &Terms3::default()),
                    false => points[edge_nodes + e.twin],
                });
                continue;
            }
            let mut slide = Vec::new();
            if e.tip {
                slide = self.tip_slide(f.surface);
            }
            let here = [&vec![], &slide].map(|t| self.tape.push(t));
            places.push(here);
            if e.twin == i {
                let rate = self.carried(f.surface, q, here);
                points.push(self.point(s.point(q[0], q[1]), &rate));
            } else {
                points.push(points[edge_nodes + e.twin]);
            }
        }
        for m in &middles {
            let [a, b] = m.map(|c| chart.lapped(uv[c.node], c.lap));
            uv.push([0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])]);
        }
        let inner = edge_nodes + chart.extra.len();
        for (m, q) in middles.iter().zip(&uv[inner..]) {
            if self.still {
                points.push(self.point(s.point(q[0], q[1]), &Terms3::default()));
                continue;
            }
            let [a, b] = m.map(|c| places[c.node]);
            let here = [0, 1].map(|k| self.tape.push(&[(a[k], 0.5), (b[k], 0.5)]));
            places.push(here);
            let rate = self.carried(f.surface, *q, here);
            points.push(self.point(s.point(q[0], q[1]), &rate));
        }
        let first = self.normals.len();
        for (i, q) in uv.iter().enumerate() {
            if self.still {
                let n = s.normal_field(q[0], q[1]).n;
                self.normals.push(scale(&n, &f.sense));
                let at = self.tape.push3(&Terms3::default());
                self.normal_rates.push(at);
                continue;
            }
            let m = s.normal_motion(q[0], q[1]);
            let rate = [0, 1, 2].map(|k| {
                let mut out = Vec::new();
                if let Some([u, v]) = places.get(i) {
                    out.push((*u, f.sense * m.nu[k]));
                    out.push((*v, f.sense * m.nv[k]));
                }
                for (p, r) in &m.rates {
                    self.param(&mut out, f.surface, *p, f.sense * r[k]);
                }
                out
            });
            self.normals.push(scale(&m.n, &f.sense));
            let at = self.tape.push3(&rate);
            self.normal_rates.push(at);
        }
        for t in &tris {
            let [a, b, c] = t.map(|i| points[i]);
            if a == b || b == c || c == a {
                // All nodes on the line of a tip are one point.
                continue;
            }
            self.check_turn(t.map(|i| points[i]), t.map(|i| first + i), f.sense)?;
            self.triangle(index, f.sense, t.map(|i| points[i]), t.map(|i| first + i));
        }
        self.pieces.push(Piece::Sheet {
            begins,
            fans,
            chart,
            middles,
            tris,
        });
        Ok(())
    }

    /// The rate of the `v` at which a cone or a ring ends in a tip. That of a freeform surface stays.
    fn tip_slide(&self, surface: usize) -> Terms {
        let s = self.shape(surface);
        if s.net.is_some() {
            return vec![];
        }
        let (by_a, by_b) = if s.kind == Kind::Cone {
            let (sin, cos) = s.b.sin_cos();
            (-1.0 / sin, s.a * cos / (sin * sin))
        } else {
            // A ring whose tube is wider than its hole.
            let half = ((s.b - s.a) * (s.b + s.a)).max(0.0).sqrt();
            if half < 1e-6 * s.b {
                return vec![];
            }
            (1.0 / half, -s.a / (s.b * half))
        };
        let mut slide = Vec::new();
        self.param(&mut slide, surface, 12, by_a);
        self.param(&mut slide, surface, 13, by_b);
        slide
    }

    /// Rates of a point that is known by its surface coordinates.
    fn carried(&self, surface: usize, q: [f64; 2], places: [u32; 2]) -> Terms3 {
        let m = self.shape(surface).motion(q[0], q[1]);
        [0, 1, 2].map(|k| {
            let mut out = vec![(places[0], m.su[k]), (places[1], m.sv[k])];
            for r in &m.rates {
                self.param(&mut out, surface, r.param, r.p[k]);
            }
            out
        })
    }

    /// Refuse a triangle that faces against its normals.
    fn check_turn(&self, t: [usize; 3], n: [usize; 3], sense: f64) -> Result<()> {
        let [a, b, c] = t.map(|i| self.positions[i]);
        // Where a face touches itself, triangles without area hold the mesh together.
        let size = self.solid.bounds.diagonal();
        let joins = [(a, b), (b, c), (c, a)]
            .iter()
            .any(|(p, q)| dist(p, q) < 1e-11 * size);
        let up = cross(&sub(&b, &a), &sub(&c, &a));
        if joins || n.iter().all(|&i| sense * dot(&up, &self.normals[i]) > 0.0) {
            Ok(())
        } else {
            Err(Error::Inconsistent("a triangle turned over"))
        }
    }

    /// Choose inner points and triangles for a face.
    fn divide(
        &self,
        s: &Surface,
        surface: usize,
        uv: &[[f64; 2]],
        points: &[usize],
        chart: &Chart,
        walks: Vec<Loop>,
    ) -> Result<Division> {
        // Scale the coordinates to distances on the surface. Triangles may be
        // longer where it bends less, up to four times.
        let n = uv.len() as f64;
        let (mut size, mut bend) = ([0.0; 2], [0.0; 2]);
        let middle = uv.iter().map(|q| q[1]).sum::<f64>() / n;
        let tips = s.net.as_ref().map_or([false; 2], |n| n.grid.pinched);
        let ends = [s.breaks(1).first().copied(), s.breaks(1).last().copied()];
        for q in uv {
            // Where the surface runs to a point it has no width. Look further in.
            let tip = (0..2).any(|i| tips[i] && ends[i] == Some(q[1]));
            let q = [q[0], if tip { 0.5 * (q[1] + middle) } else { q[1] }];
            let (su, sv) = s.tangents(q[0], q[1]);
            let m = s.normal_field(q[0], q[1]);
            for (k, (t, turn)) in [(su, m.nu), (sv, m.nv)].iter().enumerate() {
                size[k] += norm(t) / n;
                bend[k] += norm(turn) / n;
            }
        }
        // A bend that no mesh would show must not change the triangles.
        let wide = |k: usize| {
            let at = || uv.iter().map(|q| q[k]);
            size[k] * (at().fold(f64::MIN, f64::max) - at().fold(f64::MAX, f64::min))
        };
        let slight = 0.1 * self.steps[surface] / wide(0).max(wide(1));
        let curved = [0, 1].map(|k| bend[k] / size[k] + slight);
        let most = curved[0].max(curved[1]);
        size = [0, 1].map(|k| size[k] * (curved[k] / most).max(0.25));
        let flat = |q: &[f64; 2]| chart.flat([q[0] * size[0], q[1] * size[1]]);
        let period = if chart.axis == 1 {
            Some(TAU)
        } else {
            s.period()
        };
        let period = period.map_or(0.0, |p| p * size[chart.axis]);
        let mut patch = Patch::fill(uv.iter().map(flat).collect(), period, walks)?;
        let middles = if s.kind == Kind::Plane {
            vec![]
        } else {
            self.refine(s, surface, chart, &mut patch, uv.to_vec(), points)?
        };
        let tris = patch.tris.iter().map(|t| t.map(|c| c.node)).collect();
        Ok((middles, tris))
    }

    /// Rates of the surface coordinates of a point that is known in space.
    fn unmap(&mut self, surface: usize, point: usize, q: [f64; 2]) -> [u32; 2] {
        let m = self.shape(surface).motion(q[0], q[1]);
        let (a, b, c) = (dot(&m.su, &m.su), dot(&m.su, &m.sv), dot(&m.sv, &m.sv));
        let det = a * c - b * b;
        let pull = [
            sub(&scale(&m.su, &(c / det)), &scale(&m.sv, &(b / det))),
            sub(&scale(&m.sv, &(a / det)), &scale(&m.su, &(b / det))),
        ];
        pull.map(|g| {
            let mut sum: Terms = (0..3).map(|k| (self.rates[point][k], g[k])).collect();
            for r in &m.rates {
                self.param(&mut sum, surface, r.param, -dot(&g, &r.p));
            }
            self.tape.push(&sum)
        })
    }

    /// The longest inner side of each triangle that faces against the surface.
    fn turned_sides(&self, s: &Surface, patch: &Patch, uv: &[[f64; 2]]) -> Vec<Way> {
        let look = |q: &[f64; 2]| {
            let (su, sv) = s.tangents(q[0], q[1]);
            (s.point(q[0], q[1]), cross(&su, &sv))
        };
        let mut nodes: Vec<(P, P)> = uv.iter().map(look).collect();
        let patch_size = nodes
            .iter()
            .map(|x| dist(&x.0, &nodes[0].0))
            .fold(0.0, f64::max);
        // At a tip the tangents vanish, but the normal of each side does not.
        let normal = |q: &[f64; 2]| s.normal_field(q[0], q[1]).n;
        let most = nodes.iter().map(|x| norm(&x.1)).fold(0.0, f64::max);
        let regular = nodes.iter().position(|x| norm(&x.1) > 0.5 * most);
        let way_up = regular.map_or(1.0, |i| dot(&nodes[i].1, &normal(&uv[i])).signum());
        for (x, q) in nodes.iter_mut().zip(uv) {
            if norm(&x.1) < 1e-6 * most {
                x.1 = scale(&normal(q), &way_up);
            }
        }
        let mut out = Vec::new();
        for t in &patch.tris {
            let [a, b, c] = t.map(|c| &nodes[c.node]);
            let up = cross(&sub(&b.0, &a.0), &sub(&c.0, &a.0));
            let point = [(a, b), (b, c), (c, a)]
                .iter()
                .any(|(a, b)| dist(&a.0, &b.0) < 1e-11 * patch_size);
            if point || [a, b, c].iter().all(|x| dot(&up, &x.1) > 0.0) {
                continue;
            }
            let sides = [0, 1, 2].map(|k| (t[k], t[(k + 1) % 3]));
            let long = |w: &(Corner, Corner)| dist(&nodes[w.0.node].0, &nodes[w.1.node].0);
            let inner = sides.iter().filter(|w| patch.is_inner(way(w.0, w.1)));
            if let Some(w) = inner.max_by(|a, b| long(a).total_cmp(&long(b))) {
                out.push(way(w.0, w.1));
            }
        }
        out
    }

    /// Halve inner edges until the surface turns little across each.
    fn refine(
        &self,
        s: &Surface,
        surface: usize,
        chart: &Chart,
        patch: &mut Patch,
        mut uv: Vec<[f64; 2]>,
        points: &[usize],
    ) -> Result<Vec<[Corner; 2]>> {
        let (step, rulers) = (self.steps[surface], &self.rulers[surface]);
        let barred = |a: Corner, b: Corner| {
            let ends = [a.node.min(b.node), a.node.max(b.node)].map(|n| points.get(n));
            let [Some(&p), Some(&q)] = ends else {
                return false;
            };
            self.plan.split.contains(&[p.min(q), p.max(q)])
        };
        let place = |uv: &[[f64; 2]], c: Corner| chart.lapped(uv[c.node], c.lap);
        // Every node is the end of several edges, and the middle of a long one becomes a node.
        let normals: RefCell<HashMap<[u64; 2], P>> = RefCell::default();
        let upright = |q: [f64; 2]| {
            let key = q.map(f64::to_bits);
            if let Some(known) = normals.borrow().get(&key) {
                return *known;
            }
            let new = s.upright(q[0], q[1]);
            normals.borrow_mut().insert(key, new);
            new
        };
        // How many times too long an edge is.
        let excess = |a: [f64; 2], b: [f64; 2]| -> f64 {
            if s.kind == Kind::Spline {
                let mid = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])];
                let [a3, m3, b3] = [a, mid, b].map(upright);
                let turn = angle(&a3, &m3) + angle(&m3, &b3);
                let [a, b] = [a, b].map(|q| [0, 1].map(|k| rulers[k].at(q[k])));
                let wide = (a[0] - b[0]).abs().max((a[1] - b[1]).abs());
                return (turn / step).max(wide);
            }
            if s.is_tube() {
                // A helix turns less per radian the steeper it climbs.
                let bend = s.a / s.a.hypot(s.c);
                return (bend * (a[0] - b[0]).abs()).max((a[1] - b[1]).abs()) / step;
            }
            (a[0] - b[0]).abs() * if s.kind == Kind::Cone { s.b.cos() } else { 1.0 } / step
        };
        // The rims are fixed here. Halving the edges beside a side that is too
        // long would never end: the new points would jump between one and two
        // thirds of the way along it.
        for e in patch.rims() {
            let [a, b] = [(e.0, 0), (e.1, e.2)].map(|(node, lap)| Corner { node, lap });
            let [a, b] = [a, b].map(|c| place(&uv, c));
            let third = |a: [f64; 2], b: [f64; 2]| [0, 1].map(|k| (2.0 * a[k] + b[k]) / 3.0);
            if excess(a, third(b, a)).max(excess(third(a, b), b)) > LONGEST {
                return Err(Error::Inconsistent("an edge needs more points"));
            }
        }
        let mut made = Vec::new();
        // Longest first. Edges of about equal length keep their order, so that
        // tiny changes to the part seldom change the mesh.
        let class = |x: f64| (x.ln() * 8.0 + 0.3).floor() as i64;
        let mut todo = BinaryHeap::new();
        let mut order = 0u64;
        let mut rounds = 30;
        let mut most = 2_000_000;
        while uv.len() < most {
            stop::check()?;
            for e in patch.news() {
                let [a, b] = [(e.0, 0), (e.1, e.2)].map(|(node, lap)| Corner { node, lap });
                let mut long = excess(place(&uv, a), place(&uv, b));
                if barred(a, b) {
                    long = long.max(2.0 * LONGEST);
                }
                if long > LONGEST {
                    todo.push((class(long), Reverse(order), e));
                    order += 1;
                }
            }
            let Some((_, _, e)) = todo.pop() else {
                // Long thin triangles can turn over on a bent surface, however
                // little it turns from end to end. Shorter ones do not.
                let turned = self.turned_sides(s, patch, &uv);
                if turned.is_empty() || rounds == 0 {
                    return Ok(made);
                }
                // If many more points do not help, the rims are too coarse.
                if rounds == 30 {
                    most = most.min(4 * uv.len() + 1000);
                }
                rounds -= 1;
                for e in turned {
                    todo.push((i64::MAX, Reverse(order), e));
                    order += 1;
                }
                continue;
            };
            if !patch.is_inner(e) {
                continue;
            }
            let ends = patch.split(e)?;
            let [p, q] = ends.map(|c| place(&uv, c));
            uv.push([0.5 * (p[0] + q[0]), 0.5 * (p[1] + q[1])]);
            made.push(ends);
        }
        Err(Error::Inconsistent("a face needs too many triangles"))
    }

    /// Mesh part of a sphere, or of a surface that runs from pole to pole like
    /// one, with evenly spread points that keep their direction.
    fn ball(&mut self, index: usize, f: &Face, loops: Vec<Vec<usize>>) -> Result<()> {
        let s = self.shape(f.surface).clone();
        let mut points: Vec<usize> = loops.iter().flatten().copied().collect();
        let mut dirs: Vec<P> = points
            .iter()
            .map(|&i| s.on_globe(&self.positions[i]))
            .collect();
        let edge_nodes = dirs.len();
        let mut sides = Vec::new();
        let mut at = 0;
        for l in &loops {
            for k in 0..l.len() {
                let (a, b) = (at + k, at + (k + 1) % l.len());
                sides.push(if f.sense > 0.0 { (a, b) } else { (b, a) });
            }
            at += l.len();
        }
        let tris = match self.like.map(|l| &l.faces[index]) {
            Some(Piece::Ball { inner, tris }) => {
                dirs.extend(inner.iter().map(|q| {
                    let [a, b, c] = s.tilt.map(|w| dot(&w, q));
                    along(&along(&scale(&s.x, &a), b, &s.y), c, &s.z)
                }));
                tris.clone()
            }
            Some(_) => return Err(Error::Inconsistent("a face changed its kind")),
            None => self.scatter(&s, self.steps[f.surface], self.finest(f), &mut dirs, &sides)?,
        };
        points.resize(dirs.len(), usize::MAX);
        let first = self.normals.len();
        let axes = [s.x, s.y, s.z];
        for i in 0..dirs.len() {
            let q = dirs[i];
            if let Some(pole) = s.pole() {
                let known = (i < edge_nodes).then(|| points[i]);
                points[i] = self.between_poles(f, &q, pole, known);
                continue;
            }
            let mut fixed: [Terms; 3] = Default::default();
            if i >= edge_nodes {
                // These points turn with the frame of the surface.
                let part = axes.map(|x| dot(&x, &q));
                for (k, out) in fixed.iter_mut().enumerate() {
                    self.param(out, f.surface, k, 1.0);
                    self.param(out, f.surface, 12, q[k]);
                    for (j, w) in part.iter().enumerate() {
                        self.param(out, f.surface, 3 * (j + 1) + k, s.a * w);
                    }
                }
                points[i] = self.point(along(&s.origin, s.a, &q), &fixed);
                fixed = Default::default();
                for (k, out) in fixed.iter_mut().enumerate() {
                    for (j, w) in part.iter().enumerate() {
                        self.param(out, f.surface, 3 * (j + 1) + k, f.sense * w);
                    }
                }
            } else {
                let w = f.sense / s.a;
                for (k, out) in fixed.iter_mut().enumerate() {
                    out.push((self.rates[points[i]][k], w));
                    self.param(out, f.surface, k, -w);
                    self.param(out, f.surface, 12, -w * q[k]);
                }
            }
            self.normals.push(scale(&q, &f.sense));
            let at = self.tape.push3(&fixed);
            self.normal_rates.push(at);
        }
        for t in &tris {
            let (p, n) = (t.map(|i| points[i]), t.map(|i| first + i));
            self.check_turn(p, n, f.sense)?;
            self.triangle(index, f.sense, p, n);
        }
        self.pieces.push(Piece::Ball {
            inner: dirs
                .split_off(edge_nodes)
                .iter()
                .map(|q| {
                    let [a, b, c] = axes.map(|x| dot(&x, q));
                    let made = along(&scale(&s.tilt[0], &a), b, &s.tilt[1]);
                    along(&made, c, &s.tilt[2])
                })
                .collect(),
            tris,
        });
        Ok(())
    }

    /// Add the point that a direction stands for, unless it is known already,
    /// and its normal. At a pole that is the mean of the normals around it.
    fn between_poles(&mut self, f: &Face, dir: &P, pole: f64, known: Option<usize>) -> usize {
        let on = f.surface;
        let s = self.shape(on).clone();
        let q = s.off_globe(dir, pole);
        let point = known.unwrap_or_else(|| {
            // The poles move apart as the shape changes, and the point with them.
            let share = q[1] / pole / (s.b * s.b - s.a * s.a).sqrt();
            let mut slide = Vec::new();
            self.param(&mut slide, on, 12, share);
            self.param(&mut slide, on, 13, -share * s.a / s.b);
            let here = [&vec![], &slide].map(|t| self.tape.push(t));
            let rate = self.carried(on, q, here);
            self.point(s.point(q[0], q[1]), &rate)
        });
        let mut rate: [Terms; 3] = Default::default();
        if pole - q[1].abs() < 1e-7 {
            let way = f.sense * q[1].signum();
            for (k, out) in rate.iter_mut().enumerate() {
                self.param(out, on, 9 + k, way);
            }
            self.normals.push(scale(&s.z, &way));
        } else {
            let m = s.normal_motion(q[0], q[1]);
            let [u, v] = self.unmap(on, point, q);
            for (k, out) in rate.iter_mut().enumerate() {
                out.push((u, f.sense * m.nu[k]));
                out.push((v, f.sense * m.nv[k]));
                for (p, r) in &m.rates {
                    self.param(out, on, *p, f.sense * r[k]);
                }
            }
            self.normals.push(scale(&m.n, &f.sense));
        }
        let at = self.tape.push3(&rate);
        self.normal_rates.push(at);
        point
    }

    /// Spread points over a part of the unit sphere and connect them.
    fn scatter(
        &self,
        s: &Surface,
        step: f64,
        finest: usize,
        dirs: &mut Vec<P>,
        sides: &[(usize, usize)],
    ) -> Result<Vec<[usize; 3]>> {
        let near = step / finest as f64;
        let edge_nodes = dirs.len();
        // Between poles that lie further apart than on a ball, points lie closer.
        let far = s.pole().map(|pole| pole / FRAC_PI_2);
        let poles = far.map_or(vec![], |_| vec![[0.0, 0.0, 1.0], [0.0, 0.0, -1.0]]);
        let even = crate::ball::spread(step / far.unwrap_or(1.0).max(1.0));
        let off = |q: &P| poles.is_empty() || norm(&[q[0], q[1], 0.0]) > 0.5 * step;
        let spread = poles.iter().copied().chain(even.into_iter().filter(off));
        for q in spread {
            // Spread in the surface's own frame, so that the mesh turns with it.
            let [a, b, c] = s.tilt.map(|w| dot(&w, &q));
            let q = along(&along(&scale(&s.x, &a), b, &s.y), c, &s.z);
            let close = |&(a, b): &(usize, usize)| {
                let (a, b): (&P, &P) = (&dirs[a], &dirs[b]);
                let mid = scale(&add(a, b), &0.5);
                dist(&q, &mid) < (0.6 * dist(a, b)).max(0.5 * near) || dist(&q, a) < 0.5 * near
            };
            if !sides.iter().any(close) {
                dirs.push(q);
            }
        }
        let mut tris = crate::ball::part(dirs, sides)?;
        // Drop points outside the face.
        let mut used = vec![false; dirs.len()];
        used[..edge_nodes].fill(true);
        tris.iter().flatten().for_each(|&i| used[i] = true);
        let mut kept = 0;
        let slot: Vec<usize> = used
            .iter()
            .map(|u| {
                kept += *u as usize;
                kept.wrapping_sub(1)
            })
            .collect();
        tris.iter_mut().flatten().for_each(|i| *i = slot[*i]);
        let mut used = used.into_iter();
        dirs.retain(|_| used.next().unwrap());
        Ok(tris)
    }
}
