//! The same problem on a grid twice as coarse, and again, until a few cubes are left.

use rayon::prelude::*;

use crate::{Fill, Grid, Refusal, cube, problem::nodes_of, rules, runner::{Level, NONE}, small};

/// A grid that is no finer than this is solved by smoothing alone.
const FEW: usize = 64;

/// The cubes and nodes of one grid, and what is known of each value.
pub(crate) struct Mapped {
    pub grid: Grid,
    pub fill: Fill,
    pub region: Vec<u8>,
    pub nodes: Vec<u32>,
    pub corners: Vec<[u32; 8]>,
    pub layers: Vec<[u32; 2]>,
    pub held: Vec<bool>,
    pub pull: Vec<f64>,
}

impl Mapped {
    pub fn new(grid: Grid, fill: Fill, region: Vec<u8>, nodes: Vec<u32>, held: Vec<bool>, pull: Vec<f64>) -> Self {
        let corners = fill.cubes.par_iter().map(|c| grid.corners(*c).map(|n| find(&nodes, n))).collect();
        let layers = layers(&grid, &fill.cubes, &nodes);
        Self { grid, fill, region, nodes, corners, layers, held, pull }
    }

    pub fn region(&self, i: usize) -> usize {
        self.region.get(i).map_or(0, |r| usize::from(*r))
    }

    /// The largest number of each matrix, which says how much its cubes count.
    fn coarser(&self, weight: &[f64], values: usize) -> (Self, Vec<[u32; 8]>, Vec<[u32; 27]>) {
        let grid = Grid { cells: self.grid.cells.map(|n| n.div_ceil(2)), side: self.grid.side * 2.0, origin: self.grid.origin };
        let mut into: Vec<(u32, u32)> = self
            .fill
            .cubes
            .par_iter()
            .enumerate()
            .map(|(i, c)| (grid.cube(self.grid.cube_place(*c).map(|v| v / 2)), i as u32))
            .collect();
        into.par_sort_unstable();
        let (mut fill, mut region) = (Fill::default(), vec![]);
        for group in into.chunk_by(|a, b| a.0 == b.0) {
            // A cube of several materials counts as the one it has most of, as strong as all of them together.
            let strong = |i: usize| f64::from(self.fill.full[i]) * weight[self.region(i)];
            let mut of = [0.0; 8].map(|v: f64| (v, 0));
            for (n, (_, i)) in group.iter().enumerate().take(8) {
                of[n] = (strong(*i as usize), self.region(*i as usize));
            }
            let all: f64 = of.iter().map(|o| o.0).sum();
            let share = |r: usize| of.iter().filter(|o| o.1 == r).map(|o| o.0).sum::<f64>();
            let most = of.iter().map(|o| o.1).max_by(|a, b| share(*a).total_cmp(&share(*b))).unwrap_or(0);
            fill.cubes.push(group[0].0);
            fill.full.push((all / 8.0 / weight[most]) as f32);
            region.push(most as u8);
        }
        let nodes = nodes_of(&grid, &fill);

        let parents: Vec<[u32; 8]> = self
            .nodes
            .par_iter()
            .map(|n| rules::parents(self.grid.node_place(*n)).map(|p| find(&nodes, grid.node(p))))
            .collect();
        let size = self.grid.nodes();
        let children: Vec<[u32; 27]> = nodes
            .par_iter()
            .map(|n| {
                let at = grid.node_place(*n);
                std::array::from_fn(|slot| match rules::child(at, slot) {
                    Some(c) if (0..3).all(|x| c[x] < size[x]) => {
                        self.nodes.binary_search(&self.grid.node(c)).map_or(NONE, |i| i as u32)
                    }
                    _ => NONE,
                })
            })
            .collect();
        // A coarse node is held as the node at its own place is, and where there is none, as any around it.
        let held = (0..nodes.len() * values)
            .into_par_iter()
            .map(|i| {
                let (of, axis) = (&children[i / values], i % values);
                let is = |c: &u32| *c != NONE && self.held[*c as usize * values + axis];
                if of[13] == NONE { of.iter().any(is) } else { is(&of[13]) }
            })
            .collect();
        let pull = (0..nodes.len() * values)
            .into_par_iter()
            .map(|i| {
                let of = children[i / values].iter().enumerate().filter(|(_, c)| **c != NONE);
                of.map(|(slot, c)| self.pull[*c as usize * values + i % values] / f64::from(rules::part(slot))).sum()
            })
            .collect();
        (Self::new(grid, fill, region, nodes, held, pull), parents, children)
    }

