//! Warm parts in still air: how hot they get when the air that they warm rises and carries the heat away.

use super::heat::{Heat, Warmth};
use super::plan::{self, Next, Refused, Warm};
use super::stream::{times, turned};
use super::{AIR, Flow, Fluid, Setup, Side};
use crate::{Fill, Grid, Mesh, Refusal, Stop, fill};

/// What a fluid does with heat.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Carrier {
    pub fluid: Fluid,
    /// Watts a metre and kelvin.
    pub conducts: f64,
    /// Joules a kilogram and kelvin.
    pub holds: f64,
    /// How much of itself it swells for each kelvin.
    pub swells: f64,
}

/// Dry, at 20 °C and sea level.
pub const STILL_AIR: Carrier = Carrier { fluid: AIR, conducts: 0.0257, holds: 1006.0, swells: 1.0 / 293.15 };

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Gives {
    /// Lets no heat through, such as a shade of plastic or wood.
    Nothing,
    /// So many watts, evenly over its surface.
    Watts(f64),
    /// As many as it takes to stay so many kelvins warmer than the air outside.
    Warmer(f64),
}

pub struct Rising<'a> {
    /// The parts must not overlap.
    pub parts: &'a [(&'a Mesh, Gives)],
    pub air: Carrier,
    /// Which way is up in the drawing.
    pub up: [f64; 3],
    /// The narrowest gap that air has to get through, in metres, such as a vent.
    pub gap: Option<f64>,
    /// How many cubes there may be. Each takes about 220 bytes.
    pub cubes: u64,
}

/// What became of a part. Kelvins count from the air outside.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Warmed {
    pub watts: f64,
    /// Over its surface: the mean, and the hottest place.
    pub mean: f64,
    pub hottest: f64,
}

#[derive(Debug, Clone)]
pub struct Risen {
    /// Cubes along the longest warm part.
    pub across: u32,
    pub rayleigh: f64,
    /// In the order of the parts.
    pub parts: Vec<Warmed>,
    pub settled: bool,
    /// Heat that is still warming up the air in the box, as a share of all that is given.
    pub kept: f64,
    pub steps: u64,
    /// The box, with x going up. `turn` has the drawing's axes in its columns.
    pub grid: Grid,
    pub turn: [[f64; 3]; 3],
    /// Of each cube, x fastest: metres a second, and kelvins. Solid ones have 0.
    pub speeds: Vec<[f32; 3]>,
    pub warmth: Vec<f32>,
}

const GRAVITY: f64 = 9.81;
/// Space below the parts, above them and to each side, in lengths of the longest side.
const BELOW: f64 = 0.5;
const ABOVE: f64 = 1.0;
const BESIDE: f64 = 0.75;
/// The speed that air would reach by rising past all parts with nothing in its way, in cubes a step.
const FAST: f64 = 0.1;

struct Turned {
    parts: Vec<Mesh>,
    low: [f64; 3],
    high: [f64; 3],
    /// Of the parts that are warm: the longest side, and the surface.
    long: f64,
    area: f64,
}

pub(super) fn bounds<'a>(parts: impl Iterator<Item = &'a Mesh>) -> ([f64; 3], [f64; 3]) {
    parts.flat_map(|m| &m.points).fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(l, h), p| {
        (std::array::from_fn(|a| l[a].min(p[a])), std::array::from_fn(|a| h[a].max(p[a])))
    })
}

fn surface(m: &Mesh) -> f64 {
    let one = |t: &[u32; 3]| {
        let [a, b, c] = t.map(|i| m.points[i as usize]);
        let (u, v): ([f64; 3], [f64; 3]) = (std::array::from_fn(|i| b[i] - a[i]), std::array::from_fn(|i| c[i] - a[i]));
        let n: [f64; 3] = std::array::from_fn(|i| u[(i + 1) % 3] * v[(i + 2) % 3] - u[(i + 2) % 3] * v[(i + 1) % 3]);
        0.5 * n.iter().map(|x| x * x).sum::<f64>().sqrt()
    };
    m.triangles.iter().map(one).sum()
}

