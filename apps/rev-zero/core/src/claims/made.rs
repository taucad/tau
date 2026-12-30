//! Looks for what `making.rs` can check: a plane through every wall, or two places on either side of one that is too thin, and
//! a step down from every place on an underside, or a place that hangs in the air. Nothing rests on how it looks.
//!
//! Nothing here decides: what it finds is judged by the proved `making.rs`, and what it misses is said to be open.

use super::gap::{LONGEST, Spot, WHOLE};
use super::making::{MOST_OF, Print, SIDES, Square, Step, Steps, Walls, is_thick, is_thin, is_turned, out};
use super::near::{Node, Tree, nearest_of, spot};
use super::space::{V, along, cross, inner, less, nearest, plain, unit, whole};
use super::triangles::{Mesh, P, Zone, dot, sub};
use crate::kernel::Stop;

const MOST_PAIRS: usize = 10_000_000;
/// Groups of faces that are turned the same way are looked at pair by pair, so they are no larger than this.
const MOST_TURNED: usize = 16;

pub(super) enum Made {
    Kept,
    /// At this point. For a wall, how thick it is there, in ticks.
    Broken { at: V, thick: f64 },
    Open { at: V },
}

struct Thick<'a> {
    tree: &'a Tree,
    square: Square,
    least: i64,
    outs: Vec<Option<P>>,
    /// The mean direction of the triangles of a node, and the least cosine of any of them to it.
    cones: Vec<(V, f64)>,
    worst: Option<(f64, Spot, Spot)>,
    open: Option<V>,
    left: usize,
    stop: &'a Stop,
}

fn none() -> Walls {
    Walls::Turned
}

/// What is left of a flat shape on the side of a line where `n` points.
fn clipped(shape: &[V], at: V, n: V) -> Vec<V> {
    let off = |p: V| inner(less(p, at), n);
    let mut kept = Vec::new();
    for (place, p) in shape.iter().enumerate() {
        let q = shape[(place + 1) % shape.len()];
        let (a, b) = (off(*p), off(q));
        if a >= 0.0 {
            kept.push(*p);
        }
        if (a > 0.0 && b < 0.0) || (a < 0.0 && b > 0.0) {
            kept.push(along(*p, less(q, *p), a / (a - b)));
        }
    }
    kept
}

/// Where a line along `way` goes through the plane of a triangle.
fn cast(p: V, way: V, at: V, n: V) -> Option<V> {
    let across = inner(way, n);
    (across.abs() > 1e-9).then(|| along(p, way, inner(less(at, p), n) / across))
}

