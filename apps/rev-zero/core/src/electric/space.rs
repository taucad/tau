//! Parts and the space round them on one grid.

use rev_zero_analysis::{Film, Fill, Grid, Mesh, Refusal, cube, fill};

/// Several parts, each with how full it makes each cube, and the space round them. Where two lie in one place, the
/// earlier one counts.
pub struct Space {
    pub grid: Grid,
    /// For each part, how much of each cube it has, together never more than 1.
    pub shares: Vec<Vec<f32>>,
    /// For each part, how much it has of the cube round each node.
    nodes: Vec<Vec<f32>>,
    open: [bool; 3],
}

impl Space {
    /// `room` is the space left on both sides along each axis, in metres. Along an axis without room the world goes on as
    /// a mirror would show it, as for a slice of a long cable.
    pub fn new(parts: &[&Mesh], side: f64, room: [f64; 3]) -> Result<Self, Refusal> {
        let points = || parts.iter().flat_map(|m| &m.points);
        let bound = |pick: fn(f64, f64) -> f64, from: f64| points().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x])));
        Self::round(parts, side, [bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY)], room)
    }

    /// The same with the room left round a box, from its low corner to its high one, that all parts lie in.
    pub fn round(parts: &[&Mesh], side: f64, [low, high]: [[f64; 3]; 2], room: [f64; 3]) -> Result<Self, Refusal> {
        if parts.is_empty() || parts.len() > 200 {
            return Err(Refusal::Unusable("the number of parts"));
        }
        let grid = Grid::round(std::array::from_fn(|x| low[x] - room[x]), std::array::from_fn(|x| high[x] + room[x]), side)?;
        // The cube round each node, so that how full it is says whether the node lies inside.
        let round = Grid { cells: grid.nodes(), side, origin: grid.origin.map(|o| o - side / 2.0) };
        let many = |g: &Grid| g.cells.iter().map(|n| *n as usize).product::<usize>();
        let lay = |grid: &Grid| {
            let mut left = vec![1f32; many(grid)];
            let mut lie = |mesh: &&Mesh| -> Result<Vec<f32>, Refusal> {
                let mut all = match fill(mesh, grid) {
                    Ok(of) => of.everywhere(grid),
                    Err(Refusal::Empty) => vec![0.0; left.len()],
                    Err(other) => return Err(other),
                };
                for (f, l) in all.iter_mut().zip(&mut left) {
                    *f = f.min(*l);
                    *l -= *f;
                    // What is left over by rounding is nothing.
                    if *l < 1e-5 {
                        *f += *l;
                        *l = 0.0;
                    }
                }
                Ok(all)
            };
            parts.iter().map(&mut lie).collect::<Result<Vec<_>, _>>()
        };
        Ok(Self { shares: lay(&grid)?, nodes: lay(&round)?, grid, open: room.map(|r| r > 0.0) })
    }

    pub fn cubes(&self) -> usize {
        self.grid.cells.iter().map(|n| *n as usize).product()
    }

    /// What is left of a cube for the space round the parts.
    pub fn rest(&self, cube: usize) -> f32 {
        (1.0 - self.shares.iter().map(|s| s[cube]).sum::<f32>()).max(0.0)
    }

    /// Nodes that lie in a part. One on a flat face counts, one on its edge does not. Of a sheet thinner than a cube, those
    /// nearest to it.
    pub fn nodes_in(&self, part: usize) -> Vec<u32> {
        let of = &self.nodes[part];
        let enough = 0.499 * of.iter().copied().fold(0.0, f32::max);
        of.iter().enumerate().filter(|(_, f)| **f > enough).map(|(n, _)| n as u32).collect()
    }

    /// How hard a field pulls at a part, and how it turns it about the middle of the box: what the field carries through a
    /// shell of empty cubes round the part (Maxwell). `strength` is the field in the middle of each cube, and `value` what
    /// empty space makes of it. `None` when something else is within a cube of the part, so that there is no such shell.
    pub fn pull(&self, part: usize, strength: impl Fn(usize) -> [f64; 3], value: f64) -> Option<[f64; 3]> {
        let mut near = vec![false; self.nodes[part].len()];
        for (cube, _) in self.shares[part].iter().enumerate().filter(|(_, s)| **s > 0.0) {
            self.grid.corners(cube as u32).iter().for_each(|n| near[*n as usize] = true);
        }
        let mut all = [0.0; 3];
        for cube in 0..self.cubes() {
            let corners = self.grid.corners(cube as u32).map(|n| near[n as usize]);
            if corners.iter().all(|n| *n) || !corners.iter().any(|n| *n) {
                continue;
            }
            if self.rest(cube) < 1.0 {
                return None;
            }
            // How fast "belongs to the part" falls off, which is the way out of it.
            let mut out = [0.0; 3];
            for c in (0..8).filter(|c| corners[*c]) {
                cube::slope(c, [0.0; 3]).iter().zip(&mut out).for_each(|(s, o)| *o -= s);
            }
            let e = strength(cube);
            let (square, along) = (dot(e, e), dot(e, out));
            for x in 0..3 {
                all[x] += value * (e[x] * along - 0.5 * square * out[x]) * self.grid.side * self.grid.side;
            }
        }
        Some(all)
    }

    /// One value for each cube, as if what it holds lay in layers one behind the other: what passes has to go through each
    /// (`specs/electric/Electric.lean`). `of` gives the value of a part in a cube, and `around` is that of the space.
    pub fn layered(&self, of: impl Fn(usize, usize) -> f64, around: f64) -> Vec<f64> {
        let through = |c: usize| {
            let parts = self.shares.iter().enumerate().filter(|(_, s)| s[c] > 0.0);
            parts.map(|(p, s)| f64::from(s[c]) / of(p, c)).sum::<f64>() + f64::from(self.rest(c)) / around
        };
        (0..self.cubes()).map(|c| 1.0 / through(c)).collect()
    }

    /// The values as a fill whose fullest cube has the largest of them, and that one.
    pub fn scaled(&self, values: &[f64]) -> (Fill, f64) {
        let most = values.iter().copied().fold(0.0, f64::max);
        let full = values.iter().map(|v| ((v / most) as f32).max(1e-12)).collect();
        (Fill { cubes: (0..values.len() as u32).collect(), full }, most)
    }

    /// The world beyond the box: a field that falls with the distance from the middle, once for a charge and twice for a
    /// magnet, leaves through the walls as fast as it would go on falling outside.
    pub fn beyond(&self, falls: f64, value: f64) -> Vec<Film> {
        let (grid, last) = (self.grid, self.grid.cells);
        let middle: [f64; 3] = std::array::from_fn(|x| grid.origin[x] + f64::from(last[x]) * grid.side / 2.0);
        let nodes = grid.nodes().iter().map(|n| *n as usize).product::<usize>() as u32;
        let pull = |node: u32| {
            let (place, at) = (grid.node_place(node), grid.at(node));
            // An axis without room is one along which nothing changes.
            let r: [f64; 3] = std::array::from_fn(|x| if self.open[x] { at[x] - middle[x] } else { 0.0 });
            let far = r.iter().map(|v| v * v).sum::<f64>();
            let half = |x: usize| if place[x] == 0 || place[x] == last[x] { 0.5 } else { 1.0 };
            let walls = (0..3).filter(|x| self.open[*x] && (place[*x] == 0 || place[*x] == last[*x]));
            walls.map(|x| grid.side * grid.side * half((x + 1) % 3) * half((x + 2) % 3) * r[x].abs() / far).sum::<f64>() * falls * value
        };
        (0..nodes).map(|node| Film { node, axis: 0, pull: pull(node), toward: 0.0 }).filter(|f| f.pull > 0.0).collect()
    }
}

pub(super) fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// The middle of a cube, in metres.
pub(super) fn middle(grid: &Grid, cube: u32) -> [f64; 3] {
    let at = grid.cube_place(cube);
    std::array::from_fn(|x| grid.origin[x] + (f64::from(at[x]) + 0.5) * grid.side)
}
