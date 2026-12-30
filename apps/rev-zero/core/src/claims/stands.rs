//! Looks for what `cells.rs` can check: how to cut space, the way from cell to cell, and four places near each cell on the
//! surface. Nothing rests on how it looks.
//!
//! Nothing here decides: what it finds is judged by the proved `cells.rs`, and what it misses is said to be open.

use super::cells::{self, Cell, EVERYWHERE, Fault, Formula, Guide, Known, Leaf, Matching, Near, Open, PARTS, Pass, State, Work, holds, round};
use super::form::{Form, Tape};
use super::promise::{Model, SPACE};
use super::search::Found;
use super::solid::{V, along, cross, inner, less, plain, ray, unit, whole};
use super::triangles::{Evidence, Mesh, P, TICKS, Zone};
use crate::kernel::Stop;

/// Cells that are looked at before giving up. About ten seconds.
const MOST_CELLS: usize = 3_000_000;
/// Triangles near a cell that may still lie in one sheet.
const MOST_NEAR: usize = 48;
/// Rays that are counted to learn the side of a group of cells.
const MOST_RAYS: usize = 500;
/// Parts of rooms that hang together, when they are this few, are looked at again.
const FEW: u32 = 64;
/// Cells that could not be settled before giving up.
const MOST_MISSED: usize = 1000;
/// Cells in which a fault is looked for.
const MOST_FAULTS: usize = 24;
/// Places where the claim is most likely false, which are looked at first.
const MOST_DOUBTS: usize = 12;
/// How far off the middle of a triangle has to be to be such a place, as a share of the distance.
const DOUBT: f64 = 0.3;
/// How far a triangle is from the surface at most, more or less, as a share of its side.
const ROUGH: f64 = 0.2;
/// How large a cell on the surface may be, corner to corner, as a share of the distance.
const SHARE: f64 = 0.4;

/// A plane that parts a box from a triangle: across an axis, along the triangle, or along an edge of each. If there is any, it
/// is one of these.
fn plane(zone: &Zone, face: [P; 3]) -> Option<P> {
    for axis in 0..3 {
        for (way, is_beyond) in [(1, face.iter().all(|p| p[axis] >= zone.hi[axis])), (-1, face.iter().all(|p| p[axis] <= zone.lo[axis]))] {
            if is_beyond {
                let mut n = [0; 3];
                n[axis] = way;
                return Some(n);
            }
        }
    }
    let good = |n: V| {
        let most = n.iter().fold(0.0_f64, |most, x| most.max(x.abs()));
        // What is small enough is exact.
        let share = if most <= f64::from(1 << 26) { 1.0 } else { f64::from(1 << 26) / most };
        let n = whole(n.map(|x| x * share));
        [n, n.map(|x| -x)].into_iter().find(|n| zone.is_parted(*n, face))
    };
    let [a, b, c] = face;
    let edges = [[a, b], [b, c], [c, a]].map(|[from, to]| plain(std::array::from_fn(|axis| to[axis] - from[axis])));
    let across = edges.iter().flat_map(|e| [[0.0, e[2], -e[1]], [-e[2], 0.0, e[0]], [e[1], -e[0], 0.0]]);
    std::iter::once(cross(edges[0], less([0.0; 3], edges[2]))).chain(across).find_map(good)
}

/// Where space was cut, in the order it was visited: a cut is followed by all that is below it, then by all that is above.
enum Node {
    Cut { axis: usize, at: i64, above: usize },
    Leaf(usize),
}

struct Cutter<'a> {
    root: Cell,
    /// The square of the largest cell on the surface, corner to corner.
    small: i128,
    within: i64,
    /// About a quarter of a triangle's side.
    rough: i64,
    nodes: Vec<Node>,
    /// Cuts whose upper half was not visited yet.
    open: Vec<(usize, bool)>,
    count: usize,
    stop: &'a Stop,
}

