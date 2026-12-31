//! The stress at the worst place, looked at more and more closely: a small box round it is solved again with cubes half
//! as wide, its border moving as the coarser answer says, and a smaller box in that one, until the number stays the same.

use std::collections::BTreeMap;

use crate::{Answer, Bit, Grid, Held, Problem, Refusal, Runner, Stop, bits, on_surface, part::Part, rules, sharpen, solve, surface::settle};

/// From the place to the border of a box, in the coarser cubes.
const AROUND: f64 = 6.0;

/// A part, or a piece of it, that is solved.
pub struct Solved {
    pub part: Part,
    pub problem: Problem,
    pub answer: Answer,
    pub bits: Vec<Bit>,
    /// For each of `bits`, see [`on_surface`].
    pub stress: Vec<Option<[f64; 6]>>,
}

impl Solved {
    /// Solves a part on a grid. `good` is the part of the load that may stay unanswered.
    pub fn new(part: Part, grid: &Grid, good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Self, Refusal> {
        Self::going_on(part, grid, None, good, runner, stop)
    }

    /// The same from an answer that is near, such as the sum of the answers to each load. That only saves time.
    pub fn going_on(part: Part, grid: &Grid, from: Option<&Answer>, good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Self, Refusal> {
        let part = part.snapped(grid);
        let problem = part.on(grid)?;
        let real = vec![true; part.touch.len()];
        Self::of(part, problem, &real, |_| [0.0; 3], from, good, runner, stop)
    }

    /// `whole` is how the part moves and turns as a whole. It is taken off while solving.
    #[allow(clippy::too_many_arguments)]
    fn of(
        part: Part,
        mut problem: Problem,
        real: &[bool],
        whole: impl Fn([f64; 3]) -> [f64; 3],
        from: Option<&Answer>,
        good: f64,
        runner: &dyn Runner,
        stop: &Stop,
    ) -> Result<Self, Refusal> {
        let grid = problem.grid;
        problem.held.iter_mut().for_each(|h| h.value -= whole(grid.at(h.node))[usize::from(h.axis)]);
        let rough = solve(&problem, from, (good * 10.0).min(0.1), runner, stop)?;
        let mut answer = sharpen(&part, &problem, &rough, good, runner, stop)?;
        problem.held.iter_mut().for_each(|h| h.value += whole(grid.at(h.node))[usize::from(h.axis)]);
        for (moved, node) in answer.field.chunks_mut(3).zip(&answer.nodes) {
            moved.iter_mut().zip(whole(grid.at(*node))).for_each(|(m, w)| *m += w);
        }
        let bits = bits(&part, &problem, |t| real[t])?;
        let stress = on_surface(&part, &problem, &answer, &bits)?;
        Ok(Self { part, problem, answer, bits, stress })
    }

    /// The same round a place, on a grid twice as fine.
    pub fn closer(&self, at: [f64; 3], good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Self, Refusal> {
        let coarse = &self.problem.grid;
        let low: [u32; 3] = std::array::from_fn(|x| ((at[x] - coarse.origin[x]) / coarse.side - AROUND).round().max(0.0) as u32);
        let high: [u32; 3] =
            std::array::from_fn(|x| (((at[x] - coarse.origin[x]) / coarse.side + AROUND).round() as u32).clamp(low[x] + 1, coarse.cells[x].max(low[x] + 1)));
        let place = |n: [u32; 3]| -> [f64; 3] { std::array::from_fn(|x| coarse.origin[x] + f64::from(n[x]) * coarse.side) };
        let grid = Grid { cells: std::array::from_fn(|x| 2 * (high[x] - low[x])), side: coarse.side / 2.0, origin: place(low) };
        let (part, real) = self.part.piece(place(low), place(high))?;
        let mut problem = part.laid(&grid, true)?;

        // The border moves as the coarser answer says, but where the whole grid ends too.
        let mut held: BTreeMap<(u32, u8), f64> = problem.held.iter().map(|h| ((h.node, h.axis), h.value)).collect();
        for node in problem.nodes() {
            let n = grid.node_place(node);
            let is_border = (0..3).any(|x| (n[x] == 0 && low[x] > 0) || (n[x] == grid.cells[x] && high[x] < coarse.cells[x]));
            if is_border && let Some(moved) = moved(&self.problem, &self.answer, std::array::from_fn(|x| f64::from(low[x]) + f64::from(n[x]) / 2.0)) {
                held.extend(moved.into_iter().enumerate().map(|(axis, value)| ((node, axis as u8), value)));
            }
        }
        problem.held = held.into_iter().map(|((node, axis), value)| Held { node, axis, value }).collect();
        // Moving and turning as a whole takes no stress. It would only hide how small the rest is.
        let whole = as_a_whole(&grid, &problem.held);
        Self::of(part, problem, &real, whole, None, good, runner, stop)
    }
}

/// How far a place moves, counted in cubes from the grid's origin. `None` outside of what was solved.
fn moved(problem: &Problem, answer: &Answer, at: [f64; 3]) -> Option<[f64; 3]> {
    let grid = &problem.grid;
    let mut best: Option<(f32, [u32; 3])> = None;
    // On a face between two cubes either will do, as long as it is there. The fuller one knows more.
    for side in 0..8 {
        let step = rules::corner(side);
        let cube: [u32; 3] = std::array::from_fn(|x| (at[x] - 1e-9 + 2e-9 * f64::from(step[x])).floor().max(0.0) as u32);
        if (0..3).all(|x| cube[x] < grid.cells[x]) {
            let full = problem.fill.of(grid.cube(cube));
            if full > best.map_or(0.0, |b| b.0) {
                best = Some((full, cube));
            }
        }
    }
    let cube = best?.1;
    let mut moved = [0.0; 3];
    for (c, node) in grid.corners(grid.cube(cube)).into_iter().enumerate() {
        let step = rules::corner(c);
        let share: f64 = (0..3).map(|x| at[x] - f64::from(cube[x])).zip(step).map(|(t, s)| if s == 1 { t } else { 1.0 - t }).product();
        let there = answer.at(node)?;
        moved.iter_mut().zip(there).for_each(|(m, t)| *m += share * t);
    }
    Some(moved)
}

/// The point of a part that moves furthest: how far, and where it was, in metres. The corners of a cube that the surface
/// cuts lie outside of the part, and where it turns they move further than anything that is there. So only places of the
/// part count: its own corners, the bits of its surface, and the corners of the cubes that it fills.
pub fn furthest(part: &Part, problem: &Problem, answer: &Answer, bits: &[Bit]) -> (f64, [f64; 3]) {
    const FILLED: f32 = 0.9999;
    let grid = &problem.grid;
    let in_cubes = |at: [f64; 3]| std::array::from_fn(|x| (at[x] - grid.origin[x]) / grid.side);
    let surface = part.mesh.points.iter().copied().chain(bits.iter().map(|bit| bit.at));
    let surface = surface.filter_map(|at| Some((moved(problem, answer, in_cubes(at))?, at)));
    let filled = problem.fill.cubes.iter().zip(&problem.fill.full).filter(|(_, full)| **full >= FILLED);
    let inside = filled.flat_map(|(cube, _)| grid.corners(*cube)).filter_map(|node| Some((answer.at(node)?.try_into().ok()?, grid.at(node))));
    let far = |moved: [f64; 3]| moved.iter().map(|v| v * v).sum::<f64>().sqrt();
    surface.chain(inside).map(|(moved, at)| (far(moved), at)).max_by(|a, b| a.0.total_cmp(&b.0)).unwrap_or((0.0, grid.origin))
}

/// How the held values move and turn as a whole, as near as that comes to them.
fn as_a_whole(grid: &Grid, held: &[Held]) -> impl Fn([f64; 3]) -> [f64; 3] + use<> {
    // Three to move and three to turn, by least squares.
    let ways = |at: [f64; 3], axis: u8| -> [f64; 6] {
        let [x, y, z] = std::array::from_fn(|i| (at[i] - grid.origin[i]) / grid.side);
        match axis {
            0 => [1.0, 0.0, 0.0, 0.0, z, -y],
            1 => [0.0, 1.0, 0.0, -z, 0.0, x],
            _ => [0.0, 0.0, 1.0, y, -x, 0.0],
        }
    };
    let (mut square, mut known) = (vec![0.0; 36], vec![0.0; 6]);
    for h in held {
        let way = ways(grid.at(h.node), h.axis);
        for i in 0..6 {
            known[i] += way[i] * h.value;
            (0..6).for_each(|j| square[i * 6 + j] += way[i] * way[j]);
        }
    }
    let shares = settle(square, known, 1e-9).unwrap_or(vec![0.0; 6]);
    let (origin, side) = (grid.origin, grid.side);
    move |at| {
        let [x, y, z] = std::array::from_fn(|i| (at[i] - origin[i]) / side);
        let s = &shares;
        [s[0] + s[4] * z - s[5] * y, s[1] - s[3] * z + s[5] * x, s[2] + s[3] * y - s[4] * x]
    }
}
