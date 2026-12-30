//! Which cubes of a part carry the load, and which could go.
//!
//! Each cube gets a share of material from 0 to 1. The part is solved, material moves to where the most work is done, and
//! so on (Bendsøe and Sigmund). A share in between is made to pay less than it costs, so that in the end nearly every cube
//! is full or empty.
//!
//! With it comes a number that no shape of the same weight on the same grid can beat (`specs/analysis/Lighter.lean`).

use rayon::prelude::*;

use crate::{Answer, Grid, Held, Load, Prepared, Problem, Refusal, Runner, Stop, Values, cube, lighter_rules as rules};

/// What an empty cube still carries. With nothing at all, what hangs in the air would have no place to be.
pub(crate) const AIR: f64 = 1e-6;
/// What part of the load a round may leave unanswered. The next one goes on from there.
pub(crate) const ROUGH: f64 = 1e-2;
/// The same for the last one, whose numbers are shown.
const FINE: f64 = 1e-6;

/// What is asked of a lighter part.
#[derive(Debug, Clone)]
pub struct Lighter {
    /// How much of the material may stay, more than 0 and at most 1.
    pub share: f64,
    /// Nothing gets thinner than about twice this, in metres. It has to be more than a cube's side to have an effect.
    pub radius: f64,
    /// The cubes that stay as they are, by their place in the fill, such as those round a screw. Empty for none.
    pub keep: Vec<bool>,
    /// How dear a share in between is, from round to round; the last one goes on to the end. 1 charges nothing: the best
    /// answer to that is easy to find, and gives the number that no shape can beat. 3 is usual at the end.
    pub dear: Vec<f64>,
    /// It ends when no share moves by more than this in a round.
    pub settled: f64,
    pub rounds: u32,
}

impl Lighter {
    /// A quarter of the rounds without a charge, and then in steps to the full one.
    pub fn to(share: f64, radius: f64) -> Self {
        let mut dear = vec![1.0; 15];
        dear.extend((1..10).map(|i| 1.0 + 0.2 * f64::from(i)));
        dear.push(3.0);
        Self { share, radius, keep: vec![], dear, settled: 0.02, rounds: 80 }
    }
}

#[derive(Debug, Clone)]
pub struct Light {
    /// How much of each cube of the fill stays, from 0 to 1.
    pub stays: Vec<f64>,
    /// How far the loads sink times how large they are, all cases together: joules. With all material, and now.
    pub before: f64,
    pub work: f64,
    /// No shape of this weight on this grid can come below this. Worked out in double precision, and not rounded safely.
    pub least: f64,
    pub rounds: u32,
    pub steps: u32,
}

/// Finds where material is best kept. `cases` are the loads that act one at a time, and what counts is the sum of their
/// work; the problem's own loads are passed over. Loads have to be the same whatever goes, so the part's own weight
/// cannot be one of them.
pub fn lighter(problem: &Problem, cases: &[Vec<Load>], ask: &Lighter, runner: &dyn Runner, stop: &Stop) -> Result<Light, Refusal> {
    let many = problem.fill.cubes.len();
    let checks = [
        (ask.share > 0.0 && ask.share <= 1.0, "how much may stay"),
        (ask.radius >= 0.0 && ask.radius.is_finite(), "the thinnest part"),
        (ask.keep.is_empty() || ask.keep.len() == many, "the list of what stays"),
        (!ask.dear.is_empty() && ask.dear.iter().all(|d| (1.0..=9.0).contains(d)), "the charge for a share"),
        (ask.rounds > 0, "the number of rounds"),
        (!cases.is_empty(), "a part without a load"),
        (problem.film.is_empty() && problem.held.iter().all(|h: &Held| h.value == 0.0), "a part that is not simply held"),
    ];
    if let Some((_, what)) = checks.into_iter().find(|(fine, _)| !fine) {
        return Err(Refusal::Unusable(what));
    }
    let mut now = problem.clone();
    let whole: Vec<f64> = problem.fill.full.iter().map(|f| f64::from(*f)).collect();
    let kept = |i: usize| ask.keep.get(i).copied().unwrap_or(false);
    let budget = ask.share * whole.iter().sum::<f64>();
    let fixed: f64 = (0..many).filter(|i| kept(*i)).map(|i| whole[i]).sum();
    if fixed > budget {
        return Err(Refusal::Unusable("how much may stay, which is less than what has to"));
    }
    let free: f64 = whole.iter().sum::<f64>() - fixed;
    let even = if free > 0.0 { (budget - fixed) / free } else { 1.0 };
    let mut stays: Vec<f64> = (0..many).map(|i| if kept(i) { 1.0 } else { even }).collect();

    let matrices = matrices(problem);
    let near = Near::new(&problem.grid, &problem.fill.cubes, ask.radius);
    let mut answers: Vec<Option<Answer>> = vec![None; cases.len()];
    let (mut steps, mut least, mut round) = (0, 0.0f64, 0);
    let mut solve = |stays: &[f64], dear: f64, good: f64, answers: &mut [Option<Answer>]| -> Result<Round, Refusal> {
        let round = work_in_cubes(problem, &mut now, cases, &matrices, answers, good, runner, stop, |i| whole[i] * strength(stays[i], dear))?;
        steps += round.steps;
        Ok(round)
    };
    let before = solve(&vec![1.0; many], 1.0, FINE, &mut answers)?.work;
    let work = loop {
        let dear = ask.dear[(round as usize).min(ask.dear.len() - 1)];
        let Round { each, work, .. } = solve(&stays, dear, ROUGH, &mut answers)?;
        least = least.max(bound(&each, &whole, &ask.keep, budget, work));
        round += 1;
        let is_last = round as usize >= ask.dear.len();
        // What a little more material in a cube would save, evened out among its neighbours so that no pattern of the
        // grid itself and nothing thinner than asked can come up.
        let worth: Vec<f64> = each.par_iter().zip(&stays).map(|(e, s)| dear * s.powf(dear - 1.0) * e).collect();
        let worth = near.even(&worth, &stays, &whole);
        let next = share_out(&stays, &worth, &whole, &ask.keep, budget);
        let moved = next.par_iter().zip(&stays).map(|(a, b)| (a - b).abs()).reduce(|| 0.0, f64::max);
        stays = next;
        if rules::is_over(round, ask.rounds, is_last, moved <= ask.settled) {
            break solve(&stays, dear, FINE, &mut answers)?.work;
        }
    };
    Ok(Light { stays, before, work, least: least.min(work), rounds: round, steps })
}

