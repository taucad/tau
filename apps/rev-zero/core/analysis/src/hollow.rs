//! Finds the air in a part, and the tones it rings at: a bottle, a pipe, a whistle, the inside of a case.
//!
//! Air is in a hollow where the part is on at least four of the six sides along x, y and z. In front of each mouth a
//! ball of the air outside goes with it, since it swings along. At the edge of the ball the sound spreads as it does from
//! a small source, so nothing has to be known of the shape of the mouth.

use std::{collections::VecDeque, f64::consts::PI};

use crate::{Fill, Film, Grid, Held, Mesh, Mode, Modes, Physics, Problem, Refusal, Runner, SLIVER, Stop, Values, fill, join, rings};

/// In metres. Parts that are nearer than this touch, and no air is between them.
const TOUCHES: f64 = 0.3e-3;
/// What is thinner than so many cubes may have no cube that is full, and would let air through.
const THIN: f64 = 3.5;
/// A hollow with fewer cubes is noise at an edge of the part.
const LEAST: usize = 27;
/// A grid with more cubes, the empty ones too, takes too long to look through.
const MOST: u64 = 60_000_000;

/// A little less than a quarter of a turn. Air that swings faster than that in front of its mouth hardly rings.
const LONGEST_TURN: f64 = 1.3;

/// The air in one hollow, and in front of its mouths.
#[derive(Debug, Clone)]
pub struct Hollow {
    /// A [`Physics::Flux`] that conducts 1, for [`rings`]. Its fill says how much air each cube has.
    pub problem: Problem,
    /// None for one that is closed all round.
    pub mouths: Vec<Mouth>,
    /// Of the hollow alone, in cubic metres.
    pub volume: f64,
}

#[derive(Debug, Clone)]
pub struct Mouth {
    /// In metres.
    pub middle: [f64; 3],
    /// In square metres.
    pub area: f64,
    /// The solid angle into which it sends its sound: 4 pi in the open, half of that in a wall.
    wide: f64,
    /// Of the ball of air in front of it, in metres.
    radius: f64,
    /// Its place in the films of the problem.
    films: std::ops::Range<usize>,
}

/// One tone of the air in a hollow.
#[derive(Debug, Clone)]
pub struct Tone {
    pub hertz: f64,
    /// By what share it may be too high on this grid, as an estimate.
    pub off: f64,
    /// How many swings, times 2 pi, until all but a third is gone out of the mouths. A pipe rings, a bowl hardly does.
    /// `None` when nothing goes out.
    pub lasts: Option<f64>,
    /// The pressure at each of the problem's nodes. The loudest is 1.
    pub loud: Vec<f64>,
}

/// For each line of cubes along one axis, where the part begins and where it ends, counted in cubes.
struct Lines {
    reach: Vec<[f32; 2]>,
}

/// Finds every hollow of `parts` on a grid with cubes of `side` metres, the largest first. Where `open` is, the wall is
/// taken for a mouth at which the pressure is that of the room. Also says whether there are some too small for the grid.
pub fn hollows(parts: &[Mesh], open: &[Mesh], side: f64) -> Result<(Vec<Hollow>, bool), Refusal> {
    let points = || parts.iter().flat_map(|part| &part.points);
    let low: [f64; 3] = std::array::from_fn(|x| points().map(|p| p[x]).fold(f64::INFINITY, f64::min));
    let high: [f64; 3] = std::array::from_fn(|x| points().map(|p| p[x]).fold(f64::NEG_INFINITY, f64::max));
    let mut size: [f64; 3] = std::array::from_fn(|x| high[x] - low[x]);
    if !size.iter().all(|s| *s > 0.0) {
        return Err(Refusal::Empty);
    }
    size.sort_by(f64::total_cmp);
    // A mouth is no wider than this, and a ball twice as wide as it still fits.
    let room = size[1] + 3.0 * side;
    let grid = Grid::round(low.map(|v| v - room), high.map(|v| v + room), side)?;
    if grid.cells.iter().map(|n| u64::from(*n)).product::<u64>() > MOST {
        return Err(Refusal::TooLarge);
    }
    let fills = parts.iter().map(|part| match fill(part, &grid) {
        Err(Refusal::Empty) => Ok(Fill::default()),
        other => other,
    });
    let solid = join(&fills.collect::<Result<Vec<_>, _>>()?)?.0.everywhere(&grid);
    let mut air = Air { grid, air: solid.iter().map(|full| if 1.0 - full > SLIVER { 1.0 - full } else { 0.0 }).collect(), buried: vec![false; solid.len()] };
    let lines: Vec<Lines> = (0..3).map(|axis| air.look(parts, &solid, axis)).collect();
    drop(solid);
    air.gather(&lines, open, room)
}

