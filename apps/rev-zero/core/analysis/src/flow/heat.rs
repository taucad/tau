//! Warmth that the flow carries, and that lifts it. Seven ways out of a cube are enough for one number.

use super::rules::{Source, WAYS, opposite, source};
use super::{Flow, Side};
use rayon::prelude::*;

/// What a wall or a part does to the air at it. Warmth counts from the air outside.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Warmth {
    /// Lets no heat through.
    Shut,
    /// Is kept this warm.
    Held(f32),
    /// Gives this much heat in a step, over its whole surface.
    Gives(f32),
}

struct Link {
    cube: u32,
    way: u8,
    /// Which wall or part: six sides of the box, then the parts.
    whose: u8,
    /// What it sends back is this, and so much of what came.
    add: f32,
    keep: f32,
}

pub struct Heat {
    pub warm: Vec<f32>,
    pub lift: [f32; 3],
    now: Vec<f32>,
    next: Vec<f32>,
    links: Vec<Link>,
    rows: Vec<u32>,
    sides: [[Side; 2]; 3],
    odd: f32,
    /// What each side and part gave to the air in the last step.
    pub gave: Vec<f64>,
}

const REST: f32 = 0.25;
const SHARE: f32 = 0.125;

/// Nothing, where next to nothing is left. Numbers that small cost a processor many times as much as others, and the cool air
/// before a warm part is full of them.
#[inline(always)]
fn some(x: f32) -> f32 {
    const LITTLE: f32 = 1e-18;
    (x + LITTLE) - LITTLE
}

impl Heat {
    /// `spread` is how fast warmth spreads by itself, in cubes squared a step. `at` says what is at a side or a part.
    pub fn new(flow: &Flow, sides: [[Side; 2]; 3], part: Option<&[u8]>, at: &(dyn Fn(usize) -> Warmth + Sync), spread: f32, lift: [f32; 3]) -> Self {
        let [nx, ny, nz] = flow.size;
        let cells = nx * ny * nz;
        let mut links = Vec::new();
        let mut rows = vec![0];
        for row in 0..ny * nz {
            for i in 0..nx {
                let p = [i, row % ny, row / ny];
                if !flow.is_free(p) {
                    continue;
                }
                for way in 1..7 {
                    let whose = match source(flow.size, sides, p, way) {
                        // Air that comes in is as warm as outside; air that leaves takes its warmth along.
                        Source::Wall(axis, far) => axis * 2 + far as usize,
                        Source::Cube(from, _) if !flow.is_free(from) => 5 + part.map_or(1, |x| x[flow.cell(from)].max(1)) as usize,
                        // A mirror gives back what it gets.
                        Source::Cube(from, w) if w != way || from == p => usize::MAX,
                        Source::Cube(..) => continue,
                    };
                    links.push((i, row, way, whose));
                }
            }
            rows.push(links.len() as u32);
        }
        let count = links.iter().map(|l| l.3.wrapping_add(1)).max().unwrap_or(0).max(6);
        let mut each = vec![0u32; count];
        for l in &links {
            if l.3 != usize::MAX {
                each[l.3] += 1;
            }
        }
        let links = links
            .into_iter()
            .map(|(i, row, way, whose)| {
                let what = if whose == usize::MAX { Warmth::Shut } else { at(whose) };
                let (add, keep) = match what {
                    Warmth::Shut => (0.0, 1.0),
                    Warmth::Held(t) => (2.0 * SHARE * t, -1.0),
                    Warmth::Gives(all) => (all / each[whose] as f32, 1.0),
                };
                Link { cube: (row * nx + i) as u32, way: way as u8, whose: whose.min(255) as u8, add, keep }
            })
            .collect();
        Self {
            warm: vec![0.0; cells],
            lift,
            now: vec![0.0; cells * 7],
            next: vec![0.0; cells * 7],
            links,
            rows,
            sides,
            // What goes one way and not the other settles with the spreading; the rest so that walls stand half way.
            odd: 1.0 / (4.0 * spread + 0.5),
            gave: vec![0.0; count],
        }
    }

    /// How warm the surface of each part is: the mean, and the hottest place. A wall half way between two cubes is as warm as
    /// what goes there and what comes back from it together.
    pub fn felt(&self) -> Vec<[f64; 2]> {
        let row = self.rows.len() - 1;
        let nx = self.warm.len() / row;
        let mut all = vec![(0.0, 0.0, 0.0f64); self.gave.len().saturating_sub(6)];
        for l in &self.links {
            let (c, way) = (l.cube as usize, l.way as usize);
            let Some(all) = (l.whose as usize).checked_sub(6).and_then(|p| all.get_mut(p)) else { continue };
            let gone = self.now[(c / nx * 7 + opposite(way)) * nx + c % nx];
            let warm = f64::from((gone + l.add + l.keep * gone) / (2.0 * SHARE));
            *all = (all.0 + warm, all.1 + 1.0, all.2.max(warm));
        }
        all.into_iter().map(|(sum, count, most)| [if count > 0.0 { sum / count } else { 0.0 }, most]).collect()
    }

