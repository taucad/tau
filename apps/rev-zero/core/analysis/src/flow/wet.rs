//! Water with a surface, and air over it that only presses. After Körner and others, 2005; at the surface only what is missing
//! is made up, which Schwarzmeier and Rüde found the most exact of four ways (2022).

use super::rules::{Source, opposite, source};
use super::exchange::trade;
use super::water::{Holds, Turn, becomes, turn};
use super::{Flow, Setup, settled};
use rayon::prelude::*;

/// What comes in where the cube before is air: which cube of the row, by which way, and how much.
pub(super) struct Patch {
    pub at: u32,
    pub way: u8,
    pub value: f32,
}

pub struct Wet {
    pub flow: Flow,
    pub holds: Vec<Holds>,
    /// How much water there is in each cube with a skin, where a full cube at rest holds 1.
    mass: Vec<f32>,
    /// The cubes with a skin, in order.
    skin: Vec<u32>,
    /// What found no place yet, and goes to all of the skin together.
    spare: f64,
    /// Whether water that gets to the edge of the box is taken out, and how much that was.
    pub drains: bool,
    pub gone: f64,
}

impl Wet {
    /// `deep` says how much of each cube is water at the start, and how dense that is, above 1.
    pub fn new(setup: &Setup, deep: &(dyn Fn([usize; 3]) -> (f32, f32) + Sync)) -> Self {
        let mut flow = Flow::new(setup);
        let n = flow.size;
        let cells = n[0] * n[1] * n[2];
        let mut wet = vec![0.0f32; cells];
        let mut holds = vec![Holds::Solid; cells];
        for c in 0..cells {
            let p = place(n, c);
            if !flow.is_free(p) {
                continue;
            }
            let (full, dense) = deep(p);
            wet[c] = full * (1.0 + dense);
            holds[c] = if full >= 1.0 { Holds::Water } else if full > 0.0 { Holds::Skin } else { Holds::Air };
            let row = c / n[0];
            for (q, f) in settled(dense, (setup.start)(p)).into_iter().enumerate() {
                flow.now[(row * 19 + q) * n[0] + c % n[0]] = f;
            }
        }
        let mut wet = Self { flow, holds, mass: wet, skin: vec![], spare: 0.0, drains: false, gone: 0.0 };
        // A full cube beside an empty one gets a skin of its own.
        for c in 0..cells {
            if wet.holds[c] == Holds::Water && wet.beside(c).any(|d| wet.holds[d] == Holds::Air) {
                wet.holds[c] = Holds::Skin;
            }
        }
        for c in 0..cells {
            if wet.holds[c] == Holds::Air {
                wet.dry(c);
            }
        }
        wet.skin = (0..cells as u32).filter(|c| wet.holds[*c as usize] == Holds::Skin).collect();
        wet
    }

    /// The cubes that a cube trades with.
    fn beside(&self, c: usize) -> impl Iterator<Item = usize> + use<> {
        let (n, sides) = (self.flow.size, self.flow.sides);
        (1..19).filter_map(move |q| match source(n, sides, place(n, c), q) {
            Source::Cube(from, _) => Some(from[0] + n[0] * (from[1] + n[1] * from[2])).filter(|d| *d != c),
            Source::Wall(..) => None,
        })
    }

    fn edge(&self, c: usize) -> bool {
        let (n, p) = (self.flow.size, place(self.flow.size, c));
        (0..3).any(|a| p[a] == 0 || p[a] + 1 == n[a])
    }

    fn dry(&mut self, c: usize) {
        let nx = self.flow.size[0];
        self.flow.free[c] = 0.0;
        self.mass[c] = 0.0;
        for q in 0..19 {
            self.flow.now[(c / nx * 19 + q) * nx + c % nx] = 0.0;
        }
    }

    fn dense(&self, c: usize) -> f32 {
        1.0 + self.flow.moments(place(self.flow.size, c)).0
    }

    /// How full of water a cube is.
    pub fn full(&self, p: [usize; 3]) -> f32 {
        let c = self.flow.cell(p);
        match self.holds[c] {
            Holds::Water => 1.0,
            Holds::Skin => (self.mass[c] / self.dense(c)).clamp(0.0, 1.0),
            _ => 0.0,
        }
    }

    /// All the water there is.
    pub fn water(&self) -> f64 {
        let each = |c: usize| match self.holds[c] {
            Holds::Water => f64::from(self.dense(c)),
            Holds::Skin => f64::from(self.mass[c]),
            _ => 0.0,
        };
        (0..self.holds.len()).into_par_iter().map(each).sum::<f64>() + self.spare
    }

