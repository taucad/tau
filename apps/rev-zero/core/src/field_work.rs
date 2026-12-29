//! An analysis for a runner that nobody waits for: the app asks for a round, has it corrected on the graphics processor and
//! hands the correction back (`App/Analysis/Metal`). What is still missing is worked out here, in double precision.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rev_zero_analysis::{
    Answer, Cpu, Grid, Held, Level, Load, Lumps, Mesh, NONE, Physics, Plan, Prepared, Problem, Refusal, Runner, Solve, Step, Stop, Values, fill, spread,
};

use crate::field_passes::{Kernel, all_within, is_proved, passes};

/// One grid, each list as the bytes that Field.metal reads.
#[derive(uniffi::Record)]
pub struct FieldLevel {
    pub points: u32,
    /// Eight corners, how full and which matrix, for each cube.
    pub cubes: Vec<u8>,
    /// For each point the eight cubes round it, first the one that has it as corner 0.
    pub around: Vec<u8>,
    pub inverse: Vec<u8>,
    pub film: Vec<u8>,
    pub parents: Vec<u8>,
    /// The points of the next finer grid round each.
    pub children: Vec<u8>,
    /// 64 blocks for each material, one for each pair of corners.
    pub matrices: Vec<u8>,
}

#[derive(uniffi::Record)]
pub struct FieldPass {
    pub kernel: u8,
    pub level: u8,
    pub a: f32,
    pub b: f32,
    pub is_swapped: bool,
    /// Hand over what there is after this one, so that a long step lets the pictures on screen in between.
    pub is_break: bool,
}

/// How many points the passes go over before a break. An M1 does some 300,000 in a thousandth of a second.
const BREAK: usize = 1_000_000;

#[derive(uniffi::Record)]
pub struct FieldLists {
    /// At each point: 3 for how a solid moves, 1 for heat and the like.
    pub unknowns: u8,
    pub levels: Vec<FieldLevel>,
    /// One step of the solve.
    pub passes: Vec<FieldPass>,
    pub lumps: Option<FieldLumps>,
}

/// The parts of a solid that also move and turn as a whole.
#[derive(uniffi::Record)]
pub struct FieldLumps {
    pub count: u32,
    /// The lump of each point of the finest grid.
    pub of: Vec<u8>,
    /// Where each point is, from the middle of its lump.
    pub away: Vec<u8>,
    /// The points, lump by lump, and where each lump begins, with the end.
    pub order: Vec<u8>,
    pub starts: Vec<u8>,
}

/// What a correction is wanted for.
#[derive(uniffi::Record)]
pub struct FieldRound {
    pub right: Vec<u8>,
    /// What part of it may be left.
    pub share: f64,
    /// A new solve begins. Otherwise the search goes on from the way it was on.
    pub is_fresh: bool,
}

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum FieldProblem {
    #[error("{reason}")]
    Refused { reason: String },
}

impl From<Refusal> for FieldProblem {
    fn from(refusal: Refusal) -> Self {
        Self::Refused { reason: refusal.to_string() }
    }
}

/// One problem, ready to be solved again and again.
#[derive(uniffi::Object)]
pub struct FieldWork {
    prepared: Arc<Prepared>,
    plan: Plan,
    load: Vec<f64>,
    solve: Mutex<Option<Solve>>,
    answer: Mutex<Option<Answer>>,
}

#[uniffi::export]
impl FieldWork {
    /// The lists for the graphics processor. They are checked, because it reads whatever place it is told.
    pub fn lists(&self) -> Result<FieldLists, FieldProblem> {
        lists(&self.plan)
    }

    pub fn unknowns(&self) -> u64 {
        self.load.len() as u64
    }

    /// `good` is the part of the load that may stay unanswered.
    pub fn begin(&self, good: f64) -> Result<(), FieldProblem> {
        let solve = self.prepared.begin(self.load.clone(), None, good, &Stop::default())?;
        *held(&self.answer) = None;
        *held(&self.solve) = Some(solve);
        Ok(())
    }

    /// What to correct next. Nothing when the answer is good enough, and then it is kept.
    pub fn round(&self) -> Result<Option<FieldRound>, FieldProblem> {
        let mut place = held(&self.solve);
        let Some(solve) = place.as_ref() else { return Ok(None) };
        if let Some(right) = solve.right() {
            return Ok(Some(FieldRound { right: bytes(right), share: solve.bring(), is_fresh: solve.is_fresh() }));
        }
        if let Some(solve) = place.take() {
            *held(&self.answer) = Some(solve.answer()?);
        }
        Ok(None)
    }

    /// How each lump moves and turns, for what is missing on it. Asked in every step, between `Collect` and `Shift`.
    pub fn moves(&self, missing: Vec<u8>) -> Result<Vec<u8>, FieldProblem> {
        let Some(lumps) = &self.plan.lumps else { return Ok(vec![]) };
        let missing: Vec<f64> = missing.as_chunks::<4>().0.iter().map(|b| f64::from(f32::from_le_bytes(*b))).collect();
        let best = lumps.best(missing.as_chunks::<6>().0)?;
        Ok(best.as_flattened().iter().flat_map(|v| (*v as f32).to_le_bytes()).collect())
    }