    pub fn step(&mut self, flow: &Flow) {
        let [nx, ny, nz] = flow.size;
        let (now, odd) = (&self.now, self.odd);
        let even = 1.0 / (0.1875 / (1.0 / odd - 0.5) + 0.5);
        let (links, rows, count) = (&self.links, &self.rows, self.gave.len());
        let place = |row: usize, q: usize| (row * 7 + q) * nx;
        self.gave = self
            .next
            .par_chunks_mut(7 * nx)
            .zip(self.warm.par_chunks_mut(nx))
            .enumerate()
            .with_min_len(8)
            .map(|(row, (out, warm))| {
                let (j, k) = (row % ny, row / ny);
                let mut gave = vec![0.0f64; count];
                for q in 0..7 {
                    let [cx, cy, cz] = WAYS[q];
                    let from = (j as i32 - cy).rem_euclid(ny as i32) as usize + ny * (k as i32 - cz).rem_euclid(nz as i32) as usize;
                    let src = &now[place(from, q)..][..nx];
                    let dst = &mut out[q * nx..][..nx];
                    dst.copy_from_slice(src);
                    match cx {
                        1 => dst.rotate_right(1),
                        -1 => dst.rotate_left(1),
                        _ => {}
                    }
                }
                for l in &links[rows[row] as usize..rows[row + 1] as usize] {
                    let i = l.cube as usize - row * nx;
                    let gone = now[place(row, opposite(l.way as usize)) + i];
                    let back = l.add + l.keep * gone;
                    out[l.way as usize * nx + i] = back;
                    if let Some(g) = gave.get_mut(l.whose as usize) {
                        *g += (back - gone) as f64;
                    }
                }
                // Row by row and way by way, so that the compiler does many cubes at once.
                let (dense, moves) = flow.row(row);
                warm.fill(0.0);
                for from in out.chunks(nx) {
                    warm.iter_mut().zip(from).for_each(|(t, f)| *t += f);
                }
                let free = &flow.free[row * nx..][..nx];
                let (rest, ways) = out.split_at_mut(nx);
                for i in 0..nx {
                    rest[i] = some(rest[i] - even * (rest[i] - REST * warm[i])) * free[i];
                }
                for (pair, m) in ways.chunks_mut(2 * nx).zip(&moves) {
                    let (there, back) = pair.split_at_mut(nx);
                    for i in 0..nx {
                        let (f, g, t) = (there[i], back[i], warm[i]);
                        let s = even * (0.5 * (f + g) - SHARE * t);
                        let d = odd * (0.5 * (f - g) - 0.5 * t * m[i] / (1.0 + dense[i]));
                        there[i] = some(f - s - d) * free[i];
                        back[i] = some(g - s + d) * free[i];
                    }
                }
                warm.iter_mut().zip(free).for_each(|(t, free)| *t *= free);
                gave
            })
            .reduce(
                || vec![0.0; count],
                |mut a, b| {
                    a.iter_mut().zip(b).for_each(|(a, b)| *a += b);
                    a
                },
            );
        std::mem::swap(&mut self.now, &mut self.next);
        self.leave(flow);
    }

    /// At an open side the last cube is as warm as the one inside where air goes out, and as the air outside where it comes in.
    fn leave(&mut self, flow: &Flow) {
        let n = flow.size;
        for axis in 0..3 {
            for far in [false, true] {
                if !matches!(self.sides[axis][far as usize], Side::In | Side::Out) {
                    continue;
                }
                let (b, c) = ((axis + 1) % 3, (axis + 2) % 3);
                for y in 0..n[c] {
                    for x in 0..n[b] {
                        let mut p = [0; 3];
                        (p[axis], p[b], p[c]) = (if far { n[axis] - 1 } else { 0 }, x, y);
                        let mut inside = p;
                        inside[axis] = if far { p[axis] - 1 } else { 1 };
                        let speed = flow.moments(p).1[axis];
                        let out = if far { speed > 0.0 } else { speed < 0.0 };
                        for q in 0..7 {
                            let at = |p: [usize; 3]| ((p[1] + n[1] * p[2]) * 7 + q) * n[0] + p[0];
                            self.now[at(p)] = if out { self.now[at(inside)] } else { 0.0 };
                        }
                    }
                }
            }
        }
    }
}
