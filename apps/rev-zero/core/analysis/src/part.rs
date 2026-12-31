//! A solid part, with what is said of its surface: where it is held and what pulls at it. Unlike a [`Problem`] it knows
//! no grid, so it can be put on a coarse one, and a piece of it on a finer one.

use std::{collections::BTreeSet, fmt, sync::Arc};

use rayon::prelude::*;

use crate::{Answer, Fill, Grid, Held, Load, Mesh, Physics, Problem, Refusal, Values, Warmth, fill, grid, rules, spread, warmth};

/// What touches a triangle of the surface.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Touch {
    /// Along which axes it cannot move.
    pub held: [bool; 3],
    /// What pulls at it, in pascals along x, y and z.
    pub pull: [f64; 3],
    /// What presses on it at a right angle, in pascals.
    pub press: f64,
}

impl Touch {
    pub const FIXED: Self = Self { held: [true; 3], pull: [0.0; 3], press: 0.0 };

    fn is_held(&self) -> bool {
        self.held.contains(&true)
    }

    /// What pulls at a place that faces this way, along each axis. Along one that it is held on, nobody knows.
    pub fn pulls(&self, facing: [f64; 3]) -> [Option<f64>; 3] {
        std::array::from_fn(|x| (!self.held[x]).then(|| self.pull[x] - self.press * facing[x]))
    }
}

/// What pulls at every bit of the inside, in N/m³: `still` everywhere, and `grows` times the place on top of that.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Body {
    pub still: [f64; 3],
    pub grows: [[f64; 3]; 3],
}

impl Body {
    /// Its own weight, or being pushed along: `pull` is in m/s², and points down for weight.
    pub fn weight(density: f64, pull: [f64; 3]) -> Self {
        Self { still: pull.map(|v| density * v), ..Self::default() }
    }

    /// Turning about an axis through `middle`. `turn` points along it and is as long as the speed in rad/s.
    pub fn spin(density: f64, turn: [f64; 3], middle: [f64; 3]) -> Self {
        let all: f64 = turn.iter().map(|v| v * v).sum();
        let grows: [[f64; 3]; 3] =
            std::array::from_fn(|i| std::array::from_fn(|j| density * (if i == j { all } else { 0.0 } - turn[i] * turn[j])));
        let still = std::array::from_fn(|i| -(0..3).map(|j| grows[i][j] * middle[j]).sum::<f64>());
        Self { still, grows }
    }

    pub fn at(&self, place: [f64; 3]) -> [f64; 3] {
        std::array::from_fn(|i| self.still[i] + (0..3).map(|j| self.grows[i][j] * place[j]).sum::<f64>())
    }

    fn is_nothing(&self) -> bool {
        *self == Self::default()
    }
}

/// How warm a part is inside. It grows where it is warm, and what keeps it from growing puts it under stress.
#[derive(Clone)]
pub struct Warm {
    /// The strain for each kelvin (xx, yy, zz, yz, zx, xy), see [`crate::grows`].
    pub growth: [f64; 6],
    /// Kelvin above the temperature at which it has no stress, at a place in metres.
    pub above: Arc<dyn Fn([f64; 3]) -> f64 + Send + Sync>,
}

impl fmt::Debug for Warm {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Warm").field("growth", &self.growth).finish_non_exhaustive()
    }
}

impl Warm {
    /// The same at the nodes of a problem.
    pub(crate) fn on(&self, problem: &Problem) -> Warmth {
        let nodes = problem.nodes();
        let field = nodes.par_iter().map(|node| (self.above)(problem.grid.at(*node))).collect();
        Warmth { above: Answer { nodes, field, steps: 0, residual: 0.0 }, growth: vec![self.growth] }
    }
}

/// What pulls at the inside in a way that changes from place to place, such as a part's own mass while it swings.
#[derive(Clone)]
pub struct Swing(
    /// In N/m³, at a place in metres.
    pub Arc<dyn Fn([f64; 3]) -> [f64; 3] + Send + Sync>,
);

impl fmt::Debug for Swing {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Swing").finish_non_exhaustive()
    }
}

