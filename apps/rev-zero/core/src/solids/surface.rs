//! A closed surface that can say how far away a point is, and whether it is inside.

use std::collections::HashMap;

use super::space::{P, add, bounds, cross, distance, dot, length, mix, scale, sub, unit};

/// Faces in a leaf of the tree.
const LEAF: usize = 4;
/// Points this near to a plane are in it, in millimetres. The viewer's meshes are rounded about as coarsely.
pub const LEVEL: f64 = 2e-5;
/// Directions to look in. They run along nothing a model is likely to have an edge along.
const LOOKS: [P; 3] = [
    [0.813_273_1, 0.437_190_7, 0.383_991_9],
    [-0.291_337_7, 0.700_991_3, 0.650_927_3],
    [0.180_317_9, -0.540_731_1, 0.821_637_9],
];

/// A flat outline with no corner that points inwards.
#[derive(Clone, Debug)]
pub struct Face {
    pub corners: Vec<P>,
    pub normal: P,
    /// One of the triangles of the shape it is made of.
    pub name: usize,
}

struct Node {
    low: P,
    high: P,
    /// Faces of a leaf, or for a branch the place of its second child and zero. The first child follows it.
    start: u32,
    count: u32,
}

pub struct Surface {
    faces: Vec<Face>,
    nodes: Vec<Node>,
}

/// The place of a surface nearest to a point.
#[derive(Clone, Copy, Debug)]
pub struct Near {
    pub distance: f64,
    pub at: P,
    /// Its place among the faces.
    pub face: usize,
}

impl Surface {
    pub fn new(points: &[P], triangles: &[[u32; 3]]) -> Self {
        let mut faces = faces(points, triangles);
        let mut nodes = Vec::new();
        if !faces.is_empty() {
            branch(&mut faces, 0, &mut nodes);
        }
        Self { faces, nodes }
    }

    pub fn faces(&self) -> &[Face] {
        &self.faces
    }

    /// The nearest place that is nearer than `limit`.
    pub fn nearest(&self, p: P, limit: f64) -> Option<Near> {
        let mut best = limit;
        let mut found = None;
        let mut stack = vec![(0usize, 0.0)];
        while let Some((index, away)) = stack.pop() {
            let Some(node) = self.nodes.get(index).filter(|_| away < best * best) else { continue };
            if node.count > 0 {
                let start = node.start as usize;
                for face in start..start + node.count as usize {
                    let at = self.faces[face].nearest(p);
                    let gap = distance(p, at);
                    if gap < best {
                        best = gap;
                        found = Some(Near { distance: gap, at, face });
                    }
                }
                continue;
            }
            let children = [index + 1, node.start as usize].map(|child| (child, self.nodes[child].away(p)));
            let [near, far] = if children[0].1 <= children[1].1 { children } else { [children[1], children[0]] };
            stack.push(far);
            stack.push(near);
        }
        found
    }

    /// Every face that may reach into a box, until `take` has enough.
    pub fn each_in(&self, low: P, high: P, mut take: impl FnMut(usize) -> bool) {
        let mut stack = vec![0usize];
        while let Some(index) = stack.pop() {
            let Some(node) = self.nodes.get(index) else { continue };
            if (0..3).any(|i| node.low[i] > high[i] || node.high[i] < low[i]) {
                continue;
            }
            if node.count == 0 {
                stack.extend([index + 1, node.start as usize]);
                continue;
            }
            let start = node.start as usize;
            for i in start..start + node.count as usize {
                if self.faces[i].may_reach(low, high) && !take(i) {
                    return;
                }
            }
        }
    }

    /// Whether a point is inside. Shells that overlap count as one solid.
    pub fn holds(&self, p: P) -> bool {
        let [first, second] = [self.leaves(p, LOOKS[0]), self.leaves(p, LOOKS[1])];
        // A look can run right along an edge. Then a third one decides.
        if first == second { first } else { self.leaves(p, LOOKS[2]) }
    }

    fn leaves(&self, p: P, along: P) -> bool {
        let mut out = 0;
        self.crossings(p, along, |_, _, leaves| out += if leaves { 1 } else { -1 });
        out > 0
    }