impl Thick<'_> {
    fn cone(&mut self, node: Node) -> (V, f64) {
        let unit_of = |place: usize| self.outs[place].and_then(|n| unit(plain(n)));
        let own: Vec<V> = (node.from..node.to).filter_map(unit_of).collect();
        let sum = own.iter().fold([0.0; 3], |sum, n| along(sum, *n, 1.0));
        let mean = unit(sum).unwrap_or([0.0, 0.0, 1.0]);
        let least = own.iter().map(|n| inner(*n, mean)).fold(1.0, f64::min);
        self.cones[node.at] = (mean, least);
        if node.count() > 1 {
            for half in node.halves() {
                self.cone(half);
            }
        }
        (mean, least)
    }

    /// Whether no face of the one is turned to go with a face of the other.
    fn is_turned(&self, first: Node, second: Node) -> bool {
        let ((a, one), (b, other)) = (self.cones[first.at], self.cones[second.at]);
        let least = one.clamp(-1.0, 1.0).acos() + other.clamp(-1.0, 1.0).acos();
        let apart = (-inner(a, b)).clamp(-1.0, 1.0).acos() - least;
        let share = self.square.num as f64 / self.square.den as f64;
        apart > 2.0 * share.sqrt().acos() + 1e-6
    }

    fn part(&mut self, first: Node, second: Node) -> Result<Walls, String> {
        if self.left == 0 {
            return Err("There is too much detail in its walls".to_owned());
        }
        self.left -= 1;
        if self.left % 4096 == 0 && self.stop.check().is_err() {
            return Err("It was stopped".to_owned());
        }
        let ([low, high], [from, to]) = (self.tree.boxes[first.at], self.tree.boxes[second.at]);
        let between: V = std::array::from_fn(|axis| {
            if from[axis] > high[axis] { (from[axis] - high[axis]) as f64 } else { (to[axis] - low[axis]).min(0) as f64 }
        });
        let off = inner(between, between).sqrt();
        if self.worst.is_some_and(|(close, ..)| off >= close) {
            return Ok(none());
        }
        if self.worst.is_none()
            && off >= self.least as f64
            && let Some(found) = self.plane(first, second, between)
        {
            return Ok(found);
        }
        if first.count() <= MOST_TURNED && second.count() <= MOST_TURNED && self.is_turned(first, second) {
            let is_so = (first.from..first.to).all(|f| (second.from..second.to).all(|g| is_turned(&self.tree.mesh, self.square, &self.outs, f, g)));
            if is_so {
                return Ok(Walls::Turned);
            }
        }
        if first.count() == 1 && second.count() == 1 {
            return Ok(self.pair(first, second));
        }
        if self.tree.spread[first.at] >= self.tree.spread[second.at] {
            let [one, other] = first.halves();
            Ok(Walls::First(one.count(), Box::new([self.part(one, second)?, self.part(other, second)?])))
        } else {
            let [one, other] = second.halves();
            Ok(Walls::Second(one.count(), Box::new([self.part(first, one)?, self.part(first, other)?])))
        }
    }

    fn direction(way: V) -> P {
        let most = way.iter().fold(0.0_f64, |most, x| most.max(x.abs()));
        whole(way.map(|x| x / most.max(f64::MIN_POSITIVE) * LONGEST as f64))
    }

    fn plane(&self, first: Node, second: Node, way: V) -> Option<Walls> {
        let n = Self::direction(way);
        let end = self.tree.corners(first).map(|corner| dot(n, corner)).max()?;
        let wide = self.tree.corners(second).map(|corner| dot(n, corner)).min()? - end;
        (wide > 0 && i128::from(self.least) * i128::from(self.least) * dot(n, n) <= wide * wide).then_some(Walls::Apart { n, end, wide })
    }

    /// A plane that every line through the one, or through the other, would have to cross the wrong way.
    fn aside(&self, first: Node, second: Node, way: V) -> Option<Walls> {
        let n = Self::direction(way);
        let end = self.tree.corners(first).map(|corner| dot(n, corner)).max()?;
        let is_apart = self.tree.corners(second).all(|corner| end <= dot(n, corner));
        let (f, g) = (self.outs[first.from]?, self.outs[second.from]?);
        (is_apart && (self.square.sees(n, f) || self.square.sees(n.map(|x| -x), g))).then_some(Walls::Aside { n, end })
    }

    fn pair(&mut self, first: Node, second: Node) -> Walls {
        let (f, g) = (first.from, second.from);
        let mesh = &self.tree.mesh;
        if is_turned(mesh, self.square, &self.outs, f, g) {
            return Walls::Turned;
        }
        let (one, other) = (mesh.corners_of(mesh.faces[f]), mesh.corners_of(mesh.faces[g]));
        let near = one[0];
        let moved = |corners: [P; 3]| corners.map(|corner| plain(sub(corner, near)));
        let (t, u) = (moved(one), moved(other));
        let (p, q) = nearest_of(t, u);
        let way = less(q, p);
        if let Some(found) = self.plane(first, second, way) {
            return found;
        }
        let [Some(n), Some(k)] = [self.outs[f], self.outs[g]].map(|out| out.and_then(|out| unit(plain(out)))) else {
            self.open = self.open.or(Some(plain(near)));
            return none();
        };
        // Through both, straight out of the one, of the other or between the two.
        let through = [Some(less(k, n)), Some(k), Some(n.map(|x| -x))].into_iter().flatten().filter_map(unit);
        let mut tries = vec![(p, q)];
        for way in through {
            let Some(shape) = t.map(|p| cast(p, way, u[0], k)).into_iter().collect::<Option<Vec<V>>>() else { continue };
            let mut shape = shape;
            for side in 0..3 {
                let (a, b) = (u[side], u[(side + 1) % 3]);
                shape = clipped(&shape, a, cross(k, less(b, a)));
            }
            if shape.is_empty() {
                continue;
            }
            let middle = shape.iter().fold([0.0; 3], |sum, p| along(sum, *p, 1.0 / shape.len() as f64));
            // The thinnest corner of what lies over each other, a little to the inside.
            for q in shape.iter().map(|p| along(*p, less(middle, *p), 1e-3)).chain([middle]) {
                tries.extend(cast(q, way, t[0], n).map(|p| (p, q)));
            }
        }
        for (p, q) in tries {
            let off = inner(less(p, q), less(p, q)).sqrt();
            if off < self.least as f64 && self.worst.is_none_or(|(close, ..)| off < close) {
                let (one, other) = (spot(f, p, t), spot(g, q, u));
                if is_thin(mesh, self.square, self.least, one, other) {
                    self.worst = Some((off, one, other));
                }
            }
        }
        if self.worst.is_some() {
            return none();
        }
        let middle = |a: V, b: V, by: f64| along(a.map(|x| x * (1.0 - by)), b, by);
        let straight = unit(way);
        let ways = [straight, Some(n), Some(k.map(|x| -x)), unit(less(n, k))].into_iter().flatten().collect::<Vec<_>>();
        let mixed = ways.iter().flat_map(|a| ways.iter().flat_map(move |b| [0.0, 0.25, 0.5, 0.75].map(|by| middle(*a, *b, by))));
        // The second lies further out of the first than it does itself, so no line goes in there and out here.
        let sides = (0..3).flat_map(|i| [cross(n, less(t[(i + 1) % 3], t[i])), cross(k, less(u[(i + 1) % 3], u[i]))]).filter_map(unit);
        let sides: Vec<V> = sides.flat_map(|side| [side, side.map(|x| -x)]).flat_map(|side| [0.3, 0.6, 1.0].map(|by| along(n, side, by))).collect();
        let found = mixed.chain(sides).find_map(|way| self.aside(first, second, way));
        if found.is_none() {
            self.open = self.open.or(Some(along(plain(near), along(p, q, 1.0), 0.5)));
        }
        found.unwrap_or_else(none)
    }
}

