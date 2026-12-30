//! A part in a stream of air or water: what pushes on it, and how the air goes round it.

use super::plan::{self, Ask, Choice, Kind, Next, Refused};
use super::rules::WAYS;
use super::{Balance, Flow, Record, Setup, Side};
use crate::{Fill, Grid, Mesh, Refusal, Stop, fill};
use rayon::prelude::*;
use std::collections::HashMap;
use std::f64::consts::TAU;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fluid {
    /// Kilograms in a cubic metre.
    pub density: f64,
    /// Kinematic, in square metres a second.
    pub viscosity: f64,
    /// The speed of sound, in metres a second.
    pub sound: f64,
}

/// Dry, at 20 °C and sea level.
pub const AIR: Fluid = Fluid { density: 1.204, viscosity: 1.516e-5, sound: 343.0 };
/// Fresh, at 20 °C.
pub const WATER: Fluid = Fluid { density: 998.2, viscosity: 1.004e-6, sound: 1482.0 };

pub struct Stream<'a> {
    pub part: &'a Mesh,
    pub fluid: Fluid,
    /// Metres a second, and where it goes.
    pub speed: [f64; 3],
    /// Whether the part has sharp edges all round, seen from where the stream comes.
    pub sharp: bool,
    /// How many cubes there may be. Each takes about 160 bytes.
    pub cubes: u64,
}

#[derive(Debug, Clone)]
pub struct Streamed {
    pub choice: Choice,
    pub reynolds: f64,
    /// On the part, in newtons, along the axes of its own drawing.
    pub force: [f64; 3],
    /// Along the stream, in newtons: lowest, worked out, highest.
    pub drag: [f64; 3],
    /// As the stream sees it, in square metres.
    pub area: f64,
    /// The drag as a share of the stream's own pressure on that area.
    pub coefficient: f64,
    /// Whether the drag had stopped changing. If not, it is only where the time ran out.
    pub settled: bool,
    /// Drag that the air did not lose, and mass that nothing accounts for, both as shares.
    pub unaccounted: [f64; 2],
    pub steps: u64,
    /// The box, in the stream's own axes: x goes along with it. `turn` has the drawing's axes in its columns.
    pub grid: Grid,
    pub turn: [[f64; 3]; 3],
    /// Of each cube, x fastest, at the end. Solid ones have 0.
    pub speeds: Vec<[f32; 3]>,
    /// In pascals, over that of the stream.
    pub pressure: Vec<f32>,
    pub fill: Fill,
}

/// Space before the part, behind it and to each side, in widths of the part.
const BEFORE: f64 = 4.0;
const BEHIND: f64 = 5.0;
const BESIDE: f64 = 2.5;
/// Of the stream, in cubes a step. A tenth keeps the air from being squeezed; slower only takes longer.
const FAST: f64 = 0.1;
/// Smagorinsky's number, where whirls are smaller than a cube.
const WHIRLS: f32 = 0.1;

fn long(v: [f64; 3]) -> f64 {
    v.iter().map(|x| x * x).sum::<f64>().sqrt()
}

/// The turn that brings `to` along x, by the shorter way.
pub(super) fn turned(to: [f64; 3]) -> [[f64; 3]; 3] {
    let [x, y, z] = to;
    if x < -0.999_999 {
        return [[-1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, 1.0]];
    }
    let k = 1.0 / (1.0 + x);
    [[x, y, z], [-y, 1.0 - k * y * y, -k * y * z], [-z, -k * y * z, 1.0 - k * z * z]]
}

pub(super) fn times(m: &[[f64; 3]; 3], v: [f64; 3]) -> [f64; 3] {
    m.map(|row| (0..3).map(|a| row[a] * v[a]).sum())
}

/// What the cubes round points on a surface say, such as the pressure there: the mean of those that are not solid, the
/// nearest counting most. A point with none near it has nothing. Points are in metres, along the axes of the grid.
pub(super) fn beside(
    grid: &Grid,
    solid: &(dyn Fn(usize) -> bool + Sync),
    points: &[[f64; 3]],
    of: &(dyn Fn(usize) -> f32 + Sync),
) -> Vec<Option<f32>> {
    let n = grid.cells.map(i64::from);
    let at = |p: &[f64; 3]| {
        // Counted from the middle of the first cube.
        let p: [f64; 3] = std::array::from_fn(|a| (p[a] - grid.origin[a]) / grid.side - 0.5);
        let (mut sum, mut all) = (0.0, 0.0);
        for step in 0..64 {
            let c: [i64; 3] = std::array::from_fn(|a| p[a].floor() as i64 - 1 + (step >> (2 * a) & 3));
            if (0..3).any(|a| c[a] < 0 || c[a] >= n[a]) {
                continue;
            }
            let cube = (c[0] + n[0] * (c[1] + n[1] * c[2])) as usize;
            let away = (0..3).map(|a| (c[a] as f64 - p[a]).powi(2)).sum::<f64>();
            if away < 2.25 && !solid(cube) {
                let weight = (2.25 - away).powi(2);
                sum += weight * f64::from(of(cube));
                all += weight;
            }
        }
        (all > 0.0).then(|| (sum / all) as f32)
    };
    points.par_iter().map(at).collect()
}

