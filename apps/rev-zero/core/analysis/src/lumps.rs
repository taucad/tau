//! A second way to correct a whole part at once: it is cut into lumps, and each may only move and turn as a whole.
//!
//! The coarser grids of [`crate::levels`] do badly at bending, because a coarse cube cannot turn without being strained. In
//! a long strap or two thin arms side by side nearly all of the answer is lumps that turn. So after each trip through the
//! grids the best moves of all lumps together are added. For that the matrix is written out for the moves of the lumps
//! alone, and solved exactly.

use std::collections::HashMap;

use rayon::prelude::*;

use crate::{Refusal, levels::{Mapped, joined}, rules};

/// Ways for a lump to go: along x, y and z, and round them.
const WAYS: usize = 6;
const AXES: usize = 3;
type Block = [[f64; WAYS]; WAYS];

/// The first try for how many cubes a lump is long.
const SMALLEST: u32 = 4;
/// The matrix of the lumps may hold so many numbers for each node of the part, and never more than [`MOST`]. Otherwise
/// the lumps are made larger. A solid block needs them least and would cost most.
const SHARE: usize = 12;
const MOST: usize = 1 << 20;
/// A way that adds less than this to what the others can do already is left out: a lump of one row of nodes cannot turn
/// round it.
const NOTHING: f64 = 1e-7;
/// So many cubes are worth a core of their own.
const PORTION: usize = 4096;

/// The lumps of the finest grid. A runner may leave them out: then thin parts take many more steps.
#[derive(Debug, Clone, Default)]
pub struct Lumps {
    /// The lump of each node.
    of: Vec<u32>,
    /// Where each node is, counted in lumps from the middle of its own.
    away: Vec<[f32; 3]>,
    /// The nodes, lump by lump, and where each lump begins, with the end.
    order: Vec<u32>,
    starts: Vec<u32>,
    solved: Solved,
}

impl Lumps {
    /// `matrices` as for [`crate::runner::Cubes::multiply`], and what they were divided by. Nothing for a part so small that
    /// it is one lump, and nothing for heat and the like: what does not turn is done well by the grids.
    pub(crate) fn new(map: &Mapped, matrices: &[f64], values: usize, unit: f64) -> Option<Self> {
        if values != AXES {
            return None;
        }
        let most = MOST.min(SHARE * map.nodes.len());
        let (mut size, longest) = (SMALLEST, map.grid.cells.into_iter().max()?);
        loop {
            if size > longest {
                return None;
            }
            let mut lumps = Self::cut(map, size);
            let first = lumps.first(map);
            if first.iter().enumerate().map(|(i, f)| (i + 1 - f) * WAYS * WAYS).sum::<usize>() <= most {
                lumps.solved = Solved::new(&first, lumps.matrix(map, matrices, unit));
                return Some(lumps);
            }
            size = rules::larger(size);
        }
    }

    /// Boxes of `size` cubes, each split into what hangs together in it, so that two arms with a gap between them can go
    /// two ways.
    fn cut(map: &Mapped, size: u32) -> Self {
        let place = |n: u32| map.grid.node_place(map.nodes[n as usize]);
        let boxed = |n: u32| rules::boxed(place(n), size);
        let pairs = map.corners.iter().flat_map(|c| rules::EDGES.map(|[a, b]| [c[a], c[b]]));
        let mut groups = joined(map.nodes.len(), pairs.filter(|[a, b]| boxed(*a) == boxed(*b)));
        // Along the longest side, so that lumps that touch have numbers close together.
        let mut sides = [0, 1, 2];
        sides.sort_by_key(|x| std::cmp::Reverse(map.grid.cells[*x]));
        groups.sort_by_key(|g| (sides.map(|x| boxed(g[0])[x]), g[0]));

        let (mut of, mut away) = (vec![0; map.nodes.len()], vec![[0.0; 3]; map.nodes.len()]);
        let (mut order, mut starts) = (Vec::with_capacity(of.len()), vec![0]);
        for (i, group) in groups.iter().enumerate() {
            let mut middle = [0.0; 3];
            for n in group {
                let p = place(*n);
                for x in 0..3 {
                    middle[x] += f64::from(p[x]) / group.len() as f64;
                }
            }
            for n in group {
                let p = place(*n);
                of[*n as usize] = i as u32;
                away[*n as usize] = std::array::from_fn(|x| ((f64::from(p[x]) - middle[x]) / f64::from(size)) as f32);
            }
            order.extend(group);
            starts.push(order.len() as u32);
        }
        Self { of, away, order, starts, solved: Solved::default() }
    }

