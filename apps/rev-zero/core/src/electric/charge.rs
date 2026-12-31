//! Charge between conductors: how much they hold, how strong the field is, and where it would break through.

use rev_zero_analysis::{Answer, Film, Physics, Problem, Refusal, Runner, Stop, Values, inside, rules::corner};

use super::{EPSILON, Space, Terminals, rules, space::{dot, middle}};

/// How many times better a conductor passes a field on than the best insulator beside it. It would be endless in truth;
/// more than this makes a solve slow and changes no digit that counts.
const CONDUCTS: f64 = 1000.0;

/// What a part does in an electric field.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Part {
    /// Has one voltage all over.
    Conductor,
    /// Metal that nothing is wired to. It takes the voltage that the field gives it, and holds no charge as a whole.
    Loose,
    /// How many times more charge it holds than empty space, and the field at which a spark goes through, in V/m.
    Insulator { permittivity: f64, breakdown: Option<f64> },
}

/// Air at sea level between even plates a centimetre apart, in V/m. At a point or an edge it takes less.
pub const AIR_BREAKS: f64 = 3e6;

pub struct Charged {
    pub space: Space,
    /// One for each [`Part::Conductor`], in their order. `between` is in farads.
    pub terminals: Terminals,
    parts: Vec<Part>,
}

/// Where the field is strongest.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Strong {
    /// In V/m.
    pub field: f64,
    pub at: [f64; 3],
}

/// Where a spark comes first.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Spark {
    /// The part it goes through. `None` for the air.
    pub part: Option<usize>,
    /// How many times these volts it takes.
    pub times: f64,
    pub at: [f64; 3],
}

