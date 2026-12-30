//! Water that lies in a part, sloshes in it and pours out of it.

use super::plan;
use super::stream::{Fluid, times, turned};
use super::warm::thin;
use super::water::Holds;
use super::wet::Wet;
use super::{Setup, Side};
use crate::{Grid, Mesh, Refusal, Stop, fill};

/// Water at the start: all that can be reached from a place in the part without rising over a level.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Filled {
    pub at: [f64; 3],
    /// How far up, in metres along `up` from the drawing's origin.
    pub level: f64,
}

pub struct Pour<'a> {
    pub part: &'a Mesh,
    pub fluid: Fluid,
    /// Which way is up at the start, in the drawing.
    pub up: [f64; 3],
    pub water: &'a [Filled],
    /// Which way is up after so many seconds, for a part that is tipped. It has to be tipped slowly: that the part itself
    /// swings round is left out.
    pub tipped: &'a (dyn Fn(f64) -> [f64; 3] + Sync),
    pub seconds: f64,
    /// Pictures a second.
    pub pictures: f64,
    /// The thinnest wall or narrowest gap, in metres.
    pub gap: f64,
    /// How many cubes there may be. Each takes about 170 bytes.
    pub cubes: u64,
}

#[derive(Debug, Clone)]
pub struct Picture {
    pub seconds: f64,
    /// Cubic metres that have left the box, which is the part with some space round it.
    pub gone: f64,
    /// How full of water each cube is, x fastest: 255 is full.
    pub full: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct Poured {
    /// In the axes that `turn` leads to, with x up at the start. `turn` has the drawing's axes in its columns.
    pub grid: Grid,
    pub turn: [[f64; 3]; 3],
    pub pictures: Vec<Picture>,
    /// Cubic metres at the start, and how much of that nothing accounts for at the end, as a share.
    pub water: f64,
    pub unaccounted: f64,
    pub steps: u64,
}

const GRAVITY: f64 = 9.81;
/// Round the part on every side, in lengths of its longest side.
const SPACE: f64 = 0.25;
/// Of water that falls as far as half the box is high, in cubes a step.
const FAST: f64 = 0.07;

fn unit(v: [f64; 3]) -> Option<[f64; 3]> {
    let long = v.iter().map(|x| x * x).sum::<f64>().sqrt();
    (long.is_finite() && long > 0.0).then(|| v.map(|x| x / long))
}

impl Pour<'_> {
    pub fn run(&self, stop: &Stop) -> Result<Poured, Refusal> {
        let Fluid { density, viscosity, sound } = self.fluid;
        if ![density, viscosity, sound].iter().all(|x| x.is_finite() && *x > 0.0) {
            return Err(Refusal::Unusable("the fluid"));
        }
        if ![self.seconds, self.pictures, self.gap].iter().all(|x| x.is_finite() && *x > 0.0) {
            return Err(Refusal::Unusable("the time or the gap"));
        }
        let up = unit(self.up).ok_or(Refusal::Unusable("the way up"))?;
        let turn = turned(up);
        let part = Mesh { points: self.part.points.iter().map(|p| times(&turn, *p)).collect(), triangles: self.part.triangles.clone() };
        let (low, high) = super::warm::bounds(std::iter::once(&part));
        let long = (0..3).map(|a| high[a] - low[a]).fold(0.0, f64::max);
        if !(long.is_finite() && long > 0.0) {
            return Err(Refusal::Empty);
        }
        let room: [f64; 3] = std::array::from_fn(|a| high[a] - low[a] + 2.0 * SPACE * long);
        let blocks: f64 = room.iter().map(|r| r / long + 0.1).product();
        let gap = (1000.0 * self.gap / long) as u32;
        let across = plan::wet(gap, (self.cubes as f64 / blocks) as u32).ok_or(Refusal::TooLarge)?;
        let side = long / f64::from(across);
        let before = (SPACE * f64::from(across)).ceil();
        let grid = Grid {
            cells: room.map(|r| (r / side).ceil() as u32 + 1),
            side,
            origin: low.map(|x| x - before * side),
        };
        let filled = fill(&part, &grid)?;
        if thin(&filled, &grid) {
            return Err(Refusal::Thin);
        }
        // The surface of water needs whole cubes, so walls are stepped here.
        let solid: Vec<f32> = filled.everywhere(&grid).into_iter().map(|f| if f >= 0.5 { 1.0 } else { 0.0 }).collect();
        let size = grid.cells.map(|n| n as usize);
        let cell = |p: [usize; 3]| p[0] + size[0] * (p[1] + size[1] * p[2]);
        let place = |c: usize| [c % size[0], c / size[0] % size[1], c / size[0] / size[1]];
        let edge = |p: [usize; 3]| (0..3).any(|a| p[a] == 0 || p[a] + 1 == size[a]);
        let middle = |p: [usize; 3]| p.map(|x| x as f64 + 0.5);

        // Of each cube: the level of the water in it, in cubes from the bottom of the box.
        let mut level = vec![0.0f64; solid.len()];
        for w in self.water {
            let at = times(&turn, w.at);
            let top = (w.level - grid.origin[0]) / side;
            let p: [f64; 3] = std::array::from_fn(|a| (at[a] - grid.origin[a]) / side);
            if (0..3).any(|a| !(p[a] >= 0.0 && p[a] < size[a] as f64)) || !top.is_finite() {
                return Err(Refusal::Outside);
            }
            let mut left = vec![cell(p.map(|x| x as usize))];
            let mut any = false;
            while let Some(c) = left.pop() {
                let p = place(c);
                if solid[c] >= 0.5 || level[c] >= top || p[0] as f64 >= top {
                    continue;
                }
                if edge(p) {
                    // It runs out before anything has moved.
                    return Err(Refusal::Leaks(std::array::from_fn(|a| grid.origin[a] + middle(p)[a] * side)));
                }
                any = true;
                level[c] = top;
                let step = [1, size[0], size[0] * size[1]];
                left.extend((0..3).flat_map(|a| [c - step[a], c + step[a]]));
            }
            if !any {
                return Err(Refusal::Blocked);
            }
        }
        if self.water.is_empty() {
            return Err(Refusal::Empty);
        }

        let speed = (GRAVITY * room[0]).sqrt();
        let second = FAST * side / speed;
        let gravity = GRAVITY * second * second / side;
        let push = |up: [f64; 3]| times(&turn, up).map(|x| (-gravity * x) as f32);
        let mut wet = Wet::new(
            &Setup {
                size,
                sides: [[Side::Wall; 2]; 3],
                fill: Some(&solid),
                part: None,
                wall: &|_, _, _| [0.0; 3],
                tau: (3.0 * viscosity * second / (side * side) + 0.5) as f32,
                push: push(up),
                whirls: 0.1,
                start: &|_| [0.0; 3],
            },
            &|p| {
                let deep = level[cell(p)] - p[0] as f64;
                (deep.clamp(0.0, 1.0) as f32, (3.0 * gravity * (deep - 0.5).max(0.0)) as f32)
            },
        );
        wet.drains = true;
        let start = wet.water();
        let volume = side.powi(3);
        let steps = (self.seconds / second).ceil() as u64;
        let every = ((1.0 / self.pictures / second) as u64).max(1);
        let mut pictures = vec![];
        for n in 0..=steps {
            if n % every == 0 || n == steps {
                let full = (0..solid.len()).map(|c| (255.0 * wet.full(place(c))).round() as u8).collect();
                pictures.push(Picture { seconds: n as f64 * second, gone: wet.gone * volume, full });
            }
            if n == steps {
                break;
            }
            if stop.is_set() {
                return Err(Refusal::Stopped);
            }
            wet.flow.push = push(unit((self.tipped)(n as f64 * second)).ok_or(Refusal::Unusable("the way up"))?);
            wet.step();
        }
        let end = wet.water() + wet.gone;
        if !end.is_finite() || wet.holds.contains(&Holds::Water) && !wet.flow.force[0][0].is_finite() {
            return Err(Refusal::NotSettled(1.0));
        }
        Ok(Poured { grid, turn, pictures, water: start * volume, unaccounted: end / start - 1.0, steps })
    }
}
