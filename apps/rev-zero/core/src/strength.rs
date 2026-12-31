//! Whether a part holds: how far it bends, where it is stressed hardest, what that would do to it, and how far off all of
//! this can be.
//!
//! Each load is solved by itself and the answers are added up for each mix of them, so another mix costs little. The sum
//! is then made exact at the surface and looked at closely where the part is stressed hardest ([`crate::analysis::worst`]).
//!
//! Nothing here decides: it solves, adds up and hands over what it read. What is said in the end is decided by the proved rules
//! in `protocol/strength.rs`.
//!
//! SI units throughout: metres, newtons, pascals.

mod stuff;

pub use stuff::{Across, GivesWay, Lasts, Made, Stuff, ends, even, parting, splitting};

use std::collections::BTreeMap;

use crate::{
    analysis::{Answer, Body, Fill, Grid, Mass, Mesh, Part, Refusal, Runner, Solved, Spot, Stop, Swing, Touch, Warm, sharpen, solve, spread, worst},
    protocol::{STRENGTH_ALL, StrengthSeen, StrengthState, strength_off, strength_verdict},
};

/// How far off the known answers were at most once a place had settled (`cargo run -p rev-zero-analysis --example holds`),
/// on top of what the last closer look still changed.
const METHOD: f64 = 0.04;
/// The same for a place that is read beside an edge. What holds a part also keeps it from growing narrower there, and that
/// hides some of the stress: up to 6% in the known answers.
const BESIDE: f64 = 0.08;

/// No bend is said to be nearer than this. Two grids that agree could be off in the same way.
const LEAST: f64 = 0.005;

/// A part, how it is held, and what pulls at it.
#[derive(Clone, Debug)]
pub struct Loaded {
    pub mesh: Mesh,
    pub stuff: Stuff,
    /// Along which axes each triangle cannot move.
    pub held: Vec<[bool; 3]>,
    pub loads: Vec<Pull>,
    pub heated: Option<Heated>,
    pub swing: Option<Swings>,
    /// What is fixed to the part and moves along.
    pub riders: Vec<Rider>,
}

/// A part that swings, at one moment: its own mass pulls at it as if it were a load.
#[derive(Clone, Debug)]
pub struct Swings {
    pub pull: Swing,
    /// By what share all stress can be off because of what is not known of the movement. `None` when nobody can say.
    pub off: Option<f64>,
}

/// Something heavy that is fixed to a part. It does not stiffen it.
#[derive(Clone, Debug, PartialEq)]
pub struct Rider {
    /// The triangles it is fixed to.
    pub on: Vec<u32>,
    pub kilograms: f64,
}

/// How warm a part is, on top of its loads.
#[derive(Clone, Debug)]
pub struct Heated {
    pub warm: Warm,
    /// How far off any stress can be because of what is not known of the warmth, in pascals. `None` when the part is so hot
    /// that nobody can say what it still takes.
    pub off: Option<f64>,
}

/// One load.
#[derive(Clone, Debug, Default)]
pub struct Pull {
    /// Triangles, and what pulls and presses at them.
    pub on: Vec<(u32, Touch)>,
    pub body: Body,
}

/// Who does the sums, how good they have to be, and who may stop them.
#[derive(Clone, Copy)]
pub struct Work<'a> {
    pub runner: &'a dyn Runner,
    pub stop: &'a Stop,
    /// The part of the load that may stay unanswered.
    pub good: f64,
    /// The share by which a closer look at the hardest place may still change it.
    pub settled: f64,
}

/// The answers to each load by itself.
pub struct Ready {
    part: Loaded,
    grid: Grid,
    each: Vec<Answer>,
    /// The same on a grid of cubes twice as wide. `None` where the part is too thin for one.
    rough: Vec<Option<Answer>>,
}

