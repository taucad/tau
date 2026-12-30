//! Magnets, coils and iron at rest: the field, how hard they pull, and what a coil stores.
//!
//! The field is `H = T - grad(p)`. `T` is there only inside a coil, where it is the current that goes round a place for each
//! metre of its height, so no sum over all wires is needed. `p` is one value for each node, as a temperature is.

use rev_zero_analysis::{Answer, Load, Physics, Problem, Refusal, Runner, Stop, Values, cube, solve};

use super::{MU, Space, space::{dot, middle}};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    /// What it has by itself, in teslas along x, y and z, and how well it passes other fields on (near 1).
    Magnet { remanence: [f64; 3], permeability: f64 },
    /// Iron or steel: how well it passes a weak field on, and the most teslas that it adds by itself, if that is known.
    Iron { permeability: f64, saturation: Option<f64> },
}

/// A round coil.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Coil {
    pub middle: [f64; 3],
    /// The way its field goes, of any length.
    pub axis: [f64; 3],
    pub inner: f64,
    pub outer: f64,
    pub height: f64,
    /// Amperes in the wire times how often it goes round.
    pub ampere_turns: f64,
}

pub struct Magnets {
    pub space: Space,
    /// In teslas, in the middle of each cube.
    pub field: Vec<[f64; 3]>,
    /// In A/m.
    strength: Vec<[f64; 3]>,
    wound: Vec<[f64; 3]>,
    pub steps: u32,
    /// What is left of the load that the last solve does not account for, as a share of it.
    pub residual: f64,
    /// How often iron was asked again how well it passes the field on.
    pub rounds: u32,
}

/// Newtons along x, y and z.
pub type Pull = [f64; 3];

/// Rounds for iron. With each one the energy goes down (`specs/electric/Electric.lean`), a hundredth is reached in about ten.
const ROUNDS: u32 = 60;

impl Kind {
    fn weak(self) -> f64 {
        match self {
            Self::Magnet { permeability, .. } | Self::Iron { permeability, .. } => permeability,
        }
    }

    /// How well it passes on a field that is `inside` teslas strong inside it, without what it adds itself (Fröhlich).
    fn at(self, inside: f64) -> f64 {
        match self {
            Self::Iron { permeability, saturation: Some(most) } => {
                let more = permeability - 1.0;
                1.0 + more * most / (most + more * inside)
            }
            _ => self.weak(),
        }
    }
}