    pub fn take(&self, correction: Vec<u8>, steps: u32) -> Result<(), FieldProblem> {
        let found: Vec<f32> = correction.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
        if let Some(solve) = held(&self.solve).as_mut() {
            solve.take(&found, steps)?;
        }
        Ok(())
    }

    /// The same on the processor alone. Kept like the other.
    pub fn solve_here(&self, good: f64) -> Result<(), FieldProblem> {
        let answer = self.prepared.solve(self.load.clone(), None, good, Cpu.ready(self.plan.clone())?.as_mut(), &Stop::default())?;
        *held(&self.answer) = Some(answer);
        Ok(())
    }

    /// How far the load moves what it acts on, in millimetres: the work it does, over the load. Nothing without an answer.
    pub fn gives(&self) -> Option<f64> {
        let answer = held(&self.answer);
        let work: f64 = answer.as_ref()?.field.iter().zip(&self.load).map(|(u, f)| u * f).sum();
        Some(1_000.0 * work / self.load.iter().sum::<f64>().abs())
    }
}

fn held<T>(place: &Mutex<T>) -> MutexGuard<'_, T> {
    place.lock().unwrap_or_else(PoisonError::into_inner)
}

fn bytes(list: &[f32]) -> Vec<u8> {
    list.iter().flat_map(|v| v.to_le_bytes()).collect()
}

fn places(list: impl Iterator<Item = u32>) -> Vec<u8> {
    list.flat_map(u32::to_le_bytes).collect()
}

fn lists(plan: &Plan) -> Result<FieldLists, FieldProblem> {
    let refused = |reason: &str| FieldProblem::Refused { reason: reason.into() };
    let values = plan.levels.first().map_or(0, |l| l.values);
    let mut levels = Vec::with_capacity(plan.levels.len());
    for (i, level) in plan.levels.iter().enumerate() {
        let coarser = plan.levels.get(i + 1).map_or(0, |l| l.nodes);
        let finer = i.checked_sub(1).and_then(|i| plan.levels.get(i));
        let children = finer.map_or(&[][..], |f| f.children.as_flattened());
        let regions = level.matrices.len() / (64 * values * values).max(1);
        let sound = level.cubes.len() == level.full.len()
            && (level.region.is_empty() || level.region.len() == level.cubes.len())
            && level.region.iter().all(|r| usize::from(*r) < regions)
            && regions > 0
            && level.inverse.len() == level.nodes * values
            && (level.pull.is_empty() || values == 1 && level.pull.len() == level.nodes)
            && all_within(level.cubes.as_flattened(), level.nodes, false)
            && level.parents.len() == if coarser > 0 { level.nodes } else { 0 }
            && all_within(level.parents.as_flattened(), coarser, false)
            && finer.is_none_or(|f| f.children.len() == level.nodes)
            && all_within(children, finer.map_or(0, |f| f.nodes), true);
        if !sound {
            return Err(refused("the lists for the graphics processor do not fit together"));
        }
        let mut around = vec![NONE; level.nodes * 8];
        for (cube, corners) in level.cubes.iter().enumerate() {
            for (corner, node) in corners.iter().enumerate() {
                around[*node as usize * 8 + corner] = cube as u32;
            }
        }
        let mut cubes = Vec::with_capacity(level.cubes.len() * 40);
        for (cube, (corners, full)) in level.cubes.iter().zip(&level.full).enumerate() {
            cubes.extend(places(corners.iter().copied()));
            cubes.extend(full.to_le_bytes());
            cubes.extend(level.region.get(cube).map_or(0, |r| u32::from(*r)).to_le_bytes());
        }
        // A solid with something that holds each point by itself would need a kernel of its own; none has it yet.
        let film = if values == 1 && level.pull.is_empty() { vec![0; level.nodes * 4] } else { bytes(&level.pull) };
        levels.push(FieldLevel {
            points: level.nodes as u32,
            cubes,
            around: places(around.into_iter()),
            inverse: bytes(&level.inverse),
            film,
            parents: places(level.parents.as_flattened().iter().copied()),
            children: places(children.iter().copied()),
            matrices: matrices(level),
        });
    }
    let (Ok(count), Ok(smooth), Ok(coarsest)) = (u8::try_from(levels.len()), u8::try_from(plan.smooth.len()), u8::try_from(plan.coarsest.len()))
    else {
        return Err(refused("too many grids"));
    };
    if !is_proved(count, smooth, coarsest) {
        return Err(refused("no order of the passes is proved for these grids"));
    }
    let nodes = plan.levels.first().map_or(0, |l| l.nodes);
    let lumps = plan.lumps.as_ref().map(|l| lumps(l, nodes).ok_or_else(|| refused("the lumps do not fit the finest grid"))).transpose()?;
    let mut all = vec![];
    let mut points = 0;
    passes(count, smooth, coarsest, lumps.is_some(), |pass| {
        let steps = if pass.level + 1 == count { &plan.coarsest } else { &plan.smooth };
        let Step { keep, take } = steps.get(usize::from(pass.step)).copied().unwrap_or(Step { keep: 0.0, take: 0.0 });
        let (a, b) = match pass.kernel {
            Kernel::First => (take, if pass.is_fresh { 0.0 } else { 1.0 }),
            Kernel::Turn => (keep, take),
            _ => (f32::from(pass.step), 0.0),
        };
        points += plan.levels.get(usize::from(pass.level)).map_or(0, |l| l.nodes);
        let is_break = points >= BREAK;
        if is_break {
            points = 0;
        }
        all.push(FieldPass { kernel: pass.kernel as u8, level: pass.level, a, b, is_swapped: pass.is_swapped, is_break });
    });
    Ok(FieldLists { unknowns: values as u8, levels, passes: all, lumps })
}