    /// The first lump that each one touches.
    fn first(&self, map: &Mapped) -> Vec<usize> {
        let mut first: Vec<usize> = (0..self.starts.len() - 1).collect();
        for corners in &map.corners {
            let lumps = corners.map(|n| self.of[n as usize] as usize);
            let least = lumps.into_iter().min().unwrap_or(0);
            for l in lumps {
                first[l] = first[l].min(least);
            }
        }
        first
    }

    /// How far a node goes along `axis` for each way of its lump.
    fn way(&self, node: usize, axis: usize) -> [f64; WAYS] {
        let mut way = [0.0; WAYS];
        way[axis] = 1.0;
        way[3..].copy_from_slice(&rules::turned(self.away[node].map(f64::from), axis));
        way
    }

    /// What the ways of one lump do against those of another, for each pair that touches, the later one first.
    fn matrix(&self, map: &Mapped, matrices: &[f64], unit: f64) -> Vec<(u32, u32, Block)> {
        let row = 8 * AXES;
        let ways = |n: u32| -> [[f64; WAYS]; AXES] {
            std::array::from_fn(|x| {
                if map.held[n as usize * AXES + x] { [0.0; WAYS] } else { self.way(n as usize, x) }
            })
        };
        let of_cube = |all: &mut HashMap<(u32, u32), Block>, i: usize, corners: &[u32; 8]| {
            let lumps = corners.map(|n| self.of[n as usize]);
            let is_held = || corners.iter().any(|n| (0..AXES).any(|x| map.held[*n as usize * AXES + x]));
            // A cube that goes as a whole is not strained.
            if lumps.iter().all(|l| *l == lumps[0]) && !is_held() {
                return;
            }
            let matrix = &matrices[map.region(i) * row * row..][..row * row];
            let full = f64::from(map.fill.full[i]) / unit;
            let ways = corners.map(ways);
            for a in 0..8 {
                for b in (0..8).filter(|b| lumps[*b] <= lumps[a]) {
                    let block = all.entry((lumps[a], lumps[b])).or_default();
                    for x in 0..AXES {
                        let mut push = [0.0; WAYS];
                        for y in 0..AXES {
                            let m = full * matrix[(a * AXES + x) * row + b * AXES + y];
                            for (p, w) in push.iter_mut().zip(&ways[b][y]) {
                                *p += m * w;
                            }
                        }
                        add(block, &ways[a][x], &push);
                    }
                }
            }
        };
        // Always in the same portions and added up in the same order, so that the same problem gives the same answer.
        let portions = map.corners.par_chunks(PORTION).enumerate().map(|(portion, cubes)| {
            let mut all = HashMap::new();
            for (i, corners) in cubes.iter().enumerate() {
                of_cube(&mut all, portion * PORTION + i, corners);
            }
            all
        });
        let mut all: Vec<HashMap<(u32, u32), Block>> = portions.collect();
        let mut films = HashMap::<(u32, u32), Block>::new();
        for (i, pull) in map.pull.iter().enumerate().filter(|(i, p)| **p > 0.0 && !map.held[*i]) {
            let (lump, way) = (self.of[i / AXES], self.way(i / AXES, i % AXES));
            add(films.entry((lump, lump)).or_default(), &way, &way.map(|w| w * pull / unit));
        }
        all.push(films);
        let mut list: Vec<(u32, u32, Block)> = all.into_iter().flatten().map(|((a, b), block)| (a, b, block)).collect();
        list.sort_by_key(|(a, b, _)| (*a, *b));
        list
    }

    /// The lump of each node of the finest grid.
    pub fn of(&self) -> &[u32] {
        &self.of
    }

    /// Where each node is, seen from the middle of its lump and counted in the size of one. Turns are counted in it too.
    pub fn away(&self) -> &[[f32; 3]] {
        &self.away
    }

    pub fn count(&self) -> usize {
        self.starts.len() - 1
    }

    /// How far each lump goes along x, y and z and turns round them, for what is missing on it. Both follow
    /// [`rules::turned`]: a value `r` along `axis` of a node counts as `r` for that axis, and as `r * turned(away, axis)` for
    /// the turns; and the node goes along `axis` by the lump's own way there and by its turns times the same three numbers.
    /// Values that are held (`inverse` is 0) give nothing and take nothing.
    pub fn best(&self, missing: &[[f64; WAYS]]) -> Result<Vec<[f64; WAYS]>, Refusal> {
        if missing.len() != self.count() {
            return Err(Refusal::Runner("a list of the wrong length for the lumps".into()));
        }
        let mut v = missing.to_vec();
        self.solved.solve(v.as_flattened_mut());
        Ok(v)
    }

