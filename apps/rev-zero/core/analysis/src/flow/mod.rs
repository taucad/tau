//! Flow round and through parts, by lattice Boltzmann: nineteen speeds, of which only mass, momentum and stress are kept.
//!
//! Air or water in a cube is nineteen numbers, one for each way out. A step moves each to the next cube and lets what has
//! arrived collide. Numbers are kept as the difference from still air, which keeps single precision exact enough.
//! Lengths are in cubes and times in steps here; [`Stream`] turns metres and seconds into them, with a grid from [`plan`].

pub mod plan;
pub mod rules;
mod stream;
mod collide;
mod duct;
mod ends;
pub mod exchange;
pub mod heat;
mod pour;
mod propeller;
mod surface;
mod warm;
pub mod water;
mod wet;
mod whirl;

use collide::{Lanes, collide};
pub use ends::End;
use heat::Heat;
use rayon::prelude::*;
pub use duct::{Duct, Ducted, Ducting, Opening, Pushed};
pub use rules::Side;
pub use propeller::{Cut, Propeller, Pull};
pub use pour::{Filled, Picture, Pour, Poured};
pub use water::Holds;
pub use wet::Wet;
pub use whirl::{Moment, Whirl, Whirled};
pub use warm::{Carrier, Gives, Risen, Rising, STILL_AIR, Warmed};
pub use stream::{AIR, Batch, Fluid, Stream, Streamed, Streaming, WATER, sharp};
use rules::{SHARE, Source, WAYS, opposite, source};

const LANES: usize = 16;
/// A link that belongs to no surface, such as a mirror's.
pub const NOBODY: u8 = u8::MAX;
const W: [f32; 19] = {
    let mut w = [0.0; 19];
    let mut q = 0;
    while q < 19 {
        w[q] = SHARE[q] as f32 / 36.0;
        q += 1;
    }
    w
};
/// Speed of sound squared.
const CS2: f64 = 1.0 / 3.0;

/// Air that does not simply come from the next cube: `mix[0] * now[from[0]] + mix[1] * now[from[1]] + add`.
#[derive(Clone, Copy, Debug)]
pub struct Link {
    /// Along its row. [`Record`] has the row.
    pub at: u32,
    pub way: u8,
    /// The part whose surface it hits, 0 for a wall of the box, or `NOBODY`.
    pub part: u8,
    pub from: [u32; 2],
    pub mix: [f32; 2],
    pub add: f32,
}

pub struct Setup<'a> {
    pub size: [usize; 3],
    pub sides: [[Side; 2]; 3],
    /// How full each cube is, x fastest. `None` is an empty box.
    pub fill: Option<&'a [f32]>,
    /// Which part fills it, from 1. `None` is one part.
    pub part: Option<&'a [u8]>,
    /// How fast the wall at a side moves or blows, or how fast the air goes outside an open one, for a place on it.
    pub wall: &'a (dyn Fn(usize, bool, [usize; 3]) -> [f32; 3] + Sync),
    /// The relaxation time. Viscosity is a third of what it has above a half.
    pub tau: f32,
    pub push: [f32; 3],
    /// Smagorinsky's number for whirls smaller than a cube, or 0.
    pub whirls: f32,
    /// How fast each cube of air goes at the start.
    pub start: &'a (dyn Fn([usize; 3]) -> [f32; 3] + Sync),
}

#[derive(Clone)]
pub struct Flow {
    pub size: [usize; 3],
    /// Of each cube: 1 free, 0 solid.
    free: Vec<f32>,
    now: Vec<f32>,
    next: Vec<f32>,
    links: Vec<Link>,
    /// Where each row's links begin.
    rows: Vec<u32>,
    sides: [[Side; 2]; 3],
    ends: Vec<End>,
    pub tau: f32,
    pub push: [f32; 3],
    whirls: f32,
    /// On the walls of the box, and then on each part, in the last step. In cubes and steps, with air of density 1.
    pub force: Vec<[f64; 3]>,
    /// Mass that the walls of the box blew in, in the last step.
    blown: f64,
    pub steps: u64,
}