impl Cutter<'_> {
    fn add(&mut self, node: Node) {
        let place = self.nodes.len();
        if let Some((cut, true)) = self.open.last().copied() {
            self.open.pop();
            if let Node::Cut { above, .. } = &mut self.nodes[cut] {
                *above = place;
            }
        } else if let Some(open) = self.open.last_mut() {
            open.1 = true;
        }
        if matches!(node, Node::Cut { .. }) {
            self.open.push((place, false));
        }
        self.nodes.push(node);
    }

    fn wanted(&self, leaf: &Leaf) -> Option<(usize, i64)> {
        let Cell { lo, hi } = leaf.cell;
        // First what is round the model, in six pieces.
        for axis in 0..3 {
            for at in [self.root.lo[axis], self.root.hi[axis]] {
                if lo[axis] < at && at < hi[axis] {
                    return Some((axis, at));
                }
            }
        }
        if matches!(leaf.state, State::Free(Some(_)) | State::Sheet { .. }) || !self.root.has(lo) || !self.root.has(hi) {
            return None;
        }
        let size: P = std::array::from_fn(|axis| hi[axis] - lo[axis]);
        if size.iter().map(|side| i128::from(*side) * i128::from(*side)).sum::<i128>() <= self.small {
            return None;
        }
        let axis = (0..3).max_by_key(|axis| (size[*axis], 3 - axis))?;
        (size[axis] > 1).then(|| (axis, lo[axis] + size[axis] / 2))
    }
}

impl Guide for Cutter<'_> {
    fn margins(&self, cell: &Cell) -> [i64; 2] {
        let long = (0..3).map(|axis| cell.hi[axis] - cell.lo[axis]).max().unwrap_or(0);
        let half = long / 2;
        // On a small cell a triangle can lie farther from the surface than half its size.
        [half, if long <= self.rough * 4 { half.max(self.rough) } else { half }]
    }

    fn looks(&self, cell: &Cell, count: usize) -> bool {
        count <= MOST_NEAR || (0..3).all(|axis| cell.hi[axis] - cell.lo[axis] <= self.within / 2)
    }

    fn plane(&self, zone: &Zone, face: [P; 3]) -> Option<P> {
        plane(zone, face)
    }

    fn cut(&mut self, leaf: &Leaf) -> Option<(usize, i64)> {
        let cut = self.wanted(leaf);
        self.add(cut.map_or(Node::Leaf(self.count), |(axis, at)| Node::Cut { axis, at, above: 0 }));
        self.count += usize::from(cut.is_none());
        cut
    }

    fn is_over(&self) -> bool {
        self.nodes.len() > MOST_CELLS || (self.nodes.len().is_multiple_of(1024) && self.stop.check().is_err())
    }
}

/// The cell that a place is in. On a side between two, the lower one.
fn locate(nodes: &[Node], p: P) -> Option<usize> {
    let mut place = 0;
    loop {
        match nodes.get(place)? {
            Node::Leaf(leaf) => return Some(*leaf),
            Node::Cut { axis, at, above } => place = if p[*axis] <= *at { place + 1 } else { *above },
        }
    }
}

fn middle(cell: &Cell) -> P {
    std::array::from_fn(|axis| cell.lo[axis] + (cell.hi[axis] - cell.lo[axis]) / 2)
}

/// Places in a leaf that a neighbour may have too, or from which a ray can be sent.
fn places(leaf: &Leaf) -> impl Iterator<Item = (P, P)> + '_ {
    let Cell { lo, hi } = leaf.cell;
    (0..3).flat_map(move |axis| {
        [false, true].into_iter().flat_map(move |is_high| {
            [[0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]].into_iter().map(move |corner| {
                let mut at = middle(&leaf.cell);
                at[axis] = if is_high { hi[axis] } else { lo[axis] };
                for (turn, way) in corner.into_iter().enumerate() {
                    let other = (axis + 1 + turn) % 3;
                    at[other] += way * ((hi[other] - lo[other]) * 7 / 16);
                }
                let mut beyond = at;
                beyond[axis] += if is_high { 1 } else { -1 };
                (at, beyond)
            })
        })
    })
}

