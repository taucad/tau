//! From a cloud of shares to a model that somebody can change: round bars between points, which grow into each other.
//!
//! The bars are laid where [`crate::lighter`] left material. Then the engine sizes them and moves their ends: a bar whose
//! surface does more work than others for its weight gets thicker, and one that does little is taken out.

use rayon::prelude::*;

use crate::{Answer, Lighter, Load, Problem, Refusal, Runner, Stop, cube, lighter::{self, AIR}, lighter_rules as rules};

/// A bar between two points, by their numbers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bar {
    pub ends: [u32; 2],
    /// In metres.
    pub radius: f64,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Bars {
    /// In metres.
    pub points: Vec<[f64; 3]>,
    pub bars: Vec<Bar>,
    /// Blocks that stay whole: the middle of each, and half its size.
    pub blocks: Vec<[[f64; 3]; 2]>,
    /// How softly bars grow into each other, in metres.
    pub blend: f64,
}

/// How thick bars may be, and how they are laid.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Laid {
    /// About so far apart are the points where bars meet, in metres.
    pub apart: f64,
    /// No bar is thinner than this radius.
    pub thinnest: f64,
    pub blend: f64,
    pub rounds: u32,
}

/// The nearest place on a line from `a` to `b`, from 0 to 1, and the way from it to `p`.
fn nearest(p: [f64; 3], a: [f64; 3], b: [f64; 3]) -> (f64, [f64; 3]) {
    let along: [f64; 3] = std::array::from_fn(|x| b[x] - a[x]);
    let from: [f64; 3] = std::array::from_fn(|x| p[x] - a[x]);
    let t = (cube::dot(&from, &along) / cube::dot(&along, &along).max(1e-300)).clamp(0.0, 1.0);
    (t, std::array::from_fn(|x| from[x] - t * along[x]))
}

fn long(v: [f64; 3]) -> f64 {
    cube::dot(&v, &v).sqrt()
}

impl Bars {
    /// How far a point is from the surface, less than 0 inside. The formula of the model, see `core/src/shaping.rs`.
    pub fn far(&self, p: [f64; 3]) -> f64 {
        self.reach(p, &mut |_, _, _, _| {})
    }

    /// The same, and hands on for each bar its share in it, the place along it and the way from it.
    fn reach(&self, p: [f64; 3], each: &mut dyn FnMut(usize, f64, f64, [f64; 3])) -> f64 {
        let of = |bar: &Bar| nearest(p, self.points[bar.ends[0] as usize], self.points[bar.ends[1] as usize]);
        let counts = |bar: &Bar, way: [f64; 3]| ((bar.radius - long(way)) / self.blend).exp();
        let all: f64 = self.bars.iter().map(|bar| counts(bar, of(bar).1)).sum::<f64>().max(1e-300);
        let bars = -self.blend * all.ln();
        let block = |[middle, half]: &[[f64; 3]; 2]| (0..3).map(|x| (p[x] - middle[x]).abs() - half[x]).fold(f64::NEG_INFINITY, f64::max);
        let blocks = self.blocks.iter().map(block).fold(f64::INFINITY, f64::min);
        if bars < blocks {
            for (i, bar) in self.bars.iter().enumerate() {
                let (t, way) = of(bar);
                let share = counts(bar, way) / all;
                if share > 1e-6 {
                    each(i, share, t, way);
                }
            }
        }
        bars.min(blocks)
    }
}

/// How much of a cube is inside, from how far its middle is, and whether the surface goes through it.
fn covered(far: f64, side: f64) -> (f64, bool) {
    let full = 0.5 - far / side;
    (full.clamp(0.0, 1.0), full > 0.0 && full < 1.0)
}