struct Air {
    grid: Grid,
    /// How much air each cube has. Nothing where a wall has to be tight.
    air: Vec<f32>,
    /// Whether its middle is in the part.
    buried: Vec<bool>,
}

/// Neighbours over a face.
const FACES: [(usize, i64); 6] = [(0, -1), (0, 1), (1, -1), (1, 1), (2, -1), (2, 1)];

impl Air {
    fn step(&self, axis: usize) -> usize {
        self.grid.cells[..axis].iter().map(|n| *n as usize).product()
    }

    fn beside(&self, cube: u32, (axis, way): (usize, i64)) -> Option<u32> {
        let at = i64::from(self.grid.cube_place(cube)[axis]) + way;
        (at >= 0 && at < i64::from(self.grid.cells[axis])).then(|| (i64::from(cube) + way * self.step(axis) as i64) as u32)
    }

    fn middle(&self, cube: u32) -> [f64; 3] {
        let place = self.grid.cube_place(cube);
        std::array::from_fn(|x| self.grid.origin[x] + (f64::from(place[x]) + 0.5) * self.grid.side)
    }

    fn has(&self, cube: u32) -> bool {
        self.air[cube as usize] > 0.0
    }

    /// Goes along every line through the middles of cubes, finds where the part begins and ends on it, and shuts the cube
    /// that a thin wall is in.
    fn look(&mut self, parts: &[Mesh], solid: &[f32], axis: usize) -> Lines {
        let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
        let cells = self.grid.cells.map(|n| n as usize);
        let many = cells[u] * cells[v];
        let mut spans: Vec<(u32, f64, f64)> = vec![];
        for part in parts {
            let mut hits: Vec<(u32, f64)> = vec![];
            // A little beside the middles, so that no line runs along an edge.
            let place = |p: [f64; 3]| -> [f64; 3] {
                let at: [f64; 3] = std::array::from_fn(|x| (p[x] - self.grid.origin[x]) / self.grid.side - 0.5);
                [at[u] - 1.37e-4, at[v] - 2.71e-4, at[axis] + 0.5]
            };
            for triangle in &part.triangles {
                let t = triangle.map(|c| place(part.points[c as usize]));
                let range = |x: usize, most: usize| {
                    let (low, high) = t.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), p| (l.min(p[x]), h.max(p[x])));
                    (low.ceil().max(0.0) as usize)..((high.floor() + 1.0).clamp(0.0, most as f64) as usize)
                };
                let twice = |a: [f64; 3], b: [f64; 3], p: [f64; 2]| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
                let whole = twice(t[0], t[1], [t[2][0], t[2][1]]);
                if whole == 0.0 {
                    continue;
                }
                for j in range(1, cells[v]) {
                    for i in range(0, cells[u]) {
                        let p = [i as f64, j as f64];
                        let shares = [twice(t[1], t[2], p) / whole, twice(t[2], t[0], p) / whole, twice(t[0], t[1], p) / whole];
                        if shares.iter().all(|s| *s > 0.0) {
                            hits.push(((j * cells[u] + i) as u32, (0..3).map(|c| shares[c] * t[c][2]).sum()));
                        }
                    }
                }
            }
            hits.sort_unstable_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
            for line in hits.chunk_by(|a, b| a.0 == b.0) {
                spans.extend(line.chunks_exact(2).map(|pair| (pair[0].0, pair[0].1, pair[1].1)));
            }
        }
        spans.sort_unstable_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
        let touches = TOUCHES / self.grid.side;
        spans.dedup_by(|next, last| {
            let is_one = next.0 == last.0 && next.1 <= last.2 + touches;
            if is_one {
                last.2 = last.2.max(next.2);
            }
            is_one
        });
        let mut reach = vec![[f32::INFINITY, f32::NEG_INFINITY]; many];
        let steps = [self.step(u), self.step(v), self.step(axis)];
        for (line, from, to) in spans {
            let line = line as usize;
            reach[line] = [reach[line][0].min(from as f32), reach[line][1].max(to as f32)];
            let first = line % cells[u] * steps[0] + line / cells[u] * steps[1];
            let cube = |k: usize| first + k * steps[2];
            let last = (to.ceil() as usize).clamp(1, cells[axis]);
            let along = (from.max(0.0) as usize)..last;
            for k in along.clone().filter(|k| from <= *k as f64 + 0.5 && *k as f64 + 0.5 <= to) {
                self.buried[cube(k)] = true;
            }
            if to - from < THIN && !along.clone().any(|k| solid[cube(k)] >= 1.0 - SLIVER) {
                let covers = |k: &usize| to.min(*k as f64 + 1.0) - from.max(*k as f64);
                if let Some(k) = along.max_by(|a, b| covers(a).total_cmp(&covers(b))) {
                    self.air[cube(k)] = 0.0;
                }
            }
        }
        Lines { reach }
    }

    /// On how many of its six sides the part is.
    fn sides(&self, cube: u32, lines: &[Lines]) -> usize {
        let at = self.grid.cube_place(cube);
        let sides = |axis: usize| {
            let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
            let [first, last] = lines[axis].reach[(at[v] * self.grid.cells[u] + at[u]) as usize];
            let here = at[axis] as f32 + 0.5;
            usize::from(first < here) + usize::from(last > here)
        };
        (0..3).map(sides).sum()
    }

    fn gather(&self, lines: &[Lines], open: &[Mesh], room: f64) -> Result<(Vec<Hollow>, bool), Refusal> {
        // 0 is nothing yet, 1 is in a hollow, and from 2 on it has a number.
        let mut owner: Vec<u32> = (0..self.air.len() as u32)
            .map(|cube| u32::from(self.has(cube) && !self.buried[cube as usize] && self.sides(cube, lines) >= 4))
            .collect();
        let mut found: Vec<Vec<u32>> = vec![];
        let mut has_small = false;
        for start in 0..self.air.len() as u32 {
            if owner[start as usize] != 1 {
                continue;
            }
            let number = found.len() as u32 + 2;
            let mut cubes = vec![start];
            owner[start as usize] = number;
            let mut next = 0;
            while let Some(cube) = cubes.get(next).copied() {
                next += 1;
                for beside in FACES.iter().filter_map(|face| self.beside(cube, *face)) {
                    if owner[beside as usize] == 1 {
                        owner[beside as usize] = number;
                        cubes.push(beside);
                    }
                }
            }
            has_small |= cubes.len() < LEAST;
            found.push(cubes);
        }
        let mut order: Vec<usize> = (0..found.len()).filter(|i| found[*i].len() >= LEAST).collect();
        order.sort_by_key(|i| std::cmp::Reverse(found[*i].len()));
        let all = order.into_iter().map(|i| self.hollow(&mut owner, i as u32 + 2, std::mem::take(&mut found[i]), open, room));
        Ok((all.filter_map(Result::transpose).collect::<Result<_, _>>()?, has_small))
    }

    /// The faces between a hollow and the air outside, one list for each mouth: the cube outside, and the way out.
    fn mouths(&self, owner: &[u32], cubes: &[u32]) -> Vec<Vec<(u32, usize, i64)>> {
        let number = owner[cubes[0] as usize];
        let mut faces: Vec<(u32, usize, i64)> = vec![];
        for cube in cubes {
            for face in FACES {
                if let Some(out) = self.beside(*cube, face).filter(|out| owner[*out as usize] != number && self.has(*out) && !self.buried[*out as usize]) {
                    faces.push((out, face.0, face.1));
                }
            }
        }
        faces.sort_unstable();
        let mut taken = vec![false; faces.len()];
        let mut mouths = vec![];
        for first in 0..faces.len() {
            if taken[first] {
                continue;
            }
            taken[first] = true;
            let mut mouth = vec![faces[first]];
            let mut next = 0;
            while let Some((cube, ..)) = mouth.get(next).copied() {
                next += 1;
                let at = self.grid.cube_place(cube).map(i64::from);
                for slot in 0..27_i64 {
                    let to: [i64; 3] = [at[0] + slot % 3 - 1, at[1] + slot / 3 % 3 - 1, at[2] + slot / 9 - 1];
                    if (0..3).any(|x| to[x] < 0 || to[x] >= i64::from(self.grid.cells[x])) {
                        continue;
                    }
                    let to = self.grid.cube(to.map(|v| v as u32));
                    let begin = faces.partition_point(|face| face.0 < to);
                    for at in (begin..faces.len()).take_while(|at| faces[*at].0 == to) {
                        if !std::mem::replace(&mut taken[at], true) {
                            mouth.push(faces[at]);
                        }
                    }
                }
            }
            mouths.push(mouth);
        }
        mouths
    }

    fn hollow(&self, owner: &mut [u32], number: u32, cubes: Vec<u32>, open: &[Mesh], room: f64) -> Result<Option<Hollow>, Refusal> {
        let side = self.grid.side;
        let volume = cubes.iter().map(|cube| f64::from(self.air[*cube as usize])).sum::<f64>() * side.powi(3);
        let mut all = cubes;
        let mut balls: Vec<(Mouth, std::ops::Range<usize>)> = vec![];
        for faces in self.mouths(owner, &all) {
            let many = faces.len() as f64;
            // The steps of a slanted mouth have more surface than it has.
            let mut across = [0.0; 3];
            faces.iter().for_each(|(_, axis, way)| across[*axis] += *way as f64);
            let area = across.iter().map(|v| v * v).sum::<f64>().sqrt().max(many / 3.0) * side * side;
            let place = |(cube, axis, way): &(u32, usize, i64)| {
                let mut at = self.middle(*cube);
                at[*axis] -= *way as f64 * side / 2.0;
                at
            };
            let mut middle = [0.0; 3];
            faces.iter().map(place).for_each(|at| (0..3).for_each(|x| middle[x] += at[x] / many));
            let far = |at: [f64; 3]| (0..3).map(|x| (at[x] - middle[x]).powi(2)).sum::<f64>().sqrt();
            let widest = faces.iter().map(|face| far(place(face))).fold(0.0, f64::max);
            let radius = (2.0 * (area / PI).sqrt()).max(1.3 * widest).max(3.0 * side).min(room);
            let first = all.len();
            for (cube, ..) in &faces {
                if owner[*cube as usize] == 0 && far(self.middle(*cube)) <= radius {
                    owner[*cube as usize] = number;
                    all.push(*cube);
                }
            }
            let mut next = first;
            while let Some(cube) = all.get(next).copied() {
                next += 1;
                for beside in FACES.iter().filter_map(|face| self.beside(cube, *face)) {
                    if owner[beside as usize] == 0 && self.has(beside) && !self.buried[beside as usize] && far(self.middle(beside)) <= radius {
                        owner[beside as usize] = number;
                        all.push(beside);
                    }
                }
            }
            balls.push((Mouth { middle, area, wide: 0.0, radius, films: 0..0 }, first..all.len()));
        }
        // What is left of the cubes that the wall runs through.
        for at in 0..all.len() {
            let cube = all[at];
            for beside in FACES.iter().filter_map(|face| self.beside(cube, *face)) {
                if owner[beside as usize] == 0 && self.has(beside) && self.buried[beside as usize] {
                    owner[beside as usize] = number;
                    all.push(beside);
                }
            }
        }
        self.tighten(owner, number, &all);
        // Each ball ends where the air goes on. All of its edge together lets out what a ball of its volume would.
        let mut film = vec![];
        let mut mouths = vec![];
        for (mut mouth, range) in balls {
            let mut edge: Vec<u32> = vec![];
            let mut holds = 0.0;
            for cube in all[range].iter().filter(|cube| owner[**cube as usize] == number) {
                holds += f64::from(self.air[*cube as usize]) * side.powi(3);
                for (axis, way) in FACES {
                    let goes_on = match self.beside(*cube, (axis, way)) {
                        Some(beside) => owner[beside as usize] != number && self.has(beside) && !self.buried[beside as usize],
                        None => true,
                    };
                    if goes_on {
                        let corner = |c: &usize| i64::from(crate::rules::corner(*c)[axis]) == (way + 1) / 2;
                        let corners = self.grid.corners(*cube);
                        edge.extend((0..8).filter(corner).map(|c| corners[c]));
                    }
                }
            }
            if edge.is_empty() {
                continue;
            }
            mouth.wide = 3.0 * holds / mouth.radius.powi(3);
            let pull = mouth.wide * mouth.radius / edge.len() as f64;
            edge.sort_unstable();
            let first = film.len();
            film.extend(edge.chunk_by(|a, b| a == b).map(|same| Film { node: same[0], axis: 0, pull: pull * same.len() as f64, toward: 0.0 }));
            mouth.films = first..film.len();
            mouths.push(mouth);
        }
        let mut cubes: Vec<u32> = all.into_iter().filter(|cube| owner[*cube as usize] == number).collect();
        cubes.sort_unstable();
        if cubes.is_empty() {
            return Ok(None);
        }
        let full = cubes.iter().map(|cube| self.air[*cube as usize]).collect();
        let held = self.opened(owner, number, open);
        let problem = Problem {
            grid: self.grid,
            fill: Fill { cubes, full },
            region: vec![],
            physics: Physics::Flux,
            material: vec![Values::conducting(1.0)],
            held,
            loads: vec![],
            film,
        };
        Ok(Some(Hollow { problem, mouths, volume }))
    }

    /// Cubes that share an edge or a corner and no face would let air through a wall between them. Of those round one
    /// node, only the ones that hang together with the most air stay. In the end, neither does what is cut off by that.
    fn tighten(&self, owner: &mut [u32], number: u32, cubes: &[u32]) {
        loop {
            let mut has_changed = false;
            for cube in cubes {
                if owner[*cube as usize] != number {
                    continue;
                }
                let at = self.grid.cube_place(*cube);
                // The eight round its highest corner, and round each lower one that no other cube of the hollow looks at.
                for corner in 0..8 {
                    let step = crate::rules::corner(corner);
                    let base: [i64; 3] = std::array::from_fn(|x| i64::from(at[x]) + i64::from(step[x]) - 1);
                    let round: [Option<u32>; 8] = std::array::from_fn(|c| {
                        let more = crate::rules::corner(c);
                        let place: [i64; 3] = std::array::from_fn(|x| base[x] + i64::from(more[x]));
                        let is_in = (0..3).all(|x| place[x] >= 0 && place[x] < i64::from(self.grid.cells[x]));
                        is_in.then(|| self.grid.cube(place.map(|v| v as u32))).filter(|cube| owner[*cube as usize] == number)
                    });
                    has_changed |= self.part(owner, &round);
                }
            }
            if !has_changed {
                break;
            }
        }
        let mut seen = std::collections::HashSet::new();
        let mut best: Vec<u32> = vec![];
        for start in cubes {
            if owner[*start as usize] != number || !seen.insert(*start) {
                continue;
            }
            let mut piece = vec![*start];
            let mut queue = VecDeque::from([*start]);
            while let Some(cube) = queue.pop_front() {
                for beside in FACES.iter().filter_map(|face| self.beside(cube, *face)) {
                    if owner[beside as usize] == number && seen.insert(beside) {
                        piece.push(beside);
                        queue.push_back(beside);
                    }
                }
            }
            let less = if piece.len() > best.len() { std::mem::replace(&mut best, piece) } else { piece };
            less.iter().for_each(|cube| owner[*cube as usize] = u32::MAX);
        }
    }

    fn part(&self, owner: &mut [u32], round: &[Option<u32>; 8]) -> bool {
        let places: [[u8; 3]; 8] = std::array::from_fn(|c| crate::rules::corner(c).map(|v| v as u8));
        let mut group: [usize; 8] = std::array::from_fn(|c| c);
        for _ in 0..3 {
            for a in 0..8 {
                for b in 0..8 {
                    let apart: u8 = (0..3).map(|x| places[a][x].abs_diff(places[b][x])).sum();
                    if apart == 1 && round[a].is_some() && round[b].is_some() {
                        let least = group[a].min(group[b]);
                        (group[a], group[b]) = (least, least);
                    }
                }
            }
        }
        let holds = |g: usize| (0..8).filter(|c| group[*c] == g).filter_map(|c| round[c]).map(|cube| self.air[cube as usize]).sum::<f32>();
        let Some(best) = (0..8).max_by(|a, b| holds(*a).total_cmp(&holds(*b))) else { return false };
        let mut has_changed = false;
        for c in (0..8).filter(|c| group[*c] != best) {
            if let Some(cube) = round[c] {
                owner[cube as usize] = u32::MAX;
                has_changed = true;
            }
        }
        has_changed
    }

    /// The nodes of a hollow along the places that are taken for mouths.
    fn opened(&self, owner: &[u32], number: u32, open: &[Mesh]) -> Vec<Held> {
        let side = self.grid.side;
        let mut nodes = vec![];
        for mesh in open {
            for triangle in &mesh.triangles {
                let [a, b, c] = triangle.map(|p| mesh.points[p as usize]);
                let less = |p: [f64; 3], q: [f64; 3]| -> [f64; 3] { std::array::from_fn(|x| p[x] - q[x]) };
                let (u, v) = (less(b, a), less(c, a));
                let across: [f64; 3] = std::array::from_fn(|x| u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3]);
                let long = |v: [f64; 3]| v.iter().map(|v| v * v).sum::<f64>().sqrt();
                if long(across) == 0.0 {
                    continue;
                }
                let out = across.map(|v| v / long(across));
                let many = (2.0 * long(u).max(long(v)).max(long(less(c, b))) / side).ceil().max(1.0) as usize;
                for i in 0..many {
                    for j in 0..many - i {
                        let (s, t) = ((i as f64 + 1.0 / 3.0) / many as f64, (j as f64 + 1.0 / 3.0) / many as f64);
                        let at: [f64; 3] = std::array::from_fn(|x| a[x] + s * u[x] + t * v[x]);
                        // The first cube of the hollow on the way out of the wall.
                        let cube = [0.3, 0.8, 1.3].into_iter().find_map(|far| {
                            let place: [f64; 3] = std::array::from_fn(|x| (at[x] + far * side * out[x] - self.grid.origin[x]) / side);
                            let is_in = (0..3).all(|x| place[x] >= 0.0 && place[x] < f64::from(self.grid.cells[x]));
                            is_in.then(|| self.grid.cube(place.map(|v| v as u32))).filter(|cube| owner[*cube as usize] == number)
                        });
                        for node in cube.map(|cube| self.grid.corners(cube)).into_iter().flatten() {
                            let from = less(self.grid.at(node), at);
                            if (0..3).map(|x| from[x] * out[x]).sum::<f64>() < 0.5 * side {
                                nodes.push(node);
                            }
                        }
                    }
                }
            }
        }
        nodes.sort_unstable();
        nodes.dedup();
        nodes.into_iter().map(|node| Held { node, axis: 0, value: 0.0 }).collect()
    }
}