/// Whether some of a part would be lost, because it is thinner than a cube: a hundredth of it lies where no cube is solid.
pub(super) fn thin(part: &Fill, grid: &Grid) -> bool {
    let n = grid.cells.map(|n| n as usize);
    let every = part.everywhere(grid);
    let solid = |p: [usize; 3]| every[p[0] + n[0] * (p[1] + n[1] * p[2])] >= 0.5;
    let near = |c: usize| {
        let p = [c % n[0], c / n[0] % n[1], c / n[0] / n[1]];
        (0..27).any(|s| solid(std::array::from_fn(|a| (p[a] + [s % 3, s / 3 % 3, s / 9][a]).saturating_sub(1).min(n[a] - 1))))
    };
    let (mut all, mut lost) = (0.0, 0.0);
    for (c, f) in part.cubes.iter().zip(&part.full) {
        all += f64::from(*f);
        if !near(*c as usize) {
            lost += f64::from(*f);
        }
    }
    lost > 0.01 * all || all == 0.0
}

impl Rising<'_> {
    fn rayleigh(&self, long: f64, kelvins: f64) -> f64 {
        let c = &self.air;
        let spread = c.conducts / (c.fluid.density * c.holds);
        GRAVITY * c.swells * kelvins * long.powi(3) / (c.fluid.viscosity * spread)
    }

    /// How warm the parts will get, roughly: as a ball in the open would (Churchill). Only sets the pace.
    fn guess(&self, t: &Turned) -> f64 {
        let mut kelvins = self.parts.iter().map(|p| if let Gives::Warmer(k) = p.1 { k } else { 0.0 }).fold(0.0, f64::max);
        let watts: f64 = self.parts.iter().map(|p| if let Gives::Watts(w) = p.1 { w } else { 0.0 }).sum();
        if watts > 0.0 {
            let mut k = 10.0;
            for _ in 0..30 {
                let carried = self.air.conducts / t.long * (2.0 + 0.45 * self.rayleigh(t.long, k).powf(0.25));
                k = watts / (carried * t.area);
            }
            kelvins = kelvins.max(k);
        }
        kelvins
    }

    /// Works it out. It ends as soon as the warmth has settled.
    pub fn run(&self, stop: &Stop) -> Result<Risen, Refusal> {
        let Carrier { fluid, conducts, holds, swells } = self.air;
        if ![fluid.density, fluid.viscosity, fluid.sound, conducts, holds, swells].iter().all(|x| x.is_finite() && *x > 0.0) {
            return Err(Refusal::Unusable("the fluid"));
        }
        let up = self.up.iter().map(|x| x * x).sum::<f64>().sqrt();
        if !(up.is_finite() && up > 0.0) {
            return Err(Refusal::Unusable("the way up"));
        }
        let given = |g: &Gives| match g {
            Gives::Nothing => None,
            Gives::Watts(x) | Gives::Warmer(x) => Some(*x),
        };
        let warm = || self.parts.iter().filter_map(|p| given(&p.1));
        if warm().count() == 0 || !warm().all(|x| x.is_finite() && x > 0.0) || self.parts.len() > 200 {
            return Err(Refusal::Unusable("the heat"));
        }
        let turn = turned(self.up.map(|x| x / up));
        let parts: Vec<Mesh> = self
            .parts
            .iter()
            .map(|(m, _)| Mesh { points: m.points.iter().map(|p| times(&turn, *p)).collect(), triangles: m.triangles.clone() })
            .collect();
        let (low, high) = bounds(parts.iter());
        let hot = || parts.iter().zip(self.parts).filter(|(_, p)| p.1 != Gives::Nothing).map(|(m, _)| m);
        let (l, h) = bounds(hot());
        let long = (0..3).map(|a| h[a] - l[a]).fold(0.0, f64::max);
        if !(long.is_finite() && long > 0.0) {
            return Err(Refusal::Empty);
        }
        let area = hot().map(surface).sum();
        let t = Turned { parts, low, high, long, area };
        // The pace is set by a guess. If they get so much warmer that the air is too fast for
        // its cubes, or its warm layer too thin for them, it is done once more.
        let mut kelvins = self.guess(&t);
        for _ in 0..4 {
            let risen = self.at_pace(&t, turn, kelvins, stop)?;
            let warm = risen.parts.iter().zip(self.parts).filter(|(_, p)| p.1 != Gives::Nothing);
            let real = warm.map(|(w, _)| w.mean).fold(0.0, f64::max);
            if !real.is_finite() {
                return Err(Refusal::NotSettled(1.0));
            }
            let rayleigh = self.rayleigh(long, real);
            if real < 2.0 * kelvins && plan::layered(rayleigh.ceil() as u32, risen.across) {
                return Ok(Risen { rayleigh, ..risen });
            }
            kelvins = 1.2 * real;
        }
        Err(Refusal::NotSettled(1.0))
    }

    fn at_pace(&self, t: &Turned, turn: [[f64; 3]; 3], kelvins: f64, stop: &Stop) -> Result<Risen, Refusal> {
        let Carrier { fluid: Fluid { density, viscosity, sound }, conducts, holds, swells } = self.air;
        let (low, high) = (t.low, t.high);
        let rayleigh = self.rayleigh(t.long, kelvins);
        let whole = (0..3).map(|a| high[a] - low[a]).fold(0.0, f64::max);
        let speed = (GRAVITY * swells * kelvins * (high[0] - low[0])).sqrt();
        let space = [[BELOW, ABOVE], [BESIDE; 2], [BESIDE; 2]];
        let room: [f64; 3] = std::array::from_fn(|a| (space[a][0] + space[a][1]) * whole + high[a] - low[a]);
        let blocks: f64 = room.iter().map(|r| r / t.long).product();
        let up = |x: f64| x.ceil() as u32;
        let ask = Warm {
            rayleigh: up(rayleigh),
            mach: up(1000.0 * speed / sound),
            gap: self.gap.map_or(u32::MAX, |g| (1000.0 * g / t.long) as u32),
            block: (self.cubes as f64 / blocks) as u32,
        };
        let across = plan::warm(ask).map_err(|why| match why {
            Refused::Squeezed => Refusal::TooFast,
            Refused::TooLarge => Refusal::TooLarge,
        })?;

        let side = t.long / f64::from(across);
        let half = [1, 2].map(|a| (0.5 * room[a] / side).ceil());
        let middle = |a: usize| 0.5 * (low[a] + high[a]);
        let below = (space[0][0] * whole / side).ceil();
        let grid = Grid {
            cells: [(below + (high[0] - low[0] + space[0][1] * whole) / side).ceil() as u32, 2 * half[0] as u32, 2 * half[1] as u32],
            side,
            origin: [low[0] - below * side, middle(1) - half[0] * side, middle(2) - half[1] * side],
        };
        let full = grid.cells.map(|n| n as usize);
        let place = |c: usize, n: [usize; 3]| [c % n[0], c / n[0] % n[1], c / n[0] / n[1]];
        let cell = |p: [usize; 3]| p[0] + full[0] * (p[1] + full[1] * p[2]);
        let mut solid = vec![0.0f32; full[0] * full[1] * full[2]];
        // Whoever fills the most of a cube has it.
        let mut owner = vec![(0u8, 0.0f32); solid.len()];
        for (n, m) in t.parts.iter().enumerate() {
            let one = fill(m, &grid)?;
            if thin(&one, &grid) {
                return Err(Refusal::Thin);
            }
            for (c, f) in one.everywhere(&grid).into_iter().enumerate() {
                solid[c] = (solid[c] + f).min(1.0);
                if f > owner[c].1 {
                    owner[c] = (n as u8 + 1, f);
                }
            }
        }
        let alike = |a: u8, b: u8| {
            let gives = |n: u8| (n > 0).then(|| self.parts[n as usize - 1].1);
            a == b || gives(a) == Some(Gives::Nothing) && gives(b) == Some(Gives::Nothing)
        };
        // Air rises alike on both sides of what is its own mirror image, so half of it will do.
        let skip = [0, 1, 2].map(|a| {
            let mirrored = a > 0
                && (0..solid.len()).all(|c| {
                    let mut p = place(c, full);
                    p[a] = full[a] - 1 - p[a];
                    let d = cell(p);
                    (solid[c] - solid[d]).abs() < 0.05 && (solid[c] < 0.5 || alike(owner[c].0, owner[d].0))
                });
            if mirrored { full[a] / 2 } else { 0 }
        });
        let boxes = skip.iter().fold(1.0, |n, s| if *s > 0 { 2.0 * n } else { n });
        let size: [usize; 3] = std::array::from_fn(|a| full[a] - skip[a]);
        let from = |c: usize| {
            let p = place(c, size);
            cell(std::array::from_fn(|a| p[a] + skip[a]))
        };
        let cells = size[0] * size[1] * size[2];
        let filled: Vec<f32> = (0..cells).map(|c| solid[from(c)]).collect();
        let owned: Vec<u8> = (0..cells).map(|c| owner[from(c)].0).collect();

        // Seconds in a step, and how much warmth 1 stands for.
        let second = FAST * side / speed;
        let lattice = |spread: f64| spread * second / (side * side);
        let spread = lattice(conducts / (density * holds));
        let beside = |a: usize| [if skip[a] > 0 { Side::Mirror } else { Side::Out }, Side::Out];
        let sides = [[Side::Out; 2], beside(1), beside(2)];
        let mut flow = Flow::new(&Setup {
            size,
            sides,
            fill: Some(&filled),
            part: Some(&owned),
            wall: &|_, _, _| [0.0; 3],
            tau: (3.0 * lattice(viscosity) + 0.5) as f32,
            push: [0.0; 3],
            whirls: 0.0,
            start: &|_| [0.0; 3],
        });
        let watt = density * holds * kelvins * side.powi(3) / second * boxes;
        let warmth = |whose: usize| match whose.checked_sub(6).map(|n| self.parts[n].1) {
            Some(Gives::Watts(w)) => Warmth::Gives((w / watt) as f32),
            Some(Gives::Warmer(k)) => Warmth::Held((k / kelvins) as f32),
            _ => Warmth::Shut,
        };
        let lift = GRAVITY * swells * kelvins * second * second / side;
        let mut heat = Heat::new(&flow, sides, Some(&owned), &warmth, spread as f32, [lift as f32, 0.0, 0.0]);

        let stretch = (2.0 * (high[0] - low[0]) / side / FAST) as u32;
        let given = |heat: &Heat| heat.gave.iter().skip(6).sum::<f64>();
        let stored = |heat: &Heat| heat.warm.iter().map(|x| f64::from(*x)).sum::<f64>();
        let (mut before, mut last, mut count) = (0.0, 0.0, 0);
        let mut kept;
        let settled = loop {
            let mut sum = 0.0;
            for _ in 0..stretch {
                if stop.is_set() {
                    return Err(Refusal::Stopped);
                }
                heat.step(&flow);
                flow.step_with(Some(&heat));
                sum += given(&heat);
            }
            count += 1;
            let now = stored(&heat);
            kept = (now - before) / sum;
            before = now;
            // Parts that are held warm settle in their watts, the others in their warmth.
            let felt = heat.felt();
            let now = sum / f64::from(stretch) / felt.iter().map(|f| f[0]).fold(0.0, f64::max);
            let change = (now - last) / now;
            last = now;
            // While the air in the box still takes up heat, nothing has settled, however slowly it goes.
            let change = if change.is_finite() && kept.abs() > 0.02 { 1.0 } else { change };
            match plan::next(change, 0.005, count, 4, 60) {
                Next::More => {}
                Next::Settled => break true,
                Next::Unsettled if now.is_finite() => break false,
                Next::Unsettled => return Err(Refusal::NotSettled(1.0)),
            }
        };
        let felt = heat.felt();
        let faster = (side / second) as f32;
        let seen = |c: usize| {
            let mut p = place(c, full);
            let mut turned = [1.0; 3];
            for a in 1..3 {
                if p[a] < skip[a] {
                    p[a] = full[a] - 1 - p[a];
                    turned[a] = -1.0;
                }
                p[a] -= skip[a];
            }
            (p, turned)
        };
        // A part that lies all in the half left out is as warm as the one that mirrors it.
        let mut twin: Vec<Option<u8>> = vec![None; self.parts.len() + 1];
        for c in (0..solid.len()).filter(|c| solid[*c] >= 0.5) {
            let kept = owned[flow.cell(seen(c).0)];
            let twin = &mut twin[owner[c].0 as usize];
            if twin.is_none() || kept == owner[c].0 {
                *twin = Some(kept);
            }
        }
        Ok(Risen {
            across,
            rayleigh,
            parts: (0..self.parts.len())
                .map(|n| {
                    let like = twin[n + 1].map_or(n, |t| t.saturating_sub(1) as usize);
                    let [mean, hottest] = felt.get(like).copied().unwrap_or_default().map(|x| x * kelvins);
                    Warmed { watts: heat.gave.get(n + 6).map_or(0.0, |g| g * watt), mean, hottest }
                })
                .collect(),
            settled,
            kept,
            steps: flow.steps,
            grid,
            turn,
            speeds: (0..solid.len())
                .map(|c| {
                    let (p, turned) = seen(c);
                    let u = flow.moments(p).1;
                    std::array::from_fn(|a| u[a] * turned[a] * faster)
                })
                .collect(),
            warmth: (0..solid.len()).map(|c| heat.warm[flow.cell(seen(c).0)] * kelvins as f32).collect(),
        })
    }
}