/// Lays bars where the material was left and sizes them. `stays` is from [`crate::lighter`] for the same question.
pub fn bars(problem: &Problem, cases: &[Vec<Load>], ask: &Lighter, stays: &[f64], how: &Laid, runner: &dyn Runner, stop: &Stop) -> Result<Bars, Refusal> {
    if stays.len() != problem.fill.cubes.len() || !(how.apart > 0.0 && how.thinnest > 0.0 && how.blend > 0.0) {
        return Err(Refusal::Unusable("how bars are laid"));
    }
    let side = problem.grid.side;
    let whole: Vec<f64> = problem.fill.full.iter().map(|f| f64::from(*f)).collect();
    let budget = ask.share * whole.iter().sum::<f64>();
    let middles: Vec<[f64; 3]> = problem.fill.cubes.iter().map(|c| middle(problem, *c)).collect();
    let bound = |pick: fn(f64, f64) -> f64, from: f64, out: f64| {
        middles.iter().fold([from; 3], |b, m| std::array::from_fn(|x| pick(b[x], m[x]))).map(|v| v + out)
    };
    let (low, high) = (bound(f64::min, f64::INFINITY, how.thinnest - side / 2.0), bound(f64::max, f64::NEG_INFINITY, side / 2.0 - how.thinnest));
    let (mut now, fixed, mirrors) = lay(problem, ask, stays, how, &middles);
    if now.bars.is_empty() {
        return Err(Refusal::Empty);
    }
    let matrices = lighter::matrices(problem);
    let mut solid = problem.clone();
    let mut answers: Vec<Option<Answer>> = vec![None; cases.len()];
    // Thick enough, all alike, to begin with the right weight.
    let weight = |bars: &Bars| middles.par_iter().zip(&whole).map(|(p, w)| w * covered(bars.far(*p), side).0).sum::<f64>();
    let (mut thin, mut thick) = (0.0, how.apart);
    for _ in 0..12 {
        let radius = (thin + thick) / 2.0;
        now.bars.iter_mut().for_each(|b| b.radius = radius);
        if weight(&now) > budget { thick = radius } else { thin = radius }
    }
    for round in 0..how.rounds {
        let lighter::Round { each, .. } = lighter::work_in_cubes(problem, &mut solid, cases, &matrices, &mut answers, lighter::ROUGH, runner, stop, |i| {
            whole[i] * covered(now.far(middles[i]), side).0.max(AIR)
        })?;
        // For each bar, what a little more radius saves and what it weighs. For each point, what a move saves, and where to.
        #[derive(Clone)]
        struct Worth {
            saves: Vec<f64>,
            weighs: Vec<f64>,
            pull: Vec<[f64; 3]>,
            push: Vec<[f64; 3]>,
            weight: f64,
        }
        let none = Worth { saves: vec![0.0; now.bars.len()], weighs: vec![0.0; now.bars.len()], pull: vec![[0.0; 3]; now.points.len()], push: vec![[0.0; 3]; now.points.len()], weight: 0.0 };
        let worth = (0..middles.len())
            .into_par_iter()
            .with_min_len(512)
            .fold(|| none.clone(), |mut all, i| {
                let mut felt = vec![];
                let (full, cut) = covered(now.reach(middles[i], &mut |b, share, t, way| felt.push((b, share, t, way))), side);
                all.weight += whole[i] * full;
                if cut {
                    for (b, share, t, way) in felt {
                        let more = whole[i] * share / side;
                        all.saves[b] += more * each[i];
                        all.weighs[b] += more;
                        let far = long(way).max(1e-12);
                        for (end, part) in now.bars[b].ends.into_iter().zip([1.0 - t, t]) {
                            for x in 0..3 {
                                all.pull[end as usize][x] += more * part * way[x] / far * each[i];
                                all.push[end as usize][x] += more * part * way[x] / far;
                            }
                        }
                    }
                }
                all
            })
            .reduce(|| none.clone(), |mut a, b| {
                let add = |a: &mut Vec<f64>, b: &[f64]| a.iter_mut().zip(b).for_each(|(a, b)| *a += b);
                let add3 = |a: &mut Vec<[f64; 3]>, b: &[[f64; 3]]| a.iter_mut().flatten().zip(b.iter().flatten()).for_each(|(a, b)| *a += b);
                add(&mut a.saves, &b.saves);
                add(&mut a.weighs, &b.weighs);
                add3(&mut a.pull, &b.pull);
                add3(&mut a.push, &b.push);
                a.weight += b.weight;
                a
            });
        let mut worth = worth;
        for mirror in &mirrors {
            let twin = mirror.bars(&now.bars);
            for list in [&mut worth.saves, &mut worth.weighs] {
                *list = twin.iter().enumerate().map(|(i, t)| (list[i] + list[*t]) / 2.0).collect();
            }
            for list in [&mut worth.pull, &mut worth.push] {
                let other = |i: usize| {
                    let mut way = list[mirror.twin[i] as usize];
                    way[mirror.axis] = -way[mirror.axis];
                    way
                };
                *list = (0..list.len()).map(|i| std::array::from_fn(|x| (list[i][x] + other(i)[x]) / 2.0)).collect();
            }
        }
        // One price for all material, at which the weight comes out right.
        let last = round + 1 == how.rounds;
        let sized = |price: f64| -> Vec<f64> {
            now.bars.iter().enumerate().map(|(i, b)| b.radius * rules::growth((worth.saves[i] / (price * worth.weighs[i].max(1e-300))).sqrt())).collect()
        };
        let highest = (0..now.bars.len()).map(|i| worth.saves[i] / worth.weighs[i].max(1e-300)).fold(0.0, f64::max);
        let (mut dear, mut cheap) = (highest * 100.0, highest * 1e-9);
        while dear / cheap > 1.0 + 1e-6 {
            let price = (dear * cheap).sqrt();
            let more: f64 = sized(price).iter().zip(&now.bars).zip(&worth.weighs).map(|((r, b), w)| (r - b.radius) * w).sum();
            if worth.weight + more > budget { cheap = price } else { dear = price }
        }
        let radii = sized(dear);
        for (bar, radius) in now.bars.iter_mut().zip(radii) {
            bar.radius = radius;
        }
        if !last {
            let ways: Vec<[f64; 3]> = worth.pull.iter().zip(&worth.push).map(|(save, weigh)| std::array::from_fn(|x| save[x] - dear * weigh[x])).collect();
            let strongest = ways.iter().zip(&fixed).filter(|(_, f)| !**f).map(|(w, _)| long(*w)).fold(1e-300, f64::max);
            for ((point, way), fixed) in now.points.iter_mut().zip(ways).zip(&fixed) {
                if !fixed {
                    for x in 0..3 {
                        // Never out of the box round the part.
                        point[x] = (point[x] + 0.5 * side * way[x] / strongest).clamp(low[x], high[x]);
                    }
                }
            }
        }
        // Bars that thinned out are gone for good, and what hangs loose with them.
        if round >= 5 {
            now.bars.retain(|b| b.radius >= if last { 0.999 * how.thinnest } else { 0.6 * how.thinnest });
        }
    }
    Ok(now)
}

