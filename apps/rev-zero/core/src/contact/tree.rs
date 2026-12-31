//! A tree of boxes over the triangles of one body, in the space it was made in.
//!
//! Nothing here decides: `specs/contact` proves that skipping a box that is out of reach leaves out nothing that is near.

use super::near::{self, Triangle};
use crate::inspect::Point;

/// Ways to look from a point, along no edge that a model is likely to have.
pub(super) const RAYS: [Point; 3] = [[0.577_215, 0.301_029, 0.759_013], [-0.693_147, 0.434_294, 0.575_313], [0.141_592, -0.915_965, 0.375_494]];

/// Triangles in a leaf.
const LEAF: usize = 4;

#[derive(Clone, Copy)]
pub(super) struct Block {
    pub middle: Point,
    pub half: Point,
    /// The most that a triangle in it strays from its surface, in nanometres.
    pub stray: u64,
    /// Of a leaf its first triangle, or else the second child. The first child is the next block.
    pub at: u32,
    /// How many triangles a leaf has. 0 for a branch.
    pub count: u32,
}

/// The surface of one body.
pub(crate) struct Skin {
    pub(super) blocks: Vec<Block>,
    pub(super) triangles: Vec<Triangle>,
    pub(super) strays: Vec<u64>,
}

impl Skin {
    pub fn new(mut faces: Vec<(Triangle, u64)>) -> Self {
        let mut blocks = Vec::with_capacity(faces.len() / 2 + 1);
        if !faces.is_empty() {
            grow(&mut faces, 0, &mut blocks);
        }
        let (triangles, strays) = faces.into_iter().unzip();
        Self { blocks, triangles, strays }
    }

    pub fn bytes(&self) -> usize {
        self.blocks.len() * size_of::<Block>() + self.triangles.len() * (size_of::<Triangle>() + 8)
    }

    /// Any point of the surface.
    pub fn point(&self) -> Option<Point> {
        self.triangles.first().map(|t| t[0])
    }

    /// Whether `point` has the body around it. Three rays have a vote, because one can graze an edge.
    pub fn holds(&self, point: Point) -> bool {
        RAYS.iter().filter(|ray| self.crossings(point, **ray) % 2 == 1).count() >= 2
    }

    fn crossings(&self, from: Point, ray: Point) -> usize {
        let (mut waiting, mut count) = (vec![0u32], 0);
        while let Some(at) = waiting.pop() {
            let Some(block) = self.blocks.get(at as usize) else { continue };
            if !near::ray_meets_box(from, ray, block.middle, block.half) {
                continue;
            }
            if block.count == 0 {
                waiting.extend([at + 1, block.at]);
            } else {
                let own = &self.triangles[block.at as usize..][..block.count as usize];
                count += own.iter().filter(|t| near::ray_meets(from, ray, t)).count();
            }
        }
        count
    }
}

fn grow(faces: &mut [(Triangle, u64)], first: usize, blocks: &mut Vec<Block>) {
    let (mut low, mut high, mut stray) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0);
    let (mut from, mut to) = (low, high);
    for (triangle, own) in faces.iter() {
        stray = stray.max(*own);
        for axis in 0..3 {
            let [a, b, c] = triangle.map(|p| p[axis]);
            low[axis] = low[axis].min(a).min(b).min(c);
            high[axis] = high[axis].max(a).max(b).max(c);
            from[axis] = from[axis].min(a + b + c);
            to[axis] = to[axis].max(a + b + c);
        }
    }
    let middle = std::array::from_fn(|axis| f64::midpoint(low[axis], high[axis]));
    let half = std::array::from_fn(|axis| (high[axis] - low[axis]) / 2.0);
    let place = blocks.len();
    blocks.push(Block { middle, half, stray, at: first as u32, count: faces.len() as u32 });
    if faces.len() <= LEAF {
        return;
    }
    let widest = (0..3).max_by(|a, b| (to[*a] - from[*a]).total_cmp(&(to[*b] - from[*b]))).unwrap_or(0);
    let key = |face: &(Triangle, u64)| face.0.iter().map(|p| p[widest]).sum::<f64>();
    let cut = faces.len() / 2;
    faces.select_nth_unstable_by(cut, |a, b| key(a).total_cmp(&key(b)));
    let (left, right) = faces.split_at_mut(cut);
    grow(left, first, blocks);
    let second = blocks.len() as u32;
    grow(right, first + cut, blocks);
    (blocks[place].at, blocks[place].count) = (second, 0);
}
