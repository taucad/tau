//! How many kelvin an answer can be off, whoever worked it out.
//!
//! In a part that conducts alike in all directions, a cube passes heat from each corner to every other one and never the
//! wrong way. So more heat at one place makes no place colder. If a guess `high` takes at least as much heat out at every
//! node as the answer still owes there, then the true temperature lies within `high` of it. `specs/heat/Warm.lean`
//! proves that; the sums here are rounded to the bad side.
//!
//! A material that conducts better one way than another passes some heat the wrong way. Then the bound is worked out for a
//! part of the same shape whose material conducts alike and nowhere better, and `specs/heat/Weaker.lean` proves what it says
//! of the real one.
//!
//! Nothing here decides: whether there is a bound at all, and that it never shrinks, is in [`rules`].

use std::sync::Arc;

use crate::analysis::{Answer, Case, Prepared, Problem, Ready, Refusal, Values};

use crate::study::conducts_at_least;

use super::{Work, rules};

/// More than the sums below can lose, as a share of the largest number in them: a node has 8 cubes with 8 products
/// each, so 100 roundings of 2^-53 are never reached, and the matrix itself is off by a few more.
const ROUNDING: f64 = 1e-13;

/// A part for which bounds can be given.
pub struct Bound {
    prepared: Arc<Prepared>,
    runner: Box<dyn Ready>,
    /// How much warmer each node gets, about, when every node takes in 1 W.
    high: Vec<f64>,
    /// What `high` surely gives off at each node, in W.
    gives: Vec<f64>,
    /// The largest number that a node's sum can have in it, for a temperature of 1.
    size: Vec<f64>,
    /// The part that is asked about, when all of the above is about a weaker one.
    real: Option<Real>,
}

/// A part whose material conducts better one way than another.
struct Real {
    prepared: Arc<Prepared>,
    runner: Box<dyn Ready>,
    /// As in [`Bound`].
    size: Vec<f64>,
}

/// Works out `high` with one solve. `None` when a material does not conduct alike in all directions, or when nothing
/// takes heat away.
/// Loads and `toward` of the problem do not matter here.
pub fn bound(problem: &Problem, work: Work) -> Result<Option<Bound>, Refusal> {
    if !problem.held.is_empty() || !problem.material.iter().all(is_even) {
        return Ok(None);
    }
    let nodes = problem.nodes();
    let pull = problem.films_on(&nodes)?.0;
    // The diagonal is a third of what a cube conducts, and all other entries of a row add up to no more than it.
    let conducts: Vec<f64> = problem.material.iter().map(|m| super::conducts(m, [1.0, 0.0, 0.0])).collect::<Result<_, _>>()?;
    let through = super::lumped(problem, &nodes, |i| conducts[super::region(problem, i)])?;
    let across = 8.0 / problem.grid.side.powi(2);
    let size: Vec<f64> = through.iter().zip(&pull).map(|(t, p)| t * across + p).collect();
    let (prepared, plan) = Prepared::new(problem)?;
    let mut runner = work.runner.ready(plan)?;
    // It need not be good: whatever it gives off is worked out below.
    let high = absorbs(&prepared, runner.as_mut(), vec![1.0; nodes.len()], 1e-3, work)?;
    let gives = surely(&prepared, &high, &size);
    let is_sound = high.iter().zip(&gives).all(|(high, gives)| rules::can_bound(*high, *gives));
    Ok(is_sound.then_some(Bound { prepared, runner, high, gives, size, real: None }))
}

/// The same for a part at rest of any material. Over time it does not hold: there an error may grow for a moment when a
/// material conducts better one way than another. It takes twice the memory for such a part.
pub fn bound_at_rest(problem: &Problem, work: Work) -> Result<Option<Bound>, Refusal> {
    if problem.material.iter().all(is_even) {
        return bound(problem, work);
    }
    let least = |values: &Values| match values {
        Values::Flux(law) => conducts_at_least(law).map(Values::conducting),
        Values::Solid(_) => None,
    };
    let Some(material) = problem.material.iter().map(least).collect::<Option<Vec<_>>>() else { return Ok(None) };
    let Some(weaker) = bound(&Problem { material, ..problem.clone() }, work)? else { return Ok(None) };
    let nodes = problem.nodes();
    let pull = problem.films_on(&nodes)?.0;
    // No entry of a cube's matrix is larger than the largest on its diagonal, which is a third of the sum of the law's own
    // diagonal at most, and a row has 8.
    let through = super::lumped(problem, &nodes, |i| match &problem.material[super::region(problem, i)] {
        Values::Flux(law) => (law[0][0] + law[1][1] + law[2][2]) * 8.0 / 3.0,
        Values::Solid(_) => f64::INFINITY,
    })?;
    let across = 8.0 / problem.grid.side.powi(2);
    let size = through.iter().zip(&pull).map(|(t, p)| t * across + p).collect();
    let (prepared, plan) = Prepared::new(problem)?;
    let runner = work.runner.ready(plan)?;
    Ok(Some(Bound { real: Some(Real { prepared, runner, size }), ..weaker }))
}

