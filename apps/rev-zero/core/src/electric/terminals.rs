//! Places at a voltage of their own, and what passes between them. Conductors in a field and contacts on a solid are alike:
//! each is solved once, at 1 V with the others at 0. Any mix of volts and of charges or amperes is then an addition.

use std::sync::Arc;

use rev_zero_analysis::{Answer, Case, Held, Plan, Prepared, Problem, Refusal, Runner, Stop};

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
    pub steps: u32,
}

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
        Ok(Self { problem, alone, between, steps })
    }

    /// How far `between` is from its mirror image, as a share. It is one in truth (`specs/electric/Terminals.lean`), so this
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