#[derive(Debug, Clone)]
pub struct Part {
    pub mesh: Mesh,
    /// One for each triangle.
    pub touch: Vec<Touch>,
    pub body: Body,
    /// On top of `body`.
    pub swing: Option<Swing>,
    /// [`Values::Solid`].
    pub material: Values,
    pub warm: Option<Warm>,
}

impl Part {
    /// Whether anything pulls at the inside.
    pub(crate) fn has_body(&self) -> bool {
        self.swing.is_some() || !self.body.is_nothing()
    }

    /// What pulls at the inside near a place, as if it grew evenly from there on: right in the middle, and as it changes
    /// over `side`.
    pub(crate) fn body_near(&self, at: [f64; 3], side: f64) -> Body {
        let Some(Swing(swing)) = &self.swing else { return self.body };
        let here = swing(at);
        let beside = |x: usize, by: f64| swing(std::array::from_fn(|i| if i == x { at[i] + by } else { at[i] }));
        let slopes: [[f64; 3]; 3] = std::array::from_fn(|x| {
            let (low, high) = (beside(x, -side / 2.0), beside(x, side / 2.0));
            std::array::from_fn(|i| (high[i] - low[i]) / side)
        });
        let grows: [[f64; 3]; 3] = std::array::from_fn(|i| std::array::from_fn(|x| self.body.grows[i][x] + slopes[x][i]));
        let still = std::array::from_fn(|i| self.body.still[i] + here[i] - (0..3).map(|x| slopes[x][i] * at[x]).sum::<f64>());
        Body { still, grows }
    }

    /// With each flat face that is held moved onto the nearest layer of nodes, if it faces along an axis. Only nodes can be
    /// held. A sliver of the part beyond them would be free, or one that is missing would leave them hanging in the air, and
    /// both would stress what is beside them.
    #[must_use]
    pub fn snapped(mut self, grid: &Grid) -> Self {
        let points = &mut self.mesh.points;
        for axis in 0..3 {
            let near = |a: f64, b: f64| (a - b).abs() < 1e-6 * grid.side;
            let mut planes: Vec<(f64, bool)> = vec![];
            for (triangle, _) in self.mesh.triangles.iter().zip(&self.touch).filter(|(_, touch)| touch.is_held()) {
                let corners = triangle.map(|c| points[c as usize]);
                let [a, b, c] = corners.map(|p| p[axis]);
                if near(a, b) && near(b, c) && !planes.iter().any(|(plane, _)| near(*plane, a)) {
                    planes.push((a, grid::facing(corners)[axis] > 0.0));
                }
            }
            // What surface each point is in: one that faces up the axis, and one that faces down it.
            let mut faces = vec![[false; 2]; points.len()];
            for triangle in &self.mesh.triangles {
                let facing = grid::facing(triangle.map(|c| points[c as usize]));
                let long = facing.iter().map(|v| v * v).sum::<f64>().sqrt();
                if facing[axis].abs() > 1e-6 * long {
                    triangle.iter().for_each(|c| faces[*c as usize][usize::from(facing[axis] < 0.0)] = true);
                }
            }
            for (plane, is_upper) in planes {
                let at = (plane - grid.origin[axis]) / grid.side;
                let to = |layer: f64| grid.origin[axis] + layer * grid.side;
                let (inner, outer) = if is_upper { (at.floor(), at.ceil()) } else { (at.ceil(), at.floor()) };
                let is_passed = |at: f64, layer: f64| {
                    let (low, high) = (plane.min(to(layer)), plane.max(to(layer)));
                    at > low - 1e-6 * grid.side && at < high + 1e-6 * grid.side && !near(at, plane)
                };
                // It must not be pushed past a face that faces the other way: nothing of the part would be left there, or a gap
                // of it would be closed. The walls beside it, and a step or a round edge that faces as it does, go with it.
                let is_clear = |layer: f64| !points.iter().zip(&faces).any(|(p, faces)| faces[usize::from(is_upper)] && is_passed(p[axis], layer));
                let layer = if (at - inner).abs() <= 0.5 && is_clear(inner) { inner } else { outer };
                if (0.0..=f64::from(grid.cells[axis])).contains(&layer) {
                    points.iter_mut().filter(|p| near(p[axis], plane) || is_passed(p[axis], layer)).for_each(|p| p[axis] = to(layer));
                }
            }
        }
        self
    }

