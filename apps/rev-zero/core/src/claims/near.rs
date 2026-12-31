//! What is near to what in a mesh, and a walk over its skin, for the searches. Nothing rests on how it looks.
//!
//! Nothing here decides: it only helps the searches, whose finds are judged by proved checks.

use super::gap::{Spot, WHOLE, Walk};
use super::space::{V, along, cross, inner, less, nearest, plain, ray, unit, whole};
use super::triangles::{Mesh, P, TICKS};

/// Triangles in an order in which neighbours are close, and a box around each half, and each half of that.
pub(super) struct Tree {
    pub mesh: Mesh,
    /// The box of the triangles from one place to another, at the place of its node.
    pub boxes: Vec<[P; 2]>,
    /// How far the middles of its triangles are apart. Cutting a node with long triangles that lie side by side makes it no shorter.
    pub spread: Vec<i64>,
}

/// Some of the triangles that follow each other.
#[derive(Clone, Copy)]
pub(super) struct Node {
    pub at: usize,
    pub from: usize,
    pub to: usize,
}

impl Node {
    pub(super) fn count(self) -> usize {
        self.to - self.from
    }

    pub(super) fn halves(self) -> [Self; 2] {
        let middle = usize::midpoint(self.from, self.to);
        [Self { at: 2 * self.at + 1, from: self.from, to: middle }, Self { at: 2 * self.at + 2, from: middle, to: self.to }]
    }
}

impl Tree {
    pub(super) fn new(mut mesh: Mesh) -> Self {
        let mut faces = std::mem::take(&mut mesh.faces);
        let mut boxes = vec![[[0; 3]; 2]; faces.len().next_power_of_two() * 2];
        let mut spread = vec![0; boxes.len()];
        let root = Node { at: 0, from: 0, to: faces.len() };
        let mut left = vec![root];
        while let Some(node) = left.pop() {
            let own = &mut faces[node.from..node.to];
            let corners = own.iter().flat_map(|face| mesh.corners_of(*face));
            let around = corners.fold([[i64::MAX; 3], [i64::MIN; 3]], |[low, high], corner| {
                [std::array::from_fn(|axis| low[axis].min(corner[axis])), std::array::from_fn(|axis| high[axis].max(corner[axis]))]
            });
            boxes[node.at] = around;
            if node.count() > 1 {
                let middle_of = |face: &[u32; 3], axis: usize| mesh.corners_of(*face).iter().map(|corner| corner[axis]).sum::<i64>();
                let wide = [0, 1, 2].map(|axis| {
                    let all = || own.iter().map(|face| middle_of(face, axis));
                    all().max().unwrap_or(0) - all().min().unwrap_or(0)
                });
                let axis = (0..3).max_by_key(|axis| wide[*axis]).unwrap_or(0);
                spread[node.at] = wide[axis].max(1);
                let middle = own.len() / 2;
                own.select_nth_unstable_by_key(middle, |face| middle_of(face, axis));
                left.extend(node.halves());
            }
        }
        mesh.faces = faces;
        Self { mesh, boxes, spread }
    }

    /// Where the triangles of each node look, all in all.
    pub(super) fn looks(&self) -> Vec<V> {
        let mut looks = vec![[0.0; 3]; self.boxes.len()];
        self.look(self.root(), &mut looks);
        looks
    }

    fn look(&self, node: Node, looks: &mut [V]) -> V {
        let own = if node.count() > 1 {
            let [one, other] = node.halves().map(|half| self.look(half, looks));
            along(one, other, 1.0)
        } else {
            self.mesh.faces[node.from..node.to].iter().fold([0.0; 3], |sum, face| {
                let [a, b, c] = self.mesh.corners_of(*face);
                let far = |p: P| -> V { std::array::from_fn(|axis| (p[axis] - a[axis]) as f64) };
                along(sum, cross(far(b), far(c)), 1.0)
            })
        };
        looks[node.at] = own;
        own
    }

    pub(super) fn root(&self) -> Node {
        Node { at: 0, from: 0, to: self.mesh.faces.len() }
    }

    pub(super) fn corners(&self, node: Node) -> impl Iterator<Item = P> + '_ {
        self.mesh.faces[node.from..node.to].iter().flat_map(|face| self.mesh.corners_of(*face))
    }
}

/// The nearest points of two straight pieces.
pub(super) fn nearest_of_lines([a, b]: [V; 2], [c, d]: [V; 2]) -> (V, V) {
    let (u, v, w) = (less(b, a), less(d, c), less(a, c));
    let (uu, uv, vv, uw, vw) = (inner(u, u), inner(u, v), inner(v, v), inner(u, w), inner(v, w));
    let wide = uu * vv - uv * uv;
    let mut s = if wide > 1e-12 * uu * vv { ((uv * vw - vv * uw) / wide).clamp(0.0, 1.0) } else { 0.0 };
    let mut t = if vv > 0.0 { (uv * s + vw) / vv } else { 0.0 };
    if !(0.0..=1.0).contains(&t) {
        t = t.clamp(0.0, 1.0);
        s = if uu > 0.0 { ((uv * t - uw) / uu).clamp(0.0, 1.0) } else { 0.0 };
    }
    (along(a, u, s), along(c, v, t))
}

