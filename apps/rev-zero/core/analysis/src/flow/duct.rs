//! Air or water through a part: how fast it goes inside, and the pressure it costs.

use super::plan::{self, Ask, Kind, Next, Refused};
use super::stream::beside;
use super::{Flow, Fluid, Setup, Side};
use crate::{Grid, Mesh, Refusal, Stop, fill};
use std::collections::BTreeSet;

/// Where the channel of a part ends. It has to end flat at one side of the box round the part.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Opening {
    /// Any place in the middle of the opening, in metres.
    pub at: [f64; 3],
    /// What is pushed in here. Without, it is open to the outside.
    pub pushed: Option<Pushed>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Pushed {
    /// Cubic metres a second.
    Volume(f64),
    /// Metres a second, the mean over the opening, and where it goes. What only runs along the opening does not come in.
    Stream([f64; 3]),
}

impl Pushed {
    /// Cubic metres a second, through an opening of so many square metres in this side of the box.
    fn volume(self, area: f64, axis: usize, far: bool) -> f64 {
        match self {
            Self::Volume(volume) => volume,
            Self::Stream(speed) => area * if far { -speed[axis] } else { speed[axis] },
        }
    }
}

pub struct Duct<'a> {
    pub part: &'a Mesh,
    pub fluid: Fluid,
    pub openings: &'a [Opening],
    /// How many cubes there may be. Each takes about 160 bytes.
    pub cubes: u64,
}

#[derive(Debug, Clone)]
pub struct Ducted {
    /// Cubes across the narrowest opening.
    pub across: u32,
    /// In that opening.
    pub reynolds: f64,
    /// For each opening: the pressure in it, in pascals over that of the outside, and the cubic metres a second that come
    /// in, or go out where that is negative.
    pub pressure: Vec<f64>,
    pub through: Vec<f64>,
    pub settled: bool,
    pub steps: u64,
    /// The channel, with the straight pieces put before and behind it.
    pub grid: Grid,
    /// Of each cube, x fastest: metres a second, and pascals over that of the outside. Solid ones have 0.
    pub speeds: Vec<[f32; 3]>,
    pub pressures: Vec<f32>,
    /// Whether nothing flows through a cube, because it is the part or lies outside of the channel.
    pub solid: Vec<bool>,
}

impl Ducted {
    /// What the cubes round points on the walls say, see [`beside`].
    pub fn at_walls(&self, points: &[[f64; 3]], of: &(dyn Fn(usize) -> f32 + Sync)) -> Vec<Option<f32>> {
        beside(&self.grid, &|cube| self.solid[cube], points, of)
    }
}

/// Straight pieces before and behind the part, in widths of the opening.
const STRAIGHT: f64 = 2.0;
/// Mean speed in the narrowest opening, in cubes a step. In the middle of a pipe it is twice that. Thick fluids need much
/// pressure, which would squeeze them here as it does not in the world, so they go slower.
fn pace(reynolds: f64) -> f64 {
    (0.0045 * reynolds.sqrt()).clamp(0.002, 0.05)
}

/// The channel laid out in cubes.
struct Channel {
    grid: Grid,
    fill: Vec<f32>,
    /// For each opening: its axis, whether it is at the far side, and the cubes of its mouth in the part itself.
    mouths: Vec<(usize, bool, Vec<usize>)>,
}

fn place(size: [usize; 3], c: usize) -> [usize; 3] {
    [c % size[0], c / size[0] % size[1], c / size[0] / size[1]]
}

fn cell(size: [usize; 3], p: [usize; 3]) -> usize {
    p[0] + size[0] * (p[1] + size[1] * p[2])
}

/// All that can be reached from `from`, over the faces of free cubes, along the axes that `along` allows.
fn flood(size: [usize; 3], fill: &[f32], from: usize, along: [bool; 3], seen: &mut [bool]) -> Vec<usize> {
    let mut found = vec![];
    let mut left = vec![from];
    while let Some(c) = left.pop() {
        if seen[c] || fill[c] >= 0.5 {
            continue;
        }
        seen[c] = true;
        found.push(c);
        let p = place(size, c);
        for a in (0..3).filter(|a| along[*a]) {
            let step = [1, size[0], size[0] * size[1]][a];
            if p[a] > 0 {
                left.push(c - step);
            }
            if p[a] + 1 < size[a] {
                left.push(c + step);
            }
        }
    }
    found
}