/// What shows that no wall is too thin, or two places on either side of one, and how far they are from each other.
pub(super) enum Sought {
    Walls(Walls),
    Thin(f64, Spot, Spot),
    Open(V),
}

pub(super) fn seek_walls(tree: &Tree, square: Square, least: i64, stop: &Stop, pieces: &mut usize) -> Result<Sought, String> {
    let mesh = &tree.mesh;
    let outs = mesh.faces.iter().map(|face| out(mesh, *face)).collect();
    let cones = vec![([0.0; 3], -1.0); tree.boxes.len()];
    let mut search = Thick { tree, square, least, outs, cones, worst: None, open: None, left: MOST_PAIRS, stop };
    search.cone(tree.root());
    let walls = search.part(tree.root(), tree.root())?;
    *pieces += MOST_PAIRS - search.left;
    Ok(match (search.worst, search.open) {
        (Some((thick, p, q)), _) => Sought::Thin(thick, p, q),
        (None, Some(at)) => Sought::Open(at),
        (None, None) => Sought::Walls(walls),
    })
}

/// Check that no wall of a closed mesh is thinner than `least` ticks.
pub(super) fn thick(tree: &Tree, square: Square, least: i64, stop: &Stop, pieces: &mut usize) -> Result<Made, String> {
    let mesh = &tree.mesh;
    Ok(match seek_walls(tree, square, least, stop, pieces)? {
        Sought::Thin(thick, p, q) => {
            let at = along(plain(p.times(mesh)), plain(q.times(mesh)), 1.0).map(|x| x / 2.0 / WHOLE as f64);
            Made::Broken { at, thick }
        }
        Sought::Walls(walls) if is_thick(mesh, square, least, &walls) => Made::Kept,
        Sought::Walls(_) => Made::Open { at: [0.0; 3] },
        Sought::Open(at) => Made::Open { at },
    })
}

