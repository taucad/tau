//! What is shut in and whirls: how it slows down, and where its energy goes. Nothing comes in and nothing leaves, so all that
//! it has at the start is lost by its thickness in the end. What it carries along only moves the energy from place to place.

use super::rules::Side;
use super::stream::Fluid;
use super::{CS2, Flow, Setup};
use crate::{Grid, Mesh, Refusal, Stop, fill};
use rayon::prelude::*;

pub struct Whirl<'a> {
    /// The surface of what whirls. Behind it are walls that stand still.
    pub part: &'a Mesh,
    pub fluid: Fluid,
    /// How fast it turns at the start, as a whole and round its middle, in radians a second about each axis.
    pub turns: [f64; 3],
    pub seconds: f64,
    /// Cubes along its longest side.
    pub across: u32,
    /// How many pictures after the first one.
    pub moments: usize,
}

/// One moment of it.
#[derive(Clone, Debug)]
pub struct Moment {
    pub seconds: f64,
    /// In joules. What it has now, what its thickness has turned into heat until now, and what carrying itself along took up.
    pub energy: f64,
    pub lost: f64,
    pub passed: f64,
    /// Of each cube, in m/s.
    pub speeds: Vec<[f32; 3]>,
}

#[derive(Clone, Debug)]
pub struct Whirled {
    pub grid: Grid,
    /// 1 where there is a wall.
    pub solid: Vec<f32>,
    pub moments: Vec<Moment>,
    pub steps: u64,
}

impl Whirled {
    /// The part of the energy at the start that nothing accounts for in the end.
    pub fn unpaid(&self) -> Option<f64> {
        let (first, last) = (self.moments.first()?, self.moments.last()?);
        Some((first.energy - last.energy - last.lost - last.passed) / first.energy)
    }
}

/// The fastest place at the start, in cubes a step. Sound goes 0.58.
const FAST: f64 = 0.05;
/// The least that its stress may take to settle, in steps. Below this the lattice shakes.
const LEAST: f64 = 0.505;
/// At the start it slips along the walls. Its account begins when a layer there has been slowed that is this share of its
/// longest side.
const LAYER: f64 = 0.125;
/// Steps from one entry in the account to the next.
const EVERY: u64 = 8;

impl Whirl<'_> {
    pub fn run(&self, stop: &Stop) -> Result<Whirled, Refusal> {
        let Fluid { density, viscosity, .. } = self.fluid;
        if ![density, viscosity, self.seconds].iter().all(|x| x.is_finite() && *x > 0.0) {
            return Err(Refusal::Unusable("the fluid or the time"));
        }
        let (low, high) = super::warm::bounds(std::iter::once(self.part));
        let long = (0..3).map(|a| high[a] - low[a]).fold(0.0, f64::max);
        if !(long.is_finite() && long > 0.0) {
            return Err(Refusal::Empty);
        }
        let side = long / f64::from(self.across.max(8));
        // A wall of one cube all round.
        let cells: [u32; 3] = std::array::from_fn(|a| ((high[a] - low[a]) / side - 1e-6).ceil() as u32 + 2);
        let grid = Grid { cells, side, origin: low.map(|x| x - side) };
        let solid: Vec<f32> = fill(self.part, &grid)?.everywhere(&grid).into_iter().map(|full| 1.0 - full).collect();
        let size = cells.map(|n| n as usize);
        let middle: [f64; 3] = std::array::from_fn(|a| 0.5 * (low[a] + high[a]));
        let speed = |p: [usize; 3]| {
            let r: [f64; 3] = std::array::from_fn(|a| grid.origin[a] + (p[a] as f64 + 0.5) * side - middle[a]);
            let w = self.turns;
            [w[1] * r[2] - w[2] * r[1], w[2] * r[0] - w[0] * r[2], w[0] * r[1] - w[1] * r[0]]
        };
        let place = |c: usize| [c % size[0], c / size[0] % size[1], c / size[0] / size[1]];
        let most = (0..solid.len()).filter(|c| solid[*c] < 0.5).map(|c| speed(place(c)).iter().map(|v| v * v).sum::<f64>().sqrt()).fold(0.0, f64::max);
        if !(most.is_finite() && most > 0.0) {
            return Err(Refusal::Empty);
        }
        // A thick fluid needs shorter steps than its speed asks for.
        let second = (FAST * side / most).min(0.1 * side * side / viscosity);
        let thick = viscosity * second / (side * side);
        let tau = thick / CS2 + 0.5;
        if tau < LEAST {
            return Err(Refusal::TooFast);
        }
        let mut flow = Flow::new(&Setup {
            size,
            sides: [[Side::Wall; 2]; 3],
            fill: Some(&solid),
            part: None,
            wall: &|_, _, _| [0.0; 3],
            tau: tau as f32,
            push: [0.0; 3],
            whirls: 0.0,
            start: &|p| speed(p).map(|v| (v * second / side) as f32),
        });
        let start = ((LAYER * long / side).powi(2) / (4.0 * thick)).ceil() as u64;
        for _ in 0..start {
            flow.step();
        }
        let steps = (self.seconds / second).ceil() as u64;
        // What a cube of density 1 has at a speed of one cube a step.
        let (joule, metre) = (density * side.powi(5) / (second * second), side / second);
        let mut moments: Vec<Moment> = vec![];
        let (mut lost, mut passed) = (0.0, 0.0);
        let mut before = Account::default();
        for n in 0..=steps {
            let is_counted = n % EVERY == 0 || n == steps;
            // The lattice shakes to and fro from one step to the next. That has next to no energy but steep slopes, which would
            // be counted as lost, so what counts is the mean of two steps.
            let last = if is_counted { flow.speeds() } else { vec![] };
            flow.step();
            if !is_counted {
                continue;
            }
            if stop.is_set() {
                return Err(Refusal::Stopped);
            }
            let mean: Vec<[f64; 3]> = last.par_iter().zip(flow.speeds()).map(|(a, b)| std::array::from_fn(|x| 0.5 * f64::from(a[x] + b[x]))).collect();
            let now = flow.account(&mean, thick);
            if n == 0 {
                before = now;
            }
            let took = if n % EVERY == 0 && n > 0 { EVERY } else { n % EVERY } as f64;
            lost += 0.5 * took * (before.lost + now.lost);
            passed += 0.5 * took * (before.passed + now.passed);
            before = now;
            // The last of a row of moments is at the very end.
            while moments.len() <= self.moments && n * self.moments.max(1) as u64 >= moments.len() as u64 * steps {
                let speeds = mean.iter().map(|u| u.map(|v| (v * metre) as f32)).collect();
                moments.push(Moment { seconds: n as f64 * second, energy: now.energy * joule, lost: lost * joule, passed: passed * joule, speeds });
            }
        }
        if !before.energy.is_finite() {
            return Err(Refusal::NotSettled(1.0));
        }
        Ok(Whirled { grid, solid, moments, steps: steps + start })
    }
}