fn middle(problem: &Problem, cube: u32) -> [f64; 3] {
    let at = problem.grid.cube_place(cube);
    std::array::from_fn(|x| problem.grid.origin[x] + (f64::from(at[x]) + 0.5) * problem.grid.side)
}

/// A part that is the same on both sides gets bars that are.
struct Mirror {
    axis: usize,
    /// For each point, the one it is seen as.
    twin: Vec<u32>,
}

impl Mirror {
    fn pair(&self, ends: [u32; 2]) -> [u32; 2] {
        let [a, b] = ends.map(|e| self.twin[e as usize]);
        [a.min(b), a.max(b)]
    }

    /// For each bar, the one it is seen as.
    fn bars(&self, bars: &[Bar]) -> Vec<usize> {
        bars.iter().enumerate().map(|(i, bar)| bars.iter().position(|b| b.ends == self.pair(bar.ends)).unwrap_or(i)).collect()
    }
}

/// The cube that each one is seen as across the middle of the part along an axis, if all that counts is alike there.
fn seen(problem: &Problem, ask: &Lighter, stays: &[f64], axis: usize) -> Option<(f64, Vec<u32>)> {
    let (grid, fill) = (&problem.grid, &problem.fill);
    let along = |i: usize| grid.cube_place(fill.cubes[i])[axis];
    let (low, high) = (0..fill.cubes.len()).map(along).fold((u32::MAX, 0), |(l, h), v| (l.min(v), h.max(v)));
    let twin = (0..fill.cubes.len()).map(|i| {
        let mut at = grid.cube_place(fill.cubes[i]);
        at[axis] = low + high - at[axis];
        fill.cubes.binary_search(&grid.cube(at)).ok().map(|n| n as u32)
    });
    let twin: Vec<u32> = twin.collect::<Option<_>>()?;
    let kept = |i: usize| ask.keep.get(i).copied().unwrap_or(false);
    let alike = |(i, t): (usize, &u32)| (stays[i] - stays[*t as usize]).abs() < 0.2 && (fill.full[i] - fill.full[*t as usize]).abs() < 1e-3 && kept(i) == kept(*t as usize);
    let plane = grid.origin[axis] + f64::from(low + high + 1) / 2.0 * grid.side;
    // What is held has to be alike too, whatever the axis.
    let mut held: Vec<(u32, u8)> = problem.held.iter().map(|h| (h.node, h.axis)).collect();
    held.sort_unstable();
    let across = |h: &(u32, u8)| {
        let mut at = grid.node_place(h.0);
        at[axis] = (low + high + 1).checked_sub(at[axis])?;
        held.binary_search(&(grid.node(at), h.1)).ok()
    };
    (twin.iter().enumerate().all(alike) && held.iter().all(|h| across(h).is_some())).then_some((plane, twin))
}