/// What still air moving at `u` keeps in each way, less what still air at rest keeps. `r` is the density above 1.
#[inline(always)]
fn settled(r: f32, u: [f32; 3]) -> [f32; 19] {
    let uu = u[0] * u[0] + u[1] * u[1] + u[2] * u[2];
    std::array::from_fn(|q| {
        let cu = WAYS[q][0] as f32 * u[0] + WAYS[q][1] as f32 * u[1] + WAYS[q][2] as f32 * u[2];
        W[q] * (r + (1.0 + r) * (3.0 * cu + 4.5 * cu * cu - 1.5 * uu))
    })
}

impl Flow {
    pub fn new(s: &Setup) -> Self {
        let [nx, ny, nz] = s.size;
        let cells = nx * ny * nz;
        let cell = |p: [usize; 3]| p[0] + nx * (p[1] + ny * p[2]);
        let place = |p: [usize; 3], q: usize| (((p[1] + ny * p[2]) * 19 + q) * nx + p[0]) as u32;
        let full = |c: usize| s.fill.map_or(0.0, |f| f[c]);
        let solid = |c: usize| full(c) >= 0.5;
        let free: Vec<f32> = (0..cells).map(|c| if solid(c) { 0.0 } else { 1.0 }).collect();
        // Past the box the shape goes on as at its edge, turned round or from the other side.
        let beside = |p: [usize; 3], d: [i32; 3]| {
            let at = std::array::from_fn(|a| {
                let x = p[a] as i32 + d[a];
                let n = s.size[a] as i32;
                (if x < 0 {
                    if s.sides[a][0] == Side::Around { n - 1 } else { 0 }
                } else if x >= n {
                    if s.sides[a][1] == Side::Around { 0 } else { n - 1 }
                } else {
                    x
                }) as usize
            });
            full(cell(at))
        };
        let plane = |p: [usize; 3]| surface::plane(&|d| beside(p, d));
        let made: Vec<Vec<Link>> = (0..ny * nz)
            .into_par_iter()
            .map(|row| {
                let mut links = Vec::new();
                let (j, k) = (row % ny, row / ny);
                for i in 0..nx {
                    let p = [i, j, k];
                    if free[cell(p)] == 0.0 {
                        continue;
                    }
                    let mut own = None;
                    for q in 1..19 {
                        let back = opposite(q);
                        let mut link =
                            Link { at: i as u32, way: q as u8, part: NOBODY, from: [place(p, back); 2], mix: [1.0, 0.0], add: 0.0 };
                        match source(s.size, s.sides, p, q) {
                            Source::Wall(axis, far) => {
                                if !is_open(s.sides, s.size, p) {
                                    link.part = 0;
                                }
                                let u = (s.wall)(axis, far, p);
                                link.add = 6.0 * W[q] * (0..3).map(|a| WAYS[q][a] as f32 * u[a]).sum::<f32>();
                                links.push(link);
                            }
                            Source::Cube(from, way) if solid(cell(from)) => {
                                if !is_open(s.sides, s.size, p) {
                                    link.part = s.part.map_or(1, |x| x[cell(from)].clamp(1, NOBODY - 1));
                                }
                                // Beyond a mirror the full cube is drawn turned round; half way is near enough there.
                                let t = if way == q {
                                    let own = *own.get_or_insert_with(|| plane(p));
                                    surface::cut(own, plane(from), back)
                                } else {
                                    0.5
                                };
                                let behind = source(s.size, s.sides, p, back);
                                if t >= 0.5 {
                                    link.from[1] = place(p, q);
                                    link.mix = [0.5 / t, 1.0 - 0.5 / t];
                                } else if let Source::Cube(b, w) = behind
                                    && !solid(cell(b))
                                {
                                    link.from[1] = place(b, w);
                                    link.mix = [2.0 * t, 1.0 - 2.0 * t];
                                }
                                links.push(link);
                            }
                            Source::Cube(from, way) => {
                                let plain = way == q
                                    && (0..3).all(|a| from[a] as i32 == p[a] as i32 - WAYS[q][a]);
                                if !plain {
                                    link.from = [place(from, way); 2];
                                    links.push(link);
                                }
                            }
                        }
                    }
                }
                links
            })
            .collect();
        let mut rows = vec![0u32];
        for r in &made {
            rows.push(rows[rows.len() - 1] + r.len() as u32);
        }
        let mut ends = Vec::new();
        for (axis, pair) in s.sides.iter().enumerate() {
            for far in [false, true] {
                let speed = pair[far as usize] == Side::In;
                if speed || pair[far as usize] == Side::Out {
                    let (b, c) = ((axis + 1) % 3, (axis + 2) % 3);
                    let mut p = [0; 3];
                    p[axis] = if far { s.size[axis] - 1 } else { 0 };
                    let mut outside = Vec::new();
                    for y in 0..s.size[c] {
                        for x in 0..s.size[b] {
                            (p[b], p[c]) = (x, y);
                            outside.push((s.wall)(axis, far, p));
                        }
                    }
                    ends.push(End { axis, far, speed, outside });
                }
            }
        }
        let parts = made.iter().flatten().map(|l| l.part).filter(|p| *p != NOBODY).max().unwrap_or(0) as usize + 1;
        let mut now = vec![0.0f32; cells * 19];
        now.par_chunks_mut(19 * nx).enumerate().for_each(|(row, f)| {
            for i in (0..nx).filter(|i| free[row * nx + i] > 0.0) {
                let begin = settled(0.0, (s.start)([i, row % ny, row / ny]));
                for q in 0..19 {
                    f[q * nx + i] = begin[q];
                }
            }
        });
        Self {
            size: s.size,
            free,
            next: now.clone(),
            now,
            links: made.into_iter().flatten().collect(),
            rows,
            sides: s.sides,
            ends,
            tau: s.tau,
            push: s.push,
            whirls: s.whirls,
            force: vec![[0.0; 3]; parts],
            blown: 0.0,
            steps: 0,
        }
    }