    /// The part on a grid. Where it is held, the nodes nearest to its surface are.
    pub fn on(&self, grid: &Grid) -> Result<Problem, Refusal> {
        self.laid(grid, false)
    }

    pub(crate) fn laid(&self, grid: &Grid, is_piece: bool) -> Result<Problem, Refusal> {
        let fill = fill(&self.mesh, grid)?;
        let (held, loads) = (self.held(grid, &fill)?, self.loads(grid, &fill, is_piece)?);
        let mut problem =
            Problem { grid: *grid, fill, region: vec![], physics: Physics::Solid, material: vec![self.material], held, loads, film: vec![] };
        if let Some(warm) = self.warmth(&problem) {
            problem.loads.extend(warmth(&problem, &warm)?);
        }
        Ok(problem)
    }

    /// How warm it is at the nodes of a problem, for [`crate::inside`].
    pub fn warmth(&self, problem: &Problem) -> Option<Warmth> {
        self.warm.as_ref().map(|warm| warm.on(problem))
    }

    fn held(&self, grid: &Grid, fill: &Fill) -> Result<Vec<Held>, Refusal> {
        let mut held = BTreeSet::new();
        for (triangle, touch) in self.touches()? {
            if !touch.is_held() {
                continue;
            }
            grid::cut(&self.mesh, triangle, grid, &mut |_, piece| {
                for (middle, facing) in piece.fan() {
                    let long = facing.iter().map(|v| v * v).sum::<f64>().sqrt();
                    if long < 1e-12 {
                        continue;
                    }
                    let facing = facing.map(|v| v / long);
                    let under = std::array::from_fn(|x| middle[x] - 1e-6 * facing[x]);
                    let Some(cube) = grid::nearest(grid, fill, under) else { continue };
                    for c in 0..8 {
                        let step = rules::corner(c);
                        let node: [u32; 3] = std::array::from_fn(|x| cube[x] + step[x]);
                        let above: f64 = (0..3).map(|x| facing[x] * (f64::from(node[x]) - middle[x])).sum();
                        // Half-way between two layers of nodes, the inner one is held.
                        if (-0.5..0.499).contains(&above) {
                            held.extend((0..3u8).filter(|axis| touch.held[usize::from(*axis)]).map(|axis| (grid.node(node), axis)));
                        }
                    }
                }
            })?;
        }
        Ok(held.into_iter().map(|(node, axis)| Held { node, axis, value: 0.0 }).collect())
    }

    /// What pulls at the nodes. What acts on a sliver at the edge of a piece, where no cube is left to take it, is lost.
    fn loads(&self, grid: &Grid, fill: &Fill, is_piece: bool) -> Result<Vec<Load>, Refusal> {
        let mut loads = vec![];
        let mut put = |node: u32, force: [f64; 3]| {
            loads.extend((0..3u8).map(|axis| Load { node, axis, amount: force[usize::from(axis)] }).filter(|l| l.amount != 0.0));
        };
        // Triangles that are pulled alike are shared out together.
        let mut alike: Vec<(Touch, Vec<u32>)> = vec![];
        for (triangle, touch) in self.touches()? {
            if touch.is_held() || touch == Touch::default() {
                continue;
            }
            match alike.iter_mut().rfind(|(other, _)| *other == touch && !is_piece) {
                Some((_, triangles)) => triangles.push(triangle as u32),
                None => alike.push((touch, vec![triangle as u32])),
            }
        }
        for (touch, triangles) in alike {
            match spread(&self.mesh, &triangles, grid, fill) {
                Err(Refusal::Outside) if is_piece => {}
                shares => shares?.into_iter().for_each(|share| {
                    put(share.node, std::array::from_fn(|x| touch.pull[x] * share.area - touch.press * share.facing[x]));
                }),
            }
        }
        if self.has_body() {
            for (cube, full) in fill.cubes.iter().zip(&fill.full) {
                let at = grid.cube_place(*cube);
                let middle = std::array::from_fn(|x| grid.origin[x] + (f64::from(at[x]) + 0.5) * grid.side);
                let eighth = f64::from(*full) * grid.side.powi(3) / 8.0;
                let more = self.swing.as_ref().map_or([0.0; 3], |Swing(swing)| swing(middle));
                let still = self.body.at(middle);
                let force: [f64; 3] = std::array::from_fn(|x| (still[x] + more[x]) * eighth);
                grid.corners(*cube).into_iter().for_each(|node| put(node, force));
            }
        }
        Ok(loads)
    }