impl Duct<'_> {
    fn bounds(&self) -> ([f64; 3], [f64; 3]) {
        let bound = |pick: fn(f64, f64) -> f64, from: f64| {
            self.part.points.iter().fold([from; 3], |b, p| std::array::from_fn(|a| pick(b[a], p[a])))
        };
        (bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY))
    }

    /// The side of the box nearest to each opening: its axis, and whether it is the far one.
    fn sides(&self) -> Result<Vec<(usize, bool)>, Refusal> {
        let (low, high) = self.bounds();
        let longest = (0..3).map(|a| high[a] - low[a]).fold(0.0, f64::max);
        let mut sides = vec![];
        for o in self.openings {
            let away = |(a, far): &(usize, bool)| (o.at[*a] - if *far { high[*a] } else { low[*a] }).abs();
            let near = (0..6).map(|s| (s / 2, s % 2 == 1)).min_by(|x, y| away(x).total_cmp(&away(y)));
            match near {
                Some(side) if away(&side) <= 0.02 * longest => sides.push(side),
                _ => return Err(Refusal::Outside),
            }
        }
        // One side of the box is either pushed or open.
        for (i, a) in sides.iter().enumerate() {
            for (j, b) in sides.iter().enumerate() {
                if a == b && self.openings[i].pushed.is_some() != self.openings[j].pushed.is_some() {
                    return Err(Refusal::Unusable("a side with both a pushed and an open end"));
                }
            }
        }
        Ok(sides)
    }

    /// Lays cubes of `side` over the part, puts a straight piece of `more` cubes on each opening, and fills up all that the
    /// flow cannot reach.
    fn lay(&self, side: f64, more: usize) -> Result<Channel, Refusal> {
        let sides = self.sides()?;
        let (low, high) = self.bounds();
        let own: [usize; 3] = std::array::from_fn(|a| (((high[a] - low[a]) / side - 1e-6).ceil() as usize).max(1));
        // The last layer that the part fills from end to end. What is behind it goes on like it.
        let last: [usize; 3] = std::array::from_fn(|a| (((high[a] - low[a]) / side + 1e-6) as usize).clamp(1, own[a]) - 1);
        let grid = Grid { cells: own.map(|n| n as u32), side, origin: low };
        let bare = fill(self.part, &grid)?.everywhere(&grid);
        let extra = |a: usize, far: bool| if sides.contains(&(a, far)) { more } else { 0 };
        let before: [usize; 3] = std::array::from_fn(|a| extra(a, false));
        let size: [usize; 3] = std::array::from_fn(|a| {
            before[a] + if extra(a, true) > 0 { last[a] + 1 + more } else { own[a] }
        });
        let mut all: Vec<f32> = (0..size[0] * size[1] * size[2])
            .map(|c| {
                let p = place(size, c);
                let from = std::array::from_fn(|a| {
                    let inside = p[a].saturating_sub(before[a]);
                    if extra(a, true) > 0 { inside.min(last[a]) } else { inside }
                });
                bare[cell(own, from)]
            })
            .collect();
        let grid = Grid {
            cells: size.map(|n| n as u32),
            side,
            origin: std::array::from_fn(|a| low[a] - before[a] as f64 * side),
        };

        let mut mouths = vec![];
        let mut ends = vec![false; all.len()];
        for (o, (axis, far)) in self.openings.iter().zip(&sides) {
            let at = |layer: usize| {
                let mut p: [usize; 3] =
                    std::array::from_fn(|a| (((o.at[a] - grid.origin[a]) / side).max(0.0) as usize).min(size[a] - 1));
                p[*axis] = layer;
                cell(size, p)
            };
            let across = [0, 1, 2].map(|a| a != *axis);
            let (inside, outer) = if *far { (before[*axis] + last[*axis], size[*axis] - 1) } else { (before[*axis], 0) };
            let mouth = flood(size, &all, at(inside), across, &mut vec![false; all.len()]);
            flood(size, &all, at(outer), across, &mut ends);
            if mouth.is_empty() {
                return Err(Refusal::Blocked);
            }
            mouths.push((*axis, *far, mouth));
        }
        let mut reached = vec![false; all.len()];
        flood(size, &all, mouths[0].2[0], [true; 3], &mut reached);
        // A cube cut by the wall of the channel keeps its share, because that says where the wall is. All others that the flow
        // does not reach count as full, the empty ones outside of the part too.
        let beside = |p: [usize; 3]| {
            (0..27).any(|s| {
                let q: [usize; 3] = std::array::from_fn(|a| (p[a] + [s % 3, s / 3 % 3, s / 9][a]).saturating_sub(1).min(size[a] - 1));
                reached[cell(size, q)]
            })
        };
        for (c, there) in reached.iter().enumerate() {
            let p = place(size, c);
            if !there {
                if all[c] < 0.5 || !beside(p) {
                    all[c] = 1.0;
                }
            } else if !ends[c] && (0..3).any(|a| p[a] == 0 || p[a] + 1 == size[a]) {
                // It got out where there is no opening.
                return Err(Refusal::Leaks(std::array::from_fn(|a| grid.origin[a] + (p[a] as f64 + 0.5) * side)));
            }
        }
        if mouths.iter().any(|(.., mouth)| !reached[mouth[0]]) {
            return Err(Refusal::Blocked);
        }
        Ok(Channel { grid, fill: all, mouths })
    }

    /// Works it out. It ends as soon as the pressure has settled.
    pub fn run(&self, stop: &Stop) -> Result<Ducted, Refusal> {
        let Fluid { density, viscosity, sound } = self.fluid;
        if ![density, viscosity, sound].iter().all(|x| x.is_finite() && *x > 0.0) {
            return Err(Refusal::Unusable("the fluid"));
        }
        if self.openings.iter().all(|o| o.pushed.is_some()) || self.openings.iter().all(|o| o.pushed.is_none()) {
            return Err(Refusal::Unusable("the openings: one has to be pushed and one open"));
        }
        let (low, high) = self.bounds();
        let longest = (0..3).map(|a| high[a] - low[a]).fold(0.0, f64::max);
        if !(longest.is_finite() && longest > 0.0) {
            return Err(Refusal::Empty);
        }

        // A rough look first, to find how wide the openings are.
        let rough = self.lay(longest / 96.0, 1)?;
        // With what is free of the cubes at its edge, which the wall cuts.
        let area = |ch: &Channel, m: usize| {
            let (axis, _, mouth) = &ch.mouths[m];
            let size = ch.grid.cells.map(|n| n as usize);
            let mut all: BTreeSet<usize> = BTreeSet::new();
            for c in mouth {
                let p = place(size, *c);
                for step in 0..9 {
                    let mut q = p;
                    for (a, step) in [(axis + 1) % 3, (axis + 2) % 3].into_iter().zip([step % 3, step / 3]) {
                        q[a] = (p[a] + step).saturating_sub(1).min(size[a] - 1);
                    }
                    all.insert(cell(size, q));
                }
            }
            all.iter().map(|c| 1.0 - f64::from(ch.fill[*c]).min(1.0)).sum::<f64>() * ch.grid.side * ch.grid.side
        };
        let areas: Vec<f64> = (0..self.openings.len()).map(|m| area(&rough, m)).collect();
        let narrow = areas.iter().copied().fold(f64::INFINITY, f64::min);
        let width = (4.0 * narrow / std::f64::consts::PI).sqrt();
        let volume = |ch: &Channel, m: usize| {
            let (axis, far, _) = ch.mouths[m];
            self.openings[m].pushed.map(|pushed| pushed.volume(area(ch, m), axis, far))
        };
        let comes: Vec<f64> = (0..self.openings.len()).filter_map(|m| volume(&rough, m)).collect();
        if !comes.iter().all(|q| q.is_finite() && *q > 0.0) {
            return Err(Refusal::Unusable("a stream that does not go into the part"));
        }
        let speed = comes.iter().sum::<f64>() / narrow;
        let reynolds = speed * width / viscosity;
        let up = |x: f64| x.ceil() as u32;
        let room: f64 = (0..3)
            .map(|a| {
                let ends = rough.mouths.iter().map(|m| (m.0, m.1)).collect::<BTreeSet<_>>();
                (high[a] - low[a]) / width + STRAIGHT * ends.iter().filter(|m| m.0 == a).count() as f64 + 0.25
            })
            .product();
        let ask = Ask { reynolds: up(reynolds), mach: up(1000.0 * speed / sound), block: (self.cubes as f64 / room) as u32 };
        let choice = plan::choose(ask).map_err(|why| match why {
            Refused::Squeezed => Refusal::TooFast,
            Refused::TooLarge => Refusal::TooLarge,
        })?;
        // How wrong a fast flow through a duct comes out has not been measured, so nothing is said.
        if choice.kind == Kind::Fast {
            return Err(Refusal::TooFast);
        }

        let side = width / f64::from(choice.across);
        let channel = self.lay(side, (STRAIGHT * f64::from(choice.across)) as usize)?;
        let size = channel.grid.cells.map(|n| n as usize);
        let cells = channel.fill.len();
        let mut sides = [[Side::Wall; 2]; 3];
        // How fast the air comes in at each pushed opening, in cubes a step.
        let mean = pace(reynolds);
        let quicker = mean / speed;
        let mut blows = [[0.0f32; 2]; 3];
        let mut comes = vec![0.0f32; cells];
        for (m, (axis, far, mouth)) in channel.mouths.iter().enumerate() {
            if let Some(q) = volume(&channel, m) {
                let inwards = if *far { -1.0 } else { 1.0 };
                let free = mouth.len() as f64 * side * side;
                blows[*axis][usize::from(*far)] = 1.0;
                for c in mouth {
                    let mut p = place(size, *c);
                    p[*axis] = if *far { size[*axis] - 1 } else { 0 };
                    comes[cell(size, p)] = (inwards * q / free * quicker) as f32;
                }
            } else {
                sides[*axis][usize::from(*far)] = Side::Out;
            }
        }
        let wall = |axis: usize, far: bool, p: [usize; 3]| {
            let mut u = [0.0; 3];
            if blows[axis][usize::from(far)] > 0.0 {
                u[axis] = comes[cell(size, p)];
            }
            u
        };
        let mut flow = Flow::new(&Setup {
            size,
            sides,
            fill: Some(&channel.fill),
            part: None,
            wall: &wall,
            tau: (3.0 * viscosity * (mean * side / speed) / (side * side) + 0.5) as f32,
            push: [0.0; 3],
            whirls: 0.0,
            start: &|_| [0.0; 3],
        });

        let pressing = density * speed * speed / (mean * mean) / 3.0;
        // In the opening itself, which lies on the face of a cube, or inside one: between two layers of cubes, as far as it is.
        let pressure = |flow: &Flow, m: usize| {
            let (axis, far, mouth) = &channel.mouths[m];
            let edge = (if *far { high[*axis] } else { low[*axis] } - channel.grid.origin[*axis]) / side - 0.5;
            let layer = (edge.floor().max(0.0) as usize).min(size[*axis] - 2);
            let mean = |layer: usize| {
                let there = |c: &usize| {
                    let mut p = place(size, *c);
                    p[*axis] = layer;
                    p
                };
                let sum: f64 = mouth.iter().map(|c| f64::from(flow.moments(there(c)).0)).sum();
                sum / mouth.len() as f64 * pressing
            };
            mean(layer) + (edge - layer as f64) * (mean(layer + 1) - mean(layer))
        };
        let through = |flow: &Flow, m: usize| {
            let (axis, far, mouth) = &channel.mouths[m];
            let sum: f64 = mouth.iter().map(|c| flow.moments(place(size, *c))).map(|(r, u)| f64::from((1.0 + r) * u[*axis])).sum();
            sum * side * side / quicker * if *far { -1.0 } else { 1.0 }
        };
        let first = self.openings.iter().position(|o| o.pushed.is_some()).unwrap_or(0);
        let outer = self.openings.iter().position(|o| o.pushed.is_none()).unwrap_or(0);
        let steps = (2.0 * f64::from(choice.across) / mean) as u32;
        let (mut cost, mut count) = (0.0, 0);
        let settled = loop {
            for _ in 0..steps {
                if stop.is_set() {
                    return Err(Refusal::Stopped);
                }
                flow.step();
            }
            count += 1;
            let now = pressure(&flow, first) - pressure(&flow, outer);
            let change = if count == 1 { 1.0 } else { (now - cost) / cost };
            cost = now;
            match plan::next(change, 0.002, count, 4, 60) {
                Next::More => {}
                Next::Settled => break true,
                Next::Unsettled if cost.is_finite() => break false,
                Next::Unsettled => return Err(Refusal::NotSettled(1.0)),
            }
        };
        let faster = (1.0 / quicker) as f32;
        // The outside is what the open ends have, so that the straight pieces put there cost nothing.
        let outside = pressure(&flow, outer);
        let seen = |c: usize| flow.moments(place(size, c));
        let solid = |c: usize| channel.fill[c] >= 0.5;
        Ok(Ducted {
            across: choice.across,
            reynolds,
            pressure: (0..self.openings.len()).map(|m| pressure(&flow, m) - outside).collect(),
            through: (0..self.openings.len()).map(|m| through(&flow, m)).collect(),
            settled,
            steps: flow.steps,
            speeds: (0..cells).map(|c| seen(c).1.map(|x| x * faster)).collect(),
            pressures: (0..cells).map(|c| if solid(c) { 0.0 } else { (f64::from(seen(c).0) * pressing - outside) as f32 }).collect(),
            solid: (0..cells).map(solid).collect(),
            grid: channel.grid,
        })
    }
}