    pub fn step(&mut self) {
        let (n, sides) = (self.flow.size, self.flow.sides);
        let share = (self.spare / self.skin.len().max(1) as f64) as f32;
        self.spare -= f64::from(share) * self.skin.len() as f64;
        let (flow, holds, mass) = (&self.flow, &self.holds, &self.mass);
        let filled = |c: usize| mass[c] / self.dense(c);
        // What comes in from the air, and how much water each cube with a skin gains.
        let found: Vec<(f32, Vec<Patch>)> = self
            .skin
            .par_iter()
            .with_min_len(256)
            .map(|&c| {
                let c = c as usize;
                let p = place(n, c);
                let own = flow.load(&flow.now, p);
                let still = settled(0.0, flow.moments(p).1);
                let full = filled(c);
                let (mut gain, mut patches) = (0.0, vec![]);
                for q in 1..19 {
                    let back = opposite(q);
                    let air = Patch { at: (c % n[0]) as u32, way: q as u8, value: still[q] + still[back] - own[back] };
                    let (from, way) = match source(n, sides, p, q) {
                        Source::Cube(from, way) => (from, way),
                        Source::Wall(..) => {
                            if self.drains {
                                patches.push(air);
                            }
                            continue;
                        }
                    };
                    let d = flow.cell(from);
                    let part = match holds[d] {
                        Holds::Solid => continue,
                        Holds::Air => {
                            patches.push(air);
                            continue;
                        }
                        // Full, whatever the skin is: the water beside keeps its own count in its numbers.
                        Holds::Water => [1.0; 2],
                        Holds::Skin => [full, filled(d)],
                    };
                    gain += trade(part, flow.load(&flow.now, from)[way], own[back]);
                }
                (gain + share, patches)
            })
            .collect();
        let mut rows = vec![];
        rows.resize_with(n[1] * n[2], Vec::new);
        for (&c, (gain, patches)) in self.skin.iter().zip(found) {
            self.mass[c as usize] += gain;
            rows[c as usize / n[0]].extend(patches);
        }
        self.flow.step_wet(&rows);
        self.turn();
    }

    /// Full cubes with a skin become water and empty ones air, and their neighbours get a skin where one is missing.
    fn turn(&mut self) {
        let nx = self.flow.size[0];
        let (mut fills, mut dries) = (vec![], vec![]);
        const HALF: f32 = 0.5;
        for &c in &self.skin {
            let c = c as usize;
            let (mut air, mut water) = (false, false);
            for d in self.beside(c) {
                air |= self.holds[d] == Holds::Air;
                water |= self.holds[d] == Holds::Water;
            }
            // Water runs off the edge: a cube there never fills, so it takes in what comes and holds nothing back.
            if self.drains && self.edge(c) && self.mass[c] > HALF {
                self.gone += f64::from(self.mass[c] - HALF);
                self.mass[c] = HALF;
                continue;
            }
            match turn(self.mass[c] / self.dense(c), air, water) {
                Turn::Fills => fills.push(c),
                Turn::Dries => dries.push(c),
                Turn::Stays => {}
            }
        }
        let mut new = vec![];
        let mut over = vec![];
        // Where one fills beside one that dries, the one that dries has to stay, or water would touch air.
        dries.retain(|c| becomes(Holds::Skin, Turn::Dries, self.beside(*c).any(|d| fills.binary_search(&d).is_ok()), false) == Holds::Air);
        for &c in &fills {
            self.holds[c] = becomes(self.holds[c], Turn::Fills, false, false);
        }
        for &c in &fills {
            for d in self.beside(c) {
                if self.holds[d] != Holds::Air {
                    continue;
                }
                // It starts as the mean of the water round it.
                let (mut r, mut u, mut count) = (0.0, [0.0; 3], 0.0f32);
                for e in self.beside(d) {
                    if matches!(self.holds[e], Holds::Water | Holds::Skin) && !new.contains(&(e as u32)) {
                        let (dense, speed) = self.flow.moments(place(self.flow.size, e));
                        r += dense;
                        u = std::array::from_fn(|a| u[a] + speed[a]);
                        count += 1.0;
                    }
                }
                for (q, f) in settled(r / count, u.map(|x| x / count)).into_iter().enumerate() {
                    self.flow.now[(d / nx * 19 + q) * nx + d % nx] = f;
                }
                self.flow.free[d] = 1.0;
                self.holds[d] = becomes(Holds::Air, Turn::Stays, true, false);
                self.mass[d] = 0.0;
                new.push(d as u32);
            }
            over.push((c, self.mass[c] - self.dense(c)));
        }
        for &c in &dries {
            for d in self.beside(c) {
                if self.holds[d] == Holds::Water {
                    self.holds[d] = becomes(Holds::Water, Turn::Stays, false, true);
                    self.mass[d] = self.dense(d);
                    new.push(d as u32);
                }
            }
            over.push((c, self.mass[c]));
            self.holds[c] = Holds::Air;
            self.dry(c);
        }
        // What was too much or too little goes to the skin beside.
        for (c, much) in over {
            let mut near: Vec<usize> = self.beside(c).filter(|d| self.holds[*d] == Holds::Skin).collect();
            near.sort_unstable();
            near.dedup();
            if near.is_empty() {
                self.spare += f64::from(much);
            }
            for d in &near {
                self.mass[*d] += much / near.len() as f32;
            }
        }
        self.skin.extend(new);
        self.skin.retain(|c| self.holds[*c as usize] == Holds::Skin);
        self.skin.sort_unstable();
        self.skin.dedup();
    }
}

fn place(n: [usize; 3], c: usize) -> [usize; 3] {
    [c % n[0], c / n[0] % n[1], c / n[0] / n[1]]
}