/// Places just beyond both sides of a sheet, and deeper: across from the middle of its cell and from the corner nearest there.
fn beside(leaf: &Leaf) -> Vec<(P, P)> {
    let State::Sheet { n, low, high } = leaf.state else { return Vec::new() };
    let way = plain(n);
    let long = inner(way, way);
    let deep = (leaf.cell.lo[0] - leaf.room.lo[0]) as f64 * long.sqrt();
    let mut places = Vec::with_capacity(16);
    for (side, sign) in [(low, -1), (high, 1)] {
        let corner = std::array::from_fn(|axis| if n[axis] * sign > 0 { leaf.cell.hi[axis] } else { leaf.cell.lo[axis] });
        for from in [middle(&leaf.cell), corner].map(plain) {
            for share in [0.0, 0.3, 0.6, 0.9] {
                let to = side as f64 / PARTS as f64 + sign as f64 * (share * deep + long.sqrt() * 4.0);
                let at = whole(along(from, way, (to - inner(way, from)) / long));
                places.push((at, at));
            }
        }
    }
    places
}

/// An open part of a room, as one number.
fn name((leaf, is_above): Open) -> u32 {
    (leaf * 2 + usize::from(is_above)) as u32
}

fn open(name: u32) -> Open {
    (name as usize / 2, name % 2 == 1)
}

/// How many open parts a room has.
fn parts(leaf: &Leaf) -> usize {
    match leaf.state {
        State::Free(_) => 1,
        State::Sheet { .. } => 2,
        State::Crossed => 0,
    }
}

/// Open parts of rooms that hang together, and the places that two of them share.
struct Groups<'a> {
    leaves: &'a [Leaf],
    nodes: &'a [Node],
    /// For each part another one of its group. The first of a group has itself.
    before: Vec<u32>,
    joins: Vec<(u32, u32, P)>,
}

impl<'a> Groups<'a> {
    fn new(leaves: &'a [Leaf], nodes: &'a [Node], stop: &Stop) -> Option<Self> {
        let mut groups = Self { leaves, nodes, before: (0..leaves.len() as u32 * 2).collect(), joins: Vec::new() };
        for (own, leaf) in leaves.iter().enumerate().filter(|(_, leaf)| parts(leaf) > 0) {
            if own % 4096 == 0 && stop.check().is_err() {
                return None;
            }
            for (at, beyond) in places(leaf).chain(beside(leaf)) {
                let Some(other) = locate(nodes, beyond) else { continue };
                for is_above in [false, true].into_iter().take(parts(leaf)) {
                    groups.join((own, is_above), other, at);
                }
            }
        }
        groups.join_small();
        Some(groups)
    }

    fn first(&mut self, mut one: u32) -> u32 {
        while self.before[one as usize] != one {
            self.before[one as usize] = self.before[self.before[one as usize] as usize];
            one = self.before[one as usize];
        }
        one
    }

    /// Joins a part with those of another leaf that have the place too. Whether that is news.
    fn join(&mut self, own: Open, other: usize, at: P) -> bool {
        let mut is_new = false;
        if !holds(self.leaves, own, at) {
            return false;
        }
        for is_above in [false, true].into_iter().take(parts(&self.leaves[other])) {
            if !holds(self.leaves, (other, is_above), at) {
                continue;
            }
            let (a, b) = (name(own), name((other, is_above)));
            let (x, y) = (self.first(a), self.first(b));
            if x != y {
                self.before[x as usize] = y;
                self.joins.push((a, b, at));
                is_new = true;
            }
        }
        is_new
    }

    /// Looks again at what is still on its own, often a corner of a room beyond its sheet: at places all over the room.
    fn join_small(&mut self) {
        let mut sizes = vec![0_u32; self.before.len()];
        for part in 0..self.before.len() as u32 {
            sizes[self.first(part) as usize] += 1;
        }
        for own in 0..self.leaves.len() {
            let Leaf { room, state: State::Sheet { .. }, .. } = self.leaves[own] else { continue };
            for is_above in [false, true] {
                if sizes[self.first(name((own, is_above))) as usize] >= FEW {
                    continue;
                }
                for turn in (0..9 * 9 * 9).map(|turn| [turn % 9, turn / 9 % 9, turn / 81]) {
                    let at = std::array::from_fn(|axis| room.lo[axis] + (room.hi[axis] - room.lo[axis]) * turn[axis] / 8);
                    if !holds(self.leaves, (own, is_above), at) {
                        continue;
                    }
                    let Some(other) = locate(self.nodes, at).filter(|other| *other != own) else { continue };
                    if self.join((own, is_above), other, at) && [false, true].into_iter().any(|side| sizes[self.first(name((other, side))) as usize] >= FEW) {
                        break;
                    }
                }
            }
        }
    }
}

