//! Surfaces that radiate to each other and to the room.
//!
//! Rays from each piece of a surface look for what it sees. A ray from one piece to another counts for both alike, so
//! what one gives the other gets, to the last bit of the sum, however few rays there are, and things that are equally
//! warm exchange nothing (`specs/heat/Warm.lean`). What one receives is worked out for grey surfaces, which give
//! back what they do not take in.
//!
//! Nothing here decides: rays are followed and added up, and when the rounds may end is in [`rules`].

use std::collections::BTreeMap;
use std::f64::consts::PI;

use crate::analysis::{Answer, Film, Grid, Mesh, Prepared, Problem, Refusal, near, under};

use super::{Work, at, rules};

/// W/(m² K⁴), by the definition of the kelvin and three other units since 2019.
const STEFAN: f64 = 5.670_374_419e-8;
const ZERO: f64 = 273.15;
/// From each piece. Their spread is alike for all pieces but for a turn.
const RAYS: usize = 128;
/// Rounds of working out what is received and what is warm.
const ROUNDS: u32 = 80;

/// A surface that radiates.
pub struct Radiating<'a> {
    pub surface: &'a Mesh,
    /// Share of what a black surface would give off, above 0 and up to 1.
    pub emits: f64,
}

/// What came out, in °C.
pub struct Radiation {
    pub warm: Answer,
    /// The problem of the last round, with radiation as films. Its balance and its bound speak of this round only.
    pub problem: Problem,
    /// What each of the surfaces gives off, less what it takes in, in watts.
    pub gives: Vec<f64>,
    /// How far any place still moved in the last round, in kelvin.
    pub moved: f64,
}

/// A piece of a surface, one for each cube at it.
struct Piece {
    of: usize,
    emits: f64,
    middle: [f64; 3],
    facing: [f64; 3],
    area: f64,
    /// Eight nodes and their shares, which add up to 1.
    nodes: [(u32, f64); 8],
}

/// Follows heat to where it comes to rest when surfaces also radiate. Everything is in °C, the room round it too.
pub fn radiate(problem: &Problem, surfaces: &[Radiating], room: f64, from: Option<&Answer>, work: Work) -> Result<Radiation, Refusal> {
    if !(room > -ZERO && room.is_finite()) || surfaces.iter().any(|s| !(s.emits > 0.0 && s.emits <= 1.0)) {
        return Err(Refusal::Unusable("a surface that radiates"));
    }
    let mut pieces = pieces(problem, surfaces);
    let seen = Seen::new(problem, &pieces);
    pieces.iter_mut().enumerate().for_each(|(i, piece)| piece.area = seen.area(i));
    let sky = STEFAN * (room + ZERO).powi(4);
    let nodes = problem.nodes();
    let mut warm = match from {
        Some(from) => Answer { field: nodes.iter().map(|n| from.at(*n).map_or(room, |v| v[0])).collect(), nodes, steps: 0, residual: 0.0 },
        None => Answer { field: vec![room; nodes.len()], nodes, steps: 0, residual: 0.0 },
    };
    let mut gets = vec![sky; pieces.len()];
    let mut before = f64::INFINITY;
    for round in 0..ROUNDS {
        let kelvin: Vec<f64> = pieces.iter().map(|p| (p.nodes.iter().map(|(n, w)| w * at(&warm, *n)).sum::<f64>() + ZERO).max(1.0)).collect();
        seen.received(&pieces, &kelvin, sky, &mut gets);
        let mut p = problem.clone();
        for ((piece, kelvin), gets) in pieces.iter().zip(&kelvin).zip(&gets) {
            // The tangent of the fourth power, so that the next round is nearly right.
            let steep = 4.0 * piece.emits * STEFAN * kelvin.powi(3);
            let toward = kelvin - ZERO - piece.emits * (STEFAN * kelvin.powi(4) - gets) / steep;
            p.film.extend(piece.nodes.iter().filter(|(_, w)| *w > 0.0).map(|(node, w)| Film { node: *node, axis: 0, pull: steep * piece.area * w, toward }));
        }
        let (prepared, plan) = Prepared::new(&p)?;
        let next = prepared.solve(p.loads_on(prepared.nodes())?, Some(&warm), work.good, work.runner.ready(plan)?.as_mut(), work.stop)?;
        let moved = next.field.iter().zip(&warm.field).map(|(a, b)| (a - b).abs()).fold(0.0, rules::worse);
        let steps = warm.steps + next.steps;
        warm = Answer { steps, ..next };
        let range = warm.field.iter().fold(0.0_f64, |m, t| m.max((t - room).abs()));
        if rules::has_settled(moved, before, 1e-5 * range, 1e-4 * range, round) {
            let mut gives = vec![0.0; surfaces.len()];
            for ((piece, kelvin), gets) in pieces.iter().zip(&kelvin).zip(&gets) {
                gives[piece.of] += piece.area * piece.emits * (STEFAN * kelvin.powi(4) - gets);
            }
            return Ok(Radiation { warm, problem: p, gives, moved });
        }
        before = moved;
    }
    Err(Refusal::NotSettled(before))
}

