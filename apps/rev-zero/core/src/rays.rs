//! Whether anything stands in the way from a point. A tree of boxes around the triangles, so that a model with a hundred
//! thousand of them can be looked at from every one. Nothing here decides: it says what is in the way, and
//! `protocol::design` what follows from that.

use crate::inspect::{Point, Surface};

/// Triangles in a box that is not divided further.
const FEW: usize = 6;
/// Nearer than this a triangle is the one the look starts from.
const NEAR: f64 = 1e-4;

struct Node {
    min: Point,
    max: Point,
    /// Of `order` when `right` is 0. Otherwise the left branch is the next node and `right` the other.
    start: u32,
    end: u32,
    right: u32,
}

pub(crate) struct Rays<'a> {
    mesh: &'a Surface,
    order: Vec<u32>,
    nodes: Vec<Node>,
}

impl<'a> Rays<'a> {
    pub fn new(mesh: &'a Surface, takes: impl Fn(usize) -> bool) -> Self {
        let mut order: Vec<u32> = (0..mesh.tris.len() as u32).filter(|t| takes(*t as usize)).collect();
        let mut rays = Self { mesh, order: Vec::new(), nodes: Vec::new() };
        if !order.is_empty() {
            rays.divide(&mut order, 0);
        }
        rays.order = order;
        rays
    }

    fn divide(&mut self, order: &mut [u32], start: u32) {
        let mesh = self.mesh;
        let middle = |t: u32, axis: usize| mesh.tris[t as usize].iter().map(|v| mesh.verts[*v as usize][axis]).sum::<f64>();
        let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for v in order.iter().flat_map(|t| mesh.tris[*t as usize]) {
            for (axis, c) in mesh.verts[v as usize].into_iter().enumerate() {
                min[axis] = min[axis].min(c);
                max[axis] = max[axis].max(c);
            }
        }
        let index = self.nodes.len();
        self.nodes.push(Node { min, max, start, end: start + order.len() as u32, right: 0 });
        if order.len() <= FEW {
            return;
        }
        let axis = (0..3).max_by(|a, b| (max[*a] - min[*a]).total_cmp(&(max[*b] - min[*b]))).unwrap_or(0);
        let half = order.len() / 2;
        order.select_nth_unstable_by(half, |a, b| middle(*a, axis).total_cmp(&middle(*b, axis)));
        let (left, right) = order.split_at_mut(half);
        self.divide(left, start);
        self.nodes[index].right = self.nodes.len() as u32;
        self.divide(right, start + half as u32);
    }

    /// Whether a triangle that `counts` lies on the way from `from` along `way`, however far.
    pub fn hits(&self, from: Point, way: Point, counts: impl Fn(usize) -> bool) -> bool {
        let one_over = way.map(|c| 1.0 / c);
        let mut open: Vec<u32> = Vec::with_capacity(48);
        if !self.nodes.is_empty() {
            open.push(0);
        }
        while let Some(index) = open.pop() {
            let node = &self.nodes[index as usize];
            let (mut near, mut far) = (0.0_f64, f64::INFINITY);
            for axis in 0..3 {
                if way[axis].abs() < 1e-12 {
                    if from[axis] < node.min[axis] || from[axis] > node.max[axis] {
                        far = -1.0;
                    }
                    continue;
                }
                let [a, b] = [node.min[axis], node.max[axis]].map(|side| (side - from[axis]) * one_over[axis]);
                near = near.max(a.min(b));
                far = far.min(a.max(b));
            }
            if near > far {
                continue;
            }
            if node.right > 0 {
                open.extend([node.right, index + 1]);
                continue;
            }
            for t in &self.order[node.start as usize..node.end as usize] {
                if self.crosses(*t, from, way) && counts(*t as usize) {
                    return true;
                }
            }
        }
        false
    }

    fn crosses(&self, t: u32, from: Point, way: Point) -> bool {
        let minus = |a: Point, b: Point| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        let dot = |a: Point, b: Point| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let cross = |a: Point, b: Point| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        let [a, b, c] = self.mesh.tris[t as usize].map(|v| self.mesh.verts[v as usize]);
        let (u, v, s) = (minus(b, a), minus(c, a), minus(from, a));
        let p = cross(way, v);
        let size = dot(u, p);
        // Along the triangle.
        if size.abs() < 1e-12 {
            return false;
        }
        let x = dot(s, p) / size;
        let q = cross(s, u);
        let y = dot(way, q) / size;
        x >= 0.0 && y >= 0.0 && x + y <= 1.0 && dot(v, q) / size > NEAR
    }
}