/// Learns on which side of the mesh each open part is, with one ray for each group. `None` when it is stopped.
fn learn(mesh: &Mesh, matching: &mut Matching, nodes: &[Node], stop: &Stop) -> Option<()> {
    let leaves = matching.leaves();
    let mut groups = Groups::new(leaves, nodes, stop)?;
    let count = leaves.len() * 2;
    let mut near: Vec<Vec<u32>> = vec![Vec::new(); count];
    for (index, (from, to, _)) in groups.joins.iter().enumerate() {
        near[*from as usize].push(index as u32);
        near[*to as usize].push(index as u32);
    }
    let wide = |part: u32| {
        let cell = leaves[part as usize / 2].cell;
        (0..3).map(|axis| cell.hi[axis] - cell.lo[axis]).min().unwrap_or(0)
    };
    // The largest cell of a group is where a ray is most likely to be fair.
    let mut size = vec![0_u32; count];
    let mut best: Vec<Option<u32>> = vec![None; count];
    for part in (0..count as u32).filter(|part| usize::from(part % 2 == 1) < parts(&leaves[*part as usize / 2])) {
        let first = groups.first(part) as usize;
        size[first] += 1;
        if best[first].is_none_or(|known| wide(part) > wide(known)) {
            best[first] = Some(part);
        }
    }
    let mut firsts: Vec<u32> = (0..count as u32).filter(|first| size[*first as usize] > 0).collect();
    firsts.sort_by_key(|first| std::cmp::Reverse(size[*first as usize]));
    let joins = groups.joins;
    let starts: Vec<(u32, Vec<P>)> = firsts
        .into_iter()
        .take(MOST_RAYS)
        .filter_map(|first| best[first as usize])
        .map(|start| {
            let leaf = &leaves[start as usize / 2];
            let all = std::iter::once(middle(&leaf.cell)).chain(places(leaf).map(|(at, _)| at)).chain(beside(leaf).into_iter().map(|(at, _)| at));
            (start, all.filter(|at| holds(leaves, open(start), *at)).take(4).collect())
        })
        .collect();
    for (start, places) in starts {
        if stop.check().is_err() {
            return None;
        }
        let is_told = places.into_iter().any(|from| ray(mesh, from).is_some_and(|(way, _)| matching.tell(Pass::Look { open: open(start), from, ray: way })));
        let mut next = if is_told { vec![start] } else { Vec::new() };
        while let Some(own) = next.pop() {
            for join in &near[own as usize] {
                let (a, b, at) = joins[*join as usize];
                let to = if a == own { b } else { a };
                if matching.known(open(to)).is_none() && matching.tell(Pass::Over { from: open(own), to: open(to), at }) {
                    next.push(to);
                }
            }
        }
    }
    Some(())
}

/// Ways to look from the middle of a cell.
const WAYS: [V; 13] = [
    [1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.0, 0.7, 0.7],
    [0.0, 0.7, -0.7],
    [0.7, 0.0, 0.7],
    [0.7, 0.0, -0.7],
    [0.7, 0.7, 0.0],
    [0.7, -0.7, 0.0],
    [0.6, 0.6, 0.5],
    [-0.6, 0.6, 0.5],
    [0.6, -0.6, 0.5],
    [0.6, 0.6, -0.5],
];

/// What was found of [`Near`]: material and air of the mesh, material and air of the formula.
#[derive(Default)]
struct Finds {
    full: Option<Known>,
    air: Option<Known>,
    filled: Option<P>,
    empty: Option<P>,
}

