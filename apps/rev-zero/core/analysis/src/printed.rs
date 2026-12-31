//! How a part bends while it is printed, and what stays in it. Each layer is laid down as drawn and shrinks as it cools,
//! and what is under it holds it back.
//!
//! The part is built up on its grid, some layers of cubes at a time: each cube begins at a height of the print, and before
//! that nothing knows of it. What each of them does is solved with what is there
//! by then, and added up. As long as the bed holds, the lowest nodes stay where they are. Once it lets go, whatever it
//! held with is taken away, and what comes on top bends the part freely.

use std::sync::Arc;

use crate::{Answer, Fill, Grid, Held, Load, Physics, Prepared, Problem, Refusal, Runner, Stop, Values, Warmth, inside, printed_rules::{is_laid, next_height}, warmth};

/// How a part is printed. It is laid down along z, from the lowest cube up.
#[derive(Debug, Clone, PartialEq)]
pub struct Printing {
    pub material: Values,
    /// How much a layer would shrink with nothing to hold it, along x, y and z, as a strain above 0: about how much the
    /// plastic grows for each kelvin, times how far it cools from where it turns hard.
    pub shrinks: [f64; 3],
    /// How many layers of cubes are added at a time.
    pub at_once: u32,
    /// How many layers of cubes are there when the part comes off the bed. As many as it has, or more, when it stays on
    /// to the end.
    pub lets_go: u32,
}

/// What came off the printer.
#[derive(Debug, Clone, PartialEq)]
pub struct Printed {
    /// How far each place is from where it was laid down, once off the bed, when the part lies as flat as it can: the
    /// lowest place of its foot is at 0.
    pub moved: Answer,
    /// For each cube of the fill, the stress left in its middle, in pascals (xx, yy, zz, yz, zx, xy).
    pub stress: Vec<[f64; 6]>,
    /// From the lowest to the highest place of its foot, in metres, when it lies as flat as it can.
    pub warp: f64,
}

