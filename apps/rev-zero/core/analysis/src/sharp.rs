//! A better answer near the surface. In a [`Problem`] a cube that the surface cuts counts by how full it is, so that all
//! cubes share one matrix. That is good for how far a part bends, but the stress beside such cubes is off by a tenth here
//! and there, however fine the grid is. Here each cut cube has a matrix of its own, worked out over just what is solid
//! in it. The runner still knows only the shared one, and that is enough to lead the search.

use rayon::prelude::*;

use crate::{Answer, Grid, Physics, Prepared, Problem, Refusal, Runner, Stop, Values, cube, grid, part::Part, rules};

/// How often a search may go round.
const LONGEST: usize = 100;
/// How far a runner brings a remainder down each time.
const BRING: f64 = 0.5;
/// The share of the common matrix that a cut cube keeps, so that a sliver is not without any hold.
const KEEP: f64 = 1e-2;
/// Where a cube is read, three places along each edge from -1 to 1. With a weight for each, anything that is summed here
/// comes out right for whatever part of the cube is solid.
const PLACES: usize = 27;
/// The powers up to the second along each axis, of what is solid.
type Powers = [f64; PLACES];

fn power(i: usize) -> [usize; 3] {
    [i % 3, i / 3 % 3, i / 9]
}

fn place(i: usize) -> [f64; 3] {
    let g = 0.6f64.sqrt();
    power(i).map(|s| [-g, 0.0, g][s])
}

/// How much corner `c` has a say in what is at a place from -1 to 1.
fn share(p: [f64; 3], c: usize) -> f64 {
    let step = rules::corner(c);
    (0..3).map(|x| 0.5 * (1.0 + if step[x] == 1 { p[x] } else { -p[x] })).product()
}

/// For each cube that the surface cuts, by its number: the means of the powers of x, y and z from -1 to 1 over what is
/// solid, times how full it is. Worked out as [`crate::fill`] is, from the surface alone.
fn powers(part: &Part, grid: &Grid) -> Result<Vec<(u32, Powers)>, Refusal> {
    // Five places along each of two edges of a triangle are exact for all that is asked of it.
    let line: [(f64, f64); 5] = {
        let (a, b) = ((5.0 - 2.0 * (10.0f64 / 7.0).sqrt()).sqrt() / 3.0, (5.0 + 2.0 * (10.0f64 / 7.0).sqrt()).sqrt() / 3.0);
        let (u, v) = ((322.0 + 13.0 * 70.0f64.sqrt()) / 1800.0, (322.0 - 13.0 * 70.0f64.sqrt()) / 1800.0);
        [(0.0, 128.0 / 450.0), (-a, u), (a, u), (-b, v), (b, v)].map(|(x, w)| (0.5 * (1.0 + x), w))
    };
    /// What a piece does to its own cube, and to each one before it along x.
    type Mark = (u32, Powers, [f64; 9]);
    let marks: Vec<Vec<Mark>> = (0..part.mesh.triangles.len())
        .into_par_iter()
        .map(|t| {
            let mut marks = vec![];
            grid::cut(&part.mesh, t, grid, &mut |at, piece| {
                let (mut own, mut before) = ([0.0; PLACES], [0.0; 9]);
                for [a, b, c] in piece.triangles() {
                    let facing = grid::facing([a, b, c])[0];
                    if facing == 0.0 {
                        continue;
                    }
                    for (s, u) in line {
                        for (t, v) in line {
                            let p: [f64; 3] = std::array::from_fn(|x| a[x] + s * (b[x] - a[x]) + s * t * (c[x] - b[x]) - f64::from(at[x]));
                            let weight = facing * 2.0 * s * u * v;
                            let [x, y, z] = p.map(|v| 2.0 * v - 1.0);
                            let along = [(x + 1.0) / 2.0, (x * x - 1.0) / 4.0, (x * x * x + 1.0) / 6.0];
                            for (i, o) in own.iter_mut().enumerate() {
                                let [i, j, k] = power(i);
                                *o += weight * along[i] * y.powi(j as i32) * z.powi(k as i32);
                            }
                            for (i, o) in before.iter_mut().enumerate() {
                                *o += weight * y.powi((i % 3) as i32) * z.powi((i / 3) as i32);
                            }
                        }
                    }
                }
                marks.push((grid.cube(at), own, before));
            })?;
            Ok(marks)
        })
        .collect::<Result<_, Refusal>>()?;
    let mut marks: Vec<Mark> = marks.concat();
    marks.par_sort_unstable_by_key(|m| m.0);
    let total: f64 = marks.iter().map(|(cube, own, before)| own[0] + before[0] * f64::from(grid.cube_place(*cube)[0])).sum();
    let turn = if total < 0.0 { -1.0 } else { 1.0 };
    let along = grid.cells[0];
    let rows: Vec<Vec<(u32, Powers)>> = marks
        .par_chunk_by(|a, b| a.0 / along == b.0 / along)
        .map(|row| {
            let (mut found, mut beyond) = (vec![], [0.0; 9]);
            for cube in row.chunk_by(|a, b| a.0 == b.0).rev() {
                let mut all: Powers = std::array::from_fn(|i| {
                    let [i, j, k] = power(i);
                    beyond[j + 3 * k] * [1.0, 0.0, 1.0 / 3.0][i]
                });
                for (_, own, before) in cube {
                    all.iter_mut().zip(own).for_each(|(a, o)| *a += turn * o);
                    beyond.iter_mut().zip(before).for_each(|(b, o)| *b += turn * o);
                }
                found.push((cube[0].0, all));
            }
            found.reverse();
            found
        })
        .collect();
    Ok(rows.concat())
}