/// Whether the stream has to leave a part at a sharp edge wherever it goes past it, as on a box and never on a ball. That
/// is where a face that looks at the stream ends at one that does not, with a corner of more than 40 degrees between them.
/// A part more than twice as long as it is wide does not count: the stream can lie down on it again. Parts drawn beside
/// each other have to have sharp edges each.
pub fn sharp(part: &Mesh, speed: [f64; 3]) -> bool {
    let turn = turned(speed.map(|x| x / long(speed)));
    let points: Vec<[f64; 3]> = part.points.iter().map(|p| times(&turn, *p)).collect();
    let bounds = |a: usize| points.iter().fold([f64::INFINITY, f64::NEG_INFINITY], |[l, h], p| [l.min(p[a]), h.max(p[a])]);
    let extent = [0, 1, 2].map(|a| bounds(a)[1] - bounds(a)[0]);
    let wide = extent[1].max(extent[2]);
    if !(wide > 0.0 && extent[0] <= 2.0 * wide) {
        return false;
    }
    // Drawings repeat a corner for each face, so corners are told by where they are.
    let place = |p: [f64; 3]| p.map(|x| (x / wide * 1e6).round() as i64);
    // How long each is, and which way the faces on it look.
    let mut edges: HashMap<_, (f64, Vec<[f64; 3]>)> = HashMap::new();
    for corners in &part.triangles {
        let [p, q, r] = corners.map(|c| points[c as usize]);
        let (u, v): ([f64; 3], [f64; 3]) = (std::array::from_fn(|a| q[a] - p[a]), std::array::from_fn(|a| r[a] - p[a]));
        let facing: [f64; 3] = std::array::from_fn(|a| u[(a + 1) % 3] * v[(a + 2) % 3] - u[(a + 2) % 3] * v[(a + 1) % 3]);
        let size = long(facing);
        if size > 0.0 {
            for (a, b) in [(p, q), (q, r), (r, p)] {
                let mut ends = [place(a), place(b)];
                ends.sort_unstable();
                let away = std::array::from_fn(|x| a[x] - b[x]);
                edges.entry(ends).or_insert((long(away), vec![])).1.push(facing.map(|x| x / size));
            }
        }
    }
    let looks = |facing: &[f64; 3]| facing[0] < -0.01;
    let (mut keen, mut all) = (0.0, 0.0);
    for (length, facings) in edges.values() {
        // An edge with one side only is where two triangulations do not meet. Nobody knows what is there.
        let is_end = facings.len() < 2 || facings.iter().any(looks) && !facings.iter().all(looks);
        if is_end {
            let corner = |a: &[f64; 3], b: &[f64; 3]| (0..3).map(|x| a[x] * b[x]).sum::<f64>() < 0.766;
            all += length;
            if facings.len() == 2 && corner(&facings[0], &facings[1]) {
                keen += length;
            }
        }
    }
    all > 0.0 && keen >= 0.95 * all
}

impl Streamed {
    /// The pressure at points on the surface, given in metres in the part's own drawing: in pascals, over that of the
    /// stream, at the end of the run. See [`beside`].
    pub fn pressure_at(&self, points: &[[f64; 3]]) -> Vec<Option<f32>> {
        self.at_surface(points, &|cube| self.pressure[cube])
    }

    /// The same for whatever is known of each cube.
    pub fn at_surface(&self, points: &[[f64; 3]], of: &(dyn Fn(usize) -> f32 + Sync)) -> Vec<Option<f32>> {
        let solid = self.fill.everywhere(&self.grid);
        let turned: Vec<[f64; 3]> = points.iter().map(|p| times(&self.turn, *p)).collect();
        beside(&self.grid, &|cube| solid[cube] >= 0.5, &turned, of)
    }
}

