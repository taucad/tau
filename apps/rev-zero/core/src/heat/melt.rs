//! Melting and freezing: heat that goes in and makes nothing warmer until all of it has melted.
//!
//! Each node keeps what heat it has, from which its temperature follows, and not the other way round, because at the
//! melting point the temperature does not say how much is melted yet.
//!
//! Nothing here decides: when a step is done, and whether a cube is solid or liquid, is in [`rules`].

use crate::analysis::{Answer, Film, Prepared, Problem, Refusal, Values};

use super::{Work, again, given, lumped, region, rules};

/// How a material melts. Everything for a volume that stays the same, so a part does not grow as it freezes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Melts {
    /// Where it melts, in the unit of the problem's temperatures.
    pub at: f64,
    /// What melting takes, in J/m³.
    pub takes: f64,
    /// What it stores for each kelvin while solid and while liquid, in J/(m³ K).
    pub stores: [f64; 2],
    /// How well it conducts while liquid. The problem's own value is that of the solid.
    pub liquid: f64,
}

/// What a material of the problem keeps. One that two things share by halves has half of what each of them keeps.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Keeps {
    /// J/(m³ K), of all in it that does not melt.
    pub stores: f64,
    pub melts: Option<Melts>,
}

#[derive(Debug, Clone)]
pub struct Melting {
    pub seconds: f64,
    pub warm: Answer,
    /// The share that is liquid of what can melt at each node, from 0 to 1.
    pub liquid: Vec<f64>,
    /// What each node holds more than when all in it had just begun to melt, in joules.
    pub heat: Vec<f64>,
    /// Rounds that the steps took in all.
    pub rounds: u32,
}

/// Between solid and liquid the temperature rises by this much, in kelvin. Too little to see, and enough to go on.
const WIDTH: f64 = 0.02;
/// Rounds of a step in which a cube can still turn from solid to liquid or back.
const TURNS: usize = 6;
/// Rounds for one step in time.
const ROUNDS: usize = 60;

impl Melts {
    /// How much warmer it is than where it melts, for the heat in it, in J/m³ from just before it melts. Also how
    /// steep that is.
    fn warm(&self, heat: f64) -> (f64, f64) {
        if heat <= 0.0 {
            (heat / self.stores[0], 1.0 / self.stores[0])
        } else if heat < self.takes {
            (WIDTH * heat / self.takes, WIDTH / self.takes)
        } else {
            (WIDTH + (heat - self.takes) / self.stores[1], 1.0 / self.stores[1])
        }
    }

    fn heat(&self, over: f64) -> f64 {
        if over <= 0.0 {
            over * self.stores[0]
        } else if over < WIDTH {
            over / WIDTH * self.takes
        } else {
            self.takes + (over - WIDTH) * self.stores[1]
        }
    }
}