/// The weight of each place, so that sums over them give these powers.
fn weights(powers: &Powers) -> Powers {
    // Along one axis: what each place has of 1, x and x².
    let g = 0.6f64.sqrt();
    let take = [[0.0, -0.5 / g, 0.5 / 0.6], [1.0, 0.0, -1.0 / 0.6], [0.0, 0.5 / g, 0.5 / 0.6]];
    std::array::from_fn(|q| {
        let q = power(q);
        powers
            .iter()
            .enumerate()
            .map(|(i, m)| {
                let i = power(i);
                m * take[q[0]][i[0]] * take[q[1]][i[1]] * take[q[2]][i[2]]
            })
            .sum()
    })
}

/// A cube that the surface cuts.
struct Cut {
    /// Its place in the fill.
    index: usize,
    /// Its own matrix less what the common one makes of it, for a side of 1.
    more: Vec<f64>,
    /// The same for what warmth at each corner pushes with, 24 by 8. Empty for a part that is not warm.
    warm: Vec<f64>,
    weights: Powers,
}

/// Goes on from an answer until no more than `good` of the load is left unanswered by the exact cubes. `problem` is the
/// part on its grid, with the loads and what is held.
pub fn sharpen(part: &Part, problem: &Problem, answer: &Answer, good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Answer, Refusal> {
    let (prepared, plan) = Prepared::new(problem)?;
    if answer.nodes != prepared.nodes() || problem.physics != Physics::Solid {
        return Err(Refusal::Unusable("an answer to another question"));
    }
    let Values::Solid(stiffness) = part.material else { return Err(Refusal::Unusable("a material")) };
    let grid = &problem.grid;
    let common = cube::solid(&stiffness);
    let strains: Vec<_> = (0..PLACES).map(|i| cube::strains(place(i))).collect();
    let warmth = part.warmth(problem);
    let common_warm = part.warm.as_ref().map(|warm| (cube::times(&stiffness, &warm.growth), cube::warmth(&stiffness, &warm.growth)));
    let shares: Vec<[f64; 8]> = (0..PLACES).map(|i| std::array::from_fn(|c| share(place(i), c))).collect();
    let cuts: Vec<Cut> = powers(part, grid)?
        .par_iter()
        .filter_map(|(cube, powers)| {
            let index = problem.fill.cubes.binary_search(cube).ok()?;
            let full = f64::from(problem.fill.full[index]);
            // Where surfaces overlap, nobody can say what is solid from the surface alone.
            if full > 1.0 - 1e-6 || (powers[0] - full).abs() > 1e-3 {
                return None;
            }
            let weights = weights(powers);
            let more = |own: &[f64], common: &[f64]| own.iter().zip(common).map(|(o, c)| (1.0 - KEEP) * (o - full * c)).collect();
            let (own, warm) = match &common_warm {
                None => (cube::solid_in_part::<0, { cube::ALL }>(&stiffness, &strains, &weights, powers, None)?.0, vec![]),
                Some((push, common)) => {
                    let (own, warm) = cube::solid_in_part::<8, { cube::ALL + 8 }>(&stiffness, &strains, &weights, powers, Some((push, &shares)))?;
                    (own, more(&warm, common))
                }
            };
            Some(Cut { index, more: more(&own, &common), warm, weights })
        })
        .collect();
    let at = |node: u32| prepared.nodes().binary_search(&node).map_err(|_| Refusal::Outside);
    let corners = cuts
        .iter()
        .map(|cut| {
            let mut places = [0; 8];
            for (place, node) in places.iter_mut().zip(grid.corners(problem.fill.cubes[cut.index])) {
                *place = at(node)? * 3;
            }
            Ok(places)
        })
        .collect::<Result<Vec<[usize; 8]>, Refusal>>()?;

    let mut load = problem.loads_on(prepared.nodes())?;
    if part.has_body() {
        for (cut, corners) in cuts.iter().zip(&corners) {
            let low = grid.cube_place(problem.fill.cubes[cut.index]);
            let full = f64::from(problem.fill.full[cut.index]);
            let place_of = |p: [f64; 3]| std::array::from_fn(|x| grid.origin[x] + grid.side * (f64::from(low[x]) + 0.5 + 0.5 * p[x]));
            let body = part.body_near(place_of([0.0; 3]), grid.side);
            let mean = body.at(place_of([0.0; 3]));
            for (c, corner) in corners.iter().enumerate() {
                let mut force = mean.map(|v| -v * full / 8.0);
                for (i, weight) in cut.weights.iter().enumerate() {
                    let there = body.at(place_of(place(i)));
                    force.iter_mut().zip(there).for_each(|(f, t)| *f += weight * shares[i][c] * t);
                }
                for (x, f) in force.into_iter().enumerate() {
                    load[corner + x] += f * grid.side.powi(3);
                }
            }
        }
    }

    if let Some(warmth) = &warmth {
        for (cut, corners) in cuts.iter().zip(&corners) {
            let warm = warmth.corners(problem, problem.fill.cubes[cut.index])?;
            for (i, push) in cut.warm.chunks_exact(8).enumerate() {
                load[corners[i / 3] + i % 3] += grid.side.powi(2) * cube::dot(push, &warm);
            }
        }
    }

    let held = prepared.held();
    let acting = |field: &[f64]| -> Vec<f64> {
        let mut out = prepared.acting(field);
        let more: Vec<[f64; 24]> = cuts
            .par_iter()
            .zip(&corners)
            .map(|(cut, corners)| {
                let moved: [f64; 24] = std::array::from_fn(|i| field[corners[i / 3] + i % 3] * grid.side);
                std::array::from_fn(|i| cube::dot(&cut.more[i * 24..][..24], &moved))
            })
            .collect();
        for (more, corners) in more.iter().zip(&corners) {
            more.iter().enumerate().for_each(|(i, m)| out[corners[i / 3] + i % 3] += m);
        }
        out
    };
    let missing = |field: &[f64], load: &[f64]| -> Vec<f64> {
        let mut out = acting(field);
        out.iter_mut().zip(load).zip(held).for_each(|((o, l), held)| *o = if *held { 0.0 } else { l - *o });
        out
    };
    let sum = |a: &[f64], b: &[f64]| a.par_iter().zip(b).map(|(x, y)| x * y).sum::<f64>();

    let mut field = answer.field.clone();
    let given: Vec<f64> = field.iter().zip(held).map(|(f, h)| if *h { *f } else { 0.0 }).collect();
    let first = missing(&given, &load);
    let goal = good * sum(&first, &first).sqrt();
    let mut rest = missing(&field, &load);
    let mut ready = runner.ready(plan)?;
    let mut found = vec![0.0f32; field.len()];
    let mut steps = answer.steps;
    // Conjugate gradients, each step led by the runner's idea of where to go.
    let mut way: Vec<f64> = vec![];
    let (mut pushed, mut stiff): (Vec<f64>, f64) = (vec![], 1.0);
    for round in 0..LONGEST {
        let left = sum(&rest, &rest).sqrt();
        if left <= goal {
            let residual = if goal > 0.0 { left / goal * good } else { 0.0 };
            return Ok(Answer { nodes: answer.nodes.clone(), field, steps, residual });
        }
        if stop.is_set() {
            return Err(Refusal::Stopped);
        }
        let most = rest.par_iter().map(|v| v.abs()).reduce(|| 0.0, f64::max);
        let right: Vec<f32> = rest.par_iter().map(|v| (v / most) as f32).collect();
        steps += ready.correct(&right, BRING, round == 0, stop, &mut found)?;
        let mut next: Vec<f64> = found.iter().zip(held).map(|(f, h)| if *h { 0.0 } else { f64::from(*f) }).collect();
        if !way.is_empty() {
            let back = sum(&next, &pushed) / stiff;
            next.iter_mut().zip(&way).for_each(|(n, w)| *n -= back * w);
        }
        way = next;
        pushed = acting(&way);
        pushed.iter_mut().zip(held).filter(|(_, h)| **h).for_each(|(p, _)| *p = 0.0);
        stiff = sum(&way, &pushed);
        if stiff.is_nan() || stiff <= 0.0 {
            return Err(Refusal::NotSettled(left / goal * good));
        }
        let far = sum(&way, &rest) / stiff;
        field.iter_mut().zip(&way).for_each(|(f, w)| *f += far * w);
        rest.iter_mut().zip(&pushed).for_each(|(r, p)| *r -= far * p);
    }
    Err(Refusal::NotSettled(sum(&rest, &rest).sqrt() / goal * good))
}