/// What sees what, in square metres: the area of one times the share of its view that the other fills, which is the
/// same from both sides.
struct Seen {
    of: Vec<Vec<(u32, f64)>>,
    room: Vec<f64>,
}

impl Seen {
    fn new(problem: &Problem, pieces: &[Piece]) -> Self {
        let grid = &problem.grid;
        let mut at_cube = BTreeMap::<u32, Vec<u32>>::new();
        for (i, piece) in pieces.iter().enumerate() {
            at_cube.entry(under(grid, piece.middle, piece.facing)).or_default().push(i as u32);
        }
        let filled: Vec<bool> = {
            let mut all = vec![false; grid.cells.iter().map(|n| *n as usize).product()];
            problem.fill.cubes.iter().for_each(|c| all[*c as usize] = true);
            all
        };
        let look = |i: usize| {
            let piece = &pieces[i];
            let (mut met, mut free) = (BTreeMap::<u32, u32>::new(), 0u32);
            for ray in 0..RAYS {
                match meets(grid, &filled, &at_cube, pieces, piece, ray_from(piece, i, ray)) {
                    Met::Piece(other) if other as usize != i => *met.entry(other).or_default() += 1,
                    // What comes back to where it left is as good as never sent.
                    Met::Piece(_) | Met::Nothing => {}
                    Met::Room => free += 1,
                }
            }
            let each = piece.area / RAYS as f64;
            (met.into_iter().map(|(other, n)| (other, each * f64::from(n))).collect(), each * f64::from(free))
        };
        let hits: Vec<(Vec<(u32, f64)>, f64)> = side_by_side(pieces.len(), &look);
        // Both ends looked for each other, so each finding counts half, for both.
        let mut of: Vec<BTreeMap<u32, f64>> = vec![BTreeMap::new(); pieces.len()];
        for (i, (met, _)) in hits.iter().enumerate() {
            for (other, area) in met {
                *of[i].entry(*other).or_default() += area / 2.0;
                *of[*other as usize].entry(i as u32).or_default() += area / 2.0;
            }
        }
        let mut seen = Self { of: of.into_iter().map(|m| m.into_iter().collect()).collect(), room: hits.into_iter().map(|(_, room)| room).collect() };
        // Few rays find a little too much here and too little there. Both ends of a pair are corrected alike.
        for _ in 0..20 {
            let by: Vec<f64> = pieces.iter().enumerate().map(|(i, p)| { let all = seen.area(i); if all > 0.0 { (p.area / all).sqrt() } else { 1.0 } }).collect();
            for (i, row) in seen.of.iter_mut().enumerate() {
                row.iter_mut().for_each(|(other, area)| *area *= by[i] * by[*other as usize]);
                seen.room[i] *= by[i];
            }
        }
        seen
    }

    /// Of a piece, as the rays have it. Only with this one does what leaves one piece arrive at the others.
    fn area(&self, i: usize) -> f64 {
        self.room[i] + self.of[i].iter().map(|(_, area)| area).sum::<f64>()
    }

    /// What falls on each piece, in W/m². `gets` is what it was before, to begin with.
    fn received(&self, pieces: &[Piece], kelvin: &[f64], sky: f64, gets: &mut [f64]) {
        let own: Vec<f64> = pieces.iter().zip(kelvin).map(|(p, t)| p.emits * STEFAN * t.powi(4)).collect();
        for _ in 0..200 {
            let leaves: Vec<f64> = pieces.iter().zip(&own).zip(gets.iter()).map(|((p, own), g)| own + (1.0 - p.emits) * g).collect();
            let next: Vec<f64> = self
                .of
                .iter()
                .zip(&self.room)
                .map(|(seen, room)| {
                    let (mut sum, mut all) = (room * sky, *room);
                    for (other, area) in seen {
                        sum += area * leaves[*other as usize];
                        all += area;
                    }
                    if all > 0.0 { sum / all } else { sky }
                })
                .collect();
            let change = next.iter().zip(gets.iter()).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
            let most = next.iter().copied().fold(0.0, f64::max);
            gets.copy_from_slice(&next);
            if change <= 1e-9 * most {
                break;
            }
        }
    }
}

/// The same for each number below `many`, on all cores.
fn side_by_side<T: Send>(many: usize, each: &(dyn Fn(usize) -> T + Sync)) -> Vec<T> {
    let cores = std::thread::available_parallelism().map_or(1, usize::from);
    let lot = many.div_ceil(cores).max(1);
    std::thread::scope(|scope| {
        let lots: Vec<_> = (0..many).step_by(lot).map(|from| scope.spawn(move || (from..(from + lot).min(many)).map(each).collect::<Vec<T>>())).collect();
        lots.into_iter().flat_map(|lot| lot.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic))).collect()
    })
}

enum Met {
    Piece(u32),
    Room,
    Nothing,
}

