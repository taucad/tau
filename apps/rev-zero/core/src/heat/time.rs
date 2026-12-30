//! Warming up and cooling down, step by step.
//!
//! Nothing here decides: that a step is sound however long it is, is proved in `specs/heat/Warm.lean`, and how many there are
//! is in [`rules`].

use crate::analysis::{Answer, Film, Prepared, Problem, Refusal};

use super::{Work, again, at, bound, given, lumped, region, rules};

/// What a material keeps for each kelvin, in J/(m³ K): its density times its specific heat.
pub type Stores = f64;

#[derive(Debug, Clone)]
pub struct Moment {
    /// Since the start.
    pub seconds: f64,
    pub warm: Answer,
    /// How many kelvin any node can be off the exact answer to these steps. `None` when nobody asked, or when there is no
    /// bound for this part, see [`bound`].
    pub off: Option<f64>,
}

/// The steps for a time: short ones first, because a sudden change is fastest at its start. Four lots, each with steps
/// twice as long as the one before. `many` is rounded up to a multiple of four.
pub fn step_sizes(seconds: f64, many: usize) -> Vec<(f64, usize)> {
    let each = rules::steps_of_each(many);
    (0..4).map(|lot| (seconds * f64::from(1 << lot) / (15 * each) as f64, each)).collect()
}

/// Follows a part from `start`, which has the nodes of the problem. `each` sees every step.
///
/// Each step looks at the temperatures at its end and not at its start (backward Euler). So no step, however long, can
/// make a place warmer than the warmest thing that touches it, or lose heat on the way: `specs/heat/Warm.lean`. For the
/// same reason an error never grows from one step to the next, so with `is_bounded` those of all steps are added.
pub fn follow(problem: &Problem, stores: &[Stores], start: Answer, steps: &[(f64, usize)], is_bounded: bool, work: Work, each: &mut dyn FnMut(&Moment)) -> Result<Moment, Refusal> {
    if stores.len() != problem.material.len() || !stores.iter().all(|s| *s > 0.0 && s.is_finite()) {
        return Err(Refusal::Unusable("what a material stores"));
    }
    let nodes = problem.nodes();
    if start.nodes != nodes || start.field.len() != nodes.len() {
        return Err(Refusal::Unusable("the temperatures at the start"));
    }
    let holds = lumped(problem, &nodes, |i| stores[region(problem, i)])?;
    let pushes = problem.films_on(&nodes)?.1;
    let acts: Vec<f64> = problem.loads_on(&nodes)?.iter().zip(&pushes).map(|(l, p)| l + p).collect();
    let given = given(problem, &nodes)?;
    let mut now = Moment { seconds: 0.0, warm: start, off: is_bounded.then_some(0.0) };
    each(&now);
    for (step, many) in steps {
        if !(*step > 0.0 && step.is_finite()) {
            return Err(Refusal::Unusable("a step in time"));
        }
        let mut p = problem.clone();
        p.film.extend(nodes.iter().zip(&holds).map(|(node, holds)| Film { node: *node, axis: 0, pull: holds / step, toward: 0.0 }));
        let mut limits = if is_bounded { bound(&p, work)? } else { None };
        let mut plain = match limits {
            Some(_) => None,
            None => {
                let (prepared, plan) = Prepared::new(&p)?;
                Some((prepared, work.runner.ready(plan)?))
            }
        };
        for _ in 0..*many {
            let acts: Vec<f64> = acts.iter().zip(&holds).zip(&now.warm.field).map(|((a, holds), t)| a + holds / step * t).collect();
            let (mut warm, off) = match (&mut limits, &mut plain) {
                (Some(limits), _) => {
                    let warm = limits.steady(acts.clone(), Some(&now.warm), work)?;
                    let more = limits.off(&acts, &warm, work)?.into_iter().fold(0.0, rules::worse);
                    (warm, now.off.map(|off| (off + more) * (1.0 + 1e-15)))
                }
                (_, Some((prepared, runner))) => (again(prepared, acts, &given, &now.warm, runner.as_mut(), work)?, None),
                _ => return Err(Refusal::Unusable("a step in time")),
            };
            warm.steps += now.warm.steps;
            now = Moment { seconds: now.seconds + step, warm, off };
            each(&now);
        }
    }
    Ok(now)
}

/// What the part holds more at one moment than at another, in joules.
pub fn stored(problem: &Problem, stores: &[Stores], from: &Answer, to: &Answer) -> Result<f64, Refusal> {
    let nodes = problem.nodes();
    let holds = lumped(problem, &nodes, |i| stores[region(problem, i)])?;
    Ok(nodes.iter().zip(holds).map(|(n, holds)| holds * (at(to, *n) - at(from, *n))).sum())
}