    /// In single precision, all of it divided by `unit` so that its numbers are near 1.
    fn level(&self, matrices: &[Vec<f64>], most: f64, values: usize, unit: f64) -> Level {
        let size = 8 * values;
        let mut diagonal: Vec<f64> = self.pull.iter().map(|p| p / unit).collect();
        for (i, corners) in self.corners.iter().enumerate() {
            let (matrix, full) = (&matrices[self.region(i)], f64::from(self.fill.full[i]) * self.grid.side / unit);
            for q in 0..size {
                diagonal[corners[q / values] as usize * values + q % values] += full * matrix[q * size + q];
            }
        }
        Level {
            values,
            nodes: self.nodes.len(),
            cubes: self.corners.clone(),
            full: self.fill.full.clone(),
            region: self.region.clone(),
            matrices: matrices.iter().flatten().map(|v| (v * self.grid.side / unit) as f32).collect(),
            pull: if self.pull.iter().any(|p| *p > 0.0) { self.pull.iter().map(|p| (p / unit) as f32).collect() } else { vec![] },
            inverse: diagonal.iter().zip(&self.held).map(|(d, held)| if *held || *d <= 0.0 { 0.0 } else { (1.0 / d) as f32 }).collect(),
            layers: self.layers.clone(),
            most: most as f32,
            parents: vec![],
            children: vec![],
        }
    }
}

/// Where a node that is known to be there stands in the list.
fn find(nodes: &[u32], node: u32) -> u32 {
    nodes.binary_search(&node).map_or(NONE, |i| i as u32)
}

/// Where the cubes of each layer across z begin, and the nodes at its foot. The last entry closes the list. Cubes two
/// layers apart share no node, so they can be worked on side by side.
fn layers(grid: &Grid, cubes: &[u32], nodes: &[u32]) -> Vec<[u32; 2]> {
    let [cube_layer, node_layer] = [grid.cells, grid.nodes()].map(|n| u64::from(n[0]) * u64::from(n[1]));
    let starts = |list: &[u32], layer: u64, k: u64| list.partition_point(|v| u64::from(*v) < layer * k) as u32;
    (0..=u64::from(grid.cells[2]) + 1).map(|k| [starts(cubes, cube_layer, k), starts(nodes, node_layer, k)]).collect()
}

/// Every level from the finest on, and what all their numbers were divided by.
pub(crate) fn levels(finest: &Mapped, matrices: &[Vec<f64>], values: usize) -> Result<(Vec<Level>, f64), Refusal> {
    let size = 8 * values;
    let weight: Vec<f64> = matrices.iter().map(|m| (0..size).map(|q| m[q * size + q]).sum::<f64>() / size as f64).collect();
    let unit = weight.iter().copied().fold(0.0, f64::max) * finest.grid.side;
    let mut most = 1.0f64;
    for matrix in matrices {
        most = most.max(cube::most(matrix, size).ok_or(Refusal::Unusable("a material"))?);
    }
    let mut levels = vec![finest.level(matrices, most, values, unit)];
    let mut coarsest: Option<Mapped> = None;
    loop {
        let here = coarsest.as_ref().unwrap_or(finest);
        if here.corners.len() <= FEW || here.grid.cells.iter().all(|n| *n < 3) {
            break;
        }
        let (next, parents, children) = here.coarser(&weight, values);
        if let Some(last) = levels.last_mut() {
            (last.parents, last.children) = (parents, children);
        }
        levels.push(next.level(matrices, most, values, unit));
        coarsest = Some(next);
    }
    Ok((levels, unit))
}

/// The nodes of each piece that hangs together.
fn pieces(map: &Mapped) -> Vec<Vec<u32>> {
    joined(map.nodes.len(), map.corners.iter().flat_map(|c| c[1..].iter().map(|b| [c[0], *b])))
}

/// The groups that so many nodes fall into when the two of each pair belong together.
pub(crate) fn joined(nodes: usize, pairs: impl Iterator<Item = [u32; 2]>) -> Vec<Vec<u32>> {
    let mut up: Vec<u32> = (0..nodes as u32).collect();
    fn top(up: &mut [u32], mut n: u32) -> u32 {
        while up[n as usize] != n {
            up[n as usize] = up[up[n as usize] as usize];
            n = up[n as usize];
        }
        n
    }
    for [a, b] in pairs {
        let (a, b) = (top(&mut up, a), top(&mut up, b));
        up[a.max(b) as usize] = a.min(b);
    }
    let mut groups = std::collections::BTreeMap::<u32, Vec<u32>>::new();
    for n in 0..nodes as u32 {
        groups.entry(top(&mut up, n)).or_default().push(n);
    }
    groups.into_values().collect()
}