/// Nothing when they do not fit the points.
fn lumps(lumps: &Lumps, points: usize) -> Option<FieldLumps> {
    let (of, count) = (lumps.of(), lumps.count());
    if of.len() != points || lumps.away().len() != points || !all_within(of, count, false) {
        return None;
    }
    let mut order: Vec<u32> = (0..points as u32).collect();
    order.sort_by_key(|n| of[*n as usize]);
    let starts = (0..=count as u32).map(|lump| order.partition_point(|n| of[*n as usize] < lump) as u32);
    Some(FieldLumps {
        count: count as u32,
        of: places(of.iter().copied()),
        away: bytes(lumps.away().as_flattened()),
        starts: places(starts),
        order: places(order.iter().copied()),
    })
}

/// The matrix of each material in blocks, one for each pair of corners. A block of a solid is three columns of four numbers,
/// the last of them unused.
fn matrices(level: &Level) -> Vec<u8> {
    let (d, side) = (level.values, 8 * level.values);
    let mut out = vec![];
    for matrix in level.matrices.chunks_exact(side * side) {
        for block in 0..64 {
            let (row, column) = (block / 8 * d, block % 8 * d);
            for c in 0..d {
                out.extend((0..d).map(|r| matrix[(row + r) * side + column + c]));
                out.resize(out.len() + if d == 3 { 1 } else { 0 }, 0.0);
            }
        }
    }
    bytes(&out)
}

/// A wall bracket of aluminium with 300 N on its shelf, for the timing in Settings: 60 x 40 x 60 mm, 6 mm thick.
#[uniffi::export]
pub fn field_bench(millimetres: f64) -> Result<Arc<FieldWork>, FieldProblem> {
    Ok(Arc::new(work(&bracket(millimetres / 1_000.0)?)?))
}

fn work(problem: &Problem) -> Result<FieldWork, Refusal> {
    let (prepared, plan) = Prepared::new(problem)?;
    let load = problem.loads_on(prepared.nodes())?;
    Ok(FieldWork { prepared, plan, load, solve: Mutex::new(None), answer: Mutex::new(None) })
}

fn bracket(side: f64) -> Result<Problem, Refusal> {
    const OUTLINE: [[f64; 2]; 6] = [[0.0, 0.0], [0.06, 0.0], [0.06, 0.006], [0.006, 0.006], [0.006, 0.06], [0.0, 0.06]];
    let points = [0.0, 0.04].iter().flat_map(|z| OUTLINE.map(|[x, y]| [x, y, *z])).collect();
    let sides = (0..6).flat_map(|a| {
        let b = (a + 1) % 6;
        [[a, b, b + 6], [a, b + 6, a + 6]]
    });
    let caps = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5]].into_iter().flat_map(|[a, b, c]| [[a, c, b], [a + 6, b + 6, c + 6]]);
    let mesh = Mesh { points, triangles: sides.chain(caps).collect() };
    let grid = Grid::round([0.0; 3], [0.06, 0.06, 0.04], side)?;
    let filled = fill(&mesh, &grid)?;
    // The top of the shelf is its two triangles from corner 2 to 3.
    let top = spread(&mesh, &[4, 5], &grid, &filled)?;
    let area: f64 = top.iter().map(|s| s.area).sum();
    let mut problem = Problem {
        grid,
        region: vec![],
        fill: filled,
        physics: Physics::Solid,
        material: vec![Values::stiff(68.9e9, 0.33)],
        held: vec![],
        loads: top.iter().map(|s| Load { node: s.node, axis: 1, amount: -300.0 * s.area / area }).collect(),
        film: vec![],
    };
    // Its back is on the wall.
    let on_wall = |node: &u32| grid.at(*node)[0] < 1e-9;
    problem.held = problem.nodes().into_iter().filter(on_wall).flat_map(|node| (0..3).map(move |axis| Held { node, axis, value: 0.0 })).collect();
    Ok(problem)
}