/// What a mix of loads does to a part.
pub struct Strength {
    pub solved: Solved,
    /// How far the point that moves furthest moves, in metres, and where it was.
    pub bend: (f64, [f64; 3]),
    /// How much of that another grid changed.
    pub bend_off: Option<f64>,
    pub hardest: Option<Hardest>,
}

/// Where a part would give way first.
#[derive(Clone, Copy, Debug)]
pub struct Hardest {
    pub spot: Spot,
    pub way: GivesWay,
    /// The stress that decides, in pascals.
    pub stress: f64,
    /// It could take the loads this many times. `None` when the table has no strength for the material.
    pub times: Option<f64>,
    /// How far off both can be, as a share. `None` when nobody can say.
    pub off: Option<f64>,
    /// `None` when the table has no strength for the material.
    pub state: Option<StrengthState>,
    /// What presses here is more than anybody has said that the material takes.
    pub is_crushed: bool,
}

impl Loaded {
    /// With each load so many times, and as warm as it is.
    pub fn with(&self, times: &[f64]) -> Part {
        let mut touch: Vec<Touch> = self.held.iter().map(|held| Touch { held: *held, ..Touch::default() }).collect();
        let mut body = Body::default();
        for (load, times) in self.loads.iter().zip(times) {
            for (triangle, more) in &load.on {
                let Some(all) = touch.get_mut(*triangle as usize) else { continue };
                all.press += times * more.press;
                all.pull.iter_mut().zip(more.pull).for_each(|(a, m)| *a += times * m);
            }
            body.still.iter_mut().zip(load.body.still).for_each(|(a, m)| *a += times * m);
            body.grows.iter_mut().flatten().zip(load.body.grows.iter().flatten()).for_each(|(a, m)| *a += times * m);
        }
        let warm = self.heated.as_ref().map(|heated| heated.warm.clone());
        let swing = self.swing.as_ref().map(|swings| swings.pull.clone());
        if let Some(Swing(pull)) = &swing {
            for Rider { on, kilograms } in &self.riders {
                let bits: Vec<_> = on.iter().map(|t| (*t, self.triangle(*t))).collect();
                let all: f64 = bits.iter().map(|(_, (_, area))| area).sum();
                for (triangle, (middle, _)) in bits {
                    // It is pulled along just as the part is there.
                    let more = pull(middle).map(|v| v / self.stuff.density * kilograms / all);
                    touch[triangle as usize].pull.iter_mut().zip(more).for_each(|(a, m)| *a += m);
                }
            }
        }
        Part { mesh: self.mesh.clone(), touch, body, swing, material: self.stuff.values(), warm }
    }

    /// The grid round the part, with a layer of nodes in the largest flat face that is held along each axis. Only nodes can be
    /// held, and moving that face to them would make a thin part thicker or thinner, which changes how far it bends far more.
    pub fn grid(&self, low: [f64; 3], high: [f64; 3], side: f64) -> Result<Grid, Refusal> {
        let from: [f64; 3] = std::array::from_fn(|axis| {
            let mut planes: BTreeMap<i64, (f64, f64)> = BTreeMap::new();
            for (triangle, _) in self.mesh.triangles.iter().enumerate().filter(|(t, _)| self.held.get(*t).is_some_and(|held| held.contains(&true))) {
                let [a, b, c] = self.mesh.triangles[triangle].map(|c| self.mesh.points[c as usize][axis]);
                let near = 1e-6 * side;
                if (a - b).abs() < near && (b - c).abs() < near {
                    let plane = planes.entry((a / near).round() as i64).or_insert((a, 0.0));
                    plane.1 += self.triangle(triangle as u32).1;
                }
            }
            planes.values().fold((0.0, 0.0), |most, plane| if plane.1 > most.1 { *plane } else { most }).0
        });
        let grid = Grid::round(std::array::from_fn(|x| low[x] - from[x]), std::array::from_fn(|x| high[x] - from[x]), side)?;
        Ok(Grid { origin: std::array::from_fn(|x| grid.origin[x] + from[x]), ..grid })
    }