/// The first piece that a ray meets from its front.
fn meets(grid: &Grid, filled: &[bool], at_cube: &BTreeMap<u32, Vec<u32>>, pieces: &[Piece], from: &Piece, ray: [f64; 3]) -> Met {
    let start: [f64; 3] = std::array::from_fn(|x| (from.middle[x] - grid.origin[x]) / grid.side);
    let mut cell: [i64; 3] = start.map(|v| v.floor() as i64);
    let step = ray.map(|v| if v > 0.0 { 1i64 } else { -1 });
    let each = ray.map(|v| if v == 0.0 { f64::INFINITY } else { 1.0 / v.abs() });
    let mut next: [f64; 3] = std::array::from_fn(|x| {
        let edge = if step[x] > 0 { cell[x] as f64 + 1.0 - start[x] } else { start[x] - cell[x] as f64 };
        if ray[x] == 0.0 { f64::INFINITY } else { edge * each[x] }
    });
    loop {
        let axis = (0..3).min_by(|a, b| next[*a].total_cmp(&next[*b])).unwrap_or(0);
        let far = next[axis];
        cell[axis] += step[axis];
        next[axis] += each[axis];
        if (0..3).any(|x| cell[x] < 0 || cell[x] >= i64::from(grid.cells[x])) {
            // Out of the box, but one that starts on its edge may still come in.
            if (0..3).any(|x| (cell[x] < 0 && step[x] < 0) || (cell[x] >= i64::from(grid.cells[x]) && step[x] > 0)) {
                return Met::Room;
            }
            continue;
        }
        let cube = grid.cube(cell.map(|c| c as u32));
        // The cubes that the ray's own surface runs through do not count.
        if far < 1.5 || !filled[cube as usize] {
            continue;
        }
        // Inside a part, past a surface that was too finely cut to be seen. Such a ray is as good as never sent.
        let Some(here) = at_cube.get(&cube) else { return Met::Nothing };
        let front = |i: &&u32| (0..3).map(|x| pieces[**i as usize].facing[x] * ray[x]).sum::<f64>() < 0.0;
        if let Some(i) = here.iter().find(front) {
            return Met::Piece(*i);
        }
    }
}

/// One of the rays of a piece. They leave as a dull surface shines: the fewer the flatter.
fn ray_from(piece: &Piece, i: usize, ray: usize) -> [f64; 3] {
    // Evenly spread over the unit square, for each piece from another start.
    let (a, b) = (0.754_877_666_246_692_7, 0.569_840_290_998_053_2);
    let turn = i as f64 * 0.618_033_988_749_894_9;
    let (u, v) = ((0.5 + ray as f64 * a + turn).fract(), (0.5 + ray as f64 * b + turn * 0.7).fract());
    let (out, angle) = (u.sqrt(), 2.0 * PI * v);
    let n = piece.facing;
    let least = (0..3).min_by(|a, b| n[*a].abs().total_cmp(&n[*b].abs())).unwrap_or(0);
    let mut side = [0.0; 3];
    side[least] = 1.0;
    let cross = |p: [f64; 3], q: [f64; 3]| -> [f64; 3] { std::array::from_fn(|x| p[(x + 1) % 3] * q[(x + 2) % 3] - p[(x + 2) % 3] * q[(x + 1) % 3]) };
    let first = cross(n, side);
    let long = first.iter().map(|v| v * v).sum::<f64>().sqrt();
    let first = first.map(|v| v / long);
    let second = cross(n, first);
    std::array::from_fn(|x| out * angle.cos() * first[x] + out * angle.sin() * second[x] + (1.0 - u).sqrt() * n[x])
}

fn pieces(problem: &Problem, surfaces: &[Radiating]) -> Vec<Piece> {
    let grid = &problem.grid;
    let mut out = vec![];
    for (of, surface) in surfaces.iter().enumerate() {
        // Area, area times the middle, and area times the direction. Two sides of a thin wall stay apart.
        let mut sums = BTreeMap::<(u32, usize), (f64, [f64; 3], [f64; 3])>::new();
        for t in &surface.surface.triangles {
            super::hold::small(t.map(|c| surface.surface.points[c as usize]), grid.side, &mut |piece| {
                let (facing, area) = super::hold::facing(piece);
                if area == 0.0 {
                    return;
                }
                let middle: [f64; 3] = std::array::from_fn(|x| piece.iter().map(|p| p[x]).sum::<f64>() / 3.0);
                let main = (0..3).max_by(|a, b| facing[*a].abs().total_cmp(&facing[*b].abs())).unwrap_or(0);
                let way = 2 * main + usize::from(facing[main] > 0.0);
                let sum = sums.entry((under(grid, middle, facing), way)).or_default();
                sum.0 += area;
                for x in 0..3 {
                    sum.1[x] += area * middle[x];
                    sum.2[x] += area * facing[x];
                }
            });
        }
        for (area, middle, facing) in sums.into_values() {
            let long = facing.iter().map(|v| v * v).sum::<f64>().sqrt();
            let (middle, facing) = (middle.map(|v| v / area), facing.map(|v| v / long));
            let Some(nodes) = near(grid, &problem.fill, middle, facing) else { continue };
            out.push(Piece { of, emits: surface.emits, middle, facing, area, nodes });
        }
    }
    out
}