/// Points spread over the material that stayed, joined where their surroundings touch.
fn lay(problem: &Problem, ask: &Lighter, stays: &[f64], how: &Laid, middles: &[[f64; 3]]) -> (Bars, Vec<bool>, Vec<Mirror>) {
    let (grid, cubes) = (&problem.grid, &problem.fill.cubes);
    let solid: Vec<bool> = stays.iter().map(|s| *s >= 0.5).collect();
    let kept = |i: usize| ask.keep.get(i).copied().unwrap_or(false);
    let mut held: Vec<u32> = problem.held.iter().map(|h| h.node).collect();
    held.sort_unstable();
    // Where on a cube it is held: the middle of those of its corners.
    let hold = |i: usize| -> Option<[f64; 3]> {
        let on: Vec<[f64; 3]> = grid.corners(cubes[i]).into_iter().filter(|n| held.binary_search(n).is_ok()).map(|n| grid.at(n)).collect();
        (!on.is_empty()).then(|| std::array::from_fn(|x| on.iter().map(|p| p[x]).sum::<f64>() / on.len() as f64))
    };
    // Neighbours through a face.
    let beside = |i: usize| -> Vec<usize> {
        let at = grid.cube_place(cubes[i]);
        (0..6)
            .filter_map(|way| {
                let mut to = at;
                to[way / 2] = if way % 2 == 0 { at[way / 2].checked_sub(1)? } else { at[way / 2] + 1 };
                (to[way / 2] < grid.cells[way / 2]).then(|| cubes.binary_search(&grid.cube(to)).ok()).flatten()
            })
            .collect()
    };
    // How deep inside each cube is, by the mean of its surroundings: points go to the middle of a limb first.
    let mut deep: Vec<f64> = solid.iter().map(|s| if *s { 1.0 } else { 0.0 }).collect();
    for _ in 0..3 {
        deep = (0..cubes.len()).into_par_iter().map(|i| (deep[i] + beside(i).iter().map(|n| deep[*n]).sum::<f64>()) / 7.0).collect();
    }
    let mut order: Vec<usize> = (0..cubes.len()).filter(|i| solid[*i] || kept(*i)).collect();
    let rank = |i: usize| if hold(i).is_some() { 0 } else if kept(i) { 1 } else { 2 };
    order.sort_by(|a, b| rank(*a).cmp(&rank(*b)).then(deep[*b].total_cmp(&deep[*a])));
    let planes: Vec<(usize, f64, Vec<u32>)> = (0..3).filter_map(|x| seen(problem, ask, stays, x).map(|(plane, twin)| (x, plane, twin))).collect();
    let mut mirrors: Vec<Mirror> = planes.iter().map(|p| Mirror { axis: p.0, twin: vec![] }).collect();
    let (mut points, mut fixed, mut label) = (Vec::<[f64; 3]>::new(), vec![], vec![u32::MAX; cubes.len()]);
    let mut front = vec![];
    let gap = |a: [f64; 3], b: [f64; 3]| long(std::array::from_fn(|x| a[x] - b[x]));
    for i in order {
        // Near a plane of symmetry a point lies on it, so that it does not come twice.
        let mut at = hold(i).unwrap_or(middles[i]);
        for (axis, plane, _) in &planes {
            if (at[*axis] - plane).abs() < how.apart / 2.0 {
                at[*axis] = *plane;
            }
        }
        if points.iter().any(|p| gap(*p, at) < how.apart) {
            continue;
        }
        // The point and all that it is seen as, each with a cube to begin from.
        let mut all = vec![(at, vec![i])];
        for (axis, plane, twin) in &planes {
            for n in 0..all.len() {
                let (mut to, from) = all[n].clone();
                let other: Vec<usize> = from.iter().map(|i| twin[*i] as usize).collect();
                to[*axis] = 2.0 * plane - to[*axis];
                if to[*axis] == all[n].0[*axis] {
                    all[n].1.extend(other);
                } else {
                    all.push((to, other));
                }
            }
        }
        for (at, from) in all {
            for i in from {
                if label[i] == u32::MAX {
                    label[i] = points.len() as u32;
                    front.push(i);
                }
            }
            points.push(at);
            fixed.push(rank(i) < 2);
        }
    }
    for (mirror, (axis, plane, _)) in mirrors.iter_mut().zip(&planes) {
        let twin = |p: &[f64; 3]| {
            let mut to = *p;
            to[*axis] = 2.0 * plane - to[*axis];
            (0..points.len() as u32).min_by(|a, b| gap(points[*a as usize], to).total_cmp(&gap(points[*b as usize], to))).unwrap_or(0)
        };
        mirror.twin = points.iter().map(twin).collect();
    }
    // Each point takes the cubes round it, one layer at a time, and where two meet there is a bar.
    let mut ends = std::collections::BTreeSet::new();
    while !front.is_empty() {
        let mut next = vec![];
        for i in front {
            for n in beside(i) {
                if !(solid[n] || kept(n)) {
                    continue;
                }
                if label[n] == u32::MAX {
                    label[n] = label[i];
                    next.push(n);
                } else if label[n] != label[i] {
                    let pair = [label[n].min(label[i]), label[n].max(label[i])];
                    // Between two fixed ones there is something already that does not move.
                    if !(fixed[pair[0] as usize] && fixed[pair[1] as usize]) {
                        ends.insert(pair);
                    }
                }
            }
        }
        front = next;
    }
    for mirror in &mirrors {
        let twins: Vec<_> = ends.iter().map(|e| mirror.pair(*e)).collect();
        ends.extend(twins);
    }
    let mut blocks = vec![];
    let mut seen = vec![false; cubes.len()];
    for first in (0..cubes.len()).filter(|i| kept(*i)) {
        if seen[first] {
            continue;
        }
        seen[first] = true;
        let (mut low, mut high, mut open) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], vec![first]);
        while let Some(i) = open.pop() {
            for n in grid.corners(cubes[i]).map(|n| grid.at(n)) {
                for x in 0..3 {
                    low[x] = low[x].min(n[x]);
                    high[x] = high[x].max(n[x]);
                }
            }
            for n in beside(i) {
                if kept(n) && !seen[n] {
                    seen[n] = true;
                    open.push(n);
                }
            }
        }
        blocks.push([std::array::from_fn(|x| (low[x] + high[x]) / 2.0), std::array::from_fn(|x| (high[x] - low[x]) / 2.0)]);
    }
    let bars = ends.into_iter().map(|ends| Bar { ends, radius: how.thinnest }).collect();
    (Bars { points, bars, blocks, blend: how.blend }, fixed, mirrors)
}