    /// What is fixed to the part, on the nodes of a grid.
    pub fn masses(&self, grid: &Grid, fill: &Fill) -> Result<Vec<Mass>, Refusal> {
        let mut all = vec![];
        for Rider { on, kilograms } in &self.riders {
            let shares = spread(&self.mesh, on, grid, fill)?;
            let area: f64 = shares.iter().map(|share| share.area).sum();
            all.extend(shares.iter().map(|share| Mass { node: share.node, amount: kilograms * share.area / area }));
        }
        Ok(all)
    }

    /// The middle of a triangle, and its area.
    fn triangle(&self, at: u32) -> ([f64; 3], f64) {
        let [a, b, c] = self.mesh.triangles[at as usize].map(|c| self.mesh.points[c as usize]);
        let [u, v]: [[f64; 3]; 2] = [b, c].map(|p| std::array::from_fn(|x| p[x] - a[x]));
        let across: [f64; 3] = std::array::from_fn(|x| u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3]);
        (std::array::from_fn(|x| (a[x] + b[x] + c[x]) / 3.0), across.iter().map(|v| v * v).sum::<f64>().sqrt() / 2.0)
    }

    /// Solves for each load by itself.
    pub fn ready(self, grid: Grid, work: Work) -> Result<Ready, Refusal> {
        let wide = wider(&grid);
        let (mut each, mut rough) = (vec![], vec![]);
        for load in 0..self.loads.len() {
            let part = self.with(&only(load, self.loads.len()));
            let coarse = match part.clone().snapped(&wide).on(&wide).and_then(|problem| solve(&problem, None, 10.0 * work.good, work.runner, work.stop)) {
                Err(Refusal::Stopped) => return Err(Refusal::Stopped),
                other => other.ok(),
            };
            each.push(solve(&part.snapped(&grid).on(&grid)?, None, work.good, work.runner, work.stop)?);
            rough.push(coarse);
        }
        Ok(Ready { part: self, grid, each, rough })
    }
}

fn only(load: usize, all: usize) -> Vec<f64> {
    (0..all).map(|i| f64::from(u8::from(i == load))).collect()
}

/// Answers on one grid, each so many times.
fn sum(answers: &[&Answer], times: &[f64]) -> Option<Answer> {
    let mut all = Answer { field: vec![0.0; answers.first()?.field.len()], ..(*answers.first()?).clone() };
    for (answer, times) in answers.iter().zip(times) {
        all.field.iter_mut().zip(&answer.field).for_each(|(a, v)| *a += times * v);
    }
    Some(all)
}

/// The node that moves furthest.
fn furthest(grid: &Grid, answer: &Answer) -> (f64, [f64; 3]) {
    let long = |v: &[f64]| v.iter().map(|x| x * x).sum::<f64>().sqrt();
    let all = answer.field.chunks_exact(3).zip(&answer.nodes).map(|(v, node)| (long(v), *node));
    all.max_by(|a, b| a.0.total_cmp(&b.0)).map_or((0.0, grid.origin), |(far, node)| (far, grid.at(node)))
}

impl Ready {
    /// What a mix does, with each load so many times.
    pub fn mix(&self, times: &[f64], work: Work) -> Result<Strength, Refusal> {
        let from = sum(&self.each.iter().collect::<Vec<_>>(), times);
        let rough: Option<Vec<&Answer>> = self.rough.iter().map(Option::as_ref).collect();
        let rough = rough.and_then(|all| sum(&all, times));
        self.part.mixed(&self.grid, from.as_ref(), rough.as_ref(), times, work)
    }
}

