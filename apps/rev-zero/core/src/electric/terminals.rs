//! Places at a voltage of their own, and what passes between them. Conductors in a field and contacts on a solid are alike:
//! each is solved once, at 1 V with the others at 0. Any mix of volts and of charges or amperes is then an addition.

use std::sync::Arc;

use rev_zero_analysis::{Answer, Case, Film, Held, Plan, Prepared, Problem, Ready, Refusal, Runner, Stop};

use crate::heat::{Work, bound};

/// What is known of a terminal.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Given {
    Volts(f64),
    /// What goes in: coulombs for a conductor in a field, amperes for a contact.
    Into(f64),
}

pub struct Terminals {
    pub problem: Problem,
    /// The answer with each one at 1 V.
    pub alone: Vec<Answer>,
    /// `between[i][j]` is what goes into `i` when only `j` is at 1 V: farads, or siemens.
    pub between: Vec<Vec<f64>>,
    /// How far each of those can be off on this grid, proved (`specs/heat/Warm.lean`). `None` when no bound is known.
    pub off: Option<Vec<Vec<f64>>>,
    pub steps: u32,
}

/// No solve is asked for less than this share of its load.
const LEAST: f64 = 1e-11;

impl Terminals {
    /// `held` has the nodes of each terminal. The problem's own list of held values stays empty.
    pub fn new(mut problem: Problem, held: &[Vec<u32>], good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Self, Refusal> {
        problem.held = held.iter().flatten().map(|node| Held { node: *node, axis: 0, value: 0.0 }).collect();
        problem.held.sort_unstable_by_key(|h| h.node);
        if held.iter().any(Vec::is_empty) {
            return Err(Refusal::Unusable("a place too small for the grid"));
        }
        if problem.held.windows(2).any(|w| w[0].node == w[1].node) {
            return Err(Refusal::Unusable("two places closer together than a cube"));
        }
        let (prepared, plan): (Arc<Prepared>, Plan) = Prepared::new(&problem)?;
        let mut ready = runner.ready(plan)?;
        let find = |node: &u32| prepared.nodes().binary_search(node).map_err(|_| Refusal::Outside);
        let places = held.iter().map(|nodes| nodes.iter().map(find).collect::<Result<Vec<_>, _>>()).collect::<Result<Vec<_>, _>>()?;
        let many = prepared.nodes().len();
        let (mut alone, mut between, mut steps) = (vec![], vec![vec![0.0; held.len()]; held.len()], 0);
        for (j, place) in places.iter().enumerate() {
            let mut given = vec![0.0; many];
            place.iter().for_each(|i| given[*i] = 1.0);
            let answer = prepared.begin_case(Case { acts: vec![0.0; many], given }, None, good, stop)?.run(ready.as_mut())?;
            let acting = prepared.acting(&answer.field);
            for (i, place) in places.iter().enumerate() {
                between[i][j] = place.iter().map(|n| acting[*n]).sum();
            }
            steps += answer.steps;
            alone.push(answer);
        }
        Ok(Self { problem, alone, between, off: None, steps })
    }

    /// The same for places that are joined to their voltage by films, as [`crate::heat::kept`] gives them. Their `toward`
    /// does not matter. Each solve goes on until what is not yet right in `between` is at most a share `good` of it.
    pub fn through(mut problem: Problem, films: &[Vec<Film>], good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Self, Refusal> {
        if films.iter().any(Vec::is_empty) {
            return Err(Refusal::Unusable("a place too small for the grid"));
        }
        problem.film.extend(films.iter().flatten().map(|film| Film { toward: 0.0, ..*film }));
        let nodes = problem.nodes();
        let place = |film: &Film| Ok((nodes.binary_search(&film.node).map_err(|_| Refusal::Outside)?, film.pull));
        let places = films.iter().map(|films| films.iter().map(place).collect::<Result<Vec<_>, _>>()).collect::<Result<Vec<_>, Refusal>>()?;
        let work = |good| Work { runner, stop, good };
        let mut limits = bound(&problem, work(1e-3))?;
        let (prepared, mut ready): (Arc<Prepared>, Option<Box<dyn Ready>>) = {
            let (prepared, plan) = Prepared::new(&problem)?;
            let ready = if limits.is_none() { Some(runner.ready(plan)?) } else { None };
            (prepared, ready)
        };
        let many = films.len();
        let (mut alone, mut steps) = (vec![], 0);
        let (mut between, mut off) = (vec![vec![0.0; many]; many], vec![vec![0.0; many]; many]);
        for j in 0..many {
            let mut acts = vec![0.0; nodes.len()];
            places[j].iter().for_each(|(i, pull)| acts[*i] += pull);
            let (mut ask, mut from) = (good.min(1e-5), None);
            let answer = loop {
                let answer = match (&mut limits, &mut ready) {
                    (Some(limits), _) => limits.steady(acts.clone(), from.as_ref(), work(ask))?,
                    (None, Some(ready)) => {
                        let case = Case { acts: acts.clone(), given: vec![0.0; nodes.len()] };
                        prepared.begin_case(case, from.as_ref(), ask, stop)?.run(ready.as_mut())?
                    }
                    (None, None) => return Err(Refusal::Unusable("a runner")),
                };
                steps += answer.steps;
                for (i, place) in places.iter().enumerate() {
                    let volts = if i == j { 1.0 } else { 0.0 };
                    between[i][j] = place.iter().map(|(n, pull)| pull * (volts - answer.field[*n])).sum();
                }
                let Some(limits) = &mut limits else { break answer };
                let far = limits.off(&acts, &answer, work(1e-2))?;
                for (i, place) in places.iter().enumerate() {
                    // The last bit is for the sums here.
                    off[i][j] = place.iter().map(|(n, pull)| pull * (far[*n] + 1e-13)).sum();
                }
                let worst = (0..many).map(|i| off[i][j]).fold(0.0, f64::max) / between[j][j].abs();
                if worst <= good || ask <= LEAST {
                    break answer;
                }
                ask = (ask * (0.3 * good / worst).clamp(1e-3, 0.3)).max(LEAST);
                from = Some(answer);
            };
            alone.push(answer);
        }
        Ok(Self { problem, alone, between, off: limits.is_some().then_some(off), steps })
    }

    /// How far `between` is from its mirror image, as a share. It is one in truth (`specs/electric/Electric.lean`), so this
    /// is an error that shows.
    pub fn askew(&self) -> f64 {
        let b = &self.between;
        let most = (0..b.len()).map(|i| b[i][i].abs()).fold(0.0, f64::max);
        let pairs = (0..b.len()).flat_map(|i| (0..i).map(move |j| (i, j)));
        pairs.map(|(i, j)| (b[i][j] - b[j][i]).abs() / most).fold(0.0, f64::max)
    }

    /// The volts of every terminal when some are at a voltage and into the others goes a given amount.
    pub fn volts(&self, given: &[Given]) -> Result<Vec<f64>, Refusal> {
        let n = self.between.len();
        if given.len() != n {
            return Err(Refusal::Unusable("the number of places at a voltage"));
        }
        let mut rows: Vec<Vec<f64>> = given
            .iter()
            .enumerate()
            .map(|(i, g)| match g {
                Given::Volts(v) => (0..n).map(|j| if i == j { 1.0 } else { 0.0 }).chain([*v]).collect(),
                Given::Into(q) => self.between[i].iter().copied().chain([*q]).map(|v| v / self.between[i][i]).collect(),
            })
            .collect();
        eliminate(&mut rows).ok_or(Refusal::Unusable("a circuit that nothing holds at a voltage"))
    }

    /// The whole field for these volts.
    pub fn mix(&self, volts: &[f64]) -> Answer {
        let mut all = self.alone[0].clone();
        all.field.iter_mut().enumerate().for_each(|(i, v)| *v = self.alone.iter().zip(volts).map(|(a, t)| a.field[i] * t).sum());
        all.steps = self.steps;
        all.residual = self.alone.iter().map(|a| a.residual).fold(0.0, f64::max);
        all
    }

    /// How far [`Terminals::into`] can be off for each one.
    pub fn into_off(&self, volts: &[f64]) -> Option<Vec<f64>> {
        Some(self.off.as_ref()?.iter().map(|row| row.iter().zip(volts).map(|(o, v)| o * v.abs()).sum()).collect())
    }

    /// What goes into each one.
    pub fn into(&self, volts: &[f64]) -> Vec<f64> {
        self.between.iter().map(|row| row.iter().zip(volts).map(|(b, v)| b * v).sum()).collect()
    }
}

/// Solves rows of a small system whose last column is what they should come to. `None` when it has no single answer.
pub(crate) fn eliminate(rows: &mut [Vec<f64>]) -> Option<Vec<f64>> {
    let n = rows.len();
    // A row in farads and one in volts count alike.
    for row in rows.iter_mut() {
        let largest = row[..n].iter().fold(0.0, |m: f64, v| m.max(v.abs()));
        row.iter_mut().for_each(|v| *v /= largest);
    }
    for k in 0..n {
        let pivot = (k..n).max_by(|a, b| rows[*a][k].abs().total_cmp(&rows[*b][k].abs()))?;
        rows.swap(k, pivot);
        if rows[k][k].is_nan() || rows[k][k].abs() <= 1e-15 {
            return None;
        }
        let (top, below) = rows.split_at_mut(k + 1);
        for row in below {
            let f = row[k] / top[k][k];
            if f != 0.0 {
                for (v, t) in row[k..].iter_mut().zip(&top[k][k..]) {
                    *v -= f * t;
                }
            }
        }
    }
    let mut x = vec![0.0; n];
    for k in (0..n).rev() {
        x[k] = (rows[k][n] - (k + 1..n).map(|j| rows[k][j] * x[j]).sum::<f64>()) / rows[k][k];
    }
    x.iter().all(|v| v.is_finite()).then_some(x)
}