    fn touches(&self) -> Result<impl Iterator<Item = (usize, Touch)>, Refusal> {
        if self.touch.len() != self.mesh.triangles.len() {
            return Err(Refusal::Unusable("the list of what touches the surface"));
        }
        Ok(self.touch.iter().copied().enumerate())
    }

    /// What of the part lies in a box. Triangles beyond its two ends along x are laid flat onto them, because [`fill`]
    /// looks along x and has to know what lies there. So the surface of the piece is not a closed one, but it fills the
    /// grid of the box as the whole part would. The second list says which triangles are really on the surface.
    pub fn piece(&self, low: [f64; 3], high: [f64; 3]) -> Result<(Self, Vec<bool>), Refusal> {
        let mut piece = Self { mesh: Mesh::default(), touch: vec![], ..self.clone_without_mesh() };
        let mut real = vec![];
        for (triangle, touch) in self.touches()? {
            let points = self.mesh.triangles[triangle].map(|c| self.mesh.points.get(c as usize).copied());
            let [Some(a), Some(b), Some(c)] = points else { return Err(Refusal::Unusable("a corner of a triangle")) };
            // One that lies in a side of the box counts when the solid it is on is in the box.
            let facing = grid::facing([a, b, c]);
            let cut = |rest: &[[f64; 3]], axis: usize| {
                let [before, rest] = split(rest, axis, low[axis], facing[axis] >= 0.0);
                let [within, beyond] = split(&rest, axis, high[axis], facing[axis] > 0.0);
                [before, within, beyond]
            };
            let [_, inside, _] = cut(&[a, b, c], 1);
            let [_, inside, _] = cut(&inside, 2);
            let [before, within, beyond] = cut(&inside, 0);
            for (mut points, is_real) in [(before, false), (within, true), (beyond, false)] {
                if points.len() < 3 {
                    continue;
                }
                points.iter_mut().for_each(|p| p[0] = p[0].clamp(low[0], high[0]));
                let first = piece.mesh.points.len() as u32;
                for i in 2..points.len() as u32 {
                    piece.mesh.triangles.push([first, first + i - 1, first + i]);
                    piece.touch.push(if is_real { touch } else { Touch::default() });
                    real.push(is_real);
                }
                piece.mesh.points.extend(points);
            }
        }
        Ok((piece, real))
    }

    fn clone_without_mesh(&self) -> Self {
        Self { mesh: Mesh::default(), touch: vec![], body: self.body, swing: self.swing.clone(), material: self.material, warm: self.warm.clone() }
    }
}

/// What of a flat piece lies below a plane, and what above it. `in_plane` says whether one in the plane counts as below.
fn split(points: &[[f64; 3]], axis: usize, plane: f64, in_plane: bool) -> [Vec<[f64; 3]>; 2] {
    let mut parts = [vec![], vec![]];
    let is_flat = points.iter().all(|p| p[axis] == plane);
    if is_flat || points.iter().all(|p| p[axis] <= plane) || points.iter().all(|p| p[axis] >= plane) {
        let is_below = if is_flat { in_plane } else { points.iter().any(|p| p[axis] < plane) };
        parts[usize::from(!is_below)] = points.to_vec();
        return parts;
    }
    for (i, p) in points.iter().enumerate() {
        let q = points[(i + 1) % points.len()];
        let (a, b) = (p[axis] - plane, q[axis] - plane);
        if a <= 0.0 {
            parts[0].push(*p);
        }
        if a >= 0.0 {
            parts[1].push(*p);
        }
        if a * b < 0.0 {
            let t = a / (a - b);
            let mut on: [f64; 3] = std::array::from_fn(|x| p[x] + t * (q[x] - p[x]));
            on[axis] = plane;
            parts[0].push(on);
            parts[1].push(on);
        }
    }
    parts
}