impl Finds {
    /// All four, or which of them is missing.
    fn all(&self) -> Result<Near, usize> {
        match *self {
            Self { full: Some(full), air: Some(air), filled: Some(filled), empty: Some(empty) } => Ok(Near { full, air, filled, empty }),
            _ => Err([self.full.is_none(), self.air.is_none(), self.filled.is_none(), self.empty.is_none()].iter().position(|missing| *missing).unwrap_or(0)),
        }
    }
}

struct Finder<'a> {
    mesh: &'a Mesh,
    formula: &'a Formula,
    nodes: &'a [Node],
    within: i64,
    /// Rays that may still be counted.
    rays: usize,
    work: Work,
}

impl Finder<'_> {
    /// Four places near the cell, or which of the four was not found.
    fn places(&mut self, cell: &Cell, matching: &Matching) -> Result<Near, usize> {
        let (from, most) = (plain(middle(cell)), self.within as f64);
        let is_near = |p: &P| cell.far(*p) <= i128::from(self.within) * i128::from(self.within);
        // Which way the formula grows.
        let out = if let cells::Form::Sheet { n, .. } = self.formula.form(cell, &mut self.work) { unit(plain(n)) } else { None };
        let shares = [0.0, 0.2, 0.35, 0.5, 0.6, 0.7, 0.8, 0.9];
        let lines = out.into_iter().chain(WAYS).flat_map(|way| shares.into_iter().flat_map(move |share| [share, -share].map(|by| way.map(|x| x * by))));
        let all = (0..9 * 9 * 9).map(|turn| [turn % 9, turn / 9 % 9, turn / 81].map(|x| f64::from(x - 4) * 0.22));
        let to = |by: V| whole(along(from, by, most));
        let mut finds = Finds::default();
        for p in lines.chain(all.clone()).map(to).filter(is_near) {
            if finds.full.is_none() || finds.air.is_none() {
                for open in locate(self.nodes, p).into_iter().flat_map(|leaf| [(leaf, false), (leaf, true)]) {
                    if let Some(winds) = matching.known(open).filter(|_| holds(matching.leaves(), open, p)) {
                        let place = if winds > 0 { &mut finds.full } else { &mut finds.air };
                        place.get_or_insert(Known::In(open, p));
                    }
                }
            }
            if finds.filled.is_none() || finds.empty.is_none() {
                match self.formula.side(&Cell { lo: p, hi: p }, &mut self.work) {
                    Some(true) => _ = finds.filled.get_or_insert(p),
                    Some(false) => _ = finds.empty.get_or_insert(p),
                    None => {}
                }
            }
            if let Ok(near) = finds.all() {
                return Ok(near);
            }
        }
        // Close to a sharp edge no open part is near enough, but a ray can be counted from a place well inside, or well outside.
        for (place, is_full) in [(&mut finds.full, true), (&mut finds.air, false)] {
            if place.is_some() || self.rays == 0 {
                continue;
            }
            let (formula, work) = (self.formula, &mut self.work);
            let mut depth = |p: P| {
                formula.form(&Cell { lo: p, hi: p }, work);
                work[formula.tape().roots[2]].map(|b| if is_full { -i128::from(b.range.hi) } else { b.range.lo.into() })
            };
            let best = all.clone().map(to).filter(is_near).filter_map(|p| Some((depth(p)?, p))).max();
            let Some((_, from)) = best else { continue };
            self.rays -= 1;
            *place = ray(self.mesh, from).filter(|(_, winds)| (*winds > 0) == is_full).map(|(ray, _)| Known::Seen { from, ray });
        }
        finds.all()
    }
}

/// The box that a model is cut off at, in ticks.
pub(super) fn edges(form: &Form, model: Model) -> Option<[[i64; 2]; 3]> {
    let ends = Tape::new(form, model.bounds.as_flattened());
    let mut work = Vec::new();
    ends.bounds(&[SPACE; 3], &mut work);
    let mut edges = [[0; 2]; 3];
    for (place, root) in ends.roots.iter().enumerate() {
        let end = work[*root]?;
        edges[place / 2][place % 2] = if place % 2 == 0 { end.lo.div_euclid(PARTS) - 1 } else { end.hi.div_euclid(PARTS) + 1 };
    }
    Some(edges)
}