impl Bound {
    /// Where the temperature comes to rest when this acts on each node: loads, and films by their pull times `toward`.
    pub fn steady(&mut self, acts: Vec<f64>, from: Option<&Answer>, work: Work) -> Result<Answer, Refusal> {
        let given = vec![0.0; acts.len()];
        let (prepared, runner) = match &mut self.real {
            Some(real) => (&real.prepared, &mut real.runner),
            None => (&self.prepared, &mut self.runner),
        };
        prepared.begin_case(Case { acts, given }, from, work.good, work.stop)?.run(runner.as_mut())
    }

    /// How many kelvin each node of `answer` can be off. `acts` is what it is the answer to, as in [`Bound::steady`].
    ///
    /// What the answer still owes at each node is taken as heat that comes in everywhere, and one rough solve says how
    /// warm that would make the part. Where that guess gives off too little, `high` makes up for it.
    pub fn off(&mut self, acts: &[f64], answer: &Answer, work: Work) -> Result<Vec<f64>, Refusal> {
        if answer.field.len() != self.high.len() || acts.len() != self.high.len() || answer.nodes != self.prepared.nodes() {
            return Err(Refusal::Unusable("an answer to another question"));
        }
        let most = largest(&answer.field);
        let (prepared, size) = self.real.as_ref().map_or((&self.prepared, &self.size), |real| (&real.prepared, &real.size));
        let acting = prepared.acting(&answer.field);
        let owes: Vec<f64> = (0..acting.len())
            .map(|i| (acts[i] - acting[i]).abs() + ROUNDING * (size[i] * most + acts[i].abs()))
            .collect();
        if !owes.iter().all(|o| o.is_finite()) {
            return Ok(vec![f64::INFINITY; owes.len()]);
        }
        let mut guess = absorbs(&self.prepared, self.runner.as_mut(), owes.clone(), 0.05, work)?;
        guess.iter_mut().for_each(|g| *g = g.max(0.0));
        let gives = surely(&self.prepared, &guess, &self.size);
        let mut lacks = 0.0_f64;
        for i in 0..owes.len() {
            lacks = rules::lacks(lacks, (owes[i] - gives[i]) / self.gives[i], self.gives[i]);
        }
        let enough: Vec<f64> = guess.iter().zip(&self.high).map(|(g, h)| (g + lacks * h) * (1.0 + 1e-12)).collect();
        if self.real.is_none() {
            return Ok(enough);
        }
        // `off_weaker` in the proofs. A sum over a million nodes loses less than what is added here.
        let costs = enough.iter().zip(&owes).map(|(enough, owes)| enough * owes).sum::<f64>() * (1.0 + 1e-9);
        let least = self.gives.iter().copied().fold(f64::INFINITY, f64::min);
        Ok(self.high.iter().map(|high| (high / least * costs).sqrt() * (1.0 + 1e-12)).collect())
    }
}

fn absorbs(prepared: &Arc<Prepared>, runner: &mut dyn Ready, acts: Vec<f64>, good: f64, work: Work) -> Result<Vec<f64>, Refusal> {
    let given = vec![0.0; acts.len()];
    Ok(prepared.begin_case(Case { acts, given }, None, good, work.stop)?.run(runner)?.field)
}

/// What these temperatures give off at each node, or a little less.
fn surely(prepared: &Prepared, warm: &[f64], size: &[f64]) -> Vec<f64> {
    let most = largest(warm);
    prepared.acting(warm).iter().zip(size).map(|(g, s)| g - ROUNDING * s * most).collect()
}

fn largest(all: &[f64]) -> f64 {
    all.iter().fold(0.0_f64, |m, v| m.max(v.abs()))
}

fn is_even(values: &Values) -> bool {
    matches!(values, Values::Flux(k) if rules::is_alike(k))
}