/// A step on a triangle that leads down as steeply as it can: where it has no share yet it may only gain.
fn step(print: &Print, mesh: &Mesh, face: usize, from: &[u32]) -> Option<Step> {
    let ids = mesh.faces[face];
    let corners = mesh.corners_of(ids).map(plain);
    let up = unit(plain(print.up))?;
    let (u, v) = (less(corners[1], corners[0]), less(corners[2], corners[0]));
    let n = unit(cross(u, v))?;
    // Straight down, laid on the triangle.
    let down = along(up.map(|x| -x), n, inner(up, n));
    let (uu, uv, vv, ud, vd) = (inner(u, u), inner(u, v), inner(v, v), inner(u, down), inner(v, down));
    let wide = uu * vv - uv * uv;
    let mut ways: Vec<V> = Vec::new();
    if wide > 0.0 {
        let (s, t) = ((vv * ud - uv * vd) / wide, (uu * vd - uv * ud) / wide);
        ways.push([-s - t, s, t]);
    }
    // Along the sides, when it cannot go straight.
    ways.extend((0..3).flat_map(|a| (0..3).filter(move |b| a != *b).map(move |b| std::array::from_fn(|i| if i == a { -1.0 } else if i == b { 1.0 } else { 0.0 }))));
    let good = ways.into_iter().filter_map(|way| {
        let most = way.iter().fold(0.0_f64, |most, x| most.max(x.abs()));
        let mut by = whole(way.map(|x| x / most.max(f64::MIN_POSITIVE) * (MOST_OF / 2) as f64));
        // What is rounded is put right where there is a share.
        let sum: i64 = by.iter().sum();
        let place = (0..3).find(|place| from.contains(&ids[*place]))?;
        by[place] -= sum;
        let step = Step { face, by };
        let is_good = print.is_step(mesh, from, &step);
        let v: V = std::array::from_fn(|axis| (0..3).map(|i| by[i] as f64 * corners[i][axis]).sum());
        is_good.then(|| (inner(unit(v).unwrap_or_default(), up), step))
    });
    good.min_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, step)| step)
}

/// A place where nothing leads down, and what shows it. `examples/doings.rs` has Lean look at that too.
#[allow(dead_code)]
pub(super) struct Hanging {
    pub at: V,
    pub spot: Spot,
    pub n: P,
    pub level: i128,
    pub ball: Zone,
    pub planes: Vec<P>,
}

/// Such a place on the side of a triangle, or at its corner.
fn hanging(print: &Print, mesh: &Mesh, face: usize, side: &[usize]) -> Option<Hanging> {
    let ids = mesh.faces[face];
    let corners = mesh.corners_of(ids);
    let up = unit(plain(print.up))?;
    let shares: Vec<[i64; 3]> = [WHOLE / 2, WHOLE / 4, WHOLE * 9 / 10, WHOLE / 32]
        .into_iter()
        .map(|part| {
            let mut own = [0; 3];
            match side {
                [a] => own[*a] = WHOLE,
                [a, b] => (own[*a], own[*b]) = (part, WHOLE - part),
                _ => own = [part, (WHOLE - part) / 2, WHOLE - part - (WHOLE - part) / 2],
            }
            own
        })
        .collect();
    let mut ways: Vec<P> = Vec::new();
    match side {
        [_, _, _] => ways.extend(out(mesh, ids)),
        [a, b] => {
            // Square to the side for certain, and as far down as that lets it be.
            let along_side = sub(corners[*b], corners[*a]);
            let long = plain(along_side);
            for way in [up.map(|x| -x)].into_iter().chain(out(mesh, ids).and_then(|n| unit(plain(n)))) {
                let k = cross(way, long);
                let most = k.iter().fold(0.0_f64, |most, x| most.max(x.abs()));
                let k = whole(k.map(|x| x / most.max(f64::MIN_POSITIVE) * f64::from(1 << 20)));
                let c = |i: usize, j: usize| along_side[i] * k[j] - along_side[j] * k[i];
                ways.push([c(1, 2), c(2, 0), c(0, 1)]);
            }
        }
        [a] => {
            ways.push(print.up.map(|x| -x));
            // Between the faces about the corner.
            let about = mesh.faces.iter().filter(|other| other.contains(&ids[*a])).filter_map(|other| out(mesh, *other)).filter_map(|n| unit(plain(n)));
            let sum = about.fold([0.0; 3], |sum, n| along(sum, n, 1.0));
            ways.extend([sum, along(up.map(|x| -x), sum, 0.5)].into_iter().filter_map(unit).map(|n| whole(n.map(|x| x * f64::from(1 << 20)))));
        }
        _ => {}
    }
    for shares in shares {
        let p = Spot { face, shares };
        let at = plain(p.times(mesh)).map(|x| x / WHOLE as f64);
        for n in &ways {
            if !print.is_facing(*n) {
                continue;
            }
            let level = side.iter().map(|corner| dot(*n, corners[*corner])).max()?;
            // A ball that nothing below enters.
            let lo = whole(at);
            let middle = plain(lo);
            let below: Vec<Option<V>> = mesh
                .faces
                .iter()
                .map(|face| {
                    let corners = mesh.corners_of(*face);
                    if corners.iter().all(|corner| dot(*n, *corner) <= level) { None } else { Some(less(nearest(middle, corners.map(plain)), middle)) }
                })
                .collect();
            let close = below.iter().flatten().map(|way| inner(*way, *way).sqrt()).fold(1e6, f64::min);
            let ball = Zone { round: [true; 3], lo, hi: lo, r: (close * 0.9) as i64 };
            let planes: Vec<P> = below.iter().map(|way| way.map_or([0; 3], Thick::direction)).collect();
            if ball.r > 1 && print.is_hanging(mesh, p, *n, level, &ball, &planes) {
                return Some(Hanging { at, spot: p, n: *n, level, ball, planes });
            }
        }
        if side.len() == 1 {
            break;
        }
    }
    None
}

