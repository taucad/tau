//! How warm a part gets: at rest, over time, through radiation and while something melts. Seepage is the same sum.
//!
//! The engine ([`crate::analysis`]) solves one linear problem on a grid. Here is what heat needs around it: how a
//! surface is kept at a temperature, how a step in time and a surface that radiates become such a problem, and a bound
//! on how many kelvin an answer can be off ([`bound`]).
//!
//! Nothing here decides: these are sums, and `examples/heat.rs` compares them with known answers. What is chosen on the way
//! is in [`rules`].
//!
//! SI units throughout: metres, watts, seconds. Temperatures may count from anywhere, except where something radiates.

mod bound;
mod hold;
mod melt;
mod radiate;
pub(crate) mod rules;
mod time;

pub use bound::{Bound, bound, bound_at_rest};
pub use hold::{films, kept, made, seeps, warmed};
pub use melt::{Keeps, Melting, Melts, melt};
pub use radiate::{Radiating, Radiation, radiate};
pub use time::{Moment, Stores, follow, step_sizes, stored};

use std::sync::Arc;

use crate::analysis::{Answer, Case, Prepared, Problem, Ready, Refusal, Runner, Stop, Values};

/// Who does the sums, how good they have to be, and who may stop them.
#[derive(Clone, Copy)]
pub struct Work<'a> {
    pub runner: &'a dyn Runner,
    pub stop: &'a Stop,
    /// The part of the load that may stay unanswered.
    pub good: f64,
}

/// Where the temperature comes to rest.
pub fn steady(problem: &Problem, from: Option<&Answer>, work: Work) -> Result<Answer, Refusal> {
    crate::analysis::solve(problem, from, work.good, work.runner, work.stop)
}

/// What the films of a problem take away at these temperatures, in watts, all together.
pub fn taken(problem: &Problem, answer: &Answer) -> f64 {
    problem.film.iter().map(|f| f.pull * (at(answer, f.node) - f.toward)).sum()
}

/// What goes in, less what the films take away and what the part stores, as a share of all that moves. A sound answer
/// has almost nothing here, whoever worked it out.
pub fn imbalance(problem: &Problem, answer: &Answer) -> f64 {
    let (mut sum, mut moved) = (0.0, 0.0);
    let flows = problem.loads.iter().map(|l| l.amount).chain(problem.film.iter().map(|f| f.pull * (f.toward - at(answer, f.node))));
    for watts in flows {
        sum += watts;
        moved += watts.abs() / 2.0;
    }
    if moved > 0.0 { (sum / moved).abs() } else { 0.0 }
}

pub(crate) fn at(answer: &Answer, node: u32) -> f64 {
    answer.at(node).and_then(|v| v.first()).copied().unwrap_or(0.0)
}

/// How well a material conducts towards a direction of length 1.
pub(crate) fn conducts(values: &Values, along: [f64; 3]) -> Result<f64, Refusal> {
    let Values::Flux(table) = values else { return Err(Refusal::Unusable("a material")) };
    Ok((0..3).map(|i| (0..3).map(|j| along[i] * table[i][j] * along[j]).sum::<f64>()).sum())
}

/// What each node of the problem would hold if `each` were spread through the material: a cube shares evenly.
pub(crate) fn lumped(problem: &Problem, nodes: &[u32], each: impl Fn(usize) -> f64) -> Result<Vec<f64>, Refusal> {
    let mut all = vec![0.0; nodes.len()];
    let volume = problem.grid.side.powi(3);
    for (i, (cube, full)) in problem.fill.cubes.iter().zip(&problem.fill.full).enumerate() {
        let part = each(i) * f64::from(*full) * volume / 8.0;
        for node in problem.grid.corners(*cube) {
            all[nodes.binary_search(&node).map_err(|_| Refusal::Outside)?] += part;
        }
    }
    Ok(all)
}

/// Which material a cube of the fill is made of.
pub(crate) fn region(problem: &Problem, i: usize) -> usize {
    problem.region.get(i).map_or(0, |r| usize::from(*r))
}

/// Solves with what acts already added up, on a problem that was prepared.
pub(crate) fn again(prepared: &Arc<Prepared>, acts: Vec<f64>, given: &[f64], from: &Answer, runner: &mut dyn Ready, work: Work) -> Result<Answer, Refusal> {
    prepared.begin_case(Case { acts, given: given.to_vec() }, Some(from), work.good, work.stop)?.run(runner)
}

/// The value of each held node, and 0 for the others.
pub(crate) fn given(problem: &Problem, nodes: &[u32]) -> Result<Vec<f64>, Refusal> {
    Ok(problem.held_on(nodes)?.iter().map(|h| h.unwrap_or(0.0)).collect())
}
