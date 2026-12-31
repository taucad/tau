//! Current through a solid: its resistance, where it crowds, and the heat it makes.

use rev_zero_analysis::{Answer, Fill, Mesh, Physics, Problem, Refusal, Runner, SLIVER, Stop, Values, cube, inside, spread};

use super::{Space, Terminals};
use crate::heat::kept;

/// A place on a part where a wire or a bolt touches it. All of it has one voltage.
pub struct Contact<'a> {
    pub mesh: &'a Mesh,
    /// The triangles of it.
    pub on: &'a [u32],
}

pub struct Carrying {
    /// How full each cube is, whatever it is made of. Lists for each cube follow this one.
    pub solid: Fill,
    /// One for each contact. `between` is in siemens.
    pub terminals: Terminals,
}

/// What becomes of the current in a part.
#[derive(Debug, Clone, PartialEq)]
pub struct Lost {
    /// In W/m³ of the material, for each cube of the fill. Times how full it is and its size, they add up to `watts`.
    pub heat: Vec<f64>,
    pub watts: f64,
    /// In A/m², in the middle of each cube.
    pub density: Vec<[f64; 3]>,
}

impl Carrying {
    /// `resistivity` is for each part of the space, in ohm metres.
    pub fn new(space: &Space, resistivity: &[f64], contacts: &[Contact], good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Self, Refusal> {
        if resistivity.len() != space.shares.len() || !resistivity.iter().all(|r| *r > 0.0 && r.is_finite()) {
            return Err(Refusal::Unusable("a resistivity"));
        }
        let best = resistivity.iter().copied().fold(f64::INFINITY, f64::min);
        let (mut solid, mut full) = (Fill::default(), vec![]);
        for cube in 0..space.cubes() {
            let share = |p: usize| f64::from(space.shares[p][cube]);
            let all: f64 = (0..resistivity.len()).map(share).sum();
            if all < f64::from(SLIVER) {
                continue;
            }
            // Its materials lie one behind the other, and beside what is empty.
            let behind = (0..resistivity.len()).map(|p| share(p) / all * resistivity[p]).sum::<f64>();
            solid.cubes.push(cube as u32);
            solid.full.push(all.min(1.0) as f32);
            full.push(((all * best / behind) as f32).clamp(1e-12, 1.0));
        }
        if solid.cubes.is_empty() {
            return Err(Refusal::Empty);
        }
        let held = contacts.iter().map(|c| nearest(space, &solid, c)).collect::<Result<Vec<_>, _>>()?;
        let problem = Problem {
            grid: space.grid,
            fill: Fill { cubes: solid.cubes.clone(), full },
            region: vec![],
            physics: Physics::Flux,
            material: vec![Values::conducting(1.0 / best)],
            held: vec![],
            loads: vec![],
            film: vec![],
        };
        Ok(Self { solid, terminals: Terminals::new(problem, &held, good, runner, stop)? })
    }

    /// The same for a solid that is on its grid already, with contacts as surfaces of their own that need not lie on it.
    pub fn through(problem: Problem, contacts: &[Mesh], good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Self, Refusal> {
        let films = contacts.iter().map(|contact| kept(contact, &problem, 0.0)).collect::<Result<Vec<_>, _>>()?;
        Ok(Self { solid: problem.fill.clone(), terminals: Terminals::through(problem, &films, good, runner, stop)? })
    }

    /// The resistance between two contacts when nothing else is connected, in ohms.
    pub fn resistance(&self, from: usize, to: usize) -> Result<f64, Refusal> {
        let given: Vec<_> = (0..self.terminals.between.len())
            .map(|i| if i == to { super::Given::Volts(0.0) } else { super::Given::Into(if i == from { 1.0 } else { 0.0 }) })
            .collect();
        Ok(self.terminals.volts(&given)?[from])
    }

    pub fn lost(&self, answer: &Answer) -> Result<Lost, Refusal> {
        let p = &self.terminals.problem;
        let matrix = |values: &Values| match values {
            Values::Flux(conducts) => Ok(cube::flux(conducts)),
            Values::Solid(_) => Err(Refusal::Unusable("a material")),
        };
        let matrices = p.material.iter().map(matrix).collect::<Result<Vec<_>, _>>()?;
        let side = p.grid.side;
        let mut watts = 0.0;
        let mut heat = Vec::with_capacity(p.fill.cubes.len());
        for (i, cube) in p.fill.cubes.iter().enumerate() {
            let volts = p.grid.corners(*cube).map(|n| answer.at(n).map_or(0.0, |v| v[0]));
            let matrix = &matrices[p.region.get(i).map_or(0, |r| usize::from(*r))];
            let row = |a: usize| (0..8).map(|b| matrix[a * 8 + b] * volts[b]).sum::<f64>();
            let here = (0..8).map(|a| volts[a] * row(a)).sum::<f64>() * f64::from(p.fill.full[i]) * side;
            watts += here;
            heat.push(here.max(0.0) / (f64::from(self.solid.full[i]) * side.powi(3)));
        }
        let flows = inside(p, answer, None)?;
        let density = flows.iter().zip(&p.fill.full).zip(&self.solid.full);
        // The problem's cubes count by what they conduct, and the current runs in the solid part only.
        let density = density.map(|((j, full), solid)| [j[0], j[1], j[2]].map(|v| v * f64::from(*full) / f64::from(*solid))).collect();
        Ok(Lost { heat, watts, density })
    }
}

/// The nodes nearest to a contact: of two that lie across from each other on both sides of it, the one that carries more.
fn nearest(space: &Space, solid: &Fill, contact: &Contact) -> Result<Vec<u32>, Refusal> {
    let grid = &space.grid;
    let shares = spread(contact.mesh, contact.on, grid, solid)?;
    let of = |at: [u32; 3]| shares.binary_search_by_key(&grid.node(at), |s| s.node).map_or(0.0, |i| shares[i].area);
    let is_nearest = |s: &&rev_zero_analysis::Share| {
        let across = (0..3).max_by(|a, b| s.facing[*a].abs().total_cmp(&s.facing[*b].abs())).unwrap_or(0);
        let at = grid.node_place(s.node);
        let beside = |step: i64| {
            let to = i64::from(at[across]) + step;
            if to < 0 || to > i64::from(grid.cells[across]) {
                return 0.0;
            }
            let mut other = at;
            other[across] = to as u32;
            of(other)
        };
        s.area >= beside(-1) && s.area >= beside(1) && s.area > 1e-6 * grid.side * grid.side
    };
    Ok(shares.iter().filter(is_nearest).map(|s| s.node).collect())
}