impl Charged {
    pub fn new(space: Space, parts: &[Part], good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Self, Refusal> {
        if parts.len() != space.shares.len() {
            return Err(Refusal::Unusable("the number of parts"));
        }
        let best = parts.iter().map(|p| if let Part::Insulator { permittivity, .. } = p { *permittivity } else { 1.0 }).fold(1.0, f64::max);
        let of = |part: usize| match parts[part] {
            Part::Insulator { permittivity, .. } => permittivity,
            _ => CONDUCTS * best,
        };
        if (0..parts.len()).any(|p| !(of(p) >= 1.0 && of(p).is_finite())) {
            return Err(Refusal::Unusable("a permittivity"));
        }
        let values = space.layered(|part, _| of(part), 1.0);
        let (fill, most) = space.scaled(&values);
        let film = space.beyond(1.0, EPSILON);
        let problem = Problem {
            grid: space.grid,
            fill,
            region: vec![],
            physics: Physics::Flux,
            material: vec![Values::conducting(most * EPSILON)],
            held: vec![],
            loads: vec![],
            film,
        };
        let wired: Vec<usize> = (0..parts.len()).filter(|p| parts[*p] == Part::Conductor).collect();
        let metal: Vec<usize> = (0..parts.len()).filter(|p| !matches!(parts[*p], Part::Insulator { .. })).collect();
        for cube in 0..space.cubes() {
            let insulates = 1.0 - metal.iter().map(|p| space.shares[*p][cube]).sum::<f32>();
            let here: Vec<f32> = wired.iter().map(|p| space.shares[*p][cube]).filter(|s| *s > 0.0).collect();
            if here.len() > 1 && rules::touch(here[0], here[1], insulates) {
                return Err(Refusal::Unusable("two conductors that touch"));
            }
        }
        // A wire to each node inside. It is ten times better than the metal, or it would cost half a percent at a gap a fifth
        // of a cube wide.
        let pull = 10.0 * CONDUCTS * best * EPSILON * space.grid.side;
        let wires: Vec<Vec<Film>> =
            wired.iter().map(|p| space.nodes_in(*p).into_iter().map(|node| Film { node, axis: 0, pull, toward: 0.0 }).collect()).collect();
        let terminals = Terminals::through(problem, &wires, good, runner, stop)?;
        Ok(Self { space, terminals, parts: parts.to_vec() })
    }

    /// The field in each cube, in V/m, as it is in what insulates there. Nothing in a conductor.
    ///
    /// In a cube that a conductor cuts askew, the steps of the grid show. There the field is carried on to the surface from
    /// one and a half and three cubes above it. At a ball ten cubes across that comes out about 6% too strong.
    pub fn field(&self, answer: &Answer) -> Result<Vec<[f64; 3]>, Refusal> {
        let grid = &self.space.grid;
        let full = &self.terminals.problem.fill.full;
        // What passes, which is the same in each layer of a cube. The field in one is that over what it holds.
        let passes: Vec<[f64; 3]> =
            inside(&self.terminals.problem, answer, None)?.iter().zip(full).map(|(f, full)| [f[0], f[1], f[2]].map(|v| v * f64::from(*full))).collect();
        let metal: Vec<f32> = (0..passes.len())
            .map(|c| self.parts.iter().zip(&self.space.shares).filter(|(p, _)| !matches!(p, Part::Insulator { .. })).map(|(_, s)| s[c]).sum())
            .collect();
        // How much passes at a place, counted in cubes, from the cubes round it. `None` where metal is too near.
        let size = |place: [f64; 3]| {
            let from = place.map(|v| v - 0.5);
            let (mut sum, mut all) = (0.0, 0.0);
            for c in 0..8 {
                let step = corner(c);
                let share: f64 = (0..3).map(|x| if step[x] == 1 { from[x] - from[x].floor() } else { 1.0 - from[x] + from[x].floor() }).product();
                // Beyond the box it goes on as in a mirror.
                let at = std::array::from_fn(|x| (from[x].floor() + f64::from(step[x])).clamp(0.0, f64::from(grid.cells[x] - 1)) as u32);
                let cube = grid.cube(at) as usize;
                if metal[cube] == 0.0 {
                    sum += share * dot(passes[cube], passes[cube]).sqrt();
                    all += share;
                }
            }
            (all > 0.5 && sum > 0.0).then(|| sum / all)
        };
        let at_surface = |c: usize| {
            let own = dot(passes[c], passes[c]).sqrt();
            let away = passes[c].map(|v| v / own);
            let middle = grid.cube_place(c as u32).map(|v| f64::from(v) + 0.5);
            // How far under the middle of the cube the surface is, if it lies flat.
            let under = 0.5 - f64::from(metal[c]);
            let at = |far: f64, sign: f64| size(std::array::from_fn(|x| middle[x] + sign * away[x] * (far - under)));
            // The field goes out of a conductor or into it.
            let both = |sign| Some((at(1.5, sign)?, at(3.0, sign)?));
            let (near, far) = both(1.0).into_iter().chain(both(-1.0)).max_by(|a, b| a.0.total_cmp(&b.0))?;
            // Round a ball the field falls with the square of the distance, so one over its root grows evenly.
            let root = 2.0 * near.powf(-0.5) - far.powf(-0.5);
            // Behind a thin wall that is charged on its other side only, there is no field.
            (own > 0.05 * near).then(|| root.max(0.5 * near.powf(-0.5)).powi(-2))
        };
        let mut sizes: Vec<f64> = passes.iter().map(|p| dot(*p, *p).sqrt()).collect();
        let cut: Vec<(usize, f64)> = (0..passes.len()).filter(|c| metal[*c] > 0.0 && metal[*c] < 1.0 && sizes[*c] > 0.0).filter_map(|c| Some((c, at_surface(c)?))).collect();
        // The mean of those that touch, because one alone still shows the step it is on.
        for (c, _) in &cut {
            let at = grid.cube_place(*c as u32);
            let touches = |other: &&(usize, f64)| grid.cube_place(other.0 as u32).iter().zip(at).all(|(o, a)| o.abs_diff(a) <= 1);
            let from = cut.partition_point(|o| o.0 + self.layer() + grid.cells[0] as usize + 1 < *c);
            let near = cut[from..].iter().take_while(|o| o.0 <= c + self.layer() + grid.cells[0] as usize + 1).filter(touches);
            let (sum, many) = near.fold((0.0, 0.0), |(sum, many), o| (sum + o.1, many + 1.0));
            sizes[*c] = sum / many;
        }
        let field = |c: usize| {
            let own = dot(passes[c], passes[c]).sqrt();
            let holds = self.least(c) * EPSILON;
            if own == 0.0 || !holds.is_finite() { [0.0; 3] } else { passes[c].map(|v| v / own * sizes[c] / holds) }
        };
        Ok((0..passes.len()).map(field).collect())
    }

    /// How many cubes a layer across z has.
    fn layer(&self) -> usize {
        self.space.grid.cells[0] as usize * self.space.grid.cells[1] as usize
    }

    pub fn strongest(&self, field: &[[f64; 3]]) -> Strong {
        let best = (0..field.len()).max_by(|a, b| dot(field[*a], field[*a]).total_cmp(&dot(field[*b], field[*b]))).unwrap_or(0);
        Strong { field: dot(field[best], field[best]).sqrt(), at: middle(&self.space.grid, best as u32) }
    }

    /// Where these volts would break through first, and at how many times as many.
    pub fn spark(&self, answer: &Answer) -> Result<Option<Spark>, Refusal> {
        let field = self.field(answer)?;
        let mut first: Option<Spark> = None;
        for (c, field) in field.iter().enumerate() {
            let size = dot(*field, *field).sqrt();
            let through = |permittivity: f64| size * self.least(c) / permittivity;
            let solids = self.parts.iter().enumerate().filter(|(p, _)| self.space.shares[*p][c] > 0.02).filter_map(|(p, part)| match part {
                Part::Insulator { permittivity, breakdown: Some(b) } => Some((Some(p), b / through(*permittivity))),
                _ => None,
            });
            let air = (self.space.rest(c) > 0.02).then(|| (None, AIR_BREAKS / through(1.0)));
            for (part, times) in solids.chain(air) {
                if times.is_finite() && first.is_none_or(|f| times < f.times) {
                    first = Some(Spark { part, times, at: middle(&self.space.grid, c as u32) });
                }
            }
        }
        Ok(first)
    }

    /// The least permittivity that insulates in a cube. Endless in a conductor, which has no field.
    fn least(&self, c: usize) -> f64 {
        let air = if self.space.rest(c) > 0.02 { 1.0 } else { f64::INFINITY };
        self.parts.iter().enumerate().filter(|(p, _)| self.space.shares[*p][c] > 0.02).fold(air, |least, (_, p)| match p {
            Part::Insulator { permittivity, .. } => least.min(*permittivity),
            _ => least,
        })
    }

    /// How hard the charges pull at a part, in newtons.
    pub fn pull(&self, part: usize, answer: &Answer) -> Result<Option<[f64; 3]>, Refusal> {
        let field = self.field(answer)?;
        Ok(self.space.pull(part, |c| field[c], EPSILON))
    }
}