    pub fn cell(&self, p: [usize; 3]) -> usize {
        p[0] + self.size[0] * (p[1] + self.size[1] * p[2])
    }

    pub fn is_free(&self, p: [usize; 3]) -> bool {
        self.free[self.cell(p)] != 0.0
    }

    fn load(&self, of: &[f32], p: [usize; 3]) -> [f32; 19] {
        let row = p[1] + self.size[1] * p[2];
        std::array::from_fn(|q| of[(row * 19 + q) * self.size[0] + p[0]])
    }

    /// Of a row of cubes: density above 1, and how much moves along each axis.
    fn row(&self, row: usize) -> (Vec<f32>, [Vec<f32>; 3]) {
        let nx = self.size[0];
        let mut dense = vec![0.0f32; nx];
        let mut moves = [0, 1, 2].map(|_| vec![0.0f32; nx]);
        for (q, from) in self.now[row * 19 * nx..][..19 * nx].chunks(nx).enumerate() {
            dense.iter_mut().zip(from).for_each(|(d, f)| *d += f);
            for (m, way) in moves.iter_mut().zip(WAYS[q]) {
                match way {
                    1 => m.iter_mut().zip(from).for_each(|(m, f)| *m += f),
                    -1 => m.iter_mut().zip(from).for_each(|(m, f)| *m -= f),
                    _ => {}
                }
            }
        }
        (dense, moves)
    }

    /// Density above 1, and speed.
    pub fn moments(&self, p: [usize; 3]) -> (f32, [f32; 3]) {
        let (r, m) = sums(&self.load(&self.now, p));
        // What is kept is after the collision, which has already had the whole push.
        (r, std::array::from_fn(|a| (m[a] - 0.5 * self.push[a]) / (1.0 + r)))
    }

    pub fn step(&mut self) {
        self.step_with(None);
    }

    /// A step in which warm air rises.
    pub fn step_with(&mut self, heat: Option<&Heat>) {
        if self.whirls > 0.0 { self.advance::<true>(heat, &[]) } else { self.advance::<false>(heat, &[]) }
        self.open_ends();
        std::mem::swap(&mut self.now, &mut self.next);
        self.steps += 1;
    }

    /// A step in which for each row some of what comes in is given.
    fn step_wet(&mut self, given: &[Vec<wet::Patch>]) {
        if self.whirls > 0.0 { self.advance::<true>(None, given) } else { self.advance::<false>(None, given) }
        std::mem::swap(&mut self.now, &mut self.next);
        self.steps += 1;
    }