/// The box round the mesh and the formula, as a cube whose sides can be halved to the end.
fn around(mesh: &Mesh, edges: &[[i64; 2]; 3], within: i64) -> Option<Cell> {
    let ends: [[i64; 2]; 3] = std::array::from_fn(|axis| {
        let corners = mesh.faces.iter().flat_map(|face| mesh.corners_of(*face)).map(|corner| corner[axis]);
        corners.fold(edges[axis], |[lo, hi], x| [lo.min(x), hi.max(x)])
    });
    let widest = ends.iter().map(|[lo, hi]| hi - lo).max().unwrap_or(0) + within;
    let side = i64::try_from(u64::try_from(widest).ok()?.checked_next_power_of_two()?).ok()?;
    // Not in line with the model, whose faces often lie at a half or a quarter.
    let lo: P = ends.map(|[lo, hi]| (lo + hi) / 2 - side / 2 - side / 317);
    Some(Cell { lo, hi: lo.map(|x| x + side + side / 128) })
}

/// Check that a closed mesh stands for the formula it was made from, within a distance in millimetres: everywhere, or in a box.
pub(super) fn decide(
    mesh: &Mesh,
    formula: &Formula,
    edges: [[i64; 2]; 3],
    within: f64,
    over: Option<[V; 2]>,
    stop: &Stop,
    pieces: &mut usize,
) -> Result<Found, String> {
    if !(1e-3..=1e3).contains(&within) {
        return Err("The distance has to be a size, from a thousandth of a millimetre to a metre".to_owned());
    }
    let within = (within * TICKS).round() as i64;
    let (over, root) = match over {
        None => (EVERYWHERE, around(mesh, &edges, within).ok_or("The model is too large to be checked")?),
        Some([from, to]) => {
            if !(0..3).all(|axis| from[axis] < to[axis] && from[axis].abs().max(to[axis].abs()) <= 1e5) {
                return Err("The region holds nothing: an end is not above its beginning".to_owned());
            }
            let over = Cell { lo: from.map(|x| (x * TICKS).floor() as i64), hi: to.map(|x| (x * TICKS).ceil() as i64) };
            (over, over)
        }
    };
    let lengths = mesh.faces.iter().map(|face| {
        let [a, b, _] = mesh.corners_of(*face).map(plain);
        inner(less(b, a), less(b, a)).sqrt()
    });
    let rough = (lengths.sum::<f64>() / mesh.faces.len().max(1) as f64 * ROUGH) as i64;
    let search = Search { mesh, formula, within, rough, stop };
    // First where it is most likely false, which is quick to see.
    for at in search.farthest(&over) {
        let near = round(at, 2 * within).within(&over);
        if let Ok(found @ Found::Broken { .. }) = search.look(near, near, MOST_FAULTS, pieces) {
            return Ok(found);
        }
        stop.check().map_err(|_| STOPPED)?;
    }
    search.look(over, root, MOST_MISSED, pieces)
}

const STOPPED: &str = "It was stopped";

struct Search<'a> {
    mesh: &'a Mesh,
    formula: &'a Formula,
    within: i64,
    /// About how far a triangle is from the surface.
    rough: i64,
    stop: &'a Stop,
}