impl Magnets {
    /// `outside` is an even field from far away, in teslas, such as that of the earth.
    pub fn new(space: Space, kinds: &[Kind], coils: &[Coil], outside: [f64; 3], good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Self, Refusal> {
        if kinds.len() != space.shares.len() {
            return Err(Refusal::Unusable("the number of parts"));
        }
        let is_sound = |k: &Kind| (1.0..1e7).contains(&k.weak()) && !matches!(k, Kind::Iron { saturation: Some(s), .. } if !(*s > 0.0));
        if !kinds.iter().all(is_sound) {
            return Err(Refusal::Unusable("a permeability"));
        }
        let mut wound = wind(&space, coils)?;
        wound.iter_mut().for_each(|t| (0..3).for_each(|x| t[x] += outside[x] / MU));
        let side = space.grid.side;
        let bends = kinds.iter().any(|k| matches!(k, Kind::Iron { saturation: Some(_), .. }));
        // How well each iron part passes the field on in each cube, once it was asked.
        let mut now: Vec<Vec<f64>> = kinds.iter().map(|k| vec![k.weak(); space.cubes()]).collect();
        let film = space.beyond(2.0, MU);
        let mut last: Option<(Answer, Vec<[f64; 3]>)> = None;
        let mut steps = 0;
        for round in 1..=ROUNDS {
            let values = space.layered(|part, c| now[part][c], 1.0);
            // What magnets give, as far as it gets through the layers of their cubes.
            let own: Vec<[f64; 3]> = (0..space.cubes())
                .map(|c| {
                    let mut own = [0.0; 3];
                    for (p, kind) in kinds.iter().enumerate() {
                        if let Kind::Magnet { remanence, permeability } = kind {
                            (0..3).for_each(|x| own[x] += f64::from(space.shares[p][c]) * values[c] * remanence[x] / permeability);
                        }
                    }
                    own
                })
                .collect();
            // An even field goes in and out through the walls by itself, so only what parts add to it pushes.
            let push = |c: usize| -> [f64; 3] { std::array::from_fn(|x| own[c][x] + MU * values[c] * wound[c][x] - outside[x]) };
            let mut acts = vec![0.0; space.grid.nodes().iter().map(|n| *n as usize).product()];
            for c in 0..space.cubes() {
                let push = push(c);
                if push == [0.0; 3] {
                    continue;
                }
                for (corner, node) in space.grid.corners(c as u32).into_iter().enumerate() {
                    acts[node as usize] += side * side * dot(cube::slope(corner, [0.0; 3]), push);
                }
            }
            let (fill, most) = space.scaled(&values);
            let problem = Problem {
                grid: space.grid,
                fill,
                region: vec![],
                physics: Physics::Flux,
                material: vec![Values::conducting(most * MU)],
                // Without a way out, one node says what is zero.
                held: if film.is_empty() { vec![rev_zero_analysis::Held { node: 0, axis: 0, value: 0.0 }] } else { vec![] },
                loads: acts.into_iter().enumerate().filter(|(_, a)| *a != 0.0).map(|(n, amount)| Load { node: n as u32, axis: 0, amount }).collect(),
                film: film.clone(),
            };
            let answer = solve(&problem, last.as_ref().map(|l| &l.0), good, runner, stop)?;
            steps += answer.steps;
            let strength: Vec<[f64; 3]> = (0..space.cubes())
                .map(|c| {
                    let mut h = wound[c];
                    for (corner, node) in space.grid.corners(c as u32).into_iter().enumerate() {
                        let slope = cube::slope(corner, [0.0; 3]);
                        let p = answer.field[node as usize] / side;
                        (0..3).for_each(|x| h[x] -= slope[x] * p);
                    }
                    h
                })
                .collect();
            let field: Vec<[f64; 3]> =
                strength.iter().enumerate().map(|(c, h)| std::array::from_fn(|x| MU * values[c] * h[x] + own[c][x])).collect();
            let far = last.as_ref().map_or(f64::INFINITY, |(_, before)| {
                let apart = field.iter().zip(before).map(|(a, b)| (0..3).map(|x| (a[x] - b[x]).powi(2)).sum::<f64>()).sum::<f64>();
                (apart / field.iter().map(|b| dot(*b, *b)).sum::<f64>().max(f64::MIN_POSITIVE)).sqrt()
            });
            if !bends || far <= 1e-3 {
                return Ok(Self { space, field, strength, wound, steps, residual: answer.residual, rounds: round });
            }
            for (p, kind) in kinds.iter().enumerate() {
                if let Kind::Iron { saturation: Some(_), .. } = kind {
                    for c in (0..space.cubes()).filter(|c| space.shares[p][*c] > 0.0) {
                        // The field goes through each layer of a cube, so this is how strong it is inside the iron.
                        now[p][c] = kind.at(dot(field[c], field[c]).sqrt() / now[p][c]);
                    }
                }
            }
            last = Some((answer, field));
        }
        Err(Refusal::NotSettled(1.0))
    }

    /// The field at a place, in teslas, between the middles of the cubes round it.
    pub fn at(&self, place: [f64; 3]) -> Option<[f64; 3]> {
        let grid = &self.space.grid;
        let from: [f64; 3] = std::array::from_fn(|x| (place[x] - grid.origin[x]) / grid.side - 0.5);
        let low = from.map(|v| v.floor());
        if (0..3).any(|x| !(low[x] >= 0.0 && low[x] + 1.0 < f64::from(grid.cells[x]))) {
            return None;
        }
        let mut all = [0.0; 3];
        for c in 0..8 {
            let step = rev_zero_analysis::rules::corner(c);
            let cube = grid.cube(std::array::from_fn(|x| low[x] as u32 + step[x])) as usize;
            let share: f64 = (0..3).map(|x| if step[x] == 1 { from[x] - low[x] } else { 1.0 - from[x] + low[x] }).product();
            (0..3).for_each(|x| all[x] += share * self.field[cube][x]);
        }
        Some(all)
    }

    /// How hard a part is pulled. `None` when another part is within two cubes of it.
    pub fn pull(&self, part: usize) -> Option<Pull> {
        self.space.pull(part, |c| self.strength[c], MU)
    }

    /// What all coils together store at rest is half of this times the square of their current, in henries for one turn: a
    /// coil of `n` turns has `n * n` times as much. Only without magnets, and with iron that is far from full.
    pub fn inductance(&self, ampere_turns: f64) -> f64 {
        let volume = self.space.grid.side.powi(3);
        self.wound.iter().zip(&self.field).map(|(t, b)| dot(*t, *b)).sum::<f64>() * volume / (ampere_turns * ampere_turns)
    }
}

/// What the coils make of each cube, on average over it, in A/m.
fn wind(space: &Space, coils: &[Coil]) -> Result<Vec<[f64; 3]>, Refusal> {
    /// Places along each edge of a cube.
    const MANY: usize = 6;
    let mut all = vec![[0.0; 3]; space.cubes()];
    let side = space.grid.side;
    for coil in coils {
        let long = dot(coil.axis, coil.axis).sqrt();
        if !(long > 0.0 && coil.inner >= 0.0 && coil.outer > coil.inner && coil.outer.is_finite() && coil.height > 0.0 && coil.ampere_turns.is_finite()) {
            return Err(Refusal::Unusable("a coil"));
        }
        let axis = coil.axis.map(|a| a / long);
        // A coil flatter than a cube counts as one as high as a cube.
        let height = coil.height.max(side);
        let reach = coil.outer.hypot(height / 2.0) + side;
        for (c, t) in all.iter_mut().enumerate() {
            let center = middle(&space.grid, c as u32);
            let off: [f64; 3] = std::array::from_fn(|x| center[x] - coil.middle[x]);
            if dot(off, off) > reach * reach {
                continue;
            }
            let mut sum = 0.0;
            for n in 0..MANY * MANY * MANY {
                let step = [n % MANY, n / MANY % MANY, n / MANY / MANY].map(|i| ((i as f64 + 0.5) / MANY as f64 - 0.5) * side);
                let p: [f64; 3] = std::array::from_fn(|x| off[x] + step[x]);
                let along = dot(p, axis);
                if along.abs() < height / 2.0 {
                    let out = (dot(p, p) - along * along).max(0.0).sqrt();
                    sum += ((coil.outer - out) / (coil.outer - coil.inner)).clamp(0.0, 1.0);
                }
            }
            let turns = sum / (MANY * MANY * MANY) as f64 * coil.ampere_turns / height;
            (0..3).for_each(|x| t[x] += axis[x] * turns);
        }
    }
    Ok(all)
}