    /// Every face that a look from `p` goes through: how many times `along` away, which one, and whether it leaves the
    /// solid there.
    pub fn crossings(&self, p: P, along: P, mut meet: impl FnMut(f64, usize, bool)) {
        let flip = along.map(|c| 1.0 / c);
        let mut stack = vec![0usize];
        while let Some(index) = stack.pop() {
            let Some(node) = self.nodes.get(index) else { continue };
            let (mut from, mut to) = (0.0_f64, f64::INFINITY);
            for axis in 0..3 {
                let (a, b) = ((node.low[axis] - p[axis]) * flip[axis], (node.high[axis] - p[axis]) * flip[axis]);
                // `min` and `max` pass over what is not a number: a look inside the plane of a side.
                from = from.max(a.min(b));
                to = to.min(a.max(b));
            }
            // The box may be flat, and rounding must not lose it.
            if from > to + 1e-9 * (1.0 + to.abs()) {
                continue;
            }
            if node.count == 0 {
                stack.extend([index + 1, node.start as usize]);
                continue;
            }
            let start = node.start as usize;
            for i in start..start + node.count as usize {
                let face = &self.faces[i];
                let slope = dot(face.normal, along);
                if slope == 0.0 {
                    continue;
                }
                let far = dot(face.normal, sub(face.corners[0], p)) / slope;
                if far > 0.0 && face.is_over(add(p, scale(along, far))) {
                    meet(far, i, slope > 0.0);
                }
            }
        }
    }
}

impl Face {
    fn sides(&self) -> impl Iterator<Item = (P, P)> + '_ {
        self.corners.iter().enumerate().map(|(i, a)| (*a, self.corners[(i + 1) % self.corners.len()]))
    }

    pub fn area(&self) -> f64 {
        let first = self.corners[0];
        self.sides().map(|(a, b)| dot(cross(sub(a, first), sub(b, first)), self.normal)).sum::<f64>() / 2.0
    }

    /// How far a point is above the plane of the face.
    pub fn above(&self, p: P) -> f64 {
        dot(self.normal, sub(p, self.corners[0]))
    }

    /// Whether a point of the plane is in the outline.
    fn is_over(&self, p: P) -> bool {
        self.sides().all(|(a, b)| dot(cross(sub(b, a), sub(p, a)), self.normal) >= 0.0)
    }

    /// The place of the face nearest to a point.
    pub fn nearest(&self, p: P) -> P {
        let foot = sub(p, scale(self.normal, self.above(p)));
        if self.is_over(foot) {
            return foot;
        }
        let mut best = (f64::INFINITY, foot);
        for (a, b) in self.sides() {
            let way = sub(b, a);
            let square = dot(way, way);
            let share = if square > 0.0 { (dot(sub(p, a), way) / square).clamp(0.0, 1.0) } else { 0.0 };
            let at = mix(a, b, share);
            let gap = distance(p, at);
            if gap < best.0 {
                best = (gap, at);
            }
        }
        best.1
    }

    fn may_reach(&self, low: P, high: P) -> bool {
        let (from, to) = bounds(&self.corners);
        let middle = mix(low, high, 0.5);
        let reach: f64 = (0..3).map(|i| self.normal[i].abs() * (high[i] - low[i]) / 2.0).sum();
        (0..3).all(|i| from[i] <= high[i] && to[i] >= low[i]) && self.above(middle).abs() <= reach + LEVEL
    }
}

impl Node {
    /// The square of the way from a point to the box.
    fn away(&self, p: P) -> f64 {
        (0..3).map(|i| (self.low[i] - p[i]).max(p[i] - self.high[i]).max(0.0)).map(|d| d * d).sum()
    }
}