/// What shows that a mesh prints without support, or a place that hangs. A corner beside it when that cannot be shown either.
pub(super) enum Standing {
    Steps(Vec<Steps>),
    Hangs(Hanging),
    Open(V),
}

pub(super) fn seek_steps(mesh: &Mesh, print: &Print, stop: &Stop, pieces: &mut usize) -> Result<Standing, String> {
    let mut around: Vec<Vec<u32>> = vec![Vec::new(); mesh.corners.len()];
    for (place, face) in mesh.faces.iter().enumerate() {
        face.iter().for_each(|corner| around[*corner as usize].push(place as u32));
    }
    let mut all = Vec::with_capacity(mesh.faces.len());
    let mut fault: Option<(usize, usize)> = None;
    for (place, face) in mesh.faces.iter().enumerate() {
        if place % 1024 == 0 && stop.check().is_err() {
            return Err("It was stopped".to_owned());
        }
        *pieces += 1;
        let mut own: Steps = [Step::default(); 7];
        if print.is_under(mesh, *face) {
            for (which, side) in SIDES.iter().enumerate() {
                let from: Vec<u32> = side.iter().map(|corner| face[*corner]).collect();
                if from.iter().all(|corner| print.is_low(mesh.corners[*corner as usize])) {
                    continue;
                }
                let own_first = std::iter::once(place).chain(around[from[0] as usize].iter().map(|other| *other as usize));
                let found = own_first.filter(|other| from.iter().all(|corner| mesh.faces[*other].contains(corner))).find_map(|other| step(print, mesh, other, &from));
                match found {
                    Some(step) => own[which] = step,
                    // A whole face says more than its side.
                    None if fault.is_none_or(|(_, before)| which < before) => fault = Some((place, which)),
                    None => {}
                }
            }
        }
        all.push(own);
        if let Some((place, 0)) = fault
            && let Some(found) = hanging(print, mesh, place, SIDES[0])
        {
            return Ok(Standing::Hangs(found));
        }
    }
    Ok(match fault {
        None => Standing::Steps(all),
        Some((place, which)) => match hanging(print, mesh, place, SIDES[which]) {
            Some(found) => Standing::Hangs(found),
            None => Standing::Open(plain(mesh.corners[mesh.faces[place][0] as usize])),
        },
    })
}

/// Check that a closed mesh prints without support.
pub(super) fn prints(mesh: &Mesh, print: &Print, stop: &Stop, pieces: &mut usize) -> Result<Made, String> {
    Ok(match seek_steps(mesh, print, stop, pieces)? {
        Standing::Hangs(found) => Made::Broken { at: found.at, thick: 0.0 },
        Standing::Steps(all) if print.is_held(mesh, &all) => Made::Kept,
        Standing::Steps(_) => Made::Open { at: [0.0; 3] },
        Standing::Open(at) => Made::Open { at },
    })
}