impl Stream<'_> {
    /// Works it out here. It ends as soon as the drag has settled.
    pub fn run(&self, stop: &Stop) -> Result<Streamed, Refusal> {
        let mut run = self.begin()?;
        while let Some(Batch { steps, .. }) = run.next() {
            let mut sum = [0.0; 3];
            for _ in 0..steps {
                if stop.is_set() {
                    return Err(Refusal::Stopped);
                }
                run.flow.step();
                let force = run.flow.force.get(1).copied().unwrap_or_default();
                sum = std::array::from_fn(|a| sum[a] + force[a]);
            }
            run.add(steps, sum)?;
        }
        run.end()
    }

    /// Makes everything ready, for whoever does the steps: see [`Streaming`].
    pub fn begin(&self) -> Result<Streaming, Refusal> {
        let speed = long(self.speed);
        if !(speed.is_finite() && speed > 0.0) {
            return Err(Refusal::Unusable("the speed"));
        }
        let Fluid { density, viscosity, sound } = self.fluid;
        if ![density, viscosity, sound].iter().all(|x| x.is_finite() && *x > 0.0) {
            return Err(Refusal::Unusable("the fluid"));
        }
        let turn = turned(self.speed.map(|x| x / speed));
        let part = Mesh { points: self.part.points.iter().map(|p| times(&turn, *p)).collect(), triangles: self.part.triangles.clone() };
        let bound = |pick: fn(f64, f64) -> f64, from: f64| {
            part.points.iter().fold([from; 3], |b, p| std::array::from_fn(|a| pick(b[a], p[a])))
        };
        let (low, high) = (bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY));
        let wide = (high[1] - low[1]).max(high[2] - low[2]);
        if !(wide.is_finite() && wide > 0.0) {
            return Err(Refusal::Empty);
        }
        let space = [[BEFORE, BEHIND], [BESIDE; 2], [BESIDE; 2]];
        let room: [f64; 3] = std::array::from_fn(|a| space[a][0] + space[a][1] + (high[a] - low[a]) / wide);
        if room.iter().any(|r| *r > 100.0) {
            return Err(Refusal::TooLarge);
        }
        let reynolds = speed * wide / viscosity;
        // With room for the edges to be moved to a corner of a cube.
        let volume: f64 = room.iter().map(|r| r + 2.0 / f64::from(plan::FEWEST)).product();
        let up = |x: f64| x.ceil() as u32;
        let ask = Ask { reynolds: up(reynolds), mach: up(1000.0 * speed / sound), block: (self.cubes as f64 / volume) as u32 };
        let choice = plan::choose(ask).map_err(|why| match why {
            Refused::Squeezed => Refusal::TooFast,
            Refused::TooLarge => Refusal::TooLarge,
        })?;

        let across = f64::from(choice.across);
        let side = wide / across;
        // Along the stream the part begins at a corner of a cube, so a flat front stays flat. Across it stands in the middle.
        let long = (room[0] * across).ceil() as u32;
        let half = [1, 2].map(|a| (0.5 * room[a] * across).round());
        let middle = |a: usize| 0.5 * (low[a] + high[a]);
        let grid = Grid {
            cells: [long, 2 * half[0] as u32, 2 * half[1] as u32],
            side,
            origin: [low[0] - BEFORE * across * side, middle(1) - half[0] * side, middle(2) - half[1] * side],
        };
        let filled = fill(&part, &grid)?;
        let everywhere = filled.everywhere(&grid);
        let size = grid.cells.map(|n| n as usize);
        let place = |c: usize| [c % size[0], c / size[0] % size[1], c / size[0] / size[1]];
        let cell = |p: [usize; 3]| p[0] + size[0] * (p[1] + size[1] * p[2]);
        // Where the part is its own mirror image, the box ends at its middle.
        let halved = [1, 2].map(|a| {
            let mirrored = filled.cubes.iter().zip(&filled.full).all(|(c, full)| {
                let mut p = place(*c as usize);
                p[a] = size[a] - 1 - p[a];
                (everywhere[cell(p)] - full).abs() < 0.05
            });
            plan::halved(ask.reynolds, mirrored, grid.cells[a])
        });
        let skip = [0, if halved[0] { size[1] / 2 } else { 0 }, if halved[1] { size[2] / 2 } else { 0 }];
        let sized: [usize; 3] = std::array::from_fn(|a| size[a] - skip[a]);
        let solid: Vec<f32> = (0..sized[0] * sized[1] * sized[2])
            .map(|c| {
                let p = [c % sized[0], c / sized[0] % sized[1], c / sized[0] / sized[1]];
                everywhere[cell(std::array::from_fn(|a| p[a] + skip[a]))]
            })
            .collect();
        let whole = halved.iter().fold(1.0, |n, h| if *h { 2.0 * n } else { n });
        let mut shadow = vec![0.0f32; size[1] * size[2]];
        for (row, cubes) in everywhere.chunks(size[0]).enumerate() {
            shadow[row] = cubes.iter().fold(0.0, |a: f32, b| a.max(*b));
        }
        let shadow: f64 = shadow.iter().map(|x| f64::from(*x)).sum();

        let tau = 3.0 * viscosity * (FAST * side / speed) / (side * side) + 0.5;
        let fast = choice.kind == Kind::Fast;
        let calm = ask.reynolds <= plan::EVEN;
        let across_it = |half: bool| [if half { Side::Mirror } else { Side::Out }, Side::Out];
        let stream = [FAST as f32, 0.0, 0.0];
        // A real stream is never quite even. One that is can go round a part the same on all sides for ever, with too little drag.
        let uneven = |p: [usize; 3]| {
            let [x, y, z] = p.map(|x| x as f64 / across * TAU / 1.7);
            let s = 0.2 * FAST;
            [FAST as f32, (s * (x + 0.5 * z).sin()) as f32, (s * (0.8 * x + 0.4 * y + 1.0).sin()) as f32]
        };
        let even = |_: [usize; 3]| stream;
        let flow = Flow::new(&Setup {
            size: sized,
            sides: [[Side::In, Side::Out], across_it(halved[0]), across_it(halved[1])],
            fill: Some(&solid),
            part: None,
            wall: &|_, _, _| stream,
            tau: tau as f32,
            push: [0.0; 3],
            whirls: if fast { WHIRLS } else { 0.0 },
            start: if calm { &even } else { &uneven },
        });

        // In the time the stream takes to go past the part's width.
        let (stretch, fewest, most, allowed) = match (fast, calm) {
            (true, _) => (8.0, 4, 8, 0.03),
            (false, false) => (6.0, 3, 12, 0.01),
            (false, true) => (2.0, 4, 30, 0.004),
        };
        Ok(Streaming {
            flow,
            choice,
            fluid: self.fluid,
            speed,
            reynolds,
            sharp: self.sharp,
            shadow,
            grid,
            turn,
            fill: filled,
            halved,
            skip,
            whole,
            stretch: (stretch * across / FAST) as u32,
            fewest,
            most,
            allowed,
            sum: [0.0; 3],
            steps: 0,
            count: 0,
            mean: [0.0; 3],
            settled: None,
        })
    }
}