fn branch(faces: &mut [Face], start: usize, nodes: &mut Vec<Node>) {
    let (low, high) = bounds(faces.iter().flat_map(|face| &face.corners));
    let here = nodes.len();
    nodes.push(Node { low, high, start: start as u32, count: faces.len() as u32 });
    if faces.len() <= LEAF {
        return;
    }
    let middle = |face: &Face| {
        let (low, high) = bounds(&face.corners);
        mix(low, high, 0.5)
    };
    let middles: Vec<P> = faces.iter().map(middle).collect();
    let (from, to) = bounds(&middles);
    let axis = (0..3).fold(0, |best, i| if to[i] - from[i] > to[best] - from[best] { i } else { best });
    let half = faces.len() / 2;
    faces.select_nth_unstable_by(half, |a, b| middle(a)[axis].total_cmp(&middle(b)[axis]).then(a.name.cmp(&b.name)));
    let (first, second) = faces.split_at_mut(half);
    branch(first, start, nodes);
    nodes[here].start = nodes.len() as u32;
    nodes[here].count = 0;
    branch(second, start + half, nodes);
}

/// The triangles, joined to flat outlines where that leaves no corner pointing inwards. A wall is then one face and not
/// two halves with a diagonal between them, and most questions are answered with one look.
fn faces(points: &[P], triangles: &[[u32; 3]]) -> Vec<Face> {
    struct Outline {
        around: Vec<u32>,
        normal: P,
        name: usize,
    }
    let at = |i: u32| points[i as usize];
    let mut outlines: Vec<Option<Outline>> = triangles
        .iter()
        .enumerate()
        .map(|(name, t)| {
            let normal = unit(cross(sub(at(t[1]), at(t[0])), sub(at(t[2]), at(t[0]))));
            (length(normal) > 0.0).then(|| Outline { around: t.to_vec(), normal, name })
        })
        .collect();
    let mut owner: HashMap<(u32, u32), usize> = HashMap::with_capacity(triangles.len() * 3);
    let mut edges = Vec::with_capacity(triangles.len() * 3);
    for (i, t) in triangles.iter().enumerate().filter(|(i, _)| outlines[*i].is_some()) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            owner.insert((a, b), i);
            if a < b {
                edges.push((distance(at(a), at(b)), a, b));
            }
        }
    }
    // The longest first: they are the diagonals.
    edges.sort_by(|x, y| y.0.total_cmp(&x.0).then((x.1, x.2).cmp(&(y.1, y.2))));
    for (_, a, b) in edges {
        let (Some(&first), Some(&second)) = (owner.get(&(a, b)), owner.get(&(b, a))) else { continue };
        let (Some(one), Some(other)) = (&outlines[first], &outlines[second]) else { continue };
        if first == second || dot(one.normal, other.normal) < 0.999_999 {
            continue;
        }
        let base = at(one.around[0]);
        if other.around.iter().any(|v| dot(one.normal, sub(at(*v), base)).abs() > LEVEL) {
            continue;
        }
        // From `b` round the first to `a`, and on round the second back to `b`.
        let from = |outline: &Outline, start: u32| -> Option<Vec<u32>> {
            let place = outline.around.iter().position(|v| *v == start)?;
            Some(outline.around[place..].iter().chain(&outline.around[..place]).copied().collect())
        };
        let (Some(mut around), Some(more)) = (from(one, b), from(other, a)) else { continue };
        around.extend_from_slice(&more[1..more.len() - 1]);
        let count = around.len();
        let is_round = |v: u32| {
            let Some(i) = around.iter().position(|w| *w == v) else { return false };
            let (before, after) = (at(around[(i + count - 1) % count]), at(around[(i + 1) % count]));
            dot(cross(unit(sub(at(v), before)), unit(sub(after, at(v)))), one.normal) >= 0.0
        };
        let is_simple = more[1..more.len() - 1].iter().all(|v| !one.around.contains(v));
        if !(is_simple && is_round(a) && is_round(b)) {
            continue;
        }
        for i in 0..count {
            owner.insert((around[i], around[(i + 1) % count]), first);
        }
        owner.remove(&(a, b));
        owner.remove(&(b, a));
        let joined = Outline { around, normal: one.normal, name: one.name };
        outlines[first] = Some(joined);
        outlines[second] = None;
    }
    let face = |outline: Outline| Face { corners: outline.around.iter().map(|v| at(*v)).collect(), normal: outline.normal, name: outline.name };
    outlines.into_iter().flatten().map(face).collect()
}