/// In cubes and steps: the energy that is there, and what is lost and taken up in a step.
#[derive(Clone, Copy, Default)]
struct Account {
    energy: f64,
    lost: f64,
    passed: f64,
}

impl Flow {
    /// Of each cube, and nothing in a wall.
    fn speeds(&self) -> Vec<[f32; 3]> {
        let [nx, ny, nz] = self.size;
        let of = |c: usize| {
            let p = [c % nx, c / nx % ny, c / nx / ny];
            if self.is_free(p) { self.moments(p).1 } else { [0.0; 3] }
        };
        (0..nx * ny * nz).into_par_iter().map(of).collect()
    }

    fn account(&self, speeds: &[[f64; 3]], thick: f64) -> Account {
        let [nx, ny, _] = self.size;
        let step = [1, nx, nx * ny];
        let of = |c: usize| speeds[c];
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        (0..speeds.len())
            .into_par_iter()
            .filter(|c| self.free[*c] != 0.0)
            .map(|c| {
                let u = of(c);
                let mut all = Account { energy: 0.5 * dot(u, u), ..Account::default() };
                for axis in 0..3 {
                    let is_free = |c: usize| self.free[c] != 0.0;
                    let far = step[axis];
                    for (beside, behind, sign) in [(c + far, c - far, 1.0), (c - far, c + far, -1.0)] {
                        let v = of(beside);
                        // How steep the speed is at the face between the two, and half of what is lost there. The wall is half
                        // a cube away, stands still, and has only one side.
                        let steep: [f64; 3] = if !is_free(beside) {
                            let w = of(behind);
                            if is_free(behind) { std::array::from_fn(|a| 3.0 * u[a] - w[a] / 3.0) } else { u.map(|u| 2.0 * u) }
                        } else {
                            // With the two behind them it is nearer, where there are two.
                            let beyond = if sign > 0.0 { beside + far } else { beside - far };
                            let near: [f64; 3] = std::array::from_fn(|a| v[a] - u[a]);
                            if is_free(behind) && is_free(beyond) {
                                let (w, x) = (of(behind), of(beyond));
                                std::array::from_fn(|a| (27.0 * near[a] - (x[a] - w[a])) / 24.0)
                            } else {
                                near
                            }
                        };
                        all.lost += 0.5 * thick * dot(steep, steep);
                        if is_free(beside) {
                            // What goes through the face, with what it carries, as this cube sees it.
                            all.passed += sign * 0.25 * (u[axis] + v[axis]) * dot(u, std::array::from_fn(|a| u[a] + v[a]));
                        }
                    }
                }
                all
            })
            .reduce(Account::default, |a, b| Account { energy: a.energy + b.energy, lost: a.lost + b.lost, passed: a.passed + b.passed })
    }
}