impl Hollow {
    /// The lowest `many` tones where sound goes `speed` metres in a second, right to a share `good`.
    pub fn tones(&self, speed: f64, many: usize, good: f64, runner: &dyn Runner, stop: &Stop) -> Result<(Vec<Tone>, Modes), Refusal> {
        let modes = rings(&self.problem, &[1.0 / (speed * speed)], &[], many, 2.0 * good, runner, stop)?;
        Ok((modes.found.iter().map(|mode| self.tone(mode, &modes.nodes, speed)).collect(), modes))
    }

    fn tone(&self, mode: &Mode, nodes: &[u32], speed: f64) -> Tone {
        let at = |node: u32| nodes.binary_search(&node).map_or(0.0, |i| mode.shape[i]);
        let waves = std::f64::consts::TAU * mode.hertz() / speed;
        // The shape is so large that the squares of the pressure, over all of the air, add up to this.
        let holds = speed * speed;
        let (mut lost, mut higher) = (0.0, 0.0);
        for mouth in &self.mouths {
            // A film stands for sound whose waves are far longer than the ball. This is what it leaves out: it should pull
            // 1 + x tan x times as hard, where a wave turns by x from the middle of the ball to its edge.
            let turns = (waves * mouth.radius).min(LONGEST_TURN);
            let more = turns * turns.tan();
            for film in &self.problem.film[mouth.films.clone()] {
                higher += film.pull * at(film.node).powi(2) * more / (1.0 + more);
            }
            let out: f64 = self.problem.film[mouth.films.clone()].iter().map(|film| film.pull * at(film.node)).sum();
            lost += (out * turns.cos()).powi(2) / (mouth.wide * waves * holds);
        }
        let most = mode.shape.iter().copied().fold(0.0_f64, |most, v| if v.abs() > most.abs() { v } else { most });
        let loud = mode.shape.iter().map(|v| if most == 0.0 { 0.0 } else { v / most }).collect();
        let hertz = (mode.size.max(0.0) + higher).sqrt() / std::f64::consts::TAU;
        Tone { hertz, off: mode.off / 2.0, lasts: (lost > 0.0).then(|| 1.0 / lost), loud }
    }
}