/// The matrix of a full cube of each material.
pub(crate) fn matrices(problem: &Problem) -> Vec<Vec<f64>> {
    let each = |m: &Values| match m {
        Values::Solid(stiffness) => cube::solid(stiffness),
        Values::Flux(conductivity) => cube::flux(conductivity),
    };
    problem.material.iter().map(each).collect()
}

pub(crate) struct Round {
    /// The work done in each cube, had it all its material.
    pub each: Vec<f64>,
    pub work: f64,
    pub steps: u32,
}

/// Solves for each case with the cubes as full as `full` says, going on from the answers of the round before.
#[allow(clippy::too_many_arguments)]
pub(crate) fn work_in_cubes(
    problem: &Problem,
    now: &mut Problem,
    cases: &[Vec<Load>],
    matrices: &[Vec<f64>],
    answers: &mut [Option<Answer>],
    good: f64,
    runner: &dyn Runner,
    stop: &Stop,
    full: impl Fn(usize) -> f64 + Sync,
) -> Result<Round, Refusal> {
    now.fill.full.par_iter_mut().enumerate().for_each(|(i, f)| *f = full(i) as f32);
    let (prepared, plan) = Prepared::new(now)?;
    let mut ready = runner.ready(plan)?;
    let mut round = Round { each: vec![0.0; problem.fill.cubes.len()], work: 0.0, steps: 0 };
    for (case, answer) in cases.iter().zip(answers) {
        let load = Problem { loads: case.clone(), ..blank(now) }.loads_on(prepared.nodes())?;
        let found = prepared.solve(load.clone(), answer.as_ref(), good, ready.as_mut(), stop)?;
        round.steps += found.steps;
        round.work += found.field.iter().zip(&load).map(|(u, l)| u * l).sum::<f64>();
        energies(problem, matrices, &found, &mut round.each);
        *answer = Some(found);
    }
    Ok(round)
}

fn blank(of: &Problem) -> Problem {
    Problem { grid: of.grid, fill: Default::default(), region: vec![], physics: of.physics, material: vec![], held: vec![], loads: vec![], film: vec![] }
}

fn strength(share: f64, dear: f64) -> f64 {
    AIR + share.powf(dear) * (1.0 - AIR)
}

/// Adds the work done in each cube, had it all its material.
fn energies(problem: &Problem, matrices: &[Vec<f64>], answer: &Answer, each: &mut [f64]) {
    let values = problem.physics.values();
    let size = 8 * values;
    each.par_iter_mut().enumerate().for_each(|(i, e)| {
        let matrix = &matrices[problem.region.get(i).map_or(0, |r| usize::from(*r))];
        let mut u = [0.0; 24];
        for (c, node) in problem.grid.corners(problem.fill.cubes[i]).into_iter().enumerate() {
            if let Some(v) = answer.at(node) {
                u[c * values..][..values].copy_from_slice(v);
            }
        }
        let u = &u[..size];
        *e += problem.grid.side * (0..size).map(|q| u[q] * cube::dot(&matrix[q * size..][..size], u)).sum::<f64>();
    });
}