/// Follows a part that melts or freezes, or some of it, from `start` through steps of `step` seconds. `keeps` has a row for
/// each material of the problem, whose own conductivity is that of the solid. All that melts does so at one temperature.
pub fn melt(problem: &Problem, keeps: &[Keeps], start: &Answer, step: f64, many: usize, work: Work, each: &mut dyn FnMut(&Melting)) -> Result<Melting, Refusal> {
    let is_sound = |keeps: &Keeps| {
        let melts = keeps.melts.iter().all(|m| m.at.is_finite() && [m.takes, m.stores[0], m.stores[1], m.liquid].iter().all(|v| *v > 0.0 && v.is_finite()));
        melts && keeps.stores >= 0.0 && keeps.stores.is_finite() && (keeps.stores > 0.0 || keeps.melts.is_some())
    };
    let mut points = keeps.iter().filter_map(|k| k.melts.map(|m| m.at));
    let melts_at = points.next().unwrap_or(0.0);
    if keeps.len() != problem.material.len() || !keeps.iter().all(is_sound) || points.any(|at| at != melts_at) || !(step > 0.0 && step.is_finite()) {
        return Err(Refusal::Unusable("a material that melts"));
    }
    let nodes = problem.nodes();
    if start.nodes != nodes {
        return Err(Refusal::Unusable("the temperatures at the start"));
    }
    let sum = |of: &dyn Fn(&Keeps) -> f64| lumped(problem, &nodes, |i| of(&keeps[region(problem, i)]));
    let still = sum(&|k| k.stores)?;
    let takes = sum(&|k| k.melts.map_or(0.0, |m| m.takes))?;
    let stores = [0, 1].map(|phase| sum(&|k| k.melts.map_or(0.0, |m| m.stores[phase])));
    let [solid, liquid] = stores;
    let (solid, liquid) = (solid?, liquid?);
    // What a whole node holds, in J and J/K. One where nothing melts has a straight line, in three pieces that are alike.
    let curves: Vec<Melts> = (0..nodes.len())
        .map(|i| Melts { at: melts_at, takes: takes[i] + still[i] * WIDTH, stores: [still[i] + solid[i], still[i] + liquid[i]], liquid: 0.0 })
        .collect();
    // Temperatures count from the melting point here, so that the small differences near it are not lost.
    let from_there = |answer: &Answer, by: f64| Answer { field: answer.field.iter().map(|t| t + by).collect(), ..answer.clone() };
    let (pull, pushes) = problem.films_on(&nodes)?;
    let loads = problem.loads_on(&nodes)?;
    let acts: Vec<f64> = (0..nodes.len()).map(|i| loads[i] + pushes[i] - pull[i] * melts_at).collect();
    let given: Vec<f64> = given(problem, &nodes)?.iter().map(|g| g - melts_at).collect();
    let mut p = problem.clone();
    // Each material that melts is there twice, solid and then liquid.
    p.material.clear();
    let mut first = vec![];
    for (values, keeps) in problem.material.iter().zip(keeps) {
        first.push(p.material.len());
        p.material.push(values.clone());
        if let Some(melts) = keeps.melts {
            p.material.push(Values::Flux(std::array::from_fn(|i| std::array::from_fn(|j| if i == j { melts.liquid } else { 0.0 }))));
        }
    }
    if p.material.len() > 256 {
        return Err(Refusal::Unusable("so many things that melt"));
    }
    let films = p.film.len();
    let mut heat: Vec<f64> = start.field.iter().zip(&curves).map(|(t, curve)| curve.heat(t - melts_at)).collect();
    let mut over = from_there(start, -melts_at);
    let share = |heat: &[f64]| heat.iter().zip(&curves).map(|(h, curve)| (h / curve.takes).clamp(0.0, 1.0)).collect::<Vec<_>>();
    let mut now = Melting { seconds: 0.0, warm: start.clone(), liquid: share(&heat), heat: heat.clone(), rounds: 0 };
    each(&now);
    for _ in 0..many {
        let old = heat.clone();
        // What the last round changed.
        let mut moved = f64::INFINITY;
        let mut settled = false;
        for round in 0..=ROUNDS {
            // The front moves within a step too.
            let mut is_same = true;
            if round < TURNS {
                let region = phases(problem, keeps, &first, &nodes, &share(&heat))?;
                is_same = region == p.region;
                p.region = region;
            }
            settled = rules::has_melted(moved, is_same, round, TURNS);
            if settled {
                break;
            }
            now.rounds += 1;
            // Each node follows the line that touches its curve where it is now.
            let lines: Vec<(f64, f64)> = heat.iter().zip(&curves).map(|(h, curve)| curve.warm(*h)).collect();
            let pulls: Vec<f64> = lines.iter().map(|(_, steep)| 1.0 / (step * steep)).collect();
            p.film.truncate(films);
            p.film.extend(nodes.iter().zip(&pulls).map(|(node, pull)| Film { node: *node, axis: 0, pull: *pull, toward: 0.0 }));
            let (prepared, plan) = Prepared::new(&p)?;
            let right = (0..nodes.len()).map(|i| acts[i] + pulls[i] * lines[i].0 - (heat[i] - old[i]) / step).collect();
            let warm = again(&prepared, right, &given, &over, work.runner.ready(plan)?.as_mut(), work)?;
            moved = 0.0;
            for i in 0..heat.len() {
                let more = (warm.field[i] - lines[i].0) / lines[i].1;
                heat[i] += more;
                // Against what melting takes, or a kelvin where nothing melts.
                moved = rules::worse(moved, more.abs() / curves[i].takes.max(curves[i].stores[0]));
            }
            over = Answer { field: heat.iter().zip(&curves).map(|(h, curve)| curve.warm(*h).0).collect(), steps: over.steps + warm.steps, ..warm };
        }
        if !settled {
            return Err(Refusal::NotSettled(1.0));
        }
        now.warm = from_there(&over, melts_at);
        now.liquid = share(&heat);
        now.heat.clone_from(&heat);
        now.seconds += step;
        each(&now);
    }
    Ok(now)
}

/// Which material each cube is now, solid or liquid. A node that melts is at the front, so the cube on its solid side, of
/// which at most half has melted, conducts like the solid, and the one on its other side like the liquid.
fn phases(problem: &Problem, keeps: &[Keeps], first: &[usize], nodes: &[u32], liquid: &[f64]) -> Result<Vec<u8>, Refusal> {
    let of = |(i, cube): (usize, &u32)| {
        let own = region(problem, i);
        if keeps[own].melts.is_none() {
            return Ok(first[own] as u8);
        }
        let mut corners = [0.0; 8];
        for (corner, node) in corners.iter_mut().zip(problem.grid.corners(*cube)) {
            *corner = liquid[nodes.binary_search(&node).map_err(|_| Refusal::Outside)?];
        }
        Ok((first[own] + usize::from(rules::is_liquid(corners))) as u8)
    };
    problem.fill.cubes.iter().enumerate().map(of).collect()
}