pub fn printed(grid: Grid, fill: &Fill, how: &Printing, good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Printed, Refusal> {
    if how.at_once == 0 || how.lets_go == 0 || !how.shrinks.iter().all(|s| s.is_finite() && *s >= 0.0 && *s < 0.1) {
        return Err(Refusal::Unusable("how it is printed"));
    }
    let whole = Problem {
        grid,
        fill: fill.clone(),
        region: vec![],
        physics: Physics::Solid,
        material: vec![how.material; 2],
        held: vec![],
        loads: vec![],
        film: vec![],
    };
    whole.check()?;
    let layer = |i: usize| grid.cube_place(fill.cubes[i])[2];
    let many = fill.cubes.len();
    let bottom = (0..many).map(layer).min().ok_or(Refusal::Empty)?;
    let top = (0..many).map(layer).max().ok_or(Refusal::Empty)? + 1;
    let lets_go = bottom.saturating_add(how.lets_go).min(top);
    let nodes = whole.nodes();
    let foot: Vec<u32> = nodes.iter().copied().filter(|n| grid.node_place(*n)[2] == bottom).collect();
    let bed: Vec<Held> = foot.iter().flat_map(|node| (0..3).map(|axis| Held { node: *node, axis, value: 0.0 })).collect();
    let three = three(&grid, &foot)?;

    let mut moved = Answer { field: vec![0.0; nodes.len() * 3], nodes, steps: 0, residual: 0.0 };
    let mut stress = vec![[0.0; 6]; many];
    let begins = begins(&grid, fill, bottom, how.at_once, lets_go, top)?;
    // What the bed holds the part with, until it lets go.
    let mut holds = vec![[0.0; 3]; foot.len()];
    let mut is_on = true;
    let mut height = bottom;
    // One step: these cubes, some of them new, held like this, with these loads.
    let mut step = |height: u32, new: &[usize], held: &[Held], loads: Vec<Load>| -> Result<(Arc<Prepared>, Vec<f64>, Answer), Refusal> {
        let now: Vec<usize> = (0..many).filter(|i| is_laid(begins[*i], height)).collect();
        let mut region = vec![0u8; many];
        new.iter().for_each(|i| region[*i] = 1);
        let mut part = Problem {
            fill: Fill { cubes: now.iter().map(|i| fill.cubes[*i]).collect(), full: now.iter().map(|i| fill.full[*i]).collect() },
            region: now.iter().map(|i| region[*i]).collect(),
            held: held.to_vec(),
            ..whole.clone()
        };
        let [x, y, z] = how.shrinks;
        let cools = Warmth::even(&part, 1.0, vec![[0.0; 6], [-x, -y, -z, 0.0, 0.0, 0.0]]);
        part.loads = loads;
        if !new.is_empty() {
            part.loads.extend(warmth(&part, &cools)?);
        }
        let (prepared, plan) = Prepared::new(&part)?;
        let load = part.loads_on(prepared.nodes())?;
        let answer = prepared.solve(load.clone(), None, good, runner.ready(plan)?.as_mut(), stop)?;
        for (i, more) in now.iter().zip(inside(&part, &answer, Some(&cools))?) {
            (0..6).for_each(|s| stress[*i][s] += more[s]);
        }
        for (n, values) in answer.nodes.iter().zip(answer.field.as_chunks::<3>().0) {
            let at = moved.nodes.binary_search(n).map_err(|_| Refusal::Outside)?;
            (0..3).for_each(|x| moved.field[at * 3 + x] += values[x]);
        }
        moved.steps += answer.steps;
        moved.residual = moved.residual.max(answer.residual);
        Ok((prepared, load, answer))
    };
    while height < top {
        height = next_height(height, how.at_once, lets_go, top);
        let new: Vec<usize> = (0..many).filter(|i| begins[*i] == height).collect();
        if new.is_empty() && !(is_on && height >= lets_go) {
            continue;
        }
        let (prepared, load, answer) = step(height, &new, if is_on { &bed } else { &three }, vec![])?;
        if is_on {
            let acting = prepared.acting(&answer.field);
            for (hold, node) in holds.iter_mut().zip(&foot) {
                let at = prepared.nodes().binary_search(node).map_err(|_| Refusal::Outside)?;
                (0..3).for_each(|x| hold[x] += acting[at * 3 + x] - load[at * 3 + x]);
            }
            if height >= lets_go {
                let away = foot.iter().zip(&holds).flat_map(|(node, hold)| (0..3).map(|x| Load { node: *node, axis: x as u8, amount: -hold[x] }));
                step(height, &[], &three, away.collect())?;
                is_on = false;
            }
        }
    }
    let warp = level(&grid, &foot, &mut moved);
    Ok(Printed { moved, stress, warp })
}

/// The height of the print at which each cube begins. One that starts in the air begins when the part reaches it: until then
/// its own support carries it.
fn begins(grid: &Grid, fill: &Fill, bottom: u32, at_once: u32, lets_go: u32, top: u32) -> Result<Vec<u32>, Refusal> {
    let place = |i: usize| grid.cube_place(fill.cubes[i]);
    let mut begins = vec![None; fill.cubes.len()];
    let mut height = bottom;
    while height < top {
        height = next_height(height, at_once, lets_go, top);
        // From the bed and from what is there, through all that is below this height.
        let mut open: Vec<usize> = (0..begins.len()).filter(|i| begins[*i].is_some() || place(*i)[2] == bottom).collect();
        open.iter().for_each(|i| begins[*i] = begins[*i].or(Some(height)));
        while let Some(i) = open.pop() {
            for way in 0..6 {
                let mut to = place(i);
                to[way / 2] = if way % 2 == 0 { to[way / 2].wrapping_sub(1) } else { to[way / 2] + 1 };
                if to[way / 2] >= grid.cells[way / 2] || to[2] >= height {
                    continue;
                }
                if let Ok(next) = fill.cubes.binary_search(&grid.cube(to))
                    && begins[next].is_none()
                {
                    begins[next] = Some(height);
                    open.push(next);
                }
            }
        }
    }
    let loose = |i: usize| Refusal::Loose(std::array::from_fn(|x| grid.origin[x] + (f64::from(place(i)[x]) + 0.5) * grid.side));
    begins.into_iter().enumerate().map(|(i, begins)| begins.ok_or_else(|| loose(i))).collect()
}

/// Holds three nodes of the foot so that the part can neither move nor turn, and nothing else is kept from happening.
fn three(grid: &Grid, foot: &[u32]) -> Result<Vec<Held>, Refusal> {
    let at = |n: u32| grid.node_place(n).map(i64::from);
    let first = *foot.first().ok_or(Refusal::Empty)?;
    let [x, y, _] = at(first);
    let far = |n: &u32| (at(*n)[0] - x).abs().max((at(*n)[1] - y).abs());
    let second = foot.iter().copied().max_by_key(far).ok_or(Refusal::Empty)?;
    let [dx, dy] = [at(second)[0] - x, at(second)[1] - y];
    let off = |n: &u32| (dx * (at(*n)[1] - y) - dy * (at(*n)[0] - x)).abs();
    let third = foot.iter().copied().max_by_key(off).ok_or(Refusal::Empty)?;
    // The one across the longer way, so that it cannot turn about z.
    let across = if dx.abs() >= dy.abs() { 1 } else { 0 };
    let hold = |node, axis| Held { node, axis, value: 0.0 };
    Ok(vec![hold(first, 0), hold(first, 1), hold(first, 2), hold(second, across), hold(second, 2), hold(third, 2)])
}

/// Lays the part down so that the plane nearest to all of its foot is level and the lowest place of the foot is at 0. Gives
/// how high the highest one is then, which is how far the foot is from flat.
fn level(grid: &Grid, foot: &[u32], moved: &mut Answer) -> f64 {
    let points: Vec<[f64; 3]> = foot
        .iter()
        .filter_map(|n| {
            let [x, y, _] = grid.at(*n);
            Some([x, y, moved.at(*n)?[2]])
        })
        .collect();
    let many = points.len() as f64;
    let mean: [f64; 3] = std::array::from_fn(|x| points.iter().map(|p| p[x]).sum::<f64>() / many);
    let sum = |a: usize, b: usize| points.iter().map(|p| (p[a] - mean[a]) * (p[b] - mean[b])).sum::<f64>();
    let (xx, xy, yy, xz, yz) = (sum(0, 0), sum(0, 1), sum(1, 1), sum(0, 2), sum(1, 2));
    // A foot holds at least one cube's face, so it is never a line.
    let all = xx * yy - xy * xy;
    let (a, b) = ((xz * yy - yz * xy) / all, (yz * xx - xz * xy) / all);
    let left = points.iter().map(|p| p[2] - mean[2] - a * (p[0] - mean[0]) - b * (p[1] - mean[1]));
    let (low, high) = left.fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), v| (l.min(v), h.max(v)));
    let bottom = foot.first().map_or(0.0, |n| grid.at(*n)[2]);
    // A turn this small moves a place sideways by how high it is, as much as it lifts it by how far out it is.
    for (n, [x, y, z]) in moved.nodes.iter().zip(moved.field.as_chunks_mut::<3>().0) {
        let at = grid.at(*n);
        *x += a * (at[2] - bottom);
        *y += b * (at[2] - bottom);
        *z -= mean[2] + a * (at[0] - mean[0]) + b * (at[1] - mean[1]) + low;
    }
    high - low
}