    /// Adds to `answer` the moves of the lumps that take most from `rest`.
    pub(crate) fn add(&self, inverse: &[f32], rest: &[f32], answer: &mut [f32]) -> Result<(), Refusal> {
        let lumps = self.starts.par_windows(2).with_min_len(16);
        let missing: Vec<[f64; WAYS]> = lumps
            .map(|w| {
                let mut sum = [0.0; WAYS];
                for n in &self.order[w[0] as usize..w[1] as usize] {
                    let n = *n as usize;
                    for x in (0..AXES).filter(|x| inverse[n * AXES + x] != 0.0) {
                        let r = f64::from(rest[n * AXES + x]);
                        for (s, w) in sum.iter_mut().zip(self.way(n, x)) {
                            *s += r * w;
                        }
                    }
                }
                sum
            })
            .collect();
        let best = self.best(&missing)?;
        answer.par_chunks_mut(AXES).enumerate().with_min_len(1 << 12).for_each(|(n, answer)| {
            for (x, a) in answer.iter_mut().enumerate().filter(|(x, _)| inverse[n * AXES + x] != 0.0) {
                *a += self.way(n, x).iter().zip(&best[self.of[n] as usize]).map(|(w, v)| w * v).sum::<f64>() as f32;
            }
        });
        Ok(())
    }
}

fn add(block: &mut Block, a: &[f64; WAYS], b: &[f64; WAYS]) {
    for (row, a) in block.iter_mut().zip(a) {
        for (o, b) in row.iter_mut().zip(b) {
            *o += a * b;
        }
    }
}

/// A matrix taken apart into a lower half and its mirror image (Cholesky). Each row begins at its first number that is
/// not 0.
#[derive(Debug, Clone, Default)]
struct Solved {
    first: Vec<usize>,
    rows: Vec<Vec<f64>>,
}

impl Solved {
    fn new(lumps: &[usize], blocks: Vec<(u32, u32, Block)>) -> Self {
        let first: Vec<usize> = (0..lumps.len() * WAYS).map(|i| lumps[i / WAYS] * WAYS).collect();
        let mut rows: Vec<Vec<f64>> = first.iter().enumerate().map(|(i, f)| vec![0.0; i + 1 - f]).collect();
        for (a, b, block) in blocks {
            for (p, numbers) in block.iter().enumerate() {
                let (i, start) = (a as usize * WAYS + p, b as usize * WAYS);
                for (q, v) in numbers.iter().enumerate().filter(|(q, _)| start + q <= i) {
                    rows[i][start + q - first[i]] += v;
                }
            }
        }
        for i in 0..rows.len() {
            let (done, rest) = rows.split_at_mut(i);
            let (row, from) = (&mut rest[0], first[i]);
            let whole = row[i - from];
            for j in from..i {
                let start = from.max(first[j]);
                let sum = cross(&row[start - from..j - from], &done[j][start - first[j]..j - first[j]]);
                row[j - from] = over(row[j - from] - sum, done[j][j - first[j]]);
            }
            let left = whole - cross(&row[..i - from], &row[..i - from]);
            row[i - from] = if left > NOTHING * whole { left.sqrt() } else { 0.0 };
        }
        Self { first, rows }
    }

    fn solve(&self, v: &mut [f64]) {
        for (i, (row, from)) in self.rows.iter().zip(&self.first).enumerate() {
            v[i] = over(v[i] - cross(&row[..i - from], &v[*from..i]), row[i - from]);
        }
        for (i, (row, from)) in self.rows.iter().zip(&self.first).enumerate().rev() {
            v[i] = over(v[i], row[i - from]);
            let x = v[i];
            for (a, b) in v[*from..i].iter_mut().zip(row) {
                *a -= b * x;
            }
        }
    }
}

/// Nothing for a way that was left out.
fn over(a: f64, pivot: f64) -> f64 {
    if pivot > 0.0 { a / pivot } else { 0.0 }
}

/// In four sums side by side, which the processor does at once.
fn cross(a: &[f64], b: &[f64]) -> f64 {
    let (a, a_rest) = a.as_chunks::<4>();
    let (b, b_rest) = b.as_chunks::<4>();
    let mut sums = [0.0; 4];
    for (a, b) in a.iter().zip(b) {
        for x in 0..4 {
            sums[x] += a[x] * b[x];
        }
    }
    sums.iter().sum::<f64>() + a_rest.iter().zip(b_rest).map(|(x, y)| x * y).sum::<f64>()
}