    fn advance<const WHIRLS: bool>(&mut self, heat: Option<&Heat>, given: &[Vec<wet::Patch>]) {
        let [nx, ny, nz] = self.size;
        let (now, free, links, rows) = (&self.now, &self.free, &self.links, &self.rows);
        let (tau, push, whirls, parts) = (self.tau, self.push, self.whirls, self.force.len());
        let felt = self
            .next
            .par_chunks_mut(19 * nx)
            .enumerate()
            .with_min_len(8)
            .fold(
                || (vec![0.0f32; 19 * nx], vec![[0.0f64; 4]; parts]),
                |(mut came, mut force), (row, out)| {
                    let (j, k) = (row % ny, row / ny);
                    if free[row * nx..][..nx].iter().all(|f| *f == 0.0) {
                        out.fill(0.0);
                        return (came, force);
                    }
                    for q in 0..19 {
                        let [cx, cy, cz] = WAYS[q];
                        let from = (j as i32 - cy).rem_euclid(ny as i32) as usize
                            + ny * (k as i32 - cz).rem_euclid(nz as i32) as usize;
                        let src = &now[(from * 19 + q) * nx..][..nx];
                        let dst = &mut came[q * nx..][..nx];
                        match cx {
                            0 => dst.copy_from_slice(src),
                            1 => {
                                dst[1..].copy_from_slice(&src[..nx - 1]);
                                dst[0] = src[nx - 1];
                            }
                            _ => {
                                dst[..nx - 1].copy_from_slice(&src[1..]);
                                dst[nx - 1] = src[0];
                            }
                        }
                    }
                    for l in &links[rows[row] as usize..rows[row + 1] as usize] {
                        let gone = now[l.from[0] as usize];
                        let v = l.mix[0] * gone + l.mix[1] * now[l.from[1] as usize] + l.add;
                        came[l.way as usize * nx + l.at as usize] = v;
                        if l.part != NOBODY {
                            // What left towards the surface, and what it sent back, both push on it.
                            let both = (gone + v) as f64;
                            for a in 0..3 {
                                force[l.part as usize][a] -= both * WAYS[l.way as usize][a] as f64;
                            }
                            force[l.part as usize][3] += (v - gone) as f64;
                        }
                    }
                    for g in given.get(row).into_iter().flatten() {
                        came[g.way as usize * nx + g.at as usize] = g.value;
                    }
                    let free = &free[row * nx..][..nx];
                    let mut i = 0;
                    while i < nx {
                        let n = LANES.min(nx - i);
                        let mut v = [Lanes::all(0.0); 19];
                        for q in 0..19 {
                            v[q].0[..n].copy_from_slice(&came[q * nx + i..][..n]);
                        }
                        let mut push = push.map(Lanes::all);
                        if let Some(heat) = heat {
                            let warm = &heat.warm[row * nx + i..][..n];
                            for a in 0..3 {
                                for (p, t) in push[a].0.iter_mut().zip(warm) {
                                    *p += heat.lift[a] * t;
                                }
                            }
                        }
                        let v = collide::<WHIRLS>(&v, tau, &push, whirls);
                        for q in 0..19 {
                            for ((o, v), free) in out[q * nx + i..][..n].iter_mut().zip(&v[q].0).zip(&free[i..]) {
                                *o = v * free;
                            }
                        }
                        i += n;
                    }
                    (came, force)
                },
            )
            .map(|(_, force)| force)
            .reduce(
                || vec![[0.0; 4]; parts],
                |mut a, b| {
                    for (a, b) in a.iter_mut().zip(b) {
                        for x in 0..4 {
                            a[x] += b[x];
                        }
                    }
                    a
                },
            );
        self.force = felt.iter().map(|f| [f[0], f[1], f[2]]).collect();
        self.blown = felt[0][3];
    }
}

/// Whether a cube is part of an open side.
fn is_open(sides: [[Side; 2]; 3], size: [usize; 3], p: [usize; 3]) -> bool {
    let open = |s: Side| matches!(s, Side::In | Side::Out);
    (0..3).any(|a| open(sides[a][0]) && p[a] == 0 || open(sides[a][1]) && p[a] + 1 == size[a])
}

/// All that a step needs, for another processor to do the same.
///
/// The number that left the cube `[i, j, k]` by `way` is at `((j + ny * k) * 19 + way) * nx + i` in `now`.
///
/// A step: (1) each cube takes for each way what left the cube behind it by that way, `at - WAYS[way]`, going round at the
/// sides of the box. (2) The links replace what they name, and read only the state before the step. A surface is pushed by
/// minus `WAYS[way]` times what the link gave and what it read at `from[0]` together. (3) All cubes collide, and solid ones
/// hold 0. (4) The open sides are renewed in the order of `ends`, one after the other: where two meet the later one wins, and
/// may read what the earlier one wrote.
#[derive(Clone, Copy)]
pub struct Record<'a> {
    pub size: [usize; 3],
    /// 1 for a free cube, 0 for a solid one.
    pub free: &'a [f32],
    pub now: &'a [f32],
    /// Sorted by row, then along it, then by way.
    pub links: &'a [Link],
    /// The links of row `j + ny * k` begin at `rows[j + ny * k]` and end where those of the next row begin.
    pub rows: &'a [u32],
    pub ends: &'a [End],
    pub tau: f32,
    pub push: [f32; 3],
    pub whirls: f32,
}