/// From any answer at all: what no shape with this much material can come below. `each` is the work in each cube if it
/// were full, `work` what the loads do on that answer.
///
/// The formula is `most` and `least` in `specs/analysis/Lighter.lean`. It holds for any price. The best one is the energy
/// of the last cube that the material buys when those with the most energy are bought first.
fn bound(each: &[f64], whole: &[f64], keep: &[bool], budget: f64, work: f64) -> f64 {
    let is_kept = |i: usize| keep.get(i).copied().unwrap_or(false);
    let mut order: Vec<usize> = (0..each.len()).filter(|i| !is_kept(*i)).collect();
    order.par_sort_unstable_by(|a, b| each[*b].total_cmp(&each[*a]));
    let kept = (0..each.len()).filter(|i| is_kept(*i));
    let (has, stores) = kept.fold((0.0, 0.0), |(has, stores), i| (has + whole[i], stores + whole[i] * each[i]));
    let mut left = budget - has;
    let last = order.iter().find(|i| {
        left -= whole[**i];
        left <= 0.0
    });
    let price = last.map_or(0.0, |i| each[*i].max(0.0));
    let gains: f64 = order.iter().map(|i| whole[*i] * (each[*i] - price).max(0.0)).sum();
    let most = stores + price * (budget - has) + gains;
    if most > 0.0 { work * work / most } else { 0.0 }
}

/// More to the cubes where it is worth more than the going price, less to the others. The price is the one at which all of
/// it is just used up.
fn share_out(stays: &[f64], worth: &[f64], whole: &[f64], keep: &[bool], budget: f64) -> Vec<f64> {
    let at = |price: f64| -> Vec<f64> {
        (0..stays.len())
            .into_par_iter()
            .map(|i| rules::next_share(stays[i], stays[i] * (worth[i] / price).sqrt(), keep.get(i).copied().unwrap_or(false)))
            .collect()
    };
    let highest = worth.par_iter().copied().reduce(|| 0.0, f64::max);
    if highest <= 0.0 {
        return stays.to_vec();
    }
    // Between a price at which nobody buys and one at which everybody does.
    let (mut dear, mut cheap) = (highest * 100.0, highest * 1e-15);
    while dear / cheap > 1.0 + 1e-6 {
        let price = (dear * cheap).sqrt();
        let uses: f64 = at(price).iter().zip(whole).map(|(s, w)| s * w).sum();
        if uses > budget { cheap = price } else { dear = price }
    }
    at(dear)
}

/// The cubes round each cube, and how much each of them counts.
struct Near<'a> {
    grid: &'a Grid,
    /// For each cube of the grid, its place in the fill, or `u32::MAX`.
    places: Vec<u32>,
    cubes: &'a [u32],
    around: Vec<([i64; 3], f64)>,
}

impl<'a> Near<'a> {
    fn new(grid: &'a Grid, cubes: &'a [u32], radius: f64) -> Self {
        let mut places = vec![u32::MAX; grid.cells.iter().map(|n| *n as usize).product()];
        for (i, cube) in cubes.iter().enumerate() {
            places[*cube as usize] = i as u32;
        }
        let radius = (radius / grid.side).max(1.0);
        let far = radius.ceil() as i64 - 1;
        let mut around = vec![];
        for k in -far..=far {
            for j in -far..=far {
                for i in -far..=far {
                    let counts = radius - ((i * i + j * j + k * k) as f64).sqrt();
                    if counts > 0.0 {
                        around.push(([i, j, k], counts));
                    }
                }
            }
        }
        Self { grid, places, cubes, around }
    }

    /// Sigmund's way: the mean of what is round a cube, each counted by how much material it has.
    fn even(&self, worth: &[f64], stays: &[f64], whole: &[f64]) -> Vec<f64> {
        let cells = self.grid.cells.map(i64::from);
        (0..self.cubes.len())
            .into_par_iter()
            .map(|n| {
                let at = self.grid.cube_place(self.cubes[n]).map(i64::from);
                let (mut sum, mut all) = (0.0, 0.0);
                for (step, counts) in &self.around {
                    let to: [i64; 3] = std::array::from_fn(|x| at[x] + step[x]);
                    if (0..3).any(|x| to[x] < 0 || to[x] >= cells[x]) {
                        continue;
                    }
                    let place = self.places[(to[0] + cells[0] * (to[1] + cells[1] * to[2])) as usize];
                    if place != u32::MAX {
                        let place = place as usize;
                        sum += counts * whole[place] * stays[place] * worth[place];
                        all += counts * whole[place];
                    }
                }
                sum / (all * stays[n].max(1e-3))
            })
            .collect()
    }
}