/// So many steps to do next, at most a hundred.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Batch {
    pub steps: u32,
    /// Whether they count towards the answer, and need the state in single precision. Before that half precision will do.
    pub exact: bool,
}

/// A stream whose steps are done elsewhere, such as on a graphics processor, a batch at a time, so that nobody waits.
///
/// Send off [`record`](Self::record) once. Then, while [`next`](Self::next) gives a batch, do its steps and hand what the
/// links felt to [`take`](Self::take). At last hand the state to [`finish`](Self::finish), which does one step of its own
/// and keeps the books: what another processor made is checked there. To give up, drop it.
pub struct Streaming {
    flow: Flow,
    choice: Choice,
    fluid: Fluid,
    speed: f64,
    reynolds: f64,
    sharp: bool,
    /// How many cubes across the part hides from the stream.
    shadow: f64,
    grid: Grid,
    turn: [[f64; 3]; 3],
    fill: Fill,
    /// Whether the box ends at the middle of the part, along y and z, how many cubes that leaves out, and how many such
    /// boxes make the whole.
    halved: [bool; 2],
    skip: [usize; 3],
    whole: f64,
    /// Steps in one stretch, and how many stretches there are.
    stretch: u32,
    fewest: u32,
    most: u32,
    /// By how much a stretch may differ from the one before, once settled.
    allowed: f64,
    /// Of the stretch under way: the push so far, after so many steps.
    sum: [f64; 3],
    steps: u32,
    /// Stretches done, and the push they give.
    count: u32,
    mean: [f64; 3],
    settled: Option<bool>,
}

impl Streaming {
    /// What to do next, or nothing once it is done.
    pub fn next(&self) -> Option<Batch> {
        self.settled.is_none().then(|| Batch {
            steps: plan::batch(self.stretch, self.steps),
            exact: plan::exact(self.choice.kind, self.count, self.fewest),
        })
    }

    /// The flow at the start, to be copied and stepped elsewhere on this processor.
    pub fn flow(&self) -> &Flow {
        &self.flow
    }

