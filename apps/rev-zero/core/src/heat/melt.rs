//! Melting and freezing: heat that goes in and makes nothing warmer until all of it has melted.
//!
//! Each node keeps what heat it has, from which its temperature follows, and not the other way round, because at the
//! melting point the temperature does not say how much is melted yet.

use crate::analysis::{Answer, Film, Prepared, Problem, Refusal, Values};

use super::{Work, again, given, lumped};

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

#[derive(Debug, Clone)]
pub struct Melting {
    pub seconds: f64,
    pub warm: Answer,
    /// The share of each node that is liquid, from 0 to 1.
    pub liquid: Vec<f64>,
    /// Rounds that the steps took in all.
    pub rounds: u32,
}

/// Between solid and liquid the temperature rises by this much, in kelvin. Too little to see, and enough to go on.
const WIDTH: f64 = 0.02;
/// Steps of how well a half-melted cube conducts.
const BLENDS: usize = 16;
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

/// Follows a part of one material that melts or freezes, from `start` through steps of `step` seconds.
pub fn melt(problem: &Problem, melts: Melts, start: &Answer, step: f64, many: usize, work: Work, each: &mut dyn FnMut(&Melting)) -> Result<Melting, Refusal> {
    let sound = [melts.takes, melts.stores[0], melts.stores[1], melts.liquid, step];
    let [Values::Flux(solid)] = problem.material[..] else { return Err(Refusal::Unusable("a material that melts")) };
    if !melts.at.is_finite() || !sound.iter().all(|v| *v > 0.0 && v.is_finite()) {
        return Err(Refusal::Unusable("a material that melts"));
    }
    let nodes = problem.nodes();
    if start.nodes != nodes {
        return Err(Refusal::Unusable("the temperatures at the start"));
    }
    let volume = lumped(problem, &nodes, |_| 1.0)?;
    // Temperatures count from the melting point here, so that the small differences near it are not lost.
    let from_there = |answer: &Answer, by: f64| Answer { field: answer.field.iter().map(|t| t + by).collect(), ..answer.clone() };
    let (pull, pushes) = problem.films_on(&nodes)?;
    let loads = problem.loads_on(&nodes)?;
    let acts: Vec<f64> = (0..nodes.len()).map(|i| loads[i] + pushes[i] - pull[i] * melts.at).collect();
    let given: Vec<f64> = given(problem, &nodes)?.iter().map(|g| g - melts.at).collect();
    let mut p = problem.clone();
    // From solid to liquid, by the share that is melted.
    p.material = (0..=BLENDS)
        .map(|b| {
            let share = b as f64 / BLENDS as f64;
            Values::Flux(std::array::from_fn(|i| std::array::from_fn(|j| (1.0 - share) * solid[i][j] + if i == j { share * melts.liquid } else { 0.0 })))
        })
        .collect();
    let films = p.film.len();
    let mut heat: Vec<f64> = start.field.iter().map(|t| melts.heat(t - melts.at)).collect();
    let mut over = from_there(start, -melts.at);
    let share = |heat: &[f64]| heat.iter().map(|h| (h / melts.takes).clamp(0.0, 1.0)).collect::<Vec<_>>();
    let mut now = Melting { seconds: 0.0, warm: start.clone(), liquid: share(&heat), rounds: 0 };
    each(&now);
    for _ in 0..many {
        let old = heat.clone();
        p.region = blends(&p, &nodes, &now.liquid)?;
        let mut settled = false;
        for _ in 0..ROUNDS {
            now.rounds += 1;
            // Each node follows the line that touches its curve where it is now.
            let lines: Vec<(f64, f64)> = heat.iter().map(|h| melts.warm(*h)).collect();
            let pulls: Vec<f64> = volume.iter().zip(&lines).map(|(v, (_, steep))| v / (step * steep)).collect();
            p.film.truncate(films);
            p.film.extend(nodes.iter().zip(&pulls).map(|(node, pull)| Film { node: *node, axis: 0, pull: *pull, toward: 0.0 }));
            let (prepared, plan) = Prepared::new(&p)?;
            let right = (0..nodes.len()).map(|i| acts[i] + pulls[i] * lines[i].0 - volume[i] * (heat[i] - old[i]) / step).collect();
            let warm = again(&prepared, right, &given, &over, work.runner.ready(plan)?.as_mut(), work)?;
            let mut moved = 0.0_f64;
            for i in 0..heat.len() {
                let more = (warm.field[i] - lines[i].0) / lines[i].1;
                heat[i] += more;
                moved = moved.max(more.abs());
            }
            over = Answer { field: heat.iter().map(|h| melts.warm(*h).0).collect(), steps: over.steps + warm.steps, ..warm };
            if moved <= 1e-4 * melts.takes {
                settled = true;
                break;
            }
        }
        if !settled {
            return Err(Refusal::NotSettled(1.0));
        }
        now.warm = from_there(&over, melts.at);
        now.liquid = share(&heat);
        now.seconds += step;
        each(&now);
    }
    Ok(now)
}

/// Which blend each cube is, by how much of its corners has melted.
fn blends(problem: &Problem, nodes: &[u32], liquid: &[f64]) -> Result<Vec<u8>, Refusal> {
    let of = |cube: &u32| {
        let mut sum = 0.0;
        for node in problem.grid.corners(*cube) {
            sum += liquid[nodes.binary_search(&node).map_err(|_| Refusal::Outside)?];
        }
        Ok((sum / 8.0 * BLENDS as f64).round() as u8)
    };
    problem.fill.cubes.iter().map(of).collect()
}
