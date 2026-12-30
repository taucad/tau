//! From a problem to an answer. The runner looks for it in single precision, which is all that a phone's graphics
//! processor has. Here, in double precision, it is worked out how much is still missing, and the runner is asked again.

use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use rayon::prelude::*;

use crate::{
    Case, Physics, Problem, Refusal, Values, Warmth, cube,
    levels::{self, Mapped},
    lumps::Lumps,
    rules::{self, Next, Standing},
    runner::{Cubes, Plan, Ready, Runner, Step},
};

/// How often the answer is smoothed before and after a visit to the coarser grids.
const SMOOTH: usize = 3;
/// How often on the coarsest grid, instead of an exact solution.
const COARSEST: usize = 40;
/// How far the runner brings down what is left before it is worked out afresh. Asked for more, its own idea of what is
/// left drifts away from the truth, and a plate with a hole took 131 steps in place of 93.
const REACH: f64 = 0.1;
/// What rounding leaves of a load, as a share of the largest number in the matrix times all that moves. Measured on straps and
/// plates: 1.0e-15.
const ROUNDING: f64 = 1.5e-15;

/// Tells a solve to end. It does so within a step.
#[derive(Debug, Clone, Default)]
pub struct Stop(Arc<AtomicBool>);

impl Stop {
    pub fn now(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    pub fn is_set(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    /// The nodes it is for, by their numbers in the grid, in order.
    pub nodes: Vec<u32>,
    /// For each of them in turn: metres along x, y and z, or kelvin, volts and so on.
    pub field: Vec<f64>,
    pub steps: u32,
    /// What part of the load it leaves unanswered.
    pub residual: f64,
}

impl Answer {
    /// The values of a node of the grid, if the part touches it.
    pub fn at(&self, node: u32) -> Option<&[f64]> {
        let values = self.field.len() / self.nodes.len().max(1);
        let i = self.nodes.binary_search(&node).ok()?;
        self.field.get(i * values..(i + 1) * values)
    }
}

/// A problem that is ready to be solved for one load after another.
pub struct Prepared {
    map: Mapped,
    values: usize,
    matrices: Vec<f64>,
    unit: f64,
    /// The value of each held one, and 0 for the others.
    given: Vec<f64>,
    /// What the films push with.
    push: Vec<f64>,
}

/// Solves a problem once. `from` may be the answer for a shape a little different, on a grid with cubes in the same
/// places. `good` is the part of the load that may stay unanswered.
/// The answer itself is off by more than that: up to 3% was seen for 1e-3, or 12% for a thin plate held at three corners,
/// and 0.02% for 1e-6.
pub fn solve(problem: &Problem, from: Option<&Answer>, good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Answer, Refusal> {
    let (prepared, plan) = Prepared::new(problem)?;
    let load = problem.loads_on(prepared.nodes())?;
    prepared.solve(load, from, good, runner.ready(plan)?.as_mut(), stop)
}

impl Prepared {
    /// Also gives what a runner needs. The loads of the problem stay aside: each solve brings its own.
    pub fn new(problem: &Problem) -> Result<(Arc<Self>, Plan), Refusal> {
        problem.check()?;
        let values = problem.physics.values();
        let nodes = problem.nodes();
        let held = problem.held_on(&nodes)?;
        let (pull, push) = problem.films_on(&nodes)?;
        let is_held = held.iter().map(Option::is_some).collect();
        let map = Mapped::new(problem.grid, problem.fill.clone(), problem.region.clone(), nodes, is_held, pull);
        levels::all_held(&map, values)?;
        let matrices: Vec<Vec<f64>> = problem
            .material
            .iter()
            .map(|m| match m {
                Values::Solid(stiffness) => cube::solid(stiffness),
                Values::Flux(conductivity) => cube::flux(conductivity),
            })
            .collect();
        let (levels, unit) = levels::levels(&map, &matrices, values)?;
        let most = levels[0].most;
        let matrices: Vec<f64> = matrices.iter().flatten().map(|v| v * map.grid.side).collect();
        let lumps = Lumps::new(&map, &matrices, values, unit);
        let prepared = Self {
            values,
            matrices,
            map,
            unit,
            given: held.iter().map(|h| h.unwrap_or(0.0)).collect(),
            push,
        };
        Ok((Arc::new(prepared), Plan { levels, smooth: chebyshev(most, 0.1, SMOOTH), coarsest: chebyshev(most, 0.002, COARSEST), lumps }))
    }

    /// The nodes that the part touches. Loads and answers follow this list.
    pub fn nodes(&self) -> &[u32] {
        &self.map.nodes
    }

    /// Which values are held.
    pub fn held(&self) -> &[bool] {
        &self.map.held
    }

    /// What acts on each node when the values are these: with an answer, this is the load, and at a held value the force
    /// or heat that holds it there. Films are in it as if they drew to zero.
    pub fn acting(&self, field: &[f64]) -> Vec<f64> {
        let map = &self.map;
        let mut out = vec![0.0; field.len()];
        Cubes { corners: &map.corners, full: &map.fill.full, region: &map.region, layers: &map.layers }.multiply(
            self.values,
            &self.matrices,
            field,
            &mut out,
        );
        out.par_iter_mut().zip(field).zip(&map.pull).for_each(|((o, f), p)| *o += p * f);
        out
    }

    /// What is missing of `load`, and nothing where a value is held.
    fn missing(&self, load: &[f64], field: &[f64]) -> Vec<f64> {
        let mut out = self.acting(field);
        out.par_iter_mut().zip(load).zip(&self.map.held).for_each(|((o, l), held)| *o = if *held { 0.0 } else { l - *o });
        out
    }

    /// Solves for a load on each value, with a runner that has this problem's plan.
    pub fn solve(self: &Arc<Self>, load: Vec<f64>, from: Option<&Answer>, good: f64, runner: &mut dyn Ready, stop: &Stop) -> Result<Answer, Refusal> {
        self.begin(load, from, good, stop)?.run(runner)
    }

    /// The same by hand, for a runner that nobody should wait for.
    pub fn begin(self: &Arc<Self>, load: Vec<f64>, from: Option<&Answer>, good: f64, stop: &Stop) -> Result<Solve, Refusal> {
        let acts = load.iter().zip(&self.push).map(|(l, p)| l + p).collect();
        self.begin_case(Case { acts, given: self.given.clone() }, from, good, stop)
    }

    /// The same for any load and any held values: with this, one that is held at 1 or a film that draws to 1 can be a
    /// solve of its own, to be added to others later. Which values are held and how hard films pull stays.
    pub fn begin_case(self: &Arc<Self>, case: Case, from: Option<&Answer>, good: f64, stop: &Stop) -> Result<Solve, Refusal> {
        let Case { acts: load, given } = case;
        if given.len() != self.given.len() || !given.iter().all(|g| g.is_finite()) {
            return Err(Refusal::Unusable("a value that is given"));
        }
        if load.len() != self.given.len() || !load.iter().all(|l| l.is_finite()) {
            return Err(Refusal::Unusable("a load"));
        }
        if !(good > 0.0 && good < 1.0) {
            return Err(Refusal::Unusable("the accuracy asked for"));
        }
        let mut field: Vec<f64> = given.iter().zip(&self.map.held).map(|(g, held)| if *held { *g } else { 0.0 }).collect();
        let asked = length(&self.missing(&load, &field));
        if let Some(from) = from {
            let start = |i: usize| from.at(self.map.nodes[i / self.values])?.get(i % self.values).copied();
            field.par_iter_mut().enumerate().filter(|(i, _)| !self.map.held[*i]).for_each(|(i, v)| *v = start(i).unwrap_or(0.0));
        }
        let mut solve = Solve {
            of: self.clone(),
            load,
            field,
            asked,
            goal: good * asked,
            left: f64::INFINITY,
            slow: 0,
            steps: 0,
            fresh: true,
            stop: stop.clone(),
            right: None,
            scale: 0.0,
        };
        solve.judge()?;
        Ok(solve)
    }
}

/// A solve under way. As long as there is a [`Solve::right`], a runner corrects it and [`Solve::take`] takes that in.
pub struct Solve {
    of: Arc<Prepared>,
    load: Vec<f64>,
    field: Vec<f64>,
    asked: f64,
    goal: f64,
    left: f64,
    slow: u32,
    steps: u32,
    fresh: bool,
    stop: Stop,
    right: Option<Vec<f32>>,
    /// What a correction for `right` has to be multiplied by.
    scale: f64,
}

impl Solve {
    /// Leaves all of it to a runner that has the plan of this solve's problem.
    pub fn run(mut self, runner: &mut dyn Ready) -> Result<Answer, Refusal> {
        let mut found = vec![0.0; self.field.len()];
        while let Some(right) = &self.right {
            let steps = runner.correct(right, self.bring(), self.fresh, &self.stop, &mut found)?;
            self.take(&found, steps)?;
        }
        self.answer()
    }

    /// What is still missing, for [`Ready::correct`]. None when the answer is good enough.
    pub fn right(&self) -> Option<&[f32]> {
        self.right.as_deref()
    }

    /// How far the runner should bring it down: a little further than asked, because its own idea of what is left is a
    /// little too good.
    pub fn bring(&self) -> f64 {
        (0.5 * self.goal / self.left).max(REACH)
    }

    /// Whether no correction was taken in yet.
    pub fn is_fresh(&self) -> bool {
        self.fresh
    }

    /// Takes in what a runner found for [`Solve::right`], and works out what is left now.
    pub fn take(&mut self, found: &[f32], steps: u32) -> Result<(), Refusal> {
        if found.len() != self.field.len() {
            return Err(Refusal::Runner("a correction of the wrong length".into()));
        }
        let scale = self.scale;
        let held = &self.of.map.held;
        self.field.par_iter_mut().zip(found).zip(held).filter(|(_, held)| !**held).for_each(|((v, f), _)| *v += scale * f64::from(*f));
        self.steps += steps;
        self.fresh = false;
        self.judge()
    }

    /// The answer, once there is nothing left to correct.
    pub fn answer(self) -> Result<Answer, Refusal> {
        if self.right.is_some() {
            return Err(Refusal::NotSettled(self.left / self.asked));
        }
        let residual = if self.asked > 0.0 { self.left / self.asked } else { 0.0 };
        Ok(Answer { nodes: self.of.map.nodes.clone(), field: self.field, steps: self.steps, residual })
    }

    fn judge(&mut self) -> Result<(), Refusal> {
        let rest = self.of.missing(&self.load, &self.field);
        let left = length(&rest);
        // No answer in double precision leaves less than its own rounding. A long thin part comes near that, because it moves
        // so much further than any of its cubes changes shape.
        let goal = self.goal.max(ROUNDING * length(&self.field) * self.of.unit);
        let now = Standing { left, before: self.left, goal, slow: self.slow, stop: self.stop.is_set() };
        self.left = left;
        match rules::next(now) {
            Next::Round(slow) => {
                self.slow = slow;
                let most = rest.par_iter().map(|v| v.abs()).reduce(|| 0.0, f64::max);
                self.right = Some(rest.par_iter().map(|v| (v / most) as f32).collect());
                self.scale = most / self.of.unit;
                Ok(())
            }
            Next::Done => {
                self.right = None;
                Ok(())
            }
            Next::Stopped => Err(Refusal::Stopped),
            Next::NotSettled => Err(Refusal::NotSettled(left / self.asked)),
        }
    }
}

/// Steps that damp everything between `low * most` and `most` evenly (Chebyshev).
fn chebyshev(most: f32, low: f64, many: usize) -> Vec<Step> {
    let most = f64::from(most);
    let (middle, half) = (most * (1.0 + low) / 2.0, most * (1.0 - low) / 2.0);
    let ratio = middle / half;
    let mut rho = 1.0 / ratio;
    let mut steps = vec![Step { keep: 0.0, take: (1.0 / middle) as f32 }];
    while steps.len() < many {
        let next = 1.0 / (2.0 * ratio - rho);
        steps.push(Step { keep: (next * rho) as f32, take: (2.0 * next / half) as f32 });
        rho = next;
    }
    steps
}

fn length(v: &[f64]) -> f64 {
    let parts: Vec<f64> = v.par_chunks(1 << 14).map(|c| c.iter().map(|x| x * x).sum()).collect();
    parts.iter().sum::<f64>().sqrt()
}

/// What goes on in the middle of each cube of the fill: the stress (xx, yy, zz, yz, zx, xy) in pascals for
/// [`Physics::Solid`]. For [`Physics::Flux`], what flows along x, y and z, for heat in W/m², and three zeros.
///
/// It is that of the material, however full the cube is. A cube cut by the surface tells little about the surface.
///
/// With `warmth`, the part's own growth is not counted as stress.
pub fn inside(problem: &Problem, answer: &Answer, warmth: Option<&Warmth>) -> Result<Vec<[f64; 6]>, Refusal> {
    problem.check()?;
    if answer.field.len() != answer.nodes.len() * problem.physics.values() {
        return Err(Refusal::Unusable("an answer to another question"));
    }
    if warmth.is_some_and(|w| problem.physics != Physics::Solid || w.growth.len() != problem.material.len()) {
        return Err(Refusal::Unusable("a temperature"));
    }
    let slopes: [[f64; 3]; 8] = std::array::from_fn(|c| cube::slope(c, [0.0; 3]).map(|v| v / problem.grid.side));
    problem
        .fill
        .cubes
        .par_iter()
        .enumerate()
        .map(|(i, cube)| {
            let mut felt = [0.0; 6];
            for (c, node) in problem.grid.corners(*cube).into_iter().enumerate() {
                let values = answer.at(node).ok_or(Refusal::Unusable("an answer to another question"))?;
                for (axis, v) in values.iter().enumerate() {
                    let part = match problem.physics {
                        Physics::Solid => cube::strain(slopes[c], axis),
                        Physics::Flux => std::array::from_fn(|x| if x < 3 { -slopes[c][x] } else { 0.0 }),
                    };
                    for (f, p) in felt.iter_mut().zip(part) {
                        *f += p * v;
                    }
                }
            }
            let region = problem.region.get(i).map_or(0, |r| usize::from(*r));
            if let Some(warmth) = warmth {
                let mean = warmth.corners(problem, *cube)?.iter().sum::<f64>() / 8.0;
                for (f, g) in felt.iter_mut().zip(&warmth.growth[region]) {
                    *f -= g * mean;
                }
            }
            Ok(match &problem.material[region] {
                Values::Solid(stiffness) => cube::times(stiffness, &felt),
                Values::Flux(conductivity) => {
                    let [x, y, z] = cube::times(conductivity, &[felt[0], felt[1], felt[2]]);
                    [x, y, z, 0.0, 0.0, 0.0]
                }
            })
        })
        .collect()
}