/// Where a piece is, counted in cubes, and how far it reaches.
struct Middle {
    at: [f64; 3],
    size: f64,
}

impl Middle {
    fn new(map: &Mapped, nodes: &[u32]) -> Self {
        let mut at = [0.0; 3];
        for n in nodes {
            let p = place(map, *n);
            for x in 0..3 {
                at[x] += p[x] / nodes.len() as f64;
            }
        }
        let size = nodes.iter().map(|n| (0..3).map(|x| (place(map, *n)[x] - at[x]).powi(2)).sum::<f64>()).fold(0.0, f64::max).sqrt();
        Self { at, size }
    }

    /// How far a node goes along `axis` for each way of moving as a whole: three ways to go, three to turn.
    fn way(&self, map: &Mapped, node: u32, axis: usize) -> [f64; 6] {
        let p = place(map, node);
        let r: [f64; 3] = std::array::from_fn(|x| (p[x] - self.at[x]) / self.size);
        let mut way = [0.0; 6];
        way[axis] = 1.0;
        way[3..].copy_from_slice(&rules::turned(r, axis));
        way
    }

    /// How much each way of moving is felt where something holds.
    fn felt(&self, map: &Mapped, nodes: &[u32], values: usize) -> [[f64; 6]; 6] {
        let mut felt = [[0.0; 6]; 6];
        for n in nodes {
            for axis in 0..values {
                let i = *n as usize * values + axis;
                if map.held[i] || map.pull[i] > 0.0 {
                    let way = self.way(map, *n, axis);
                    for a in 0..6 {
                        for b in 0..6 {
                            felt[a][b] += way[a] * way[b];
                        }
                    }
                }
            }
        }
        felt
    }
}

fn place(map: &Mapped, n: u32) -> [f64; 3] {
    map.grid.node_place(map.nodes[n as usize]).map(f64::from)
}

/// Refuses a piece that could move off, or drift to any temperature.
pub(crate) fn all_held(map: &Mapped, values: usize) -> Result<(), Refusal> {
    for nodes in pieces(map) {
        let middle = Middle::new(map, &nodes);
        let felt = middle.felt(map, &nodes, values);
        if !(if values == 1 { felt[0][0] > 0.0 } else { all_ways(felt) }) {
            return Err(Refusal::Loose(std::array::from_fn(|x| map.grid.origin[x] + middle.at[x] * map.grid.side)));
        }
    }
    Ok(())
}

/// No more ways than this for a thing to move without bending: four pieces that nothing holds.
const MOST_LOOSE: usize = 24;

/// Each way in which a piece can move, or drift, that nothing holds against.
pub(crate) fn loose(map: &Mapped, values: usize) -> Result<Vec<Vec<f64>>, Refusal> {
    let mut all = vec![];
    for nodes in pieces(map) {
        let middle = Middle::new(map, &nodes);
        let felt = middle.felt(map, &nodes, values);
        let free: Vec<[f64; 6]> = if values == 1 {
            if felt[0][0] > 0.0 { vec![] } else { vec![[1.0, 0.0, 0.0, 0.0, 0.0, 0.0]] }
        } else {
            let (sizes, ways) = small::spread_out(&felt.concat(), 6);
            let most = sizes.iter().copied().fold(0.0, f64::max);
            (0..6).filter(|i| sizes[*i] <= 1e-9 * most).map(|i| std::array::from_fn(|x| ways[x * 6 + i])).collect()
        };
        if all.len() + free.len() > MOST_LOOSE {
            return Err(Refusal::Loose(std::array::from_fn(|x| map.grid.origin[x] + middle.at[x] * map.grid.side)));
        }
        for turn in free {
            let mut moves = vec![0.0; map.nodes.len() * values];
            for n in &nodes {
                for axis in 0..values {
                    let i = *n as usize * values + axis;
                    if !map.held[i] {
                        moves[i] = cube::dot(&middle.way(map, *n, axis), &turn);
                    }
                }
            }
            all.push(moves);
        }
    }
    Ok(all)
}

/// Whether no way of moving as a whole goes unfelt, by elimination.
fn all_ways(mut m: [[f64; 6]; 6]) -> bool {
    let most = (0..6).map(|i| m[i][i]).fold(0.0, f64::max);
    for i in 0..6 {
        if m[i][i].is_nan() || m[i][i] <= 1e-9 * most {
            return false;
        }
        for j in i + 1..6 {
            let f = m[j][i] / m[i][i];
            for k in i..6 {
                m[j][k] -= f * m[i][k];
            }
        }
    }
    true
}