impl Flow {
    pub fn record(&self) -> Record<'_> {
        let Self { size, free, now, links, rows, ends, tau, push, whirls, .. } = self;
        Record { size: *size, free, now, links, rows, ends, tau: *tau, push: *push, whirls: *whirls }
    }

    /// Goes on from a state that another processor reached with so many steps, and the force it felt in the last one. A state
    /// of another size is not taken.
    pub fn resume(&mut self, now: Vec<f32>, steps: u64, force: Vec<[f64; 3]>) -> bool {
        let fits = now.len() == self.now.len() && force.len() == self.force.len();
        if fits {
            self.now = now;
            self.force = force;
            self.steps += steps;
        }
        fits
    }
}

/// What a step loses that nothing accounts for.
#[derive(Clone, Copy, Debug)]
pub struct Balance {
    /// Mass, as a share of what comes in.
    pub mass: f64,
    /// Momentum along each axis, beside what the surfaces took and the open sides let through.
    pub momentum: [f64; 3],
}

impl Flow {
    /// Does one more step and keeps the books. What a surface was pushed with must be what the air lost, and this counts the
    /// air by itself: what is in the box before and after, and what crosses its open sides. For a flow without a push.
    pub fn balance(&mut self) -> Balance {
        let (n, sides) = (self.size, self.sides);
        let places = || (0..n[0] * n[1] * n[2]).into_par_iter().map(move |c| [c % n[0], c / n[0] % n[1], c / n[0] / n[1]]);
        let outside = move |p: [usize; 3]| is_open(sides, n, p);
        let add = |a: [f64; 5], b: [f64; 5]| std::array::from_fn(|x| a[x] + b[x]);
        let count = |f: f32, way: usize| {
            let c = WAYS[way].map(|x| (x as f32 * f) as f64);
            [f as f64, c[0], c[1], c[2], 0.0]
        };
        let inside = |flow: &Flow| {
            places()
                .filter(|p| !outside(*p) && flow.is_free(*p))
                .map(|p| {
                    let (r, m) = sums(&flow.load(&flow.now, p));
                    [r as f64, m[0] as f64, m[1] as f64, m[2] as f64, 0.0]
                })
                .reduce(|| [0.0; 5], add)
        };
        let crossed = places()
            .filter(|p| self.is_free(*p))
            .map(|p| {
                let mut all = [0.0; 5];
                for (way, share) in W.iter().enumerate().skip(1) {
                    let Source::Cube(from, left) = source(n, sides, p, way) else { continue };
                    if !self.is_free(from) || outside(p) == outside(from) {
                        continue;
                    }
                    let f = self.now[((from[1] + n[1] * from[2]) * 19 + left) * n[0] + from[0]];
                    if outside(from) {
                        let mut came = count(f, way);
                        came[4] = (f + share) as f64;
                        all = add(all, came);
                    } else {
                        all = add(all, count(-f, left));
                    }
                }
                all
            })
            .reduce(|| [0.0; 5], add);
        let before = inside(self);
        self.step();
        let after = inside(self);
        let took = self.force.iter().fold([0.0; 3], |s, f| std::array::from_fn(|a| s[a] + f[a]));
        Balance {
            mass: (after[0] - before[0] - crossed[0] - self.blown) / (crossed[4] + self.blown.max(0.0)).max(f64::MIN_POSITIVE),
            momentum: std::array::from_fn(|a| after[a + 1] - before[a + 1] - crossed[a + 1] + took[a]),
        }
    }
}

fn sums(f: &[f32; 19]) -> (f32, [f32; 3]) {
    let mut m = [0.0; 3];
    for q in 1..19 {
        for a in 0..3 {
            m[a] += WAYS[q][a] as f32 * f[q];
        }
    }
    (f.iter().sum(), m)
}