impl Loaded {
    /// What a mix does, with each load so many times. `from` is an answer that is near, on the plain cubes of the grid, and
    /// `rough` one with cubes twice as wide.
    pub fn mixed(&self, grid: &Grid, from: Option<&Answer>, rough: Option<&Answer>, times: &[f64], work: Work) -> Result<Strength, Refusal> {
        let solved = Solved::going_on(self.with(times), grid, from, work.good, work.runner, work.stop)?;
        let bend = furthest(grid, &solved.answer);
        // It only says how far off the other one can be, so a hundredth will do.
        let rough = match rough.map(|rough| self.sharpened(&wider(grid), rough, times, Work { good: 1e-2, ..work })) {
            Some(Err(Refusal::Stopped)) => return Err(Refusal::Stopped),
            rough => rough.and_then(Result::ok).map(|answer| furthest(grid, &answer).0),
        };
        let bend_off = rough.map(|rough| if bend.0 > 0.0 { (rough / bend.0 - 1.0).abs().max(LEAST) } else { 0.0 });
        let stuff = &self.stuff;
        let spot = worst(&solved, work.settled, &|s| stuff.hard(s).0, work.runner, work.stop)?.filter(|spot| spot.hard > 0.0);
        // Next to nothing is left where warmth meets no resistance. Looked at closer, that is another number each time, and
        // all of it is in what is not known of the warmth.
        let is_noise = |spot: &Spot| {
            let stress = spot.hard * stuff.takes(stuff.hard(&spot.stress).1).unwrap_or(1.0);
            self.heated.as_ref().and_then(|heated| heated.off).is_some_and(|off| stress <= off)
        };
        let spot = spot.map(|spot| Spot { off: spot.off.or(is_noise(&spot).then_some(1.0)), ..spot });
        let is_crushed = solved.stress.iter().flatten().any(|s| stuff.is_crushed(s));
        let hardest = spot.map(|spot| judged(stuff, spot, bend_off, is_crushed, self.heated.as_ref().map_or(Some(0.0), |heated| heated.off), self.swing.as_ref().map_or(Some(0.0), |swings| swings.off)));
        Ok(Strength { solved, bend, bend_off, hardest })
    }

    /// An answer on plain cubes, made exact at the surface.
    fn sharpened(&self, grid: &Grid, answer: &Answer, times: &[f64], work: Work) -> Result<Answer, Refusal> {
        let part = self.with(times).snapped(grid);
        sharpen(&part, &part.on(grid)?, answer, work.good, work.runner, work.stop)
    }
}

/// The same grid with cubes twice as wide.
pub(crate) fn wider(grid: &Grid) -> Grid {
    Grid { cells: grid.cells.map(|n| n.div_ceil(2)), side: 2.0 * grid.side, origin: grid.origin }
}

fn judged(stuff: &Stuff, spot: Spot, bend_off: Option<f64>, is_crushed: bool, warmth_off: Option<f64>, swing_off: Option<f64>) -> Hardest {
    let way = stuff.hard(&spot.stress).1;
    let takes = stuff.takes(way);
    // A part that bends otherwise on a coarser grid also passes its load on otherwise.
    let warmth = warmth_off.map(|off| off / (spot.hard * takes.unwrap_or(1.0)));
    let read = spot.off.zip(bend_off).zip(warmth.zip(swing_off)).map(|((look, bend), (warmth, swing))| look + bend + warmth + swing + if spot.edge.is_some() { BESIDE } else { METHOD });
    let count = |share: f64| (share * f64::from(STRENGTH_ALL)).ceil().min(f64::from(u32::MAX)) as u32;
    let seen = StrengthSeen {
        hard: count(spot.hard),
        off: read.map(count),
        is_corner: spot.is_corner,
        bends_first: stuff.yields.is_some(),
        parts: way == GivesWay::Parts,
        is_crushed,
    };
    let off = strength_off(seen).and(read);
    let state = takes.map(|_| strength_verdict(seen));
    Hardest {
        spot,
        way,
        stress: spot.hard * takes.unwrap_or(1.0),
        times: takes.map(|_| 1.0 / spot.hard),
        off,
        state,
        is_crushed,
    }
}