impl Search<'_> {
    /// Looks through a box. `root` is the part of it that has anything in it. Gives up after as many cells as `most_missed`.
    fn look(&self, over: Cell, root: Cell, most_missed: usize, pieces: &mut usize) -> Result<Found, String> {
        let &Self { mesh, formula, within, rough, stop } = self;
        let small = (within as f64 * SHARE).powi(2) as i128;
        let mut cutter = Cutter { root, small, within, rough, nodes: Vec::new(), open: Vec::new(), count: 0, stop };
        let matching = Matching::new(mesh, formula, over, within, &mut cutter);
        let nodes = cutter.nodes;
        *pieces += nodes.len();
        stop.check().map_err(|_| STOPPED)?;
        let mut matching = matching.ok_or("It would take too long. A larger distance can be checked, or a smaller box of the model")?;
        learn(mesh, &mut matching, &nodes, stop).ok_or(STOPPED)?;
        let mut finder = Finder { mesh, formula, nodes: &nodes, within, rays: most_missed, work: Vec::new() };
        let mut faults: Vec<(P, usize)> = Vec::new();
        let mut count = 0_usize;
        let mut last = None;
        for own in 0..matching.leaves().len() {
            if own.is_multiple_of(4096) {
                stop.check().map_err(|_| STOPPED)?;
            }
            // What is near one cell is often near the next.
            if matching.settle(own, None) || last.as_ref().is_some_and(|near| matching.settle(own, Some(near))) {
                continue;
            }
            let cell = matching.leaves()[own].cell;
            let missing = match finder.places(&cell, &matching) {
                Ok(near) if matching.settle(own, Some(&near)) => {
                    last = Some(near);
                    continue;
                }
                Ok(_) => 0,
                Err(missing) => missing,
            };
            // A few of them, from all over.
            count += 1;
            if count > most_missed {
                break;
            }
            if faults.len() < MOST_FAULTS {
                faults.push((middle(&cell), missing));
            } else if count.is_multiple_of(MOST_FAULTS) {
                faults[count / MOST_FAULTS % MOST_FAULTS] = (middle(&cell), missing);
            }
        }
        if matching.is_shown() {
            return Ok(Found::Kept);
        }
        let kinds = [Fault::Lacking, Fault::Closed, Fault::Extra, Fault::Hollow];
        let found = faults.into_iter().find_map(|(at, missing)| {
            let beside = (0..3).flat_map(|axis| {
                [within / 3, -within / 3].map(|by| {
                    let mut p = at;
                    p[axis] += by;
                    p
                })
            });
            std::iter::once(at).chain(beside).find(|at| over.has(*at) && self.is_fault(kinds[missing], *at))
        });
        Ok(found.map_or(Found::Open, |at| Found::Broken { at: plain(at).map(|x| x / TICKS).to_vec(), by: within as f64 / TICKS }))
    }

    /// Whether it can be shown that the mesh does not stand for the formula at this place.
    fn is_fault(&self, fault: Fault, at: P) -> bool {
        let &Self { mesh, formula, within, .. } = self;
        let room = fault.room(at, within);
        let planes = || mesh.faces.iter().map(|face| plane(&room, mesh.corners_of(*face))).collect::<Option<Vec<P>>>();
        let Some(planes) = (if fault == Fault::Extra { Some(Vec::new()) } else { planes() }) else { return false };
        let Some((way, _)) = ray(mesh, at) else { return false };
        fault.is_at(mesh, formula, within, at, &Evidence { planes, rays: vec![(at, way)], half: 0 }, &mut Vec::new())
    }

    /// The middles of the triangles that are farthest from the surface of the formula, as far as its slope tells, when that is
    /// far enough for a doubt.
    fn farthest(&self, over: &Cell) -> Vec<P> {
        let mut work = Vec::new();
        let mut far: Vec<(f64, P)> = Vec::new();
        for face in &self.mesh.faces {
            let corners = self.mesh.corners_of(*face);
            let at: P = std::array::from_fn(|axis| (corners[0][axis] + corners[1][axis] + corners[2][axis]) / 3);
            if !over.has(at) {
                continue;
            }
            self.formula.form(&round(at, 0), &mut work);
            let Some(there) = work[self.formula.tape().roots[2]] else { continue };
            let slope = plain(there.slope.n);
            let off = (there.range.lo as f64 + there.range.hi as f64) / 2.0 / inner(slope, slope).sqrt() * TICKS;
            if off.is_finite() && off.abs() > DOUBT * self.within as f64 {
                far.push((off.abs(), at));
            }
        }
        far.sort_by(|a, b| b.0.total_cmp(&a.0));
        far.into_iter().map(|(_, at)| at).step_by(3).take(MOST_DOUBTS).collect()
    }
}