    /// The same for another processor.
    pub fn record(&self) -> Record<'_> {
        self.flow.record()
    }

    /// Takes in the batch that [`next`](Self::next) gave. For each link of the record, in its order: what it read and what
    /// it gave, together, added up over the batch.
    pub fn take(&mut self, steps: u32, felt: &[f32]) -> Result<(), Refusal> {
        let links = self.flow.record().links;
        if felt.len() != links.len() || self.next().map(|b| b.steps) != Some(steps) {
            return Err(Refusal::Runner("not the batch that was asked for".into()));
        }
        let mut sum = [0.0; 3];
        for (link, both) in links.iter().zip(felt).filter(|(l, _)| l.part == 1) {
            for (sum, way) in sum.iter_mut().zip(WAYS[link.way as usize]) {
                *sum -= f64::from(*both) * f64::from(way);
            }
        }
        self.add(steps, sum)
    }

    fn add(&mut self, steps: u32, push: [f64; 3]) -> Result<(), Refusal> {
        self.sum = std::array::from_fn(|a| self.sum[a] + push[a]);
        self.steps += steps;
        if self.steps < self.stretch {
            return Ok(());
        }
        // The other half pushes along the stream alike, and to the side against it.
        let now: [f64; 3] = std::array::from_fn(|a| {
            if a > 0 && self.halved[a - 1] { 0.0 } else { self.whole * self.sum[a] / f64::from(self.steps) }
        });
        (self.sum, self.steps) = ([0.0; 3], 0);
        self.count += 1;
        let change = if self.count == 1 { 1.0 } else { (now[0] - self.mean[0]) / self.mean[0] };
        // Fast flow never stands still: from the second stretch on, all of them count.
        let weight = if self.choice.kind == Kind::Fast && self.count > 2 { 1.0 / f64::from(self.count - 1) } else { 1.0 };
        self.mean = std::array::from_fn(|a| self.mean[a] + weight * (now[a] - self.mean[a]));
        match plan::next(change, self.allowed, self.count, self.fewest, self.most) {
            Next::More => {}
            Next::Settled => self.settled = Some(true),
            Next::Unsettled if self.mean[0].is_finite() => self.settled = Some(false),
            Next::Unsettled => return Err(Refusal::NotSettled(1.0)),
        }
        Ok(())
    }

    /// The answer, from the state after the last batch: every number that left a cube, as [`Record`] counts them.
    pub fn finish(mut self, now: Vec<f32>) -> Result<Streamed, Refusal> {
        let steps = u64::from(self.stretch) * u64::from(self.count);
        let force = self.flow.force.clone();
        if !self.flow.resume(now, steps, force) {
            return Err(Refusal::Runner("a state of another size".into()));
        }
        self.end()
    }

    fn end(self) -> Result<Streamed, Refusal> {
        let Some(settled) = self.settled else { return Err(Refusal::NotSettled(1.0)) };
        let Self { mut flow, choice, fluid, speed, reynolds, sharp, shadow, grid, turn, fill, skip, whole, mean, .. } = self;
        let (density, side) = (fluid.density, grid.side);
        let size = grid.cells.map(|n| n as usize);
        let place = |c: usize| [c % size[0], c / size[0] % size[1], c / size[0] / size[1]];
        let Balance { mass, momentum } = flow.balance();
        if !momentum[0].is_finite() {
            return Err(Refusal::NotSettled(1.0));
        }

        let pressing = density * speed * speed / (FAST * FAST);
        let newtons = |x: f64| x * pressing * side * side;
        let drag = newtons(mean[0]);
        let [least, greatest] = plan::range(choice.kind, sharp).map(|x| f64::from(x) / 100.0 * drag);
        let area = shadow * side * side;
        let force = mean.map(newtons);
        let cells = size[0] * size[1] * size[2];
        let seen = |c: usize| {
            let mut p = place(c);
            let mut turned = [1.0; 3];
            for a in 1..3 {
                if p[a] < skip[a] {
                    p[a] = size[a] - 1 - p[a];
                    turned[a] = -1.0;
                }
                p[a] -= skip[a];
            }
            let (dense, speed) = flow.moments(p);
            (dense, std::array::from_fn::<f32, 3, _>(|a| speed[a] * turned[a]))
        };
        let faster = (speed / FAST) as f32;
        Ok(Streamed {
            choice,
            reynolds,
            force: std::array::from_fn(|a| (0..3).map(|b| turn[b][a] * force[b]).sum()),
            drag: [least, drag, greatest],
            area,
            coefficient: drag / (0.5 * density * speed * speed * area),
            settled,
            unaccounted: [whole * momentum[0] / mean[0], mass],
            steps: flow.steps,
            grid,
            turn,
            speeds: (0..cells).map(|c| seen(c).1.map(|x| x * faster)).collect(),
            pressure: (0..cells).map(|c| seen(c).0 / 3.0 * pressing as f32).collect(),
            fill,
        })
    }
}