/// Where a straight piece goes through a triangle.
pub(super) fn through([p, q]: [V; 2], [a, b, c]: [V; 3]) -> Option<V> {
    let n = cross(less(b, a), less(c, a));
    let (from, to) = (inner(n, less(p, a)), inner(n, less(q, a)));
    if from * to > 0.0 || from == to {
        return None;
    }
    let at = along(p, less(q, p), from / (from - to));
    let is_in = [(a, b), (b, c), (c, a)].iter().all(|(from, to)| inner(n, cross(less(*to, *from), less(at, *from))) >= 0.0);
    is_in.then_some(at)
}

/// The nearest points of two triangles.
pub(super) fn nearest_of(a: [V; 3], b: [V; 3]) -> (V, V) {
    let sides = |t: [V; 3]| [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
    let crossing = sides(a).into_iter().find_map(|side| through(side, b)).or_else(|| sides(b).into_iter().find_map(|side| through(side, a)));
    if let Some(at) = crossing {
        return (at, at);
    }
    let corners = a.into_iter().map(|p| (p, nearest(p, b))).chain(b.into_iter().map(|q| (nearest(q, a), q)));
    let lines = sides(a).into_iter().flat_map(|one| sides(b).map(|other| nearest_of_lines(one, other)));
    let long = |pair: &(V, V)| inner(less(pair.0, pair.1), less(pair.0, pair.1));
    corners.chain(lines).min_by(|x, y| long(x).total_cmp(&long(y))).unwrap_or((a[0], b[0]))
}

/// Shares of the corners that make about the point.
pub(super) fn spot(face: usize, p: V, [a, b, c]: [V; 3]) -> Spot {
    let (u, v, w) = (less(b, a), less(c, a), less(p, a));
    let (uu, uv, vv, uw, vw) = (inner(u, u), inner(u, v), inner(v, v), inner(u, w), inner(v, w));
    let wide = uu * vv - uv * uv;
    let (s, t) = if wide > 1e-12 * uu * vv {
        ((vv * uw - uv * vw) / wide, (uu * vw - uv * uw) / wide)
    } else if uu > 0.0 {
        // It has no width, so it is a line.
        (uw / uu, 0.0)
    } else {
        (0.0, 0.0)
    };
    let s = (s.clamp(0.0, 1.0) * WHOLE as f64).round() as i64;
    let t = ((t.clamp(0.0, 1.0) * WHOLE as f64).round() as i64).min(WHOLE - s);
    Spot { face, shares: [WHOLE - s - t, s, t] }
}

/// Points right beside a corner, and the corner itself.
pub(super) fn beside(corner: P, gap: i64) -> impl Iterator<Item = P> {
    let step = (gap / 4).min(4_096);
    let ways: [P; 9] = [[0; 3], [1, 1, 1], [-1, 1, -1], [1, -1, -1], [-1, -1, 1], [1, 1, -1], [-1, 1, 1], [1, -1, 1], [-1, -1, -1]];
    // Not on a slant that a model is likely to have.
    ways.into_iter().map(move |way| std::array::from_fn(|axis| corner[axis] + way[axis] * (step - step * axis as i64 / 5)))
}

/// Whether a point that is not on the skin is inside, as far as it can be told.
pub(super) fn is_inside(mesh: &Mesh, at: P) -> bool {
    beside(at, 1_024).find_map(|at| ray(mesh, at)).is_some_and(|(_, winds)| winds > 0)
}

/// A walk over the skin of `a` from places outside `b`, or a point that is within both.
pub(super) fn walk(a: &Mesh, b: &Mesh, gap: i64) -> Result<Vec<Walk>, Option<P>> {
    let mut around: Vec<Vec<u32>> = vec![Vec::new(); a.corners.len()];
    for (place, face) in a.faces.iter().enumerate() {
        face.iter().for_each(|corner| around[*corner as usize].push(place as u32));
    }
    let mut known = vec![false; a.corners.len()];
    let mut steps = Vec::new();
    for (place, face) in a.faces.iter().enumerate() {
        if known[face[0] as usize] {
            continue;
        }
        let corner = a.corners[face[0] as usize];
        let seen = beside(corner, gap).find_map(|at| ray(b, at).map(|(way, winds)| (at, way, winds)));
        let (at, way, winds) = seen.ok_or(None)?;
        if winds > 0 {
            return Err(within(a, b, *face));
        }
        steps.push(Walk::Start { face: place, at, along: way });
        known[face[0] as usize] = true;
        let mut left = vec![face[0]];
        while let Some(corner) = left.pop() {
            for next in &around[corner as usize] {
                let corners = a.faces[*next as usize];
                if corners.iter().any(|corner| !known[*corner as usize]) {
                    steps.push(Walk::Go(*next as usize));
                    for corner in corners {
                        if !std::mem::replace(&mut known[corner as usize], true) {
                            left.push(corner);
                        }
                    }
                }
            }
        }
    }
    Ok(steps)
}

/// A point under a triangle of `a` that is in `b` too.
pub(super) fn within(a: &Mesh, b: &Mesh, face: [u32; 3]) -> Option<P> {
    let [p, q, r] = a.corners_of(face).map(plain);
    let out = unit(cross(less(q, p), less(r, p)))?;
    let middle = [0, 1, 2].map(|axis| (p[axis] + q[axis] + r[axis]) / 3.0);
    [1e-1, 1e-2, 1e-3, 1e-4].into_iter().map(|step| whole(along(middle, out, -step * TICKS))).find(|at| [a, b].iter().all(|mesh| ray(mesh, *at).is_some_and(|(_, winds)| winds > 0)))
}
